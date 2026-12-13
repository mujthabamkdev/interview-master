import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Real Angular/canvas capture/video decoding. Only the call audio/transport is synthetic.
// No physical devices, model inference, external assets, or hosted services.
const port = Number(process.env.INTERVIEWER_VISUAL_PORT || 4464), base = `http://127.0.0.1:${port}`;
const output = process.env.INTERVIEWER_VISUAL_OUTPUT || 'output/qa/mc04-11/guided-browser';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', value => logs += value); server.stderr.on('data', value => logs += value);
const errors = [], external = [], observations = [], createdInputs = [], transcriptions = [], submittedAnswers = [];
let allowInterruptionTranscription = false;
const interruptionAnswer = 'I owned the cancellation boundary and verified that the stale response could not replace the newest result.';
let companionPlayback = true, synthesisRequests = 0;
const wait = async (check, label, timeout = 12000) => {
  const start = Date.now(); let last;
  while (Date.now() - start < timeout) { try { if (await check()) return; } catch (error) { last = error; } await new Promise(resolve => setTimeout(resolve, 50)); }
  throw last || new Error(label);
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => (await fetch(base + '/api/health')).status === 200, 'Fixture readiness');
  browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech/synthesize') { synthesisRequests++; return companionPlayback ? route.fulfill({ contentType: 'audio/wav', body: Buffer.from('synthetic local audio; Audio element is controlled by this fixture') }) : route.fulfill({ status: 204 }); }
    if (url.pathname === '/api/speech/transcribe') {
      if (!allowInterruptionTranscription) { errors.push('Unexpected candidate transcription outside the synthetic interruption case'); return route.abort(); }
      transcriptions.push(Buffer.from(route.request().postDataJSON().base64, 'base64'));
      return route.fulfill({ json: { text: interruptionAnswer } });
    }
    if (/^\/api\/interviews\/[^/]+\/turn$/.test(url.pathname) && route.request().method() === 'POST') submittedAnswers.push(route.request().postDataJSON());
    if (url.pathname === '/api/speech') return route.fulfill({ json: speechReadiness({ native: 'ready' }) });
    return route.continue();
  });
  await context.routeWebSocket('**/*', socket => { external.push('unexpected real socket'); socket.close(); });
  await context.addInitScript(() => {
    const probe = window.visualProbe = { sockets: [], worklets: [], videoTracks: [], micTracks: [], micRequests: 0, failCapture: false, recorders: [], audios: [], contexts: [], outputSamples: [.2, -.2, .4, -.4], microphoneLevel: 0, unsupportedMeter: false, outputReads: 0, outputConnections: 0, outputDisconnections: 0, utterances: [], currentSpeech: null, order: [], decodedClips: [] };
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      if (probe.failCapture) throw new Error('Synthetic capture failure');
      const stream = capture.apply(this, args); probe.videoTracks.push(...stream.getVideoTracks()); return stream;
    };
    window.AudioContext = class {
      state = 'running'; sampleRate = 24000; destination = {}; audioWorklet = { addModule: async () => {} };
      constructor() { probe.contexts.push(this); if (probe.unsupportedMeter) this.createMediaElementSource = undefined; }
      createAnalyser() { return { fftSize: 1024, kind: 'microphone', connect() {}, disconnect() { probe.outputDisconnections++; },
        getFloatTimeDomainData(array) { if (this.kind === 'output') { probe.outputReads++; array.forEach((_, i) => array[i] = probe.outputSamples[i % probe.outputSamples.length]); } else array.fill(probe.microphoneLevel); } }; }
      createMediaElementSource() { return { connect(node) { node.kind = 'output'; probe.outputConnections++; }, disconnect() { probe.outputDisconnections++; } }; }
      async decodeAudioData(buffer) {
        probe.decodedClips.push(buffer.byteLength);
        // Decode the synthetic recorder's valid PCM WAV using the real browser
        // decoder; production still validates, bounds and merges the utterance.
        return new OfflineAudioContext(1, 1, 24000).decodeAudioData(buffer);
      }
      resume() { return Promise.resolve(); } close() { this.state = 'closed'; return Promise.resolve(); }
      createMediaStreamSource() { return { connect(node) { return node; }, disconnect() {} }; }
    };
    // Signed analyser samples flow through the production RMS meter. Audio playback
    // events are manual; the avatar's actual captureStream/video decode stays native.
    window.Audio = class {
      src = ''; paused = true; ended = false; muted = false; volume = 1;
      constructor() { probe.audios.push(this); }
      play() { return Promise.resolve(); }
      begin() { this.paused = false; this.ended = false; this.onplaying?.(); }
      pause() { probe.order.push('readback-paused'); this.paused = true; this.onpause?.(); }
      end() { this.ended = true; this.paused = true; this.onended?.(); }
      removeAttribute() { this.src = ''; }
    };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Device fixture voice Enhanced', voiceURI: 'visual-enhanced' }],
      cancel() { probe.currentSpeech = null; },
      speak(utterance) { probe.utterances.push(utterance); probe.currentSpeech = utterance; },
      addEventListener() {}, removeEventListener() {},
    } });
    const recorderWave = () => {
      const bytes = new ArrayBuffer(44 + 2400 * 2), view = new DataView(bytes);
      const ascii = (at, value) => [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
      ascii(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); ascii(8, 'WAVE'); ascii(12, 'fmt '); view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 24000, true); view.setUint32(28, 48000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
      ascii(36, 'data'); view.setUint32(40, bytes.byteLength - 44, true);
      for (let index = 0; index < 2400; index++) view.setInt16(44 + index * 2, index % 2 ? -8192 : 8192, true);
      return new Blob([bytes], { type: 'audio/wav' });
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/wav';
      constructor(stream) { this.stream = stream; probe.recorders.push(this); }
      start() { probe.order.push('recording-started'); this.state = 'recording'; }
      stop() { if (this.state === 'inactive') return; this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({ data: recorderWave() }); this.onstop?.(); }, 0); }
    };
    window.AudioWorkletNode = class {
      constructor(owner, name, options) { probe.worklets.push(this); this.owner = owner; this.name = name; this.options = options; this.queuedFrames = 0; this.disconnected = false; this.port = { onmessage: null, closeCount: 0, postMessage: data => { if (data instanceof ArrayBuffer) this.queuedFrames++; }, close() { this.closeCount++; } }; }
      connect() { return this; } disconnect() { this.disconnected = true; }
      emit(data) { this.port.onmessage?.({ data }); }
    };
    window.WebSocket = class {
      static OPEN = 1; readyState = 1; bufferedAmount = 0; sequence = 0;
      constructor(url, protocols) { this.url = String(url); this.protocols = protocols; this.sent = []; this.closeCount = 0; probe.sockets.push(this); }
      send(data) { this.sent.push(data instanceof ArrayBuffer ? data.slice(0) : data); } close() { this.closeCount++; this.readyState = 3; }
      event(data) {
        if (new URL(this.url).pathname.endsWith('/live-voice') && !(data instanceof ArrayBuffer)) {
          const callId = new URL(this.url).searchParams.get('callId');
          if (data.type === 'ready') data = { callId, nextFrameSequence: 0, resumed: false, ...data };
          else data = { callId, turnId: 'visual-turn', eventId: 'visual-' + (++this.sequence), sequence: this.sequence, speakerId: 'interviewer', startMs: 0, endMs: 80, ...data };
        }
        this.onmessage?.({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) });
      }
      disconnect() { this.readyState = 3; this.onclose?.(); }
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.video !== false) throw new Error('Camera requests forbidden');
      probe.micRequests++;
      const track = { kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true; }, addEventListener() {}, removeEventListener() {} };
      probe.micTracks.push(track); return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { throw new Error('Browser recognition forbidden'); } };
  });
  page = await context.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  const login = await (await page.request.post(base + '/api/auth/local')).json();
  const headers = { authorization: 'Bearer ' + login.accessToken };
  const profile = await (await page.request.get(base + '/api/profile', { headers })).json();
  const confirmed = { ...profile, name: 'Visual QA', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true };
  assert.equal((await page.request.put(base + '/api/profile', { headers, data: confirmed })).status(), 200);
  await context.addInitScript(token => { sessionStorage.setItem('im-access-token', token); sessionStorage.setItem('im-auth-label', 'Visual QA'); }, login.accessToken);
  await page.route(base + '/api/interviews', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    createdInputs.push(route.request().postDataJSON());
    return route.continue();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const announcement = () => page.locator('.conversation-pane > .sr-only').first().textContent();
  const expectAnnouncement = expected => wait(async () => (await announcement())?.trim() === expected, 'Expected announcement: ' + expected);
  const participant = () => page.locator('app-interviewer-visual .participant');
  const videoReady = () => page.waitForFunction(() => { const v = document.querySelector('app-interviewer-visual video'); return v?.readyState >= 2 && v.videoWidth === 640; });
  const mouth = value => wait(async () => Number(await participant().getAttribute('data-mouth-level')) === value, 'Expected mouth level ' + value);
  const frame = () => page.locator('app-interviewer-visual video').evaluate(video => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 340;
    const c = canvas.getContext('2d'); c.drawImage(video, 0, 0); return Array.from(c.getImageData(297, 180, 46, 42).data).reduce((hash, byte) => (hash * 31 + byte) >>> 0, 0);
  });
  const activeVideos = () => page.evaluate(() => visualProbe.videoTracks.filter(track => track.readyState === 'live').length);
  const activity = (speaking, level) => page.evaluate(({ speaking, level }) => { const worklet = visualProbe.worklets.at(-1); worklet.emit({ type: 'activity', candidateSpeaking: false, interviewerSpeaking: speaking }); worklet.emit({ type: 'playback-level', level }); }, { speaking, level });
  await page.goto(base + '/#/today'); await button('Start an interview').click();
  await page.getByRole('radio', { name: /^Guided voice/ }).check();
  const createdResponse = page.waitForResponse(response => response.url() === base + '/api/interviews' && response.request().method() === 'POST');
  await button('Start interview').click();
  const created = await createdResponse, guided = await created.json();
  assert.equal(created.status(), 200);
  assert.equal(createdInputs.length, 1);
  assert.equal(Object.hasOwn(createdInputs[0], 'liveVoice'), false, 'Explicit guided interviews do not request native live voice, even when its readiness is ready');
  assert.equal(Object.hasOwn(guided, 'liveVoice'), false, 'Generated guided interview retains its actual response mode');
  assert.equal(guided.turns.length, 1, 'Guided startup obtains the generated opening question');
  assert.match(guided.turns[0].question, /Backend Engineer.*request boundary/);
  await page.getByRole('region', { name: 'Interviewer voice', exact: true }).waitFor();
  await videoReady(); await mouth(0);
  await wait(() => page.evaluate(() => visualProbe.audios.length === 1), 'Guided local readback prepared');
  assert.equal(await page.locator('.current-question').textContent(), guided.turns[0].question);
  assert.equal(await page.evaluate(() => visualProbe.sockets.filter(socket => new URL(socket.url).pathname.endsWith('/live-voice')).length), 0, 'Guided startup does not open native voice transport');
  assert.equal(await participant().getAttribute('data-speaking'), 'false');
  const guidedClosed = await frame();
  assert.equal(await frame(), guidedClosed, 'Queued readback with nonzero sample data remains still');
  await page.evaluate(() => visualProbe.audios.at(-1).begin());
  await mouth(.32); await wait(async () => await frame() !== guidedClosed, 'Guided video follows production RMS sqrt(mean(signed samples squared)), .3162 rounded to .32');
  const guidedOpen = await frame();
  await page.evaluate(() => visualProbe.outputSamples = [.1, -.1]); await mouth(.1);
  await wait(async () => await frame() !== guidedOpen, 'Changing guided sample RMS changes decoded mouth frames');
  await page.evaluate(() => visualProbe.outputSamples = [0]); await mouth(0);
  assert.equal(await participant().getAttribute('data-speaking'), 'true', 'Speaking state alone does not fabricate a mouth amplitude');
  await wait(async () => await frame() === guidedClosed, 'Silent guided output closes decoded mouth during playback');
  await page.evaluate(() => { visualProbe.outputSamples = [.6, -.6]; visualProbe.audios.at(-1).onwaiting?.(); }); await mouth(0);
  await page.evaluate(() => visualProbe.audios.at(-1).begin()); await mouth(.6);
  await page.evaluate(() => { const audio = visualProbe.audios.at(-1); audio.muted = true; audio.onvolumechange?.(); }); await mouth(0);
  await page.evaluate(() => { visualProbe.outputSamples = [.3, -.3]; const audio = visualProbe.audios.at(-1); audio.muted = false; audio.volume = .5; audio.onvolumechange?.(); }); await mouth(.3);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const box = await participant().boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Guided layout fits at ' + width);
    await page.screenshot({ path: `${output}/guided-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const guidedMic = await page.evaluate(() => visualProbe.micRequests);
  await button('Use audio only').click(); assert.equal(await participant().count(), 0); assert.equal(await activeVideos(), 0);
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), false, 'Guided visual toggle leaves microphone running');
  assert.equal(await page.evaluate(() => visualProbe.audios.at(-1).paused), false, 'Guided audio-only leaves readback running');
  await button('Show interviewer').click(); await videoReady(); await mouth(.3);
  assert.equal(await page.evaluate(() => visualProbe.micRequests), guidedMic);
  await page.screenshot({ path: `${output}/guided-desktop.png` });
  // Synthetic neural result, real helper/controller/Angular integration. Keep
  // output playing while FIFO frame responses fill the actual 640 ms pre-roll.
  const detectorPath = `/api/interviews/${guided.id}/candidate-activity`;
  await wait(() => page.evaluate(path => visualProbe.sockets.some(socket => new URL(socket.url).pathname === path), detectorPath), 'Authenticated guided detector transport');
  const detector = await page.evaluate(path => { const socket = visualProbe.sockets.find(socket => new URL(socket.url).pathname === path); return { url: socket.url, protocols: socket.protocols }; }, detectorPath);
  assert.equal(detector.url, base.replace('http:', 'ws:') + detectorPath);
  assert.deepEqual(detector.protocols, ['interview-voice', 'auth.' + login.accessToken]);
  await page.getByText('Use Interrupt interviewer to answer before Maya finishes.', { exact: true }).waitFor();
  if (await page.locator('.room-options').getAttribute('open') === null) await page.locator('.room-options > summary').click();
  await page.getByText(/When automatic interruption is ready, the microphone stays active during interviewer playback.*temporarily buffer up to 640 ms/).waitFor();
  await page.locator('.room-options > summary').click();
  assert.equal(await page.evaluate(() => visualProbe.worklets.length), 0, 'No detector worklet is connected before server readiness');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' }));
  await page.getByText('Speak to interrupt Maya.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => visualProbe.micRequests), guidedMic, 'Detector shares the existing microphone');
  assert.ok(await page.evaluate(() => { const node = visualProbe.worklets.at(-1); return node.owner === visualProbe.contexts[0] && node.name === 'interview-audio' && node.options.processorOptions.frameSamples === 1920; }));
  await page.evaluate(() => {
    const node = visualProbe.worklets.at(-1), socket = visualProbe.sockets.at(-1);
    for (let sequence = 1; sequence <= 11; sequence++) {
      const input = new ArrayBuffer(3841), view = new DataView(input);
      for (let at = 0; at < 3840; at += 2) view.setInt16(at, sequence * 100, true);
      view.setUint8(3840, 99); node.emit(input); socket.event({ type: 'candidate-activity', speaking: false });
    }
  });
  await mouth(.3);
  assert.equal(await page.evaluate(() => visualProbe.audios.at(-1).paused), false, 'Frames and neural quiet results do not interrupt readback');
  assert.equal(await page.evaluate(() => visualProbe.recorders.length), 0, 'Readback has no candidate recorder before neural speech');
  allowInterruptionTranscription = true;
  await page.evaluate(() => {
    visualProbe.microphoneLevel = .1; visualProbe.order = [];
    const input = new ArrayBuffer(3841), view = new DataView(input);
    for (let at = 0; at < 3840; at += 2) view.setInt16(at, 1200, true);
    view.setUint8(3840, 99); visualProbe.worklets.at(-1).emit(input);
    visualProbe.sockets.at(-1).event({ type: 'candidate-activity', speaking: true });
  });
  await page.locator('app-interviewer-visual .participant[data-phase="listening"]').waitFor(); await mouth(0);
  await wait(async () => await frame() === guidedClosed, 'Neural speech immediately closes decoded mouth');
  assert.equal(await page.evaluate(() => visualProbe.audios.at(-1).paused), true, 'Neural rise cancels the playing Audio');
  const interruptionOrder = await page.evaluate(() => visualProbe.order);
  assert.equal(interruptionOrder.filter(event => event === 'recording-started').length, 1);
  assert.ok(interruptionOrder.indexOf('readback-paused') >= 0 && interruptionOrder.indexOf('readback-paused') < interruptionOrder.indexOf('recording-started'), 'Playback stops before candidate capture begins; abort cleanup may pause it again');
  assert.equal(await page.evaluate(() => visualProbe.micRequests), guidedMic, 'Automatic interruption does not reacquire the microphone');
  assert.ok(await page.evaluate(() => visualProbe.sockets.at(-1).sent.length === 12 && visualProbe.sockets.at(-1).sent.every(frame => frame.byteLength === 3840)), 'Only marker-free 80 ms PCM reaches the detector');
  const interruptedAudioCount = await page.evaluate(() => visualProbe.audios.length);
  // A repeated positive result with its own FIFO frame cannot start capture twice.
  await page.evaluate(() => { const frame = new ArrayBuffer(3841); visualProbe.worklets.at(-1).emit(frame); visualProbe.sockets.at(-1).event({ type: 'candidate-activity', speaking: true }); });
  assert.equal(await page.evaluate(() => visualProbe.recorders.length), 1);
  await page.waitForTimeout(350); // Cross the production voiced-segment threshold.
  assert.equal(submittedAnswers.length, 0, 'Speech is not submitted before its quiet pause');
  await page.evaluate(() => visualProbe.microphoneLevel = 0);
  await wait(() => submittedAnswers.length === 1, 'Quiet pause submits the interrupted utterance exactly once');
  await wait(() => page.evaluate(count => visualProbe.audios.length === count + 1, interruptedAudioCount), 'Next guided readback after answer submission');
  await page.locator('.current-question').filter({ hasText: /^What failure case would you test first\?$/ }).waitFor();
  assert.equal(transcriptions.length, 1, 'Prefix and recorder continuation use one complete-utterance STT request');
  const joined = transcriptions[0];
  assert.equal(joined.toString('ascii', 0, 4), 'RIFF'); assert.equal(joined.toString('ascii', 8, 12), 'WAVE');
  assert.equal(joined.length, 44 + 8 * 3840 + 2400 * 2, 'Bounded 640 ms prefix precedes the synthetic 100 ms recorder continuation');
  assert.equal(joined.readUInt32LE(24), 24000); assert.equal(joined.readUInt16LE(22), 1); assert.equal(joined.readUInt16LE(34), 16); assert.equal(joined.readUInt32LE(40), joined.length - 44);
  assert.equal(joined.readInt16LE(44), 500, 'Rolling bound discarded the first four old frames');
  assert.equal(joined.readInt16LE(44 + 7 * 3840), 1200, 'Latest neural-trigger frame remains in its original prefix position');
  assert.equal(joined.readInt16LE(44 + 8 * 3840), 8192); assert.equal(joined.readInt16LE(46 + 8 * 3840), -8192, 'Decoded main recording follows prefix without losing its first samples');
  assert.deepEqual(await page.evaluate(() => visualProbe.decodedClips), [44 + 2400 * 2]);
  assert.equal(submittedAnswers[0].answer, interruptionAnswer); assert.equal(submittedAnswers[0].turnId, guided.turns[0].id);
  assert.ok(await page.evaluate(() => visualProbe.sockets[0].readyState === 3 && visualProbe.worklets[0].port.closeCount === 1 && visualProbe.worklets[0].disconnected), 'Finalization closes the first detector graph');
  await mouth(0);
  // The next turn acquires its ordinary new microphone once; detector readiness
  // shares that graph and must be torn down by the existing pause control.
  await wait(() => page.evaluate(() => visualProbe.sockets.length === 2), 'Next-turn detector created');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' }));
  await page.getByText('Speak to interrupt Maya.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => visualProbe.micRequests), guidedMic + 1);
  allowInterruptionTranscription = false;
  observations.push('Synthetic neural ready/FIFO results travel through the production candidate-activity helper, controller and Angular: authenticated transport shares one microphone, a rising result cancels playback before capture, the bounded 640 ms prefix and decoded recorder continuation form one STT WAV and one submitted answer, followed by the next generated question. This validates integration, not neural model accuracy.');
  await page.evaluate(() => visualProbe.audios.at(-1).end()); await mouth(0); await button('Turn microphone off').waitFor();
  await wait(async () => await frame() === guidedClosed, 'Ended guided readback closes decoded mouth');
  await button('Turn microphone off').click(); await page.locator('app-interviewer-visual .participant[data-phase="paused"]').waitFor(); await mouth(0);
  assert.ok(await page.evaluate(() => visualProbe.micTracks.every(track => track.stopped)), 'Guided pause releases microphones');
  assert.ok(await page.evaluate(() => visualProbe.sockets.every(socket => socket.readyState === 3) && visualProbe.worklets.every(node => node.port.closeCount === 1 && node.disconnected)), 'Guided microphone pause closes all detector sockets, ports and nodes');
  // Selected companion failure must not silently change the user's voice.
  companionPlayback = false;
  if (await page.locator('.room-options').getAttribute('open') === null) await page.locator('.room-options > summary').click();
  await button('Repeat question').click(); await page.locator('.room-options > summary').click();
  await page.getByText(/The selected natural voice is unavailable/).waitFor();
  assert.equal(await page.evaluate(() => visualProbe.currentSpeech), null, 'Empty companion audio cannot silently switch to a browser voice');
  await mouth(0);
  // Unsupported output analysis must preserve readback and a closed mouth.
  companionPlayback = true;
  await page.evaluate(() => visualProbe.unsupportedMeter = true);
  const audioCount = await page.evaluate(() => visualProbe.audios.length);
  if (await page.locator('.room-options').getAttribute('open') === null) await page.locator('.room-options > summary').click();
  await button('Repeat question').click(); await page.locator('.room-options > summary').click();
  await wait(() => page.evaluate(count => visualProbe.audios.length === count + 1, audioCount), 'Unmetered local readback');
  await page.evaluate(() => visualProbe.audios.at(-1).begin()); await page.locator('app-interviewer-visual .participant[data-phase="speaking"]').waitFor(); await mouth(0);
  await wait(async () => await frame() === guidedClosed, 'Unsupported output graph stays static while readback continues');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' }));
  await page.getByText('Speak to interrupt Maya.', { exact: true }).waitFor();
  await button('End interview').click(); await button('Save session').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(await activeVideos(), 0); assert.ok(await page.evaluate(() => visualProbe.micTracks.every(track => track.stopped)));
  assert.ok(await page.evaluate(() => visualProbe.audios.every(audio => audio.paused)), 'Ending guided interview stops every local readback');
  assert.ok(await page.evaluate(() => visualProbe.contexts.every(context => context.state === 'closed')), 'Guided completion releases audio contexts');
  assert.ok(await page.evaluate(() => visualProbe.sockets.every(socket => socket.readyState === 3) && visualProbe.worklets.every(node => node.port.closeCount === 1 && node.disconnected)), 'Ending guided interview closes every detector socket and graph');
  assert.equal(submittedAnswers.length, 1, 'Pause, repeat and end cannot resubmit the interrupted answer'); assert.equal(transcriptions.length, 1);
  assert.ok(await page.evaluate(() => visualProbe.outputReads > 0 && visualProbe.outputConnections > 0 && visualProbe.outputDisconnections > 0));
  observations.push('Ordinary creation omits native liveVoice and keeps its generated opening. Signed output samples pass through the production RMS meter into real decoded canvas/video; queue, silence, waiting, mute, ended and unsupported/browser-synthesis output stay still. Guided audio-only preserves microphone/readback and completion releases all tracks/contexts.');
  // Explicit browser selection happens between interviews through the real picker.
  await button('Back to interviews').click();
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await button('Guided voice').click();
  const voicePicker = page.getByRole('group', { name: 'Interviewer and tutor voice', exact: true });
  const voiceSource = page.locator('#voice-provider');
  const companionSource = await voiceSource.locator('[aria-pressed="true"]').getAttribute('data-voice-provider');
  const companionVoice = await voicePicker.locator('[aria-pressed="true"]').getAttribute('data-voice-id');
  await voiceSource.locator('[data-voice-provider="browser"]').click();
  await voicePicker.locator('[data-voice-id="browser:visual-enhanced"]').click();
  const browserSynthesisRequests = synthesisRequests;
  await page.goto(base + '/#/today'); await button('Start an interview').click();
  await page.getByRole('radio', { name: /^Guided voice/ }).check();
  await button('Start interview').click(); await videoReady();
  await wait(() => page.evaluate(() => !!visualProbe.currentSpeech), 'Explicitly selected on-device synthesis');
  const browserClosed = await frame();
  await page.evaluate(() => { visualProbe.outputSamples = [1]; visualProbe.currentSpeech.onstart?.(); visualProbe.currentSpeech.onboundary?.({ name: 'word', charIndex: 0, charLength: 3 }); });
  await page.locator('app-interviewer-visual .participant[data-phase="speaking"]').waitFor(); await mouth(0);
  assert.equal(await frame(), browserClosed, 'Explicit browser speech without measurable samples leaves the portrait still');
  assert.equal(await page.evaluate(() => visualProbe.audios.length), 0, 'The fresh page creates no companion Audio elements for explicitly selected browser speech');
  assert.equal(synthesisRequests, browserSynthesisRequests, 'Explicit browser selection bypasses the synthesis endpoint');
  await page.evaluate(() => visualProbe.currentSpeech.onend?.()); await button('Turn microphone off').waitFor();
  await button('Turn microphone off').click();
  await button('End interview').click(); await button('Save session').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  await button('Back to interviews').click();
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await button('Guided voice').click();
  await voiceSource.locator(`[data-voice-provider="${companionSource}"]`).click();
  await voicePicker.locator(`[data-voice-id="${companionVoice}"]`).click();
  // Separately exercise an explicitly saved legacy native interview. It is not a
  // normal create response, and its API fixtures never load a model or use a socket.
  let savedNative = { ...guided, id: 'saved-native-visual', liveVoice: true, status: 'active', turns: [], elapsedSeconds: 0, draft: '' };
  await context.route(base + '/api/interviews', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const interviews = await response.json();
    return route.fulfill({ response, json: [...interviews.filter(item => item.id !== savedNative.id), savedNative] });
  });
  await context.route(base + '/api/interviews/saved-native-visual**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.endsWith('/live-voice')) return route.fulfill({ json: savedNative });
    if (request.method() === 'POST' && path.endsWith('/save-progress')) {
      const progress = request.postDataJSON(); savedNative = { ...savedNative, elapsedSeconds: progress.elapsedSeconds, draft: progress.draft }; return route.fulfill({ json: { interview: savedNative } });
    }
    if (request.method() === 'POST' && path.endsWith('/complete')) { savedNative = { ...savedNative, status: 'completed' }; return route.fulfill({ json: savedNative }); }
    if (request.method() === 'GET') return route.fulfill({ json: savedNative });
    throw new Error('Unexpected saved native fixture request: ' + request.method() + ' ' + path);
  });
  await page.close();
  page = await context.newPage(); page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  // Pin this saved-round case to the explicit Join path. Same-origin browser
  // activation can otherwise auto-join between checking and clicking the button.
  await page.addInitScript(() => Object.defineProperty(navigator, 'userActivation', {
    configurable: true, value: { hasBeenActive: false, isActive: false },
  }));
  await page.goto(base + '/#/interview/saved-native-visual');
  await page.locator('.duplex-stage').waitFor();
  await button('Join call').waitFor();
  assert.equal(await page.evaluate(() => visualProbe.sockets.length), 0, 'An unactivated saved round waits for an explicit Join.');
  await button('Join call').click();
  await wait(() => page.evaluate(() => visualProbe.sockets.length === 1), 'Saved legacy native transport created');
  await participant().waitFor(); await videoReady(); await mouth(0);
  await expectAnnouncement('Joining the call with Maya.');
  assert.equal(await participant().getAttribute('data-speaking'), 'false', 'Connecting cannot animate speech');
  await button('Cancel connection').click(); await button('Join call').waitFor();
  await expectAnnouncement('Microphone off. Tap the mic to join the call.');
  assert.doesNotMatch(await announcement(), /Joining/, 'Cancelled connection cannot retain joining announcement');
  const socketsBeforeJoin = await page.evaluate(() => visualProbe.sockets.length);
  await button('Join call').click();
  await wait(() => page.evaluate(count => visualProbe.sockets.length === count + 1, socketsBeforeJoin), 'Rejoin after cancellation');
  await expectAnnouncement('Joining the call with Maya.');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' }));
  await button('Mute microphone').waitFor();
  await expectAnnouncement('Connected with Maya. Speak anytime.');
  assert.doesNotMatch(await announcement(), /Joining/, 'Connected call replaces stale joining announcement');
  const closedFrame = await frame();
  await button('Mute microphone').click(); await button('Unmute microphone').waitFor();
  await participant().locator('.speech').filter({ hasText: /^Microphone muted$/ }).waitFor();
  await mouth(0); assert.equal(await frame(), closedFrame, 'Muting input does not invent output motion');
  await activity(true, .8); await mouth(.8);
  await participant().locator('.speech').filter({ hasText: /^Maya is speaking · microphone muted$/ }).waitFor();
  await wait(async () => await frame() !== closedFrame, 'Muted microphone still allows actual interviewer output animation');
  await activity(false, 0); await mouth(0);
  await participant().locator('.speech').filter({ hasText: /^Microphone muted$/ }).waitFor();
  await button('Unmute microphone').click(); await button('Mute microphone').waitFor();
  await participant().locator('.speech').filter({ hasText: /^Listening to you$/ }).waitFor();
  await wait(async () => await frame() === closedFrame, 'Quiet output closes mouth after muted playback');
  await page.evaluate(() => { const socket = visualProbe.sockets.at(-1); socket.event({ type: 'caption', text: 'What decision did you own?' }); socket.event(new ArrayBuffer(3840)); });
  await page.getByLabel('Full interviewer question').getByText('What decision did you own?', { exact: true }).waitFor(); await mouth(0);
  assert.equal(await frame(), closedFrame, 'Queued audio and captions do not move the decoded mouth');
  await activity(true, .8); await mouth(.8); await wait(async () => await frame() !== closedFrame, 'Decoded video changes on actual output level');
  await expectAnnouncement('Connected with Maya. Speak anytime.');
  const openedFrame = await frame();
  await activity(true, .15); await mouth(.15); await wait(async () => await frame() !== openedFrame, 'Decoded frame follows changing audio RMS');
  await activity(false, .9); await mouth(0); await wait(async () => await frame() === closedFrame, 'Quiet output returns decoded video to closed mouth');
  observations.push('Real canvas capture video decodes mouth frames for output levels 0, .8, .15 and 0; queued frames and captions leave mouth still.');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const box = await participant().boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No horizontal overflow at ' + width);
    await page.screenshot({ path: `${output}/native-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const micCount = await page.evaluate(() => visualProbe.micRequests);
  await button('Use audio only').click(); assert.equal(await participant().count(), 0);
  assert.equal(await activeVideos(), 0, 'Audio-only stops real canvas video tracks');
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), false, 'Visual toggle leaves microphone running');
  await button('Mute microphone').waitFor(); await button('Show interviewer').click(); await videoReady();
  assert.equal(await page.evaluate(() => visualProbe.micRequests), micCount, 'Visual recreation does not request microphone again');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByText('Static portrait · reduced motion', { exact: true }).waitFor(); assert.equal(await activeVideos(), 0);
  await activity(true, .9); await mouth(0); await page.screenshot({ path: `${output}/reduced-motion.png` });
  await page.emulateMedia({ reducedMotion: 'no-preference' }); await videoReady();
  await page.evaluate(() => { visualProbe.failCapture = true; document.querySelector('app-interviewer-visual video').dispatchEvent(new Event('error')); });
  await button('Retry video').click(); await page.getByText('Video unavailable. Audio can continue.', { exact: true }).waitFor(); assert.equal(await activeVideos(), 0);
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), false, 'Avatar failure leaves the call microphone running');
  await page.evaluate(() => { visualProbe.failCapture = false; }); await button('Retry video').click(); await videoReady();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  assert.equal(await activeVideos(), 0, 'Pagehide stops video capture');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow'))); await videoReady();
  if (await button('Join call').isVisible()) { await button('Join call').click(); await wait(() => page.evaluate(() => visualProbe.sockets.at(-1).readyState === 1), 'Join after pagehide'); await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' })); await button('Mute microphone').waitFor(); }
  await page.evaluate(() => visualProbe.sockets.at(-1).disconnect()); await button('Reconnect voice').waitFor(); await mouth(0);
  await expectAnnouncement('The live call could not reconnect. Reconnect or continue by typing.');
  assert.equal(await participant().getAttribute('data-speaking'), 'false', 'Disconnected call cannot claim speech');
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), true);
  const socketsBeforeReconnect = await page.evaluate(() => visualProbe.sockets.length);
  await button('Reconnect voice').click();
  await wait(() => page.evaluate(count => visualProbe.sockets.length === count + 1, socketsBeforeReconnect), 'Reconnect transport');
  await expectAnnouncement('Joining the call with Maya.');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' })); await button('Mute microphone').waitFor();
  await expectAnnouncement('Connected with Maya. Speak anytime.');
  assert.doesNotMatch(await announcement(), /Joining/, 'Retry connection replaces joining announcement');
  observations.push('Native phase transitions replace joining/error announcements on connect and retry; playback levels retain the connected announcement.');
  await page.screenshot({ path: `${output}/native-desktop.png` });
  await page.locator('.call-options > summary').click(); await button('Pause call').click();
  await expectAnnouncement('Interview paused. Resume when you are ready.');
  if (await page.locator('.call-options').getAttribute('open') === null) await page.locator('.call-options > summary').click();
  await page.locator('.call-controls > button.button.secondary').filter({ hasText: /^Resume call$/ }).waitFor();
  await expectAnnouncement('Interview paused. Resume when you are ready.');
  const socketsBeforeResume = await page.evaluate(() => visualProbe.sockets.length);
  await page.locator('.call-controls > button.button.secondary').filter({ hasText: /^Resume call$/ }).click();
  await wait(() => page.evaluate(count => visualProbe.sockets.length === count + 1, socketsBeforeResume), 'Resume paused native call');
  await expectAnnouncement('Joining the call with Maya.');
  await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' })); await button('Mute microphone').waitFor();
  await expectAnnouncement('Connected with Maya. Speak anytime.');
  observations.push('Cancellation announces microphone off; muted avatar never claims listening, actual interviewer output still animates, and pause retains its explicit announcement.');
  // Exercise component destruction through app navigation, then sign-out.
  await button('End call').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  await button('View saved report').click();
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await button('Sign out of local workspace').click(); await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await participant().count(), 0); assert.equal(await activeVideos(), 0);
  assert.ok(await page.evaluate(() => visualProbe.micTracks.every(track => track.stopped)), 'Sign-out/navigation releases microphone tracks');
  assert.deepEqual(errors, [], 'No Angular or browser runtime errors'); assert.deepEqual(external, [], 'No external HTTP or real WebSocket requests');
  await writeFile(`${output}/evidence.json`, JSON.stringify({ passed: true, observations, guidedInterruption: { syntheticNeuralAndStt: true, prefixFrames: 8, prefixMilliseconds: 640, syntheticRecorderMilliseconds: 100, sampleRate: 24000, mergedWavBytes: joined.length, transcriptionRequests: transcriptions.length, submittedAnswers: submittedAnswers.length }, real: ['Angular app', 'canvas captureStream', 'video decode', 'video track lifecycle', 'OfflineAudioContext WAV decoder', 'candidate-activity helper and guided controller wiring'], synthetic: ['microphone and MediaRecorder PCM WAV fixture', 'neural detector FIFO results', 'STT text reply', 'Audio element and signed analyser sample graph', 'browser speech synthesis', 'native worklet playback levels', 'WebSocket', 'saved legacy native API record'], limitations: ['No physical microphone or speaker', 'No neural VAD accuracy or live inference/hosted-flow proof', 'Synthetic PCM recorder does not exercise real MediaRecorder WebM codec', 'No phoneme/viseme measurement', 'Chromium desktop with mobile viewport sizes only'] }, null, 2));
  console.log('Interviewer visual browser passed: guided default and automatic interruption plus saved legacy native decoded video follows output RMS, quiet/queued/disconnected remain still, audio-only/reduced-motion/failure/retry/pagehide/sign-out lifecycle and 320/390px.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(error); console.error('Runtime errors:', errors); console.error('Page:', (await page?.locator('body').innerText().catch(() => '') || '').slice(-3500)); console.error('Fixture:', logs.slice(-2000)); process.exitCode = 1;
} finally {
  await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
