import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerSpeechRoutes, speechStatus, speechTesting } from '../server/speech.js';

test('speech reserves its busy gate before checking readiness and releases it on failure', async () => {
  const app = Fastify();
  let started!: () => void;
  const checking = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  const unavailable: Awaited<ReturnType<typeof speechStatus>> = { ready: false, engine: 'whisper.cpp', destination: 'companion', retention: 'temporary', message: 'Test speech is unavailable.', model: '/test/model', whisper: undefined, ffmpeg: undefined };
  await registerSpeechRoutes(app, async () => {
    checks++;
    started();
    await blocked;
    return unavailable;
  });
  const request = { method: 'POST' as const, url: '/api/speech/transcribe', payload: { base64: 'YWJj' } };
  const first = app.inject(request).then(response => response);
  try {
    await checking;
    const overlapping = await app.inject(request);
    assert.equal(overlapping.statusCode, 409);
    assert.equal(checks, 1, 'The second request must not start another readiness check.');
    release();
    assert.equal((await first).statusCode, 503);
    assert.equal((await app.inject(request)).statusCode, 503);
    assert.equal(checks, 2, 'An unavailable speech engine must release the busy gate.');
  } finally {
    release();
    await first;
    await app.close();
  }
});

test('speech status discloses the authenticated audio destination and temporary retention', async () => {
  const app = Fastify();
  await registerSpeechRoutes(app, async () => ({
    ready: true, engine: 'whisper.cpp', destination: 'hosted', retention: 'temporary',
    message: 'Hosted speech is ready. Audio is sent to the authenticated companion and temporary files are removed after transcription.',
    model: '/test/model', whisper: '/test/whisper', ffmpeg: '/test/ffmpeg', sandbox: '/test/sandbox',
  }));
  try {
    const response = await app.inject('/api/speech');
    assert.equal(response.statusCode, 200);
    const { capabilities, voices, defaultVoiceId, ...legacy } = response.json();
    assert.deepEqual(legacy, {
      ready: true, engine: 'whisper.cpp', destination: 'hosted', retention: 'temporary',
      message: 'Hosted speech is ready. Audio is sent to the authenticated companion and temporary files are removed after transcription.',
    });
    assert.deepEqual(voices, []);
    assert.equal(defaultVoiceId, 'lessac');
    assert.equal(capabilities.version, 'voice-capabilities-v1');
    assert.equal(capabilities.transcription.state, 'ready');
    assert.equal(capabilities.transcription.destination, 'hosted');
    assert.equal(capabilities.native.state, 'unavailable');
    assert.equal(capabilities.playback.engine, 'browser');
    assert.match(capabilities.playback.reason, /requires.*browser speech voice/);
  } finally { await app.close(); }
});

test('voice capabilities do not confuse warm-up, occupied services and unsupported hardware', async () => {
  const app = Fastify();
  let state: 'unsupported' | 'assets_missing' | 'warming' | 'busy' | 'ready' | 'unavailable' = 'unsupported';
  let warmed = 0;
  await registerSpeechRoutes(app, async () => ({ ready: false, state: 'assets_missing', engine: 'whisper.cpp', destination: 'companion', retention: 'temporary', message: 'Install local speech assets.', model: '/fixture/model' }), undefined,
    () => ({ state, reason: `Fixture ${state}`, languages: ['en'], destination: 'companion' }), async () => { warmed++; state = 'warming'; return false; });
  try {
    for (const next of ['unsupported', 'assets_missing', 'warming', 'busy', 'ready', 'unavailable'] as const) {
      state = next;
      const result = (await app.inject('/api/speech')).json();
      assert.equal(result.capabilities.native.state, next);
      assert.equal(result.capabilities.transcription.state, 'assets_missing');
      assert.equal(result.liveVoice, ['ready', 'warming'].includes(next) ? next : undefined);
      assert.equal(warmed, 0, 'Reading service status must not start inference.');
    }
    for (const blocked of ['unsupported', 'assets_missing', 'busy'] as const) {
      state = blocked;
      assert.equal((await app.inject({ method: 'POST', url: '/api/speech/live-voice/retry' })).statusCode, 409);
    }
    state = 'unavailable';
    assert.equal((await app.inject({ method: 'POST', url: '/api/speech/live-voice/retry' })).statusCode, 202);
    assert.equal(warmed, 1);
    assert.equal((await app.inject('/api/speech')).json().capabilities.native.state, 'warming');
  } finally { await app.close(); }
});

test('malformed media is rejected by the sandboxed parser and leaves no temporary audio files', async () => {
  const status = await speechStatus();
  if (!status.ready || !status.sandbox) return;
  const before = new Set(await readdir(tmpdir()));
  const app = Fastify();
  await registerSpeechRoutes(app, async () => status);
  try {
    const response = await app.inject({
      method: 'POST', url: '/api/speech/transcribe',
      payload: { base64: Buffer.from('not media').toString('base64') },
    });
    assert.equal(response.statusCode, 503);
    assert.match(response.json().error, /could not complete/);
    const after = await readdir(tmpdir());
    assert.deepEqual(after.filter(name => name.startsWith('interview-audio-') && !before.has(name)), []);
  } finally { await app.close(); }
});

test('audio process timeout and cancellation clean their isolated workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'audio-cleanup-test-'));
  const controller = new AbortController();
  const waitForFile = async (path: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      try { await readFile(path); return; }
      catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    throw new Error('Audio process did not start.');
  };
  try {
    let directory = '';
    await assert.rejects(speechTesting.withAudioWorkspace(async path => {
      directory = path;
      await writeFile(join(path, 'private-audio'), 'fixture');
      const pending = speechTesting.runAudioProcess({
        binary: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(join(path, 'started'))}, 'yes');setInterval(()=>{},1000)`], cwd: path,
        env: speechTesting.parserEnvironment(path), signal: controller.signal, timeoutMs: 750,
      });
      const settled = pending.catch(() => undefined);
      await waitForFile(join(path, 'started'));
      await settled;
      return pending;
    }, root), /exceeded its time limit/);
    assert.deepEqual(await readdir(root), []);

    const cancelled = new AbortController();
    let cancelledDirectory = '';
    const work = speechTesting.withAudioWorkspace(async path => {
      cancelledDirectory = path;
      const pending = speechTesting.runAudioProcess({
        binary: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(join(path, 'started'))}, 'yes');process.on("SIGTERM",()=>{});setInterval(()=>{},1000)`],
        cwd: path, env: speechTesting.parserEnvironment(path), signal: cancelled.signal, timeoutMs: 5_000,
      });
      const settled = pending.catch(() => undefined);
      try { await waitForFile(join(path, 'started')); }
      catch (error) { cancelled.abort(); await settled; throw error; }
      cancelled.abort();
      await settled;
      return pending;
    }, root);
    await assert.rejects(work, /cancelled/);
    assert.deepEqual(await readdir(root), []);
    assert.notEqual(directory, cancelledDirectory);
  } finally { controller.abort(); await rm(root, { recursive: true, force: true }); }
});

test('audio workspaces canonicalize aliased parents and clean files after success and failure', {skip:process.platform==='win32'}, async () => {
  const root=await mkdtemp(join(tmpdir(),'audio-alias-test-'));
  try {
    const actual=join(root,'actual'),alias=join(root,'alias');
    await mkdir(actual);await symlink(actual,alias,'dir');
    for(const fail of [false,true]){
      const operation=speechTesting.withAudioWorkspace(async directory=>{
        assert.equal(directory,await realpath(directory),'Sandbox paths must have no symlink aliases.');
        assert.equal(directory.startsWith(await realpath(actual)),true);
        await writeFile(join(directory,'synthetic-audio'),'fixture');
        if(fail)throw new Error('fixture failure');
      },alias);
      if(fail)await assert.rejects(operation,/fixture failure/);else await operation;
      assert.deepEqual(await readdir(actual),[]);
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

test('installed macOS sandbox transcribes synthetic silence while denying unrelated private files', {
  skip:process.platform!=='darwin'||process.env.INTERVIEW_NATIVE_SPEECH_INTEGRATION!=='1',timeout:120_000,
},async()=>{
  const status=await speechStatus({});assert.equal(status.ready,true,'Install local Whisper, ffmpeg and the model before opting into native speech verification.');
  const before=new Set(await readdir(tmpdir()));
  const app=Fastify();await registerSpeechRoutes(app,async()=>status);
  const samples=16000,silence=Buffer.alloc(44+samples*2);
  silence.write('RIFF',0);silence.writeUInt32LE(silence.length-8,4);silence.write('WAVEfmt ',8);
  silence.writeUInt32LE(16,16);silence.writeUInt16LE(1,20);silence.writeUInt16LE(1,22);
  silence.writeUInt32LE(16000,24);silence.writeUInt32LE(32000,28);silence.writeUInt16LE(2,32);silence.writeUInt16LE(16,34);
  silence.write('data',36);silence.writeUInt32LE(samples*2,40);
  const root=await mkdtemp(join(tmpdir(),'audio-private-test-'));
  try {
    const response=await app.inject({method:'POST',url:'/api/speech/transcribe',payload:{base64:silence.toString('base64')}});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(typeof response.json().text,'string','Silence output tests execution, not recognition accuracy.');
    const sentinel=join(await realpath(root),'private-fixture');await writeFile(sentinel,'PRIVATE-NATIVE-SENTINEL');
    await speechTesting.withAudioWorkspace(async directory=>{
      const denied=await speechTesting.runAudioProcess({...speechTesting.sandboxCommand(status.sandbox!,'/bin/cat',[sentinel],directory,status.model),env:speechTesting.parserEnvironment(directory),signal:new AbortController().signal,timeoutMs:5000});
      assert.notEqual(denied.code,0);assert.ok(!denied.stdout.includes('PRIVATE-NATIVE-SENTINEL'));
    });
    assert.deepEqual((await readdir(tmpdir())).filter(name=>name.startsWith('interview-audio-')&&!before.has(name)),[]);
  }finally{await app.close();await rm(root,{recursive:true,force:true});}
});

test('native Whisper no-audio markers cannot leak into a candidate answer', () => {
  const answer = 'I would test concurrent requests and a response lost after commit.';
  assert.equal(speechTesting.sanitizeTranscript(`${answer}\n[no audio] [no audio]\n[no audio]`), answer);
  assert.equal(speechTesting.sanitizeTranscript('[no audio]\n[BLANK_AUDIO] [no audio]'), '');
  const prose = 'The recorder reported [no audio] after I muted it.\n[no audio] is the marker I investigated.';
  assert.equal(speechTesting.sanitizeTranscript(prose), prose);
});

test('Whisper non-speech marker lines are omitted without changing candidate prose', () => {
  assert.equal(speechTesting.sanitizeTranscript('I cancelled the older request.\n[BLANK_AUDIO]\n[BLANK_AUDIO]'), 'I cancelled the older request.');
  assert.equal(speechTesting.sanitizeTranscript('[SILENCE]\r\nFirst decision.\r\n[NO_SPEECH]\r\nSecond decision.\r\n[BLANK_AUDIO]'), 'First decision.\nSecond decision.');
  assert.equal(speechTesting.sanitizeTranscript('  [BLANK_AUDIO] [SILENCE]\n\t[NO_SPEECH]  \n'), '');
  assert.equal(speechTesting.sanitizeTranscript(''), '');
  const genuine = 'Use [switchMap] for cancellation.\n[architecture decision]\nThe log contains [SILENCE] when paused.\n[BLANK_AUDIO] is a literal marker I handled.';
  assert.equal(speechTesting.sanitizeTranscript(genuine), genuine);
  assert.equal(speechTesting.sanitizeTranscript('[SILENCE detection]\n[NO_SPEECH_ERROR]\n[blank_audio]'), '[SILENCE detection]\n[NO_SPEECH_ERROR]\n[blank_audio]');
});


test('Piper defaults to en-US female speech and preserves an explicit model path', () => {
  assert.equal(speechTesting.piperModelPath({ INTERVIEW_DATA_DIR: '/fixture' }), '/fixture/models/en_US-lessac-medium.onnx');
  assert.equal(speechTesting.piperModelPath({ INTERVIEW_PIPER_MODEL: '/custom/en_US-joe-medium.onnx' }), '/custom/en_US-joe-medium.onnx');
});


test('guided speech rejects unknown IDs and unavailable selections without substitution', async () => {
  const app = Fastify();
  await registerSpeechRoutes(app, async () => ({ ready: false, engine: 'whisper.cpp', destination: 'companion', retention: 'temporary', message: 'Unavailable', model: '/fixture' }), { INTERVIEW_DATA_DIR: '/missing-voices' });
  try {
    for (const voiceId of ['../joe', '/tmp/model.onnx', 'robot']) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/speech/synthesize', payload: { text: 'Hello', voiceId } })).statusCode, 400);
    }
    for (const voiceId of ['lessac', 'joe']) {
      assert.equal((await app.inject({ method: 'POST', url: '/api/speech/synthesize', payload: { text: 'Hello', voiceId } })).statusCode, 503);
    }
    assert.deepEqual((await app.inject('/api/speech')).json().voices, []);
  } finally { await app.close(); }
});

test('curated model resolver preserves selected identity and rejects unverified overrides', async () => {
  assert.equal(speechTesting.defaultPiperVoiceId({ INTERVIEW_PIPER_MODEL: '/custom/en_US-joe-medium.onnx' }), 'joe');
  assert.equal(await speechTesting.piperVoice({ INTERVIEW_PIPER_MODEL: '/custom/robot.onnx' }, 'lessac'), undefined);
  assert.equal(await speechTesting.piperVoice({}, '../joe'), undefined);
  const root = await mkdtemp(join(tmpdir(), 'voice-integrity-'));
  try {
    await mkdir(join(root, 'models'));
    await writeFile(join(root, 'models/en_US-joe-medium.onnx'), 'unverified model');
    await writeFile(join(root, 'models/en_US-joe-medium.onnx.json'), '{}');
    assert.equal(await speechTesting.piperVoice({ INTERVIEW_DATA_DIR: root }, 'joe'), undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});
