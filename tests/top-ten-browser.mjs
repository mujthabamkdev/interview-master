import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';

// Build web first. Local deterministic fixture only: no hardware, inference or providers.
const port = Number(process.env.TOP_TEN_BROWSER_PORT || 4358);
const base = `http://127.0.0.1:${port}`, output = 'output/qa/top-ten';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/huru-browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', HURU_BROWSER_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', chunk => logs += chunk); server.stderr.on('data', chunk => logs += chunk);
const wait = async fn => { let error; for (let i = 0; i < 120; i++) { try { return await fn(); } catch (e) { error = e; await new Promise(resolve => setTimeout(resolve, 100)); } } throw error; };
const external = [], errors = [], checks = [];
const button = name => page.getByRole('button', { name, exact: true });
const overflow = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: horizontal overflow`);
let headers, mockNativeStart = false;
const api = async (path, method = 'GET', data) => { const response = await page.request.fetch(base + path, { method, headers, data }); assert.equal(response.status(), 200, await response.text()); return response.json(); };
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.ok(logs.includes('HURU_BROWSER_READY'), logs.slice(-2000)));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 320, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech' && route.request().method() === 'GET') {
      const service = { state: 'ready', reason: 'Synthetic local readiness', destination: 'companion', languages: ['en'] };
      return route.fulfill({ json: { ready: true, destination: 'companion', playback: 'browser', liveVoice: 'ready', capabilities: { version: 'voice-capabilities-v1', native: { ...service, voices: [{ id: 'NATF1', name: 'Synthetic native', description: 'Fixture', engine: 'personaplex' }], defaultVoiceId: 'NATF1' }, transcription: service, playback: { ...service, engine: 'browser' } } } });
    }
    if (mockNativeStart && url.pathname.endsWith('/live-voice') && route.request().method() === 'POST') return route.fulfill({ json: { ready: true } });
    if (mockNativeStart && url.pathname === '/api/interviews' && route.request().method() === 'POST') {
      const input = JSON.parse(route.request().postData());
      const response = await route.fetch({ postData: JSON.stringify({ ...input, liveVoice: false }) });
      const interview = await response.json();
      return route.fulfill({ response, json: { ...interview, liveVoice: true } });
    }
    if (url.pathname === '/api/native-labs') return route.fulfill({ json: { ready: false, exercises: {}, message: 'No runner in fixture' } });
    if (/\/speech\//.test(url.pathname)) return route.abort();
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await page.addInitScript(() => {
    window.__qa = { deviceRequests: 0, allowSyntheticCapture: false, sockets: [], stopped: 0, readbacks: [] };
    class SyntheticContext {
      sampleRate = 24000; currentTime = 0; state = 'running'; destination = {};
      audioWorklet = { addModule: async path => {
        const source = await (await fetch(path)).text();
        class SyntheticProcessor {
          port = { onmessage: null, postMessage: data => queueMicrotask(() => window.__qa.worklet.port.onmessage?.({ data })) };
        }
        new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', source)(SyntheticProcessor, (_name, processor) => { window.__qa.Processor = processor; }, 24000);
      } };
      resume() { return Promise.resolve(); } close() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect: node => node }; }
    }
    window.AudioContext = SyntheticContext;
    window.AudioWorkletNode = class {
      constructor(_context, _name, options) {
        window.__qa.worklet = this;
        this.processor = new window.__qa.Processor(options);
        this.port = { postMessage: data => this.processor.port.onmessage?.({ data }), close() {}, onmessage: null };
        window.__qa.render = async quanta => {
          for (let i = 0; i < quanta; i++) this.processor.process([], [[new Float32Array(128)]]);
          await Promise.resolve();
        };
      }
      connect() { return this; } disconnect() {}
    };
    window.WebSocket = class {
      static OPEN = 1; readyState = 1; binaryType = ''; bufferedAmount = 0; sequence = 0;
      constructor(url) {
        this.callId = new URL(url).searchParams.get('callId'); window.__qa.sockets.push(this);
        setTimeout(() => this.message({ type: 'ready', callId: this.callId, nextFrameSequence: 0, resumed: false }), 10);
      }
      message(event) { this.onmessage?.({ data: JSON.stringify(event) }); }
      send(value) {
        if (typeof value !== 'string') return;
        const event = JSON.parse(value);
        if (event.type === 'control') this.message({ type: 'state', phase: event.action === 'hold' ? 'holding' : 'listening', callId: this.callId, turnId: 'synthetic-turn', eventId: 'control-' + (++this.sequence), sequence: this.sequence, speakerId: 'interviewer' });
      }
      close() { this.readyState = 3; }
    };
    navigator.mediaDevices.getUserMedia = async () => {
      window.__qa.deviceRequests++;
      if (!window.__qa.allowSyntheticCapture) throw new Error('Hardware capture forbidden in deterministic fixture');
      const track = { enabled: true, stop() { window.__qa.stopped++; }, addEventListener() {} };
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
    speechSynthesis.getVoices = () => [{ name: 'Enhanced fixture voice', lang: 'en-US', localService: true }];
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    speechSynthesis.speak = utterance => { window.__qa.readbacks.push(utterance.text); utterance.onstart?.(); setTimeout(() => utterance.onend?.(), 10); };
  });
  await page.goto(base); await button('Unlock local workspace').click();
  await wait(async () => assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token'))));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };

  // Source-backed per-answer navigation must never auto-open correction work.
  await api('/qa/control', 'POST', { mode: 'complete' });
  await page.goto(base + '/#/interviews/report/huru-native');
  const review = page.getByRole('region', { name: 'Saved call review' }); await review.waitFor();
  await page.getByRole('combobox', { name: 'Review focus', exact: true }).selectOption('backend.idempotency.v1');
  await button('Review saved transcript').click();
  await wait(async () => assert.match(await review.innerText(), /assessment complete/));
  const before = await api('/qa/counts');
  const answers = page.getByRole('region', { name: 'Saved answer results' }).getByRole('button');
  assert.equal(await answers.count(), 3);
  assert.match(await answers.nth(0).innerText(), /prevent duplicate requests/);
  assert.match(await answers.nth(1).innerText(), /failure would you assert/);
  await answers.nth(0).focus(); await page.keyboard.press('Enter');
  await wait(async () => assert.equal(await page.evaluate(() => document.activeElement?.id), 'report-turn-huru-native:main'));
  assert.match(page.url(), /answer=huru-native(?::|%3A)main/);
  assert.equal(await page.locator('.report-transcript').getAttribute('open'), '');
  assert.equal(await page.locator('.exercise-modal').count(), 0, 'evidence selection does not open practice');
  await answers.nth(1).click();
  await wait(async () => assert.match(page.url(), /answer=huru-native(?::|%3A)followup/));
  await page.goBack();
  await wait(async () => assert.equal(await page.evaluate(() => document.activeElement?.id), 'report-turn-huru-native:main'));
  await page.reload(); await review.waitFor();
  await wait(async () => assert.equal(await page.evaluate(() => document.activeElement?.id), 'report-turn-huru-native:main'));
  const after = await api('/qa/counts');
  assert.equal(after.calls, before.calls); assert.equal(after.tasks.length, before.tasks.length); assert.equal(after.observations.length, before.observations.length);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await overflow(`report ${width}px enlarged text`);
    await page.screenshot({ path: `${output}/report-${width}.png`, fullPage: true });
  }
  checks.push('Per-answer evidence, keyboard focus, URL/back/reload, no duplicate assessment or correction auto-open; 320/390px enlarged text.');

  await page.goto(base + '/#/today');
  await button('Start an interview').click(); await page.locator('.interview-modal').waitFor();
  await page.getByRole('region', { name: 'Selected interview setup' }).waitFor();
  assert.equal(await page.evaluate(() => window.__qa.deviceRequests), 0, 'setup summary never captures');
  await overflow('setup 390px');
  await page.screenshot({ path: `${output}/setup-390.png`, fullPage: true });
  checks.push('Setup summary is visible before capture.');

  const setup = page.getByRole('region', { name: 'Selected interview setup' });
  assert.match(await setup.innerText(), /Target role[\s\S]*Backend Engineer/);
  assert.match(await setup.innerText(), /Company[\s\S]*Not supplied/);
  assert.match(await setup.innerText(), /Skill focus/);
  mockNativeStart = true;
  await page.evaluate(() => { window.__qa.allowSyntheticCapture = true; });
  await button('Start interview').click();
  await wait(async () => assert.equal(await page.evaluate(() => window.__qa.sockets.length), 1));
  const question = 'Beginning of the complete question. ' + 'Describe the decision and its evidence. '.repeat(30) + 'End of the complete question?';
  const fullQuestion = page.getByRole('region', { name: 'Full interviewer question' });
  const beforeCaption = await fullQuestion.locator('p').innerText();
  await page.evaluate(text => {
    const socket = window.__qa.sockets[0];
    for (let frameSequence = 0; frameSequence < 4; frameSequence++) {
      socket.message({ type: 'playback-frame', callId: socket.callId, turnId: 'synthetic-turn', eventId: 'frame-' + frameSequence, sequence: ++socket.sequence, speakerId: 'interviewer', frameSequence,
        ...(frameSequence === 0 ? { caption: { text, utteranceStartMs: 0, sourceStartMs: 0, sourceEndMs: 80 } } : {}) });
      socket.onmessage?.({ data: new ArrayBuffer(3840) });
    }
  }, question);
  assert.equal(await fullQuestion.locator('p').innerText(), beforeCaption, 'queued PCM never reveals unheard caption text');
  await page.evaluate(() => window.__qa.render(1));
  await wait(async () => assert.equal(await fullQuestion.locator('p').innerText(), question));
  for (const name of ['Captions', 'Repeat question', 'Thinking time', 'Pause call', 'Type instead', 'End call']) {
    assert.ok(await button(name).isVisible(), name + ' stays visible without overflow');
    assert.equal(await button(name).evaluate(element => Boolean(element.closest('details'))), false);
  }
  const beforeRepeat = await api('/qa/counts');
  await button('Repeat question').click();
  await wait(async () => assert.deepEqual(await page.evaluate(() => window.__qa.readbacks), [question]));
  assert.equal(await fullQuestion.locator('p').innerText(), question);
  await button('Keep going').click(); await button('Thinking time').waitFor();
  const afterRepeat = await api('/qa/counts');
  assert.equal(afterRepeat.calls, beforeRepeat.calls); assert.equal(afterRepeat.observations.length, beforeRepeat.observations.length); assert.equal(afterRepeat.tasks.length, beforeRepeat.tasks.length);
  await button('Thinking time').focus(); await page.keyboard.press('Enter');
  await button('Keep going').waitFor();
  await button('Keep going').click(); await button('Thinking time').waitFor();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await overflow(`call ${width}px enlarged text`);
    assert.equal(await fullQuestion.locator('p').innerText(), question);
    await fullQuestion.locator('p').evaluate(element => element.scrollIntoView({ block: 'end' }));
    const questionEndVisible = await fullQuestion.locator('p').evaluate(element => { const range = document.createRange(); const text = element.firstChild; range.setStart(text, text.textContent.length - 1); range.setEnd(text, text.textContent.length); const end = range.getBoundingClientRect(); const footer = document.querySelector('.call-footer, .interview-dock'); return { bottom: end.bottom, top: end.top, footerTop: footer?.getBoundingClientRect().top ?? innerHeight, height: innerHeight }; });
    assert.ok(questionEndVisible.top >= 0 && questionEndVisible.bottom <= Math.min(questionEndVisible.height, questionEndVisible.footerTop), JSON.stringify(questionEndVisible));
    await page.screenshot({ path: `${output}/call-${width}.png`, fullPage: true });
  }
  await button('Type instead').click();
  await page.locator('#answer').waitFor();
  assert.ok(await page.evaluate(() => window.__qa.stopped > 0), 'Type instead releases synthetic microphone');
  checks.push('Full native question over 600 characters; visible safe controls; exact-question readback without new evidence; keyboard hold/resume; Type instead cleanup at 320/390px.');

  await page.goto(base + '/#/today');
  await page.getByText('Activity dates and minutes', { exact: true }).click();
  const activity = page.getByRole('list', { name: 'Daily practice minutes' });
  assert.equal(await activity.getByRole('listitem').count(), 7);
  assert.match(await activity.innerText(), /\w+, \d+ \w+: \d+ minutes/);
  assert.equal(await activity.evaluate(element => Boolean(element.closest('[role="img"]'))), false);
  await overflow('activity dates and minutes');
  checks.push('Activity dates/minutes are a seven-day text list outside image semantics.');

  // Catalog exposure is persisted before question text can be selected.
  await page.goto(base + '/#/learning/library');
  await button('Build a question set / target packet').click();
  await page.getByLabel('Packet name', { exact: true }).fill('Fixture saved software target');
  await page.getByLabel('Role', { exact: true }).fill('Software Developer');
  await page.getByLabel('Company', { exact: true }).fill('Fixture Company');
  const catalog = page.getByRole('region', { name: 'Practice question catalog' });
  await page.getByLabel('Search questions, roles and skills').fill('software');
  await page.getByLabel('Filter stage').selectOption('technical');
  await page.getByLabel('Attempt history').selectOption('unattempted');
  assert.equal(await catalog.locator('article').count(), 0);
  await button('Show matching questions').click();
  await wait(async () => assert.ok(await catalog.locator('article').count() > 0));
  await catalog.getByRole('button', { name: 'Save favorite', exact: true }).first().click();
  await catalog.getByRole('button', { name: 'Add to ordered questions', exact: true }).first().click();
  await catalog.getByRole('button', { name: 'Add to ordered questions', exact: true }).nth(1).click();
  const firstQuestion = await page.getByLabel('Question 1', { exact: true }).inputValue();
  const secondQuestion = await page.getByLabel('Question 2', { exact: true }).inputValue();
  await page.getByRole('checkbox', { name: 'I reviewed this target context, stages and questions.' }).check();
  await button('Save reviewed packet').click();
  await button('Review / edit packet').waitFor();
  await button('Review / edit packet').click();
  assert.equal(await page.getByLabel('Question 1', { exact: true }).inputValue(), firstQuestion);
  await button('Move question 2 up').click();
  assert.equal(await page.getByLabel('Question 1', { exact: true }).inputValue(), secondQuestion);
  await page.getByText('Saved favorites and version status', { exact: true }).click();
  assert.match(await catalog.innerText(), /current version/);
  await page.getByRole('checkbox', { name: 'I reviewed this target context, stages and questions.' }).check();
  await button('Save reviewed packet').click();
  await button('Review / edit packet').waitFor();
  const savedPacket = (await api('/api/target-packets?includeArchived=true')).packets.find(item => item.name === 'Fixture saved software target');
  assert.equal(savedPacket.questions[0].text, secondQuestion);
  assert.equal(savedPacket.favorites.length, 1);
  await button('Archive selected packet').click();
  await page.goto(base + '/#/learning/library');
  await page.getByText('Archived targets', { exact: true }).click();
  await button('Restore Fixture saved software target').click();
  await page.getByLabel('Plan target').selectOption(savedPacket.id);
  await button('Preview plan for target').click();
  const plan = page.getByRole('region', { name: 'Target plan preview' });
  await plan.waitFor();
  assert.match(await plan.innerText(), /Software Developer/);
  assert.match(await plan.innerText(), /Fixture saved software target/);
  let releasePlan;
  await page.route('**/api/learning-plan?*', async route => {
    await new Promise(resolve => { releasePlan = resolve; });
    await route.continue();
  });
  await button('Preview plan for target').click();
  await wait(async () => assert.equal(typeof releasePlan, 'function'));
  await page.getByLabel('Plan target').selectOption('');
  releasePlan();
  await button('Preview plan for target').waitFor();
  assert.equal(await plan.count(), 0, 'late plan response cannot replace the newly selected target');
  await page.unroute('**/api/learning-plan?*');
  await overflow('saved target workspace');
  await page.screenshot({ path: `${output}/targets-390.png`, fullPage: true });
  checks.push('Software synonym catalog with combined filters, exposure-before-display, favorites, saved order/reorder, archive/restore, frozen target preview and stale-response rejection.');

  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, confirmed: false });
  await page.goto(base + '/#/today');
  await page.reload();
  const introduction = page.getByRole('region', { name: 'Spoken introduction' });
  await introduction.waitFor();
  const requestsBeforeType = await page.evaluate(() => window.__qa.deviceRequests);
  await introduction.getByRole('button', { name: 'Type', exact: true }).focus(); await page.keyboard.press('Enter');
  await page.getByRole('region', { name: 'Introduction typing recovery' }).waitFor();
  assert.equal(await page.evaluate(() => window.__qa.deviceRequests), requestsBeforeType, 'Typing introduction never captures');
  checks.push('Onboarding Type is keyboard-reachable before capture and opens the typed draft.');


  assert.deepEqual(external, [], 'External requests are forbidden'); assert.deepEqual(errors, [], 'No browser runtime errors');
  await writeFile(`${output}/result.json`, JSON.stringify({ checks, external, errors, limitations: ['Synthetic local browser only; physical devices and assistive technology not evaluated.'] }, null, 2));
  console.log(checks.join('\n'));
} catch (error) {
  if (page) { await writeFile(`${output}/failure.txt`, await page.locator('body').innerText()); await page.screenshot({ path: `${output}/failure.png`, fullPage: true }); }
  throw error;
} finally {
  await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
}
