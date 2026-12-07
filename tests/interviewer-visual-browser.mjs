import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Real Angular/canvas capture/video decoding. Only the call audio/transport is synthetic.
// No physical devices, model inference, external assets, or hosted services.
const port = Number(process.env.INTERVIEWER_VISUAL_PORT || 4464), base = `http://127.0.0.1:${port}`;
const output = process.env.INTERVIEWER_VISUAL_OUTPUT || 'output/mc04-11/interviewer-visual';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', value => logs += value); server.stderr.on('data', value => logs += value);
const errors = [], external = [], observations = [];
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
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: true, liveVoice: 'ready', destination: 'companion', message: 'Synthetic local voice fixture.' } });
    return route.continue();
  });
  await context.routeWebSocket('**/*', socket => { external.push('unexpected real socket'); socket.close(); });
  await context.addInitScript(() => {
    const probe = window.visualProbe = { sockets: [], worklets: [], videoTracks: [], micTracks: [], micRequests: 0, failCapture: false };
    const capture = HTMLCanvasElement.prototype.captureStream;
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      if (probe.failCapture) throw new Error('Synthetic capture failure');
      const stream = capture.apply(this, args); probe.videoTracks.push(...stream.getVideoTracks()); return stream;
    };
    window.AudioContext = class {
      state = 'running'; sampleRate = 24000; destination = {}; audioWorklet = { addModule: async () => {} };
      resume() { return Promise.resolve(); } close() { this.state = 'closed'; return Promise.resolve(); }
      createMediaStreamSource() { return { connect(node) { return node; } }; }
    };
    window.AudioWorkletNode = class {
      constructor() { probe.worklets.push(this); this.queuedFrames = 0; this.port = { onmessage: null, postMessage: data => { if (data instanceof ArrayBuffer) this.queuedFrames++; }, close() {} }; }
      connect() { return this; } disconnect() {}
      emit(data) { this.port.onmessage?.({ data }); }
    };
    window.WebSocket = class {
      static OPEN = 1; readyState = 1; bufferedAmount = 0;
      constructor() { probe.sockets.push(this); }
      send() {} close() { this.readyState = 3; }
      event(data) { this.onmessage?.({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) }); }
      disconnect() { this.readyState = 3; this.onclose?.(); }
    };
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (constraints.video !== false) throw new Error('Camera requests forbidden');
      probe.micRequests++;
      const track = { enabled: true, stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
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
    const response = await route.fetch({ postData: JSON.stringify({ ...route.request().postDataJSON(), liveVoice: false }) });
    assert.equal(response.status(), 200); const record = await response.json();
    return route.fulfill({ response, json: { ...record, liveVoice: true } });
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
  await button('Start interview').click();
  await wait(() => page.evaluate(() => visualProbe.sockets.length === 1), 'Native transport created');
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
  await page.getByText('What decision did you own?', { exact: true }).waitFor(); await mouth(0);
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
  await button('Mute microphone').waitFor(); await button('Show AI interviewer').click(); await videoReady();
  assert.equal(await page.evaluate(() => visualProbe.micRequests), micCount, 'Visual recreation does not request microphone again');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByText('Static portrait · reduced motion', { exact: true }).waitFor(); assert.equal(await activeVideos(), 0);
  await activity(true, .9); await mouth(0); await page.screenshot({ path: `${output}/reduced-motion.png` });
  await page.emulateMedia({ reducedMotion: 'no-preference' }); await videoReady();
  await page.evaluate(() => { visualProbe.failCapture = true; document.querySelector('app-interviewer-visual video').dispatchEvent(new Event('error')); });
  await button('Retry avatar').click(); await page.getByText('Animated avatar unavailable. Audio can continue.', { exact: true }).waitFor(); assert.equal(await activeVideos(), 0);
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), false, 'Avatar failure leaves the call microphone running');
  await page.evaluate(() => { visualProbe.failCapture = false; }); await button('Retry avatar').click(); await videoReady();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  assert.equal(await activeVideos(), 0, 'Pagehide stops video capture');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow'))); await videoReady();
  if (await button('Join call').isVisible()) { await button('Join call').click(); await wait(() => page.evaluate(() => visualProbe.sockets.at(-1).readyState === 1), 'Join after pagehide'); await page.evaluate(() => visualProbe.sockets.at(-1).event({ type: 'ready' })); await button('Mute microphone').waitFor(); }
  const socketsBeforeReconnect = await page.evaluate(() => visualProbe.sockets.length);
  await page.evaluate(() => visualProbe.sockets.at(-1).disconnect()); await button('Reconnect voice').waitFor(); await mouth(0);
  await expectAnnouncement('The live call disconnected. Reconnect or continue by typing.');
  assert.equal(await participant().getAttribute('data-speaking'), 'false', 'Disconnected call cannot claim speech');
  assert.equal(await page.evaluate(() => visualProbe.micTracks.at(-1).stopped), true);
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
  await page.locator('.call-options > summary').click();
  await page.locator('.call-options').getByRole('button', { name: 'Resume call', exact: true }).waitFor();
  await expectAnnouncement('Interview paused. Resume when you are ready.');
  const socketsBeforeResume = await page.evaluate(() => visualProbe.sockets.length);
  await page.locator('.call-options').getByRole('button', { name: 'Resume call', exact: true }).click();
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
  await writeFile(`${output}/evidence.json`, JSON.stringify({ passed: true, observations, real: ['Angular app', 'canvas captureStream', 'video decode', 'video track lifecycle'], synthetic: ['microphone', 'AudioContext', 'worklet playback levels', 'WebSocket', 'interview response'], limitations: ['No physical microphone or speaker', 'No live inference or hosted flow', 'No phoneme/viseme measurement', 'Chromium desktop with mobile viewport sizes only'] }, null, 2));
  console.log('Interviewer visual browser passed: decoded video follows output RMS, quiet/queued/disconnected remain still, audio-only/reduced-motion/failure/retry/pagehide/sign-out lifecycle and 320/390px.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(error); console.error('Page:', (await page?.locator('body').innerText().catch(() => '') || '').slice(-3500)); console.error('Fixture:', logs.slice(-2000)); process.exitCode = 1;
} finally {
  await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
