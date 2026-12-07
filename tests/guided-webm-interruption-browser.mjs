import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// One local codec/integration case. The input is an oscillator MediaStream, never
// a microphone. AudioContext, AudioWorklet, MediaRecorder/WebM/Opus and decoding
// are native; only ready/VAD results and the STT/provider replies are synthetic.
const port = Number(process.env.GUIDED_WEBM_PORT || 4465), base = `http://127.0.0.1:${port}`;
const output = process.env.GUIDED_WEBM_OUTPUT || 'output/qa/mc04-11/guided-browser/native-webm';
const buildIndex = await readFile('dist/web/browser/index.html', 'utf8');
const mainAsset = 'dist/web/browser/' + buildIndex.match(/src="(main-[^"]+\.js)"/)[1];
const sourcePaths = ['dist/web/browser/index.html', mainAsset, 'src/app/app.component.ts', 'src/app/app.component.html', 'src/app/local-spoken-interview.ts', 'src/app/candidate-activity.ts', 'public/live-voice-worklet.js', 'tests/browser-server.ts', 'tests/guided-webm-interruption-browser.mjs'];
const hashes = async () => Object.fromEntries(await Promise.all(sourcePaths.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])));
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, page, logs = '';
server.stdout.on('data', value => logs += value); server.stderr.on('data', value => logs += value);
const errors = [], external = [], transcriptions = [], submitted = [];
const answer = 'I isolated the cancellation boundary and verified that a stale response could not replace the latest result.';
const wait = async (check, label, timeout = 12000) => { const start = Date.now(); let last; while (Date.now() - start < timeout) { try { if (await check()) return; } catch (error) { last = error; } await new Promise(resolve => setTimeout(resolve, 50)); } throw last || new Error(label); };
const silenceWave = Buffer.alloc(44 + 24000 * 20 * 2);
silenceWave.write('RIFF'); silenceWave.writeUInt32LE(silenceWave.length - 8, 4); silenceWave.write('WAVEfmt ', 8); silenceWave.writeUInt32LE(16, 16); silenceWave.writeUInt16LE(1, 20); silenceWave.writeUInt16LE(1, 22); silenceWave.writeUInt32LE(24000, 24); silenceWave.writeUInt32LE(48000, 28); silenceWave.writeUInt16LE(2, 32); silenceWave.writeUInt16LE(16, 34); silenceWave.write('data', 36); silenceWave.writeUInt32LE(silenceWave.length - 44, 40);
await mkdir(output, { recursive: true });
const before = await hashes();
const startedAt = new Date().toISOString();
try {
  await wait(async () => (await fetch(base + '/api/health')).status === 200, 'Local fixture readiness');
  browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech') return route.fulfill({ json: speechReadiness() });
    if (url.pathname === '/api/speech/synthesize') return route.fulfill({ contentType: 'audio/wav', body: silenceWave });
    if (url.pathname === '/api/speech/transcribe') { transcriptions.push(Buffer.from(route.request().postDataJSON().base64, 'base64')); return route.fulfill({ json: { text: transcriptions.length === 3 || transcriptions.length === 4 ? '' : answer } }); }
    if (/^\/api\/interviews\/[^/]+\/turn$/.test(url.pathname) && route.request().method() === 'POST') submitted.push(route.request().postDataJSON());
    return route.continue();
  });
  await context.routeWebSocket('**/*', socket => { external.push('unexpected real WebSocket'); socket.close(); });
  await context.addInitScript(() => {
    const NativeContext = window.AudioContext, NativeAudio = window.Audio, NativeRecorder = window.MediaRecorder;
    const probe = window.webmProbe = { contexts: [], inputs: [], readbacks: [], recorders: [], chunks: [], decodes: [], sockets: [], micRequests: 0, interrupted: false, interruptNext: false, prefix: [], order: [], transportErrors: [] };
    window.AudioContext = class extends NativeContext {
      constructor(options) { super(options); probe.contexts.push(this); }
      async decodeAudioData(buffer) {
        const inputBytes = buffer.byteLength, bytes = new Uint8Array(buffer), signature = [...bytes.slice(0, 4)].map(value => value.toString(16).padStart(2, '0')).join('');
        const decoded = await super.decodeAudioData(buffer);
        let peak = 0; for (const sample of decoded.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
        probe.decodes.push({ signature, bytes: inputBytes, sampleRate: decoded.sampleRate, length: decoded.length, channels: decoded.numberOfChannels, peak });
        return decoded;
      }
    };
    window.Audio = function (...args) { const audio = new NativeAudio(...args); audio.muted = true; audio.addEventListener('pause', () => probe.order.push('readback-paused')); probe.readbacks.push(audio); return audio; };
    window.MediaRecorder = class extends NativeRecorder {
      constructor(...args) {
        super(...args); probe.recorders.push(this);
        this.addEventListener('start', () => probe.order.push('recording-started'));
        this.addEventListener('dataavailable', event => { if (event.data.size) probe.chunks.push(event.data); });
      }
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.video !== false || !constraints.audio) throw new Error('Only synthetic audio input is permitted');
      probe.micRequests++;
      const context = new NativeContext({ sampleRate: 24000 }), oscillator = context.createOscillator(), gain = context.createGain(), destination = context.createMediaStreamDestination();
      oscillator.frequency.value = 440; gain.gain.value = .12; oscillator.connect(gain); gain.connect(destination); oscillator.start(); await context.resume();
      probe.inputs.push({ context, oscillator, gain, stream: destination.stream }); return destination.stream;
    };
    window.WebSocket = class {
      static OPEN = 1; readyState = 1; bufferedAmount = 0;
      constructor(url, protocols) { this.url = String(url); this.protocols = protocols; this.sent = []; this.closeCount = 0; probe.sockets.push(this); }
      send(data) {
        if (!(data instanceof ArrayBuffer) || data.byteLength !== 3840) { probe.transportErrors.push('Wrong detector PCM frame'); throw new Error('Wrong detector PCM frame'); }
        this.sent.push(data.slice(0));
        if (probe.interruptNext && !probe.interrupted) { probe.interrupted = true; probe.prefix = this.sent.slice(-8).map(frame => [...new Uint8Array(frame)]); }
        queueMicrotask(() => this.event({ type: 'candidate-activity', speaking: probe.interrupted }));
      }
      event(event) { this.onmessage?.({ data: JSON.stringify(event) }); }
      close() { this.readyState = 3; this.closeCount++; }
    };
    window.webmCleanup = async () => {
      for (const input of probe.inputs) { try { input.oscillator.stop(); } catch {} input.stream.getTracks().forEach(track => track.stop()); if (input.context.state !== 'closed') await input.context.close(); }
      for (const context of probe.contexts) if (context.state !== 'closed') await context.close();
      for (const audio of probe.readbacks) { audio.pause(); audio.removeAttribute('src'); audio.load(); }
    };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { throw new Error('Browser recognition is forbidden'); } };
  });
  page = await context.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  const login = await (await page.request.post(base + '/api/auth/local')).json(), headers = { authorization: 'Bearer ' + login.accessToken };
  const profile = await (await page.request.get(base + '/api/profile', { headers })).json();
  assert.equal((await page.request.put(base + '/api/profile', { headers, data: { ...profile, name: 'Synthetic Codec QA', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true } })).status(), 200);
  await context.addInitScript(token => { sessionStorage.setItem('im-access-token', token); }, login.accessToken);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(base + '/#/today'); await button('Start an interview').click();
  const creation = page.waitForResponse(response => response.url() === base + '/api/interviews' && response.request().method() === 'POST');
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  if (await button('Use audio only').isVisible()) await button('Use audio only').click(); const guided = await (await creation).json(); assert.equal(Object.hasOwn(guided, 'liveVoice'), false);
  await page.locator('.voice-orb[data-state="speaking"]').waitFor();
  await wait(() => page.evaluate(() => webmProbe.sockets.length === 1), 'Production candidate-activity helper connected');
  const transport = await page.evaluate(() => ({ url: webmProbe.sockets[0].url, protocols: webmProbe.sockets[0].protocols }));
  assert.equal(transport.url, base.replace('http:', 'ws:') + `/api/interviews/${guided.id}/candidate-activity`); assert.deepEqual(transport.protocols, ['interview-voice', 'auth.' + login.accessToken]);
  await page.evaluate(() => webmProbe.sockets[0].event({ type: 'ready' })); await page.getByText('Speak to interrupt Maya.', { exact: true }).waitFor();
  await wait(() => page.evaluate(() => webmProbe.sockets[0].sent.length >= 12), 'Native AudioWorklet delivered at least twelve actual oscillator PCM frames');
  assert.equal(await page.evaluate(() => webmProbe.micRequests), 1); assert.equal(await page.evaluate(() => webmProbe.recorders.length), 0);
  await page.evaluate(() => { webmProbe.order = []; webmProbe.interruptNext = true; });
  await page.locator('.voice-orb[data-state="listening"]').waitFor();
  await wait(() => page.evaluate(() => webmProbe.recorders[0]?.state === 'recording'), 'Native MediaRecorder started');
  await wait(() => page.evaluate(() => webmProbe.chunks.length > 0), 'Native encoder produced its first real container chunk');
  const mime = await page.evaluate(() => webmProbe.chunks[0].type); assert.match(mime, /^audio\/webm;.*codecs=opus/i, 'Actual recorder must use WebM/Opus, not a fixture WAV');
  assert.equal(await page.evaluate(() => webmProbe.micRequests), 1, 'Detector/interruption shares the original oscillator stream');
  assert.equal(await page.evaluate(() => webmProbe.readbacks[0].paused), true);
  await button('Show interviewer').click();
  assert.equal(await page.locator('app-interviewer-visual .participant').getAttribute('data-mouth-level'), '0');
  await button('Use audio only').click();
  await page.waitForTimeout(650); // Real recorder/oscillator time, not a virtual clock.
  assert.equal(submitted.length, 0);
  await page.evaluate(() => webmProbe.inputs[0].gain.gain.setValueAtTime(0, webmProbe.inputs[0].context.currentTime));
  await wait(() => submitted.length === 1, 'Real WebM continuation merged and submitted after the production quiet pause');
  await page.locator('.current-question').filter({ hasText: /^What failure case would you test first\?$/ }).waitFor();
  assert.equal(transcriptions.length, 1); assert.equal(submitted[0].answer, answer); assert.equal(submitted[0].turnId, guided.turns[0].id);
  const joined = transcriptions[0], prefix = Buffer.concat((await page.evaluate(() => webmProbe.prefix)).map(bytes => Buffer.from(bytes)));
  assert.equal(prefix.length, 8 * 3840); assert.equal(joined.toString('ascii', 0, 4), 'RIFF'); assert.equal(joined.toString('ascii', 8, 12), 'WAVE'); assert.equal(joined.readUInt32LE(24), 24000); assert.equal(joined.readUInt16LE(22), 1); assert.equal(joined.readUInt16LE(34), 16); assert.equal(joined.readUInt32LE(40), joined.length - 44);
  assert.ok(joined.subarray(44, 44 + prefix.length).equals(prefix), 'The exact actual eight-frame oscillator prefix is retained before the decoded WebM continuation');
  assert.ok(joined.length > 44 + prefix.length + 24000, 'Decoded continuation includes actual recorded audio beyond the prefix');
  const decodes = await page.evaluate(() => webmProbe.decodes); assert.equal(decodes.length, 1); assert.equal(decodes[0].signature, '1a45dfa3', 'Decoded container has the real WebM EBML signature'); assert.equal(decodes[0].sampleRate, 24000); assert.ok(decodes[0].peak > .02); assert.ok(decodes[0].length / decodes[0].sampleRate <= 60);
  assert.equal(joined.length, 44 + prefix.length + decodes[0].length * 2);
  // Actual Angular buttons + production controller: one recognized draft, then a
  // later real WebM clip with empty synthetic STT must remain held until resolved.
  await button('Interrupt interviewer').click();
  await button('Turn microphone off').waitFor();
  await page.waitForTimeout(700);
  await button('Turn microphone off').click();
  await button('Send spoken answer').waitFor();
  assert.equal(transcriptions.length, 2);
  assert.equal(submitted.length, 1, 'Pausing the recognized continuation keeps it as a draft');
  await page.getByText('Your spoken draft is kept. Keep speaking to add more, or send it now.', { exact: true }).waitFor();
  await button('Turn microphone on').click();
  await button('Turn microphone off').waitFor();
  await page.waitForTimeout(700);
  await button('Turn microphone off').click();
  await page.getByText('No clear speech was recognized. Your draft is kept and the remaining clips are held in this tab for retry.', { exact: true }).waitFor();
  assert.equal(transcriptions.length, 3);
  const heldWebm = transcriptions[2];
  assert.equal(heldWebm.subarray(0, 4).toString('hex'), '1a45dfa3', 'The held clip is an actual native WebM container');
  const heldState = { recognizedDraft: answer, transcriptionRequests: transcriptions.length, submittedAnswers: submitted.length, heldWebmBytes: heldWebm.length, heldWebmSha256: createHash('sha256').update(heldWebm).digest('hex') };
  await button('Send spoken answer').click();
  await button('Discard recording and type').waitFor();
  assert.equal(submitted.length, 1, 'Manual Send must not drop held audio or submit the earlier draft');
  assert.equal(transcriptions.length, 3, 'Blocked Send does not silently transcribe or discard the clip');
  await page.getByText('Audio is still awaiting acknowledgement or transcription. Retry voice, or explicitly discard this audio to type. Your transcribed draft is kept.', { exact: true }).waitFor();
  // Resume retries the exact held bytes. Another empty result must still block Send.
  await button('Turn microphone on').click();
  await wait(() => transcriptions.length === 4, 'Held clip was retried');
  await button('Send spoken answer').waitFor();
  assert.ok(transcriptions[3].equals(heldWebm), 'Retry sends the same retained native WebM bytes');
  assert.equal(submitted.length, 1);
  await button('Send spoken answer').click();
  await button('Discard recording and type').click();
  await page.locator('#answer').waitFor();
  assert.equal(await page.locator('#answer').inputValue(), answer, 'Explicit discard clears the failed clip but preserves the recognized draft');
  await button('Send typed answer').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(submitted.length, 2, 'Only explicit resolution permits exactly one further answer');
  assert.equal(submitted[1].answer, answer);
  assert.notEqual(submitted[1].turnId, guided.turns[0].id, 'The resolved draft belongs to the next question');
  const heldAudioRegression = { passed: true, ...heldState, retryMatchedHeldBytes: true, blockedManualSendCount: 2, resolvedBy: 'explicit Discard recording and type', finalTranscriptionRequests: transcriptions.length, finalSubmittedAnswers: submitted.length };
   await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  await page.evaluate(() => window.webmCleanup());
  const cleanup = await page.evaluate(() => ({ inputs: webmProbe.inputs.map(input => ({ context: input.context.state, tracks: input.stream.getTracks().map(track => track.readyState) })), controllerContexts: webmProbe.contexts.map(context => context.state), socketsClosed: webmProbe.sockets.every(socket => socket.readyState === 3), recordersInactive: webmProbe.recorders.every(recorder => recorder.state === 'inactive'), chunkSizes: webmProbe.chunks.map(chunk => chunk.size), order: webmProbe.order, transportErrors: webmProbe.transportErrors }));
  assert.ok(cleanup.inputs.length && cleanup.inputs.every(input => input.context === 'closed' && input.tracks.every(state => state === 'ended'))); assert.ok(cleanup.controllerContexts.every(state => state === 'closed')); assert.ok(cleanup.socketsClosed); assert.ok(cleanup.recordersInactive); assert.ok(cleanup.chunkSizes.length > 0); assert.deepEqual(cleanup.transportErrors, []); assert.deepEqual(errors, []); assert.deepEqual(external, []);
  assert.deepEqual(await hashes(), before, 'Tested source remained stable');
  await writeFile(`${output}/evidence.json`, JSON.stringify({ passed: true, startedAt, endedAt: new Date().toISOString(), sourceSha256: before, mainAsset, heldAudioRegression, recorderMimeType: mime, nativeDecode: decodes[0], prefixBytes: prefix.length, prefixMilliseconds: 640, mergedWavBytes: joined.length, transcriptionRequests: transcriptions.length, submittedAnswers: submitted.length, cleanup, real: ['Angular/controller/candidate-activity helper', 'local oscillator MediaStream', 'AudioWorklet PCM frames', 'MediaRecorder WebM/Opus encoding', 'AudioContext WebM decoding', 'production prefix merge'], synthetic: ['oscillator input replaces getUserMedia microphone', 'neural activity results', 'silent muted readback WAV', 'STT and provider replies'], limitations: ['No microphone or speaker hardware', 'No neural or transcription accuracy proof', 'Chromium desktop codec only'] }, null, 2));
  console.log(`Native WebM/Opus guided interruption passed: ${prefix.length}-byte prefix + ${decodes[0].length} decoded samples -> ${joined.length}-byte WAV; initial codec case plus held-audio manual-Send protection, byte-identical retry and explicit discard; generated audio resources closed.`);
} catch (error) {
  console.error(error); console.error('Runtime errors:', errors); console.error('Page:', (await page?.locator('body').innerText().catch(() => '') || '').slice(-2500)); console.error('Fixture:', logs.slice(-1500)); process.exitCode = 1;
} finally {
  await page?.evaluate(() => window.webmCleanup?.()).catch(() => {}); await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
