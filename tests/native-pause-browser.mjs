import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

// Requires current npm run build:web. Tests preferences, never actual speech timing.
const port = Number(process.env.NATIVE_PAUSE_BROWSER_PORT || 4361);
const base = `http://127.0.0.1:${port}`, output = 'output/qa/native-pause';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/native-pause-browser-server.ts'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', NATIVE_PAUSE_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '', browser, page, headers;
server.stdout.on('data', chunk => logs += chunk); server.stderr.on('data', chunk => logs += chunk);
const wait = async fn => { let error; for (let i = 0; i < 150; i++) { try { return await fn(); } catch (e) { error = e; await new Promise(resolve => setTimeout(resolve, 100)); } } throw error; };
const button = name => page.getByRole('button', { name, exact: true });
const select = () => page.getByRole('combobox', { name: 'Pause before interviewer responds', exact: true });
const api = async (path, method = 'GET', data) => { const response = await page.request.fetch(base + path, { method, headers, data }); assert.equal(response.status(), 200, await response.text()); return response.json(); };
const external = [], media = [], errors = [];
// A geometric check of the current viewport and clipping ancestors, with no scrolling.
const exposed = async locator => assert.equal(await locator.evaluate(node => {
  let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
  const bounds = node.getBoundingClientRect();
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent), box = parent.getBoundingClientRect();
    if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX)) { left = Math.max(left, box.left + parent.clientLeft); right = Math.min(right, box.left + parent.clientLeft + parent.clientWidth); }
    if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY)) { top = Math.max(top, box.top + parent.clientTop); bottom = Math.min(bottom, box.top + parent.clientTop + parent.clientHeight); }
  }
  left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom);
  if (right - left < Math.min(bounds.width, 40) || bottom - top < Math.min(bounds.height, 20)) return false;
  const front = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return front === node || node.contains(front);
}), true, 'Preference is exposed in the actual clipped viewport.');
const overflow = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No horizontal page overflow.');
const keyboardReach = async locator => { for (let i = 0; i < 100; i++) { await page.keyboard.press('Tab'); if (await locator.evaluate(node => node === document.activeElement)) return; } assert.fail('Preference is not keyboard reachable.'); };
const open = async () => { await page.goto(base + '/#/interviews'); await button('Start an interview').click(); await select().waitFor(); };
const chooseFormat = async value => { await button('Interview options').click(); await page.locator(`input[name="interview-format"][value="${value}"]`).check(); await button('Continue').click(); };
const roomPreference = () => page.locator('.call-controls > p').filter({ hasText: /^Pause before interviewer responds:/ });
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.ok(logs.includes('NATIVE_PAUSE_BROWSER_READY'), logs.slice(-2000)));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 320, height: 850 }, serviceWorkers: 'block' }); page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech' && route.request().method() === 'GET') {
      const service = { state: 'ready', reason: 'Synthetic ready; no audio execution.', languages: ['en'], destination: 'companion' };
      return route.fulfill({ json: { ready: true, destination: 'companion', playback: 'browser', liveVoice: 'ready', capabilities: { version: 'voice-capabilities-v1', native: { ...service, voices: [{ id: 'NATF1', name: 'Female voice 2', description: 'Natural female voice 2', engine: 'personaplex' }], defaultVoiceId: 'NATF1' }, transcription: service, playback: { ...service, engine: 'browser' } } } });
    }
    if (/\/api\/interviews\/[^/]+\/live-voice$/.test(url.pathname) && route.request().method() === 'POST') return route.continue();
    if (/\/speech\/|\/live-voice/.test(url.pathname)) { media.push(url.pathname); return route.abort(); }
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => { media.push('websocket:' + socket.url()); socket.close(); });
  await page.addInitScript(() => {
    window.__qaDenied = 0;
    navigator.mediaDevices.getUserMedia = async () => { window.__qaDenied++; throw new DOMException('Synthetic microphone denial; no hardware access.', 'NotAllowedError'); };
    navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('Display hardware forbidden.'); };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { throw new Error('Recognition forbidden.'); } };
    speechSynthesis.speak = () => { throw new Error('Playback forbidden.'); };
  });
  await page.goto(base); await button('Unlock local workspace').click();
  await wait(async () => assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token'))));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Synthetic Pause Candidate', role: 'Backend Engineer', stack: ['TypeScript'], confirmed: true, targetDate: '2027-06-01', weeklyHours: 5 });
  await page.reload();
  for (const [width, preset] of [[320, 3000], [390, 6000]]) {
    await page.setViewportSize({ width, height: 850 });
    await open();
    assert.deepEqual(await select().locator('option').allTextContents(), ['Standard (1.44 seconds)', '3 seconds', '6 seconds']);
    assert.equal(await select().locator('option:checked').innerText(), 'Standard (1.44 seconds)', 'Opening a new round resets the prior preference.');
    await keyboardReach(select()); await exposed(select());
    await select().selectOption({ label: `${preset / 1000} seconds` });
    await overflow(); await page.screenshot({ path: `${output}/setup-${width}.png`, fullPage: false });
    const created = page.waitForResponse(response => response.url() === base + '/api/interviews' && response.request().method() === 'POST');
    await button('Start interview').click();
    const response = await created; assert.equal(response.status(), 200, await response.text());
    assert.equal(response.request().postDataJSON().nativeCandidatePauseMs, preset);
    assert.equal(response.request().postDataJSON().liveVoice, true);
    const saved = await response.json();
    assert.equal(saved.nativeCandidatePauseMs, preset); assert.equal((await api(`/api/interviews/${saved.id}`)).nativeCandidatePauseMs, preset);
    await roomPreference().waitFor(); assert.match(await roomPreference().innerText(), new RegExp(`${preset / 1000} seconds minimum quiet wait`));
    assert.equal(await select().count(), 0, 'The saved round preference is read-only.');
    await wait(async () => assert.ok(await page.evaluate(() => window.__qaDenied > 0)));
    assert.match(await page.locator('body').innerText(), /Allow microphone access to join the call, or continue by typing\./);
    await page.reload(); await roomPreference().waitFor();
    assert.match(await roomPreference().innerText(), new RegExp(`${preset / 1000} seconds minimum quiet wait`));
    assert.equal(await select().count(), 0);
    // Keyboard navigation intentionally reveals the call controls like a real user;
    // visibility is then checked without a scrollIntoView or screenshot side effect.
    await keyboardReach(button('Pause call')); await exposed(roomPreference());
    await overflow(); await page.screenshot({ path: `${output}/resumed-${width}.png`, fullPage: false });
    await button('Pause call').click(); const resume = page.locator('.call-controls > button.secondary').filter({ hasText: /^Resume call$/ }); await resume.waitFor();
    await resume.click(); await roomPreference().waitFor();
    assert.equal((await api(`/api/interviews/${saved.id}`)).nativeCandidatePauseMs, preset);
    await open();
    assert.equal(await select().locator('option:checked').innerText(), 'Standard (1.44 seconds)');
    await chooseFormat('guided'); assert.equal(await select().count(), 0, 'Guided voice hides native pause.');
    await chooseFormat('text'); assert.equal(await select().count(), 0, 'Text hides native pause.');
    await overflow();
  }
  assert.deepEqual(external, []); assert.deepEqual(media, []); assert.deepEqual(errors, []);
  assert.equal((await api('/qa/counts')).forbiddenCalls, 0);
  console.log('PASS native pause: 320/390 setup, 3000/6000 real API persistence, reload/resume read-only value, new-round 1440 reset, guided/text exclusion; no inference or hardware.');
} catch (error) {
  console.error(error);
  if (page) { await page.screenshot({ path: `${output}/failure.png`, fullPage: false }).catch(() => {}); console.error((await page.locator('body').innerText().catch(() => '')).slice(-7000)); }
  console.error(logs.slice(-3000)); process.exitCode = 1;
} finally {
  await browser?.close(); server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
}
