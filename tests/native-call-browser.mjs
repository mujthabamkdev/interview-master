// Opt-in: real Angular + AudioWorklet + authenticated WS + installed offline model.
// npm run build && node tests/native-call-browser.mjs --output /private/tmp/native-call-browser.json
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { cpus, totalmem, release, tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';

const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 2 && args[0] === '--output'), 'Usage: --output /private/tmp/report.json');
const destination = resolve(args[1] || '/private/tmp/native-call-browser.json');
assert.ok(destination.startsWith('/private/tmp/') || destination.startsWith('/tmp/'), 'Evidence must stay in the temporary directory.');
assert.equal(process.platform, 'darwin'); assert.equal(process.arch, 'arm64');
const run = promisify(execFile);
const port = Number(process.env.NATIVE_CALL_BROWSER_PORT || 4378), base = `http://127.0.0.1:${port}`;
const directory = await mkdtemp(join(tmpdir(), 'native-call-browser-'));
const answers = [
  'I owned the retry design for a notification service. I stored an idempotency key and the result in one transaction. Retries returned the original result. We tested concurrent requests and a response lost after commit.',
  'Let me clarify my decision. We compared a unique database constraint with a distributed lock. I chose the constraint because it kept correctness inside the transaction. The tradeoff was extra storage, and we measured duplicate deliveries.',
];
const report = { createdAt: new Date().toISOString(), passed: false,
  hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem(), arch: process.arch },
  runtime: { os: process.platform, kernel: release(), node: process.version }, syntheticAnswers: answers,
  method: { input: 'macOS say WAV -> real browser AudioBufferSourceNode -> MediaStreamDestination -> production capture worklet; Chrome fake-device microphone permission path',
    output: 'passive analyser of real production worklet output; no physical microphone/speaker measurement', network: 'loopback only; inference and say sandbox deny network',
    relevance: 'keyword check against generated candidate answer; human interview quality and semantic timing remain unvalidated', rmsThreshold: 0.009 },
};
let server, browser, page, logs = '', expired = false;
let headers, sessionId;
const external = [], pageErrors = [], socketEvents = [], sentSequences = [], connectionIds = [];
const deadline = setTimeout(() => { expired = true; void browser?.close(); server?.kill('SIGTERM'); }, 410_000);
const wait = async (check, timeout = 25_000, message = 'Condition not met') => {
  const start = Date.now();
  while (Date.now() - start < timeout && !expired) {
    const result = await check(); if (result) return result;
    await new Promise(resolveWait => setTimeout(resolveWait, 50));
  }
  throw new Error(message);
};
const api = async (path, method = 'GET', data) => {
  const response = await page.request.fetch(base + path, { method, data, headers, timeout: 125_000 });
  assert.equal(response.status(), 200, await response.text()); return response.json();
};
const button = name => page.getByRole('button', { name, exact: true });
const option = async name => {
  await page.getByLabel('More call controls', { exact: true }).click();
  await page.getByRole('button', { name, exact: false }).click();
};
const events = type => socketEvents.filter(event => event.type === type);
const finals = () => [...new Map(events('candidate-caption').filter(event => event.final).map(event => [`${event.turnId}:${event.startMs}`, event])).values()];
const observation = () => page.evaluate(() => window.nativeCallProbe.snapshot());
try {
  const model = await stat(resolve('.data/live-voice/model.q4.safetensors'));
  report.model = { name: 'PersonaPlex 7B q4', bytes: model.size, modifiedAt: model.mtime.toISOString(), voice: 'NATF1' };
  await stat(resolve('dist/web/browser/index.html'));
  const ffmpeg = (await run('/usr/bin/which', ['ffmpeg'], { timeout: 5000 })).stdout.trim();
  report.ffmpeg = (await run(ffmpeg, ['-version'], { timeout: 5000 })).stdout.split('\n')[0];
  await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', '1', '-c:a', 'pcm_s16le', join(directory, 'silence.wav')], { timeout: 10_000 });
  for (const [index, answer] of answers.entries()) {
    const aiff = join(directory, `answer-${index}.aiff`), wav = join(directory, `answer-${index}.wav`);
    await run('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '/usr/bin/say', '-r', '185', '-o', aiff, answer], { timeout: 20_000 });
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', aiff, '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: 10_000 });
  }
  report.workerSourceSha256 = createHash('sha256').update(await readFile(resolve('server/live-voice-worker.py'))).digest('hex');
  server = spawn(process.execPath, ['--import', 'tsx', 'tests/native-call-browser-server.ts'], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NATIVE_CALL_BROWSER_PORT: String(port), NATIVE_CALL_MEDIA_DIR: directory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', chunk => { logs = (logs + chunk).slice(-16000); });
  server.stderr.on('data', chunk => { logs = (logs + chunk).slice(-16000); });
  await wait(() => { if (server.exitCode !== null) throw new Error('Fixture server exited before readiness'); return logs.includes('NATIVE_CALL_BROWSER_READY'); }, 20_000, 'Fixture server did not start');
  browser = await chromium.launch({ headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${join(directory, 'silence.wav')}`, '--autoplay-policy=no-user-gesture-required', '--disable-background-networking'] });
  report.browser = browser.version();
  const context = await browser.newContext({ permissions: ['microphone'], viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page = await context.newPage(); page.setDefaultTimeout(20_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== base) { external.push(route.request().url()); await route.abort(); }
    else await route.continue();
  });
  // Route WebSockets too: HTTP request routing alone does not govern them.
  await context.routeWebSocket('**/*', socket => {
    if (new URL(socket.url()).origin !== base.replace('http:', 'ws:')) { external.push(socket.url()); socket.close(); }
    else socket.connectToServer();
  });
  page.on('websocket', socket => {
    const address = new URL(socket.url()); connectionIds.push(address.searchParams.get('callId'));
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      try { socketEvents.push({ ...JSON.parse(payload), browserAt: Date.now() }); } catch { pageErrors.push('Invalid socket JSON'); }
    });
    socket.on('framesent', ({ payload }) => { if (Buffer.isBuffer(payload)) sentSequences.push(payload.readUInt32LE(0)); });
  });
  await page.addInitScript(() => {
    const probe = window.nativeCallProbe = { inputAt: [], worklets: 0, captureFrames: 0, tracks: [], sourceContexts: [], contexts: [], energy: [], activity: [],
      currentSource: null, buffers: [], outputContext: null,
      snapshot() { return { inputAt: this.inputAt, worklets: this.worklets, captureFrames: this.captureFrames, energy: this.energy,
        activity: this.activity, tracks: this.tracks.map(track => ({ enabled: track.enabled, state: track.readyState })),
        contexts: [...this.contexts, ...this.sourceContexts].map(context => context.state) }; },
      async speak(index) {
        if (this.currentSource) throw new Error('Generated answer is already playing');
        const context = this.sourceContexts.at(-1); await context.resume();
        const source = context.createBufferSource(); source.buffer = this.buffers[index]; source.connect(this.microphoneDestination);
        this.currentSource = source; this.inputAt.push({ index, at: Date.now(), durationMs: source.buffer.duration * 1000 });
        return new Promise(resolveSpoken => { source.onended = () => { this.currentSource = null; source.disconnect(); resolveSpoken(); }; source.start(); });
      },
    };
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext { constructor(options) { super(options); probe.contexts.push(this); } };
    const nativeGet = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const permitted = await nativeGet(constraints);
      if (constraints.video) return permitted;
      // A real generated MediaStream, not a fake AudioContext/worklet/socket implementation.
      permitted.getTracks().forEach(track => track.stop());
      const context = new NativeContext({ sampleRate: 24000 }); probe.sourceContexts.push(context); await context.resume();
      const destination = context.createMediaStreamDestination(); probe.microphoneDestination = destination;
      const token = sessionStorage.getItem('im-access-token');
      probe.buffers = await Promise.all([1, 2].map(async index => context.decodeAudioData(await (await fetch(`/api/native-fixture/media/${index}`, { headers: { authorization: `Bearer ${token}` } })).arrayBuffer())));
      const track = destination.stream.getAudioTracks()[0]; probe.tracks.push(track);
      const stop = track.stop.bind(track); track.stop = () => { probe.currentSource?.stop(); stop(); void context.close(); };
      return destination.stream;
    };
    const NativeWorklet = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends NativeWorklet {
      constructor(context, name, options) {
        super(context, name, options); if (name !== 'interview-audio') return;
        probe.worklets++; probe.outputContext = context;
        this.port.addEventListener('message', ({ data }) => {
          if (data instanceof ArrayBuffer) probe.captureFrames++;
          else probe.activity.push({ ...data, at: Date.now() });
        });
        this.port.start();
        const analyser = context.createAnalyser(); analyser.fftSize = 512;
        const silent = context.createGain(); silent.gain.value = 0;
        this.connect(analyser).connect(silent).connect(context.destination);
        const samples = new Float32Array(analyser.fftSize);
        const timer = setInterval(() => {
          if (context.state === 'closed') { clearInterval(timer); return; }
          analyser.getFloatTimeDomainData(samples);
          let energy = 0; for (const sample of samples) energy += sample * sample;
          probe.energy.push({ at: Date.now(), rms: Math.sqrt(energy / samples.length) });
          if (probe.energy.length > 15000) probe.energy.shift();
        }, 20);
      }
    };
  });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await wait(() => page.evaluate(() => sessionStorage.getItem('im-access-token')));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Synthetic Native Candidate', role: 'Backend Engineer', experience: 'Four years',
    confirmed: true, targetDate: '2027-06-01', weeklyHours: 5, stack: ['TypeScript'], goal: 'Explain reliable backend decisions',
    projects: [], gaps: [], resumeText: '', jobDescription: '' });
  const interview = await api('/api/interviews', 'POST', { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 5, liveVoice: true });
  sessionId = interview.id;
  await page.goto(`${base}/#/interview/${encodeURIComponent(sessionId)}`);
  await page.getByRole('region', { name: 'Voice interview', exact: true }).waitFor();
  // Restoring the route can auto-start after the prior unlock gesture.
  if (await button('Join call').isVisible()) await button('Join call').click();
  await wait(() => events('ready').length, 125_000, 'Native model did not finish prefill');
  await button('Mute microphone').waitFor();
  await wait(async () => (await observation()).energy.some(sample => sample.rms > 0.009), 30_000, 'No actual worklet playback energy');
  await wait(() => events('state').some(event => event.phase === 'listening' && event.sequence > events('state').find(event => event.phase === 'speaking')?.sequence), 25_000, 'Opening did not yield to listening');
  const firstReadyAt = events('ready')[0].browserAt;
  const firstOutput = (await observation()).energy.find(sample => sample.rms > 0.009);
  report.firstRenderedNonquietFromReadyMs = firstOutput.at - firstReadyAt;
  await option('Thinking time');
  await wait(() => events('state').at(-1)?.phase === 'holding', 5000, 'Thinking-time control was not acknowledged');
  const holdAt = Date.now();
  await new Promise(resolveHold => setTimeout(resolveHold, 1200));
  const heldEnergy = (await observation()).energy.filter(sample => sample.at >= holdAt + 300);
  assert.ok(heldEnergy.length > 10, 'Hold has actual analysed playback samples');
  assert.ok(heldEnergy.every(sample => sample.rms <= 0.009), 'Acknowledged thinking time must suppress playback');
  report.holdSilent = true;
  await option('Keep going');
  await wait(() => events('state').at(-1)?.phase === 'listening', 5000, 'Resume control was not acknowledged');
  // Generated speech contains natural punctuation pauses; no Stop/Send answer button.
  await page.evaluate(() => window.nativeCallProbe.speak(0));
  await wait(() => finals().length >= 1, 20_000, 'First spoken answer did not finalize');
  const firstFinal = finals()[0];
  assert.match(finals().map(event => event.text).join(' '), /notification|idempot|retry|retries|transact|concurrent/i,
    'First candidate transcript must reflect the generated backend answer');
  await wait(() => events('caption').filter(event => event.sequence > firstFinal.sequence).map(event => event.text).join('').match(/idempot|retry|retries|notification|transaction|duplicate|constraint/i), 25_000, 'Model follow-up did not reference the actual backend answer');
  report.answerRelatedFollowup = events('caption').filter(event => event.sequence > firstFinal.sequence).map(event => event.text).join('');
  await wait(async () => (await observation()).energy.some(sample => sample.at > Date.now() - 150 && sample.rms > 0.009), 10_000, 'Follow-up must be rendering when barge-in begins');
  const beforeInterruption = socketEvents.length;
  await page.evaluate(() => window.nativeCallProbe.speak(1));
  const inputAt = (await observation()).inputAt.at(-1).at;
  const interrupted = socketEvents.slice(beforeInterruption).find(event => event.type === 'candidate-activity' && event.speaking);
  assert.ok(interrupted, 'Real generated candidate speech must trigger native VAD barge-in');
  const afterVad = (await observation()).energy.filter(sample => sample.at >= interrupted.browserAt);
  const quiet = afterVad.find((sample, index) => sample.rms <= 0.009 &&
    afterVad.slice(index, index + 6).length === 6 && afterVad.slice(index, index + 6).every(item => item.rms <= 0.009));
  assert.ok(quiet, 'Actual worklet output becomes quiet after barge-in');
  report.bargeInDetectionFromInputMs = interrupted.browserAt - inputAt;
  report.renderedQuietFromVadMs = quiet.at - interrupted.browserAt;
  await wait(() => finals().length >= 2, 20_000, 'Second spoken answer did not finalize');
  assert.match(finals().filter(event => event.sequence > firstFinal.sequence).map(event => event.text).join(' '), /constraint|transaction|distribut|lock|lorck|storage/i,
    'Later candidate transcript must contain the second generated answer');
  await button('Mute microphone').click();
  assert.equal((await observation()).tracks.at(-1).enabled, false, 'Mute disables the actual generated microphone track');
  await button('Unmute microphone').click();
  assert.equal((await observation()).tracks.at(-1).enabled, true);
  const interruptedBeforeControl = events('interrupted').length;
  await option('Interrupt interviewer');
  await wait(() => events('interrupted').length > interruptedBeforeControl, 5000, 'Explicit interrupt was not returned');
  const before = await api(`/api/interviews/${sessionId}`);
  const stableTurns = before.turns.filter(turn => turn.answer).map(turn => ({ id: turn.id, answer: turn.answer }));
  assert.ok(stableTurns.length >= 2, 'Both spoken answers checkpoint into saved turns');
  const connectionsBefore = connectionIds.length;
  await api('/api/native-fixture/disconnect', 'POST', {});
  await wait(() => connectionIds.length > connectionsBefore && events('ready').at(-1)?.resumed, 5000, 'Transient socket disconnect did not resume');
  assert.equal(new Set(connectionIds).size, 1, 'Reconnect keeps the same call identity');
  assert.equal((await observation()).worklets, 1, 'Reconnect reuses the actual capture/playback worklet');
  const restored = await api(`/api/interviews/${sessionId}`);
  for (const turn of stableTurns) assert.equal(restored.turns.find(item => item.id === turn.id)?.answer, turn.answer, 'Reconnect preserves saved answer identity/text');
  await page.screenshot({ path: join(dirname(destination), 'native-call-browser-active.png'), fullPage: true });
  await button('End call').click();
  await wait(async () => (await api(`/api/interviews/${sessionId}`)).status === 'completed', 15_000, 'End call did not save the native transcript');
  const saved = await api(`/api/interviews/${sessionId}`);
  assert.ok(saved.turns.filter(turn => turn.answer).length >= 2);
  assert.equal(new Set(saved.turns.map(turn => turn.id)).size, saved.turns.length, 'No duplicated persisted turn IDs');
  assert.ok(!saved.liveTranscriptMissing, 'No accepted audio loss was reported');
  const metrics = await api('/api/native-fixture/metrics');
  assert.equal(metrics.opens, 1); assert.equal(metrics.releases, 1); assert.equal(metrics.disconnects, 1);
  await wait(async () => (await observation()).contexts.every(state => state === 'closed') && (await observation()).tracks.every(track => track.state === 'ended'), 5000, 'End call did not close capture resources');
  assert.deepEqual(pageErrors, []); assert.deepEqual(external, []);
  Object.assign(report, { passed: true, metrics, savedTranscript: saved.turns, connectionIds, sentSequences, events: socketEvents,
    browserAudio: await observation(), pageErrors, externalRequests: external,
    screenshot: join(dirname(destination), 'native-call-browser-active.png') });
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  report.expired = expired; process.exitCode = 1;
  if (page && !page.isClosed()) {
    try { report.browserAudio = await observation(); report.visibleText = (await page.locator('body').innerText()).slice(-6000); } catch {}
  }
  Object.assign(report, { events: socketEvents, connectionIds, sentSequences, pageErrors, externalRequests: external });
} finally {
  clearTimeout(deadline);
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit'); server.kill('SIGTERM');
    const forced = setTimeout(() => server.kill('SIGKILL'), 8000);
    await exited; clearTimeout(forced);
  }
  await rm(directory, { recursive: true, force: true });
  // Do not export request logs: WebSocket auth uses a token in its subprotocol.
  await writeFile(destination, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ passed: report.passed, output: destination, error: report.error }) + '\n');
}
