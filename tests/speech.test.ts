import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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
    assert.deepEqual(response.json(), {
      ready: true, engine: 'whisper.cpp', destination: 'hosted', retention: 'temporary',
      message: 'Hosted speech is ready. Audio is sent to the authenticated companion and temporary files are removed after transcription.',
    });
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
