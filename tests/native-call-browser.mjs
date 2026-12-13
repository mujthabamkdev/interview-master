// Opt-in: real Angular + AudioWorklet + authenticated WS + installed offline model.
// npm run build && node tests/native-call-browser.mjs --output /private/tmp/native-call-browser.json
// Sustained: node tests/native-call-browser.mjs --soak-seconds 150 --output /private/tmp/native-call-soak.json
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
const usage = 'Usage: [--output /private/tmp/report.json] [--soak-seconds 150]';
let outputPath = '/private/tmp/native-call-browser.json', soakSeconds = 0;
const seenFlags = new Set();
for (let index = 0; index < args.length; index += 2) {
  const flag = args[index], value = args[index + 1];
  assert.ok(['--output', '--soak-seconds'].includes(flag) && value && !seenFlags.has(flag), usage);
  seenFlags.add(flag);
  if (flag === '--output') outputPath = value;
  else {
    soakSeconds = Number(value);
    assert.ok(Number.isInteger(soakSeconds) && soakSeconds >= 130 && soakSeconds <= 270, 'Soak must be 130–270 seconds after native readiness.');
  }
}
const destination = resolve(outputPath);
assert.ok(destination.startsWith('/private/tmp/') || destination.startsWith('/tmp/'), 'Evidence must stay in the temporary directory.');
assert.equal(process.platform, 'darwin'); assert.equal(process.arch, 'arm64');
const run = promisify(execFile);
const port = Number(process.env.NATIVE_CALL_BROWSER_PORT || 4378), base = `http://127.0.0.1:${port}`;
const directory = await mkdtemp(join(tmpdir(), 'native-call-browser-'));
const answers = [
  'I owned the retry design for a notification service. I stored an idempotency key and the result in one transaction. Retries returned the original result. We tested concurrent requests and a response lost after commit.',
  'Let me clarify my decision. We compared a unique database constraint with a distributed lock. I chose the constraint because it kept correctness inside the transaction. The tradeoff was extra storage, and we measured duplicate deliveries.',
];
const failures = [], qualityFailures = [], soakTurns = [], socketDiagnostics = [];
const report = { mode: soakSeconds ? 'sustained' : 'quick', requestedSoakSeconds: soakSeconds, failures, qualityFailures, soakTurns, socketDiagnostics, createdAt: new Date().toISOString(), passed: false,
  hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem(), arch: process.arch },
  runtime: { os: process.platform, kernel: release(), node: process.version }, syntheticAnswers: answers,
  method: { input: 'macOS say WAV -> real browser AudioBufferSourceNode -> MediaStreamDestination -> production capture worklet; Chrome fake-device microphone permission path',
    output: 'passive analyser of real production worklet output; no physical microphone/speaker measurement', network: 'loopback only; inference and say sandbox deny network',
    relevance: soakSeconds ? 'Media-overlapping ASR endpoint finals compared with exact synthetic input using normalized word edit distance; rendered energy and a quiet tail do not prove audible or semantic completeness' : 'keyword check against generated candidate answer; human interview quality and semantic timing remain unvalidated',
    rmsThreshold: 0.009, ...(soakSeconds ? { maximumWordErrorRate: 0.35, normalization: 'NFKC, lowercase, remove apostrophes, replace other punctuation with spaces, split whitespace' } : {}) },
};
let server, browser, page, logs = '', expired = false;
let headers, sessionId;
const external = [], pageErrors = [], socketEvents = [], sentSequences = [], connectionIds = [];
let fatalError, rejectFatal, progressTimer, progressInFlight, shuttingDown = false;
const fatalSignal = new Promise((_, reject) => { rejectFatal = reject; });
// A fatal event may arrive before the first guarded browser operation.
void fatalSignal.catch(() => {});
const bounded = async (operation, timeoutMs, message) => {
  let timer;
  try {
    return await Promise.race([Promise.resolve().then(operation), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
};
const guarded = operation => {
  if (fatalError) return Promise.reject(fatalError);
  return Promise.race([Promise.resolve().then(operation), fatalSignal]);
};
const signalFatal = (stage, message, event) => {
  if (fatalError || shuttingDown) return;
  fatalError = new Error(message);
  report.fatal = { at: Date.now(), stage, message, turnIndex: soakTurns.at(-1)?.index ?? null, ...(event ? { event } : {}) };
  report.error = message; report.passed = false;
  failures.push(report.fatal);
  rejectFatal(fatalError);
};
const deadline = setTimeout(() => {
  expired = true;
  signalFatal('watchdog', 'Native browser harness exceeded its 410 second deadline');
}, 410_000);
const wait = async (check, timeout = 25_000, message = 'Condition not met') => {
  const start = Date.now();
  while (Date.now() - start < timeout && !expired) {
    const result = await guarded(check); if (result) return result;
    await guarded(() => new Promise(resolveWait => setTimeout(resolveWait, 50)));
  }
  failures.push({ at: Date.now(), stage: 'wait', message, timeoutMs: timeout });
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
const latestIdentifiedSequence = () => socketEvents.reduce((latest, event) =>
  Number.isSafeInteger(event.sequence) ? Math.max(latest, event.sequence) : latest, 0);
const afterTurnStart = (event, turn) => Number.isSafeInteger(event.sequence) &&
  event.sequence > turn.priorSequence && event.browserAt >= turn.startedAt;
// An endpoint can be reassigned to a persisted turn; its media start remains its identity.
const finals = () => [...new Map(events('candidate-caption').filter(event => event.final).map(event => [event.startMs, event])).values()]
  .sort((left, right) => left.startMs - right.startMs);
const overlapsInput = (event, input) => Number.isFinite(event.startMs) && Number.isFinite(event.endMs) &&
  event.startMs < input.mediaEndMs && event.endMs > input.mediaStartMs;
const normalizeWords = text => text.normalize('NFKC').toLowerCase().replace(/['’]/gu, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/u).filter(Boolean);
const wordErrors = (expectedText, actualText) => {
  const expected = normalizeWords(expectedText), actual = normalizeWords(actualText);
  let previous = Array.from({ length: actual.length + 1 }, (_, insertions) => ({ substitutions: 0, deletions: 0, insertions, distance: insertions }));
  for (let row = 1; row <= expected.length; row++) {
    const current = [{ substitutions: 0, deletions: row, insertions: 0, distance: row }];
    for (let column = 1; column <= actual.length; column++) {
      const different = Number(expected[row - 1] !== actual[column - 1]);
      const choices = [
        { ...previous[column - 1], substitutions: previous[column - 1].substitutions + different, distance: previous[column - 1].distance + different },
        { ...previous[column], deletions: previous[column].deletions + 1, distance: previous[column].distance + 1 },
        { ...current[column - 1], insertions: current[column - 1].insertions + 1, distance: current[column - 1].distance + 1 },
      ];
      current.push(choices.reduce((best, choice) => choice.distance < best.distance ? choice : best));
    }
    previous = current;
  }
  const counts = previous[actual.length];
  return { ...counts, expectedWords: expected.length, actualWords: actual.length,
    wordErrorRate: counts.distance / Math.max(1, expected.length), deletionRate: counts.deletions / Math.max(1, expected.length),
    normalizedExpected: expected.join(' '), normalizedActual: actual.join(' ') };
};
const refreshTranscripts = () => {
  for (const turn of soakTurns) {
    if (!turn.input) continue;
    turn.finalCaptions = finals().filter(event => overlapsInput(event, turn.input));
    turn.candidateCaptions = events('candidate-caption').filter(event => overlapsInput(event, turn.input));
    turn.transcriptText = turn.finalCaptions.map(event => event.text.trim()).join(' ');
    turn.transcriptAccuracy = wordErrors(turn.expectedText, turn.transcriptText);
    turn.lastFinalAt = Math.max(0, ...turn.finalCaptions.map(event => event.browserAt)) || null;
    turn.finalFromInputEndMs = turn.lastFinalAt === null ? null : turn.lastFinalAt - turn.input.endedAt;
  }
  const summarize = turns => {
    const counts = turns.reduce((sum, turn) => {
      for (const key of ['substitutions', 'deletions', 'insertions', 'expectedWords', 'actualWords']) sum[key] += turn.transcriptAccuracy[key];
      return sum;
    }, { substitutions: 0, deletions: 0, insertions: 0, expectedWords: 0, actualWords: 0 });
    return { inputs: turns.length, ...counts, wordErrorRate: counts.expectedWords ? (counts.substitutions + counts.deletions + counts.insertions) / counts.expectedWords : null };
  };
  report.transcriptComparison = answers.map((_, sourceIndex) => {
    const turns = soakTurns.filter(turn => turn.sourceIndex === sourceIndex && turn.transcriptAccuracy);
    const early = summarize(turns.filter(turn => turn.input.mediaStartMs < 60_000));
    const late = summarize(turns.filter(turn => turn.input.mediaStartMs >= 120_000));
    return { sourceIndex, early, late, wordErrorRateDelta: early.wordErrorRate !== null && late.wordErrorRate !== null ? late.wordErrorRate - early.wordErrorRate : null };
  });
};
const recordTurnQuality = (turn, checkpoint) => {
  const record = (criterion, expected, actual) => {
    if (qualityFailures.some(issue => issue.turnIndex === turn.index && issue.criterion === criterion && JSON.stringify(issue.actual) === JSON.stringify(actual))) return;
    const at = Date.now();
    const issue = { stage: 'quality', checkpoint, criterion, turnIndex: turn.index, sourceIndex: turn.sourceIndex,
      at, elapsedFromReadyMs: at - report.readyAt, inputMediaStartMs: turn.input.mediaStartMs, expected, actual };
    qualityFailures.push(issue); failures.push(issue);
    (turn.qualityFailures ??= []).push(issue);
  };
  if (!turn.followupEndsWithQuestion) record('question-ending', 'Interviewer follow-up ends with ?', turn.followupText);
  if (!(turn.transcriptAccuracy.wordErrorRate <= 0.35)) record('word-error-rate',
    { maximumWordErrorRate: 0.35, text: turn.expectedText },
    { ...turn.transcriptAccuracy, text: turn.transcriptText });
  turn.normalizedFollowup = normalizeWords(turn.followupText).join(' ');
  const previous = soakTurns.find(candidate => candidate.index === turn.index - 1 && candidate.completed);
  if (previous && turn.normalizedFollowup && turn.normalizedFollowup === normalizeWords(previous.followupText).join(' ')) {
    record('consecutive-repeated-followup', 'Consecutive interviewer follow-ups differ after word normalization',
      { previousTurnIndex: previous.index, previousText: previous.followupText,
        text: turn.followupText, normalizedText: turn.normalizedFollowup });
  }
  turn.qualityPassed = !turn.qualityFailures?.length;
  report.qualityPassed = qualityFailures.length === 0;
};
const assertSoakQuality = () => assert.equal(qualityFailures.length, 0,
  `Sustained quality criteria failed after completing the soak: ${qualityFailures.map(issue => `turn ${issue.turnIndex} ${issue.criterion}`).join(', ')}`);
const observation = () => page.evaluate(() => window.nativeCallProbe.snapshot());
const joinControlSnapshot = () => page.evaluate(() => {
  // Read the actual call control's label, visibility and enabled state in one
  // browser task: route auto-join can replace Join call while locators await.
  const control = document.querySelector('button.call-mic');
  const visible = !!control?.getClientRects().length;
  const label = visible ? control.getAttribute('aria-label') : null;
  return { connecting: label === 'Cancel connection',
    connected: label === 'Mute microphone' || label === 'Unmute microphone',
    joinEnabled: label === 'Join call' && !control.disabled };
});
const ensureCallJoined = async () => {
  let joinAttempted = false, previousState;
  report.joinLifecycle = [];
  await wait(async () => {
    const controls = await joinControlSnapshot();
    const ready = events('ready').length > 0;
    const state = ready ? 'ready' : controls.connecting ? 'connecting' : controls.connected ? 'connected-awaiting-ready'
      : controls.joinEnabled ? 'join-enabled' : 'loading';
    if (state !== previousState) {
      report.joinLifecycle.push({ at: Date.now(), state }); previousState = state;
    }
    if (ready) return true;
    if (controls.joinEnabled && !joinAttempted) {
      // The exact accessible name changes to Cancel connection while connecting;
      // never click that control or dispatch a second join during prefill.
      joinAttempted = true;
      report.joinClickAttemptedAt = Date.now();
      try {
        await button('Join call').click({ timeout: 2000 });
        report.joinClickedAt = Date.now();
      } catch (error) {
        // Route restoration may auto-start between the atomic snapshot and click.
        const current = await joinControlSnapshot();
        if (!events('ready').length && !current.connecting && !current.connected) throw error;
        report.joinAutoStartedDuringClick = true;
      }
    }
    return events('ready').length > 0;
  }, 125_000, 'Live call did not join and finish native prefill');
};
const connectionDiagnostics = () => page.evaluate(() => ({
  path: location.pathname + location.hash,
  documentReadyState: document.readyState,
  buttons: [...document.querySelectorAll('button')].map(element => ({
    name: element.getAttribute('aria-label') || element.textContent?.trim(),
    disabled: element.disabled, visible: !!element.getClientRects().length,
  })).filter(element => element.visible),
  statusText: [...document.querySelectorAll('[role="status"], [role="alert"]')].map(element => element.textContent?.trim()),
}));
let evidenceWrites = Promise.resolve();
const writeEvidence = () => {
  Object.assign(report, { events: socketEvents, connectionIds, sentSequences, pageErrors, externalRequests: external });
  const contents = JSON.stringify(report, null, 2) + '\n';
  const writing = evidenceWrites.catch(() => {}).then(() => writeFile(destination, contents));
  evidenceWrites = writing;
  return writing;
};
const captureMetrics = async () => {
  if (!headers || !page || page.isClosed()) return;
  // Bypass guarded(api): diagnostics must remain available after a fatal signal.
  const response = await page.request.fetch(base + '/api/native-fixture/metrics', { headers, timeout: 2500 });
  if (response.status() !== 200) throw new Error(`Fixture metrics returned ${response.status()}`);
  report.metrics = await response.json();
  report.metricsCapturedAt = Date.now();
};
const captureProgress = async () => {
  if (shuttingDown || fatalError || !headers) return;
  try {
    await bounded(captureMetrics, 3000, 'Progress metrics capture timed out');
    (report.progress ??= []).push({ at: Date.now(), turnIndex: soakTurns.at(-1)?.index ?? null,
      lastProcessingBucket: report.metrics?.processing?.at(-1) ?? null, socketEvents: socketEvents.length });
    await writeEvidence();
  } catch { report.progressCaptureFailures = (report.progressCaptureFailures ?? 0) + 1; }
};
try {
  // Race the entire lifecycle so a fatal socket/page event interrupts even a
  // page.evaluate promise waiting forever for a stopped AudioBufferSourceNode.
  await guarded(async () => {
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
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NATIVE_CALL_BROWSER_PORT: String(port), NATIVE_CALL_MEDIA_DIR: directory,
      ...(process.env.NATIVE_CALL_PROFILE_OUTPUT ? { NATIVE_CALL_PROFILE_OUTPUT: process.env.NATIVE_CALL_PROFILE_OUTPUT } : {}) },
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
  page.on('pageerror', error => { pageErrors.push(error.message); signalFatal('page', error.message); });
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
    socket.on('socketerror', error => { socketDiagnostics.push({ at: Date.now(), type: 'error', message: String(error) }); signalFatal('socket', String(error)); });
    socket.on('close', () => socketDiagnostics.push({ at: Date.now(), type: 'close' }));
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return;
      try {
        const event = { ...JSON.parse(payload), browserAt: Date.now() };
        socketEvents.push(event);
        if (event.type === 'error') signalFatal('native', event.message || 'Native runtime error', event);
      } catch { pageErrors.push('Invalid socket JSON'); signalFatal('socket', 'Invalid socket JSON'); }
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
        const samples = source.buffer.getChannelData(0), blockSamples = Math.round(source.buffer.sampleRate * 0.08);
        let speechEndOffsetMs = 0;
        for (let start = 0; start < samples.length; start += blockSamples) {
          const end = Math.min(samples.length, start + blockSamples);
          let energy = 0; for (let sample = start; sample < end; sample++) energy += samples[sample] ** 2;
          if (energy / (end - start) > 0.009 ** 2) speechEndOffsetMs = end / source.buffer.sampleRate * 1000;
        }
        const input = { index, at: Date.now(), durationMs: source.buffer.duration * 1000,
          mediaStartMs: this.captureFrames * 80, speechEndOffsetMs };
        this.currentSource = source; this.inputAt.push(input);
        return new Promise(resolveSpoken => { source.onended = () => {
          input.endedAt = Date.now(); input.mediaEndMs = this.captureFrames * 80;
          input.expectedSpeechEndMediaMs = Math.min(input.mediaEndMs, input.mediaStartMs + speechEndOffsetMs);
          this.currentSource = null; source.disconnect(); resolveSpoken();
        }; source.start(); });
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
  progressTimer = setInterval(() => {
    if (progressInFlight || shuttingDown || fatalError) return;
    progressInFlight = captureProgress().finally(() => { progressInFlight = undefined; });
  }, 10_000);
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Synthetic Native Candidate', role: 'Backend Engineer', experience: 'Four years',
    confirmed: true, targetDate: '2027-06-01', weeklyHours: 5, stack: ['TypeScript'], goal: 'Explain reliable backend decisions',
    projects: [], gaps: [], resumeText: '', jobDescription: '' });
  // Starting from setup also verifies cold-start readiness without any CLI.
  await page.reload();
  await button('Start an interview').click();
  await page.getByRole('radio', { name: /^Live voice/ }).check();
  const [created] = await Promise.all([
    page.waitForResponse(response => response.url() === base + '/api/interviews' && response.request().method() === 'POST', { timeout: 90_000 }),
    button('Start interview').click(),
  ]);
  assert.equal(created.status(), 200, await created.text());
  assert.equal(created.request().postDataJSON().liveVoice, true);
  report.installedWarmReadyAt = Date.now();
  sessionId = (await created.json()).id;
  await page.getByRole('region', { name: 'Voice interview', exact: true }).waitFor();
  // Route restoration can auto-start, or render the enabled Join call later.
  await ensureCallJoined();
  await button('Mute microphone').waitFor();
  await wait(async () => (await observation()).energy.some(sample => sample.rms > 0.009), 30_000, 'No actual worklet playback energy');
  await wait(() => events('state').some(event => event.phase === 'listening' && event.sequence > events('state').find(event => event.phase === 'speaking')?.sequence), 25_000, 'Opening did not yield to listening');
  const firstReadyAt = events('ready')[0].browserAt;
  report.readyAt = firstReadyAt;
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
  if (soakSeconds) {
    // Do not deliberately barge in. A quiet rendered tail is evidence of output ending,
    // not proof that every intended word was audible or semantically complete.
    const quietTail = async () => {
      const audio = await observation();
      const recent = audio.energy.filter(sample => sample.at >= Date.now() - 800);
      return events('state').at(-1)?.phase === 'listening' && recent.length >= 20 && recent.every(sample => sample.rms <= 0.009);
    };
    while (true) {
      await wait(quietTail, 30_000, 'Soak interviewer did not reach a quiet rendered tail');
      // Deliberate candidate thinking gap, with no pause/interrupt control masking model behavior.
      await new Promise(resolveSpacing => setTimeout(resolveSpacing, 3000));
      await wait(quietTail, 30_000, 'Soak interviewer resumed during the thinking gap and did not yield');
      const index = soakTurns.length % answers.length;
      const turn = { index: soakTurns.length, sourceIndex: index, expectedText: answers[index],
        startedAt: Date.now(), priorSequence: latestIdentifiedSequence(),
        elapsedFromReadyMs: Date.now() - firstReadyAt, completed: false };
      soakTurns.push(turn);
      await page.evaluate(answerIndex => window.nativeCallProbe.speak(answerIndex), index);
      const input = (await observation()).inputAt.at(-1);
      turn.input = input; turn.inputEndedAt = input.endedAt; turn.speakResolvedAt = Date.now();
      // Endpoint finals can be split and delivered after interviewer speech. Wait for
      // the known synthetic speech tail, then retain every overlapping endpoint.
      const final = await wait(() => {
        refreshTranscripts();
        return turn.finalCaptions.find(event => event.endMs >= input.expectedSpeechEndMediaMs - 160);
      }, 25_000, `Soak turn ${turn.index}: candidate speech tail did not finalize`);
      turn.final = final;
      // Phase and candidate captions may arrive in the same frame; the server emits phase first.
      const speaking = await wait(() => events('state').find(event => afterTurnStart(event, turn) && event.browserAt >= turn.inputEndedAt && event.phase === 'speaking'), 30_000, `Soak turn ${turn.index}: interviewer follow-up never began`);
      turn.followupSpeaking = speaking;
      await wait(() => events('state').find(event => afterTurnStart(event, turn) && event.sequence > speaking.sequence && event.phase === 'listening'), 40_000, `Soak turn ${turn.index}: interviewer follow-up never yielded`);
      await wait(quietTail, 15_000, `Soak turn ${turn.index}: rendered follow-up did not reach a quiet tail`);
      turn.renderedTailQuietAt = Date.now();
      turn.followupListening = events('state').filter(event => afterTurnStart(event, turn) && event.sequence > speaking.sequence && event.phase === 'listening').at(-1);
      const audio = await observation();
      const output = audio.energy.filter(sample => sample.at >= speaking.browserAt && sample.at <= turn.renderedTailQuietAt && sample.rms > 0.009);
      refreshTranscripts();
      turn.followupCaptions = events('caption').filter(event => afterTurnStart(event, turn) && event.sequence >= speaking.sequence && event.browserAt <= turn.renderedTailQuietAt);
      turn.followupText = turn.followupCaptions.map(event => event.text).join('');
      turn.nonquietOutputSamples = output.length;
      turn.firstRenderedAudioAt = output[0]?.at;
      turn.lastRenderedAudioAt = output.at(-1)?.at;
      turn.renderedAudioFromFinalMs = output[0] ? output[0].at - final.browserAt : null;
      turn.completedAt = Date.now();
      turn.elapsedAtCompletionMs = turn.completedAt - firstReadyAt;
      assert.ok(output.length > 0, `Soak turn ${turn.index}: no actual nonquiet worklet output during the follow-up`);
      assert.ok(turn.followupText.trim(), `Soak turn ${turn.index}: no interviewer follow-up captions`);
      turn.followupEndsWithQuestion = /\?[\s"'”’)]*$/u.test(turn.followupText);
      // Preserve early quality failures while collecting late-call evidence.
      // Missing output, transport/runtime faults and timeouts still fail immediately.
      recordTurnQuality(turn, 'turn-output-ended');
      turn.interruptions = events('interrupted').filter(event => afterTurnStart(event, turn));
      assert.equal(turn.interruptions.length, 0,
        `Soak turn ${turn.index}: unexpected interruption during a spaced answer/follow-up`);
      const runtimeErrors = events('error');
      assert.deepEqual(runtimeErrors, [], `Soak turn ${turn.index}: native error events`);
      turn.completed = true;
      if (Date.now() - firstReadyAt >= soakSeconds * 1000 && input.at - firstReadyAt >= 120_000 && input.mediaStartMs >= 120_000) break;
    }
    report.actualSoakMs = Date.now() - firstReadyAt;
    assert.ok(soakTurns.length >= 2, 'Sustained check requires repeated synthetic answers');
    assert.ok(soakTurns.some(turn => turn.completed && turn.input.mediaStartMs >= 120_000 && turn.final.endMs >= 120_000 &&
      turn.final.browserAt - firstReadyAt >= 120_000 && turn.firstRenderedAudioAt - firstReadyAt >= 120_000 && turn.nonquietOutputSamples > 0),
      'A candidate answer beyond 120s of captured media, its final caption and real rendered follow-up must survive beyond two minutes');
  } else {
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
  }
  await button('Mute microphone').click();
  assert.equal((await observation()).tracks.at(-1).enabled, false, 'Mute disables the actual generated microphone track');
  await button('Unmute microphone').click();
  assert.equal((await observation()).tracks.at(-1).enabled, true);
  if (!soakSeconds) {
    const interruptedBeforeControl = events('interrupted').length;
    await option('Interrupt interviewer');
    await wait(() => events('interrupted').length > interruptedBeforeControl, 5000, 'Explicit interrupt was not returned');
  }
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
  if (soakSeconds) {
    refreshTranscripts();
    assert.ok(metrics.processing.some(bucket => bucket.fromMs >= 120_000 && bucket.frames > 0),
      'Native model processing must reach captured media beyond 120 seconds');
    for (const turn of soakTurns) recordTurnQuality(turn, 'call-ended');
  }
  await wait(async () => (await observation()).contexts.every(state => state === 'closed') && (await observation()).tracks.every(track => track.state === 'ended'), 5000, 'End call did not close capture resources');
  assert.deepEqual(pageErrors, []); assert.deepEqual(external, []);
  assert.deepEqual(events('error'), [], 'No native runtime errors');
  assert.deepEqual(socketDiagnostics.filter(event => event.type === 'error'), [], 'No WebSocket transport errors');
  Object.assign(report, { metrics, savedTranscript: saved.turns, connectionIds, sentSequences, events: socketEvents,
    browserAudio: await observation(), pageErrors, externalRequests: external,
    screenshot: join(dirname(destination), 'native-call-browser-active.png') });
  if (soakSeconds) assertSoakQuality();
  if (fatalError || shuttingDown) throw fatalError || new Error('Harness is shutting down');
  report.passed = true;
  });
} catch (error) {
  report.error = fatalError?.message ?? (error instanceof Error ? error.message : String(error));
  failures.push({ at: Date.now(), stage: 'run', message: report.error });
  report.expired = expired; process.exitCode = 1;
  clearInterval(progressTimer);
  if (progressInFlight) await progressInFlight;
  // Save metrics before closing browser/server; every diagnostic has a short
  // independent bound so a broken page cannot hide the original native error.
  const diagnostics = await Promise.allSettled([
    bounded(captureMetrics, 3000, 'Fatal metrics capture timed out'),
    bounded(async () => { if (page && !page.isClosed()) report.browserAudio = await observation(); }, 3000, 'Fatal audio snapshot timed out'),
    bounded(async () => { if (page && !page.isClosed()) report.connectionDiagnostics = { ...await connectionDiagnostics(),
      socketCount: connectionIds.length, readyEvents: events('ready').length,
      recentEventTypes: socketEvents.slice(-20).map(event => ({ type: event.type, phase: event.phase, at: event.browserAt })) }; }, 3000, 'Fatal connection snapshot timed out'),
    bounded(async () => { if (page && !page.isClosed()) report.visibleText = (await page.locator('body').innerText({ timeout: 2500 })).slice(-6000); }, 3000, 'Fatal visible text capture timed out'),
  ]);
  report.diagnosticFailures = diagnostics.flatMap((result, index) => result.status === 'rejected' ? [{ index, message: result.reason instanceof Error ? result.reason.message : String(result.reason) }] : []);
  Object.assign(report, { events: socketEvents, connectionIds, sentSequences, pageErrors, externalRequests: external });
  await writeEvidence();
} finally {
  shuttingDown = true;
  clearInterval(progressTimer);
  if (progressInFlight) await progressInFlight;
  // Include delayed endpoint finals even when a later assertion fails. Do not
  // truncate candidate captions at the interviewer listening transition.
  if (soakSeconds) {
    refreshTranscripts();
    for (const turn of soakTurns.filter(turn => turn.completed)) recordTurnQuality(turn, 'final-report');
    if (qualityFailures.length) {
      report.passed = false; process.exitCode = 1;
      report.error ??= 'Sustained quality criteria failed; see qualityFailures.';
    }
  }
  if (soakSeconds && report.readyAt) report.actualSoakMs ??= Date.now() - report.readyAt;
  for (const event of events('error')) failures.push({ at: event.browserAt, stage: 'native', event });
  clearTimeout(deadline);
  await bounded(() => browser?.close(), 5000, 'Browser cleanup timed out').catch(error => { report.browserCleanupError = error.message; });
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit'); server.kill('SIGTERM');
    const forced = setTimeout(() => server.kill('SIGKILL'), 8000);
    await exited; clearTimeout(forced);
  }
  await rm(directory, { recursive: true, force: true });
  // Do not export request logs: WebSocket auth uses a token in its subprotocol.
  await writeEvidence();
  process.stdout.write(JSON.stringify({ passed: report.passed, output: destination, error: report.error }) + '\n');
}
