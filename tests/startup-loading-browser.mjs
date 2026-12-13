import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Local in-memory fixture; no live provider or microphone. Optional isolated build root.
const port = Number(process.env.STARTUP_LOADING_PORT || 4381), base = `http://127.0.0.1:${port}`;
const output = process.env.STARTUP_LOADING_SCREENSHOT_DIR || '/private/tmp/interview-master-startup-loading';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '', browser;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  await mkdir(output, { recursive: true });
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100 || server.exitCode !== null) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  const errors = [], external = [], held = [];
  let starts = 0, failNext = false, transcriptionRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(url.origin); return route.abort(); }
    if (url.pathname === '/api/interviews' && request.method() === 'POST') {
      assert.equal(request.postDataJSON().liveVoice, undefined, 'This suite holds guided AI startup; native startup recovery is covered by browser smoke.');
      starts++;
      if (failNext) return route.fulfill({ status: 503, json: { error: 'Synthetic provider connection unavailable.' } });
      return new Promise(resolve => held.push(async () => { try { await route.fulfill({ status: 503, json: { error: 'Late cancelled response.' } }); } catch {} finally { resolve(); } }));
    }
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: true, destination: 'companion', playback: 'piper', voices: [{ id: 'joe', name: 'Joe', description: 'Natural voice', engine: 'piper' }], defaultVoiceId: 'joe', capabilities: { native: { state: 'unavailable', reason: 'Synthetic' }, transcription: { state: 'ready', reason: 'Synthetic' }, playback: { state: 'ready', engine: 'piper', reason: 'Synthetic' } }, message: 'Synthetic guided fixture.' } });
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    const root = process.env.STARTUP_LOADING_WEB_ROOT;
    if (root && !url.pathname.startsWith('/api/')) {
      const path = url.pathname === '/' || !url.pathname.split('/').at(-1).includes('.') ? 'index.html' : url.pathname.slice(1);
      assert.ok(!path.includes('..'));
      const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', ico: 'image/x-icon' };
      try { return route.fulfill({ body: await readFile(`${root}/${path}`), contentType: types[path.split('.').at(-1)] || 'application/octet-stream' }); }
      catch { return route.fulfill({ status: 404, body: '' }); }
    }
    return route.fallback();
  });
  await page.addInitScript(() => {
    window.__microphoneRequests = 0;
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { window.__microphoneRequests++; throw new Error('No device should start while waiting.'); } });
  });
  await page.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  page.on('request', request => { if (request.url().includes('/api/speech/transcribe')) transcriptionRequests++; });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.interviewer-home').waitFor();
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const headers = { authorization: `Bearer ${token}` };
  const profile = await (await page.request.get(base + '/api/profile', { headers })).json();
  const saved = await page.request.put(base + '/api/profile', { headers, data: { ...profile, name: 'Startup Fixture', role: 'Backend engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true } });
  assert.equal(saved.status(), 200);
  await page.reload();
  await page.getByRole('button', { name: /Technical interview/ }).click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  // Guided work-sample rounds still generate an opening question before capture.
  // Native rounds now have a separate local warm-up status and explicit recovery.
  await button('Interview options').click();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.interviewer-settings').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await button('Continue').click();
  await button('Start interview').click();
  const progress = page.locator('.session-start-progress');
  await progress.waitFor();
  assert.equal(await button('Starting interview…').isDisabled(), true);
  assert.match(await progress.getByRole('status').innerText(), /Preparing your opening question|preparing the opening question/);
  assert.equal(await progress.locator('.auth-spinner').isVisible(), true);
  assert.match(await progress.locator('.auth-spinner').evaluate(el => getComputedStyle(el).animationName), /auth-spin/);
  await page.waitForTimeout(16000);
  assert.match(await progress.getByRole('status').innerText(), /Still waiting|Still preparing/);
  await page.waitForTimeout(30000);
  assert.match(await progress.getByRole('status').innerText(), /longer than usual/);
  assert.equal(starts, 1, 'Elapsed feedback never retries automatically.');
  await page.screenshot({ path: `${output}/desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await progress.locator('.auth-spinner').evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.screenshot({ path: `${output}/mobile.png`, fullPage: true });
  const cancelBox = await button('Cancel startup').boundingBox();
  assert.ok(cancelBox && cancelBox.x >= 0 && cancelBox.x + cancelBox.width <= 391 && cancelBox.y + cancelBox.height <= 845, 'Cancel remains reachable on mobile.');
  await button('Cancel startup').click();
  await progress.waitFor({ state: 'detached' });
  assert.equal(await button('Start interview').isEnabled(), true);
  failNext = true;
  await button('Start interview').click();
  await page.locator('.setup-footer [role=alert]').waitFor();
  assert.match(await page.locator('.setup-footer [role=alert]').innerText(), /Synthetic provider connection unavailable/);
  assert.equal(await progress.count(), 0);
  for (const release of held) await release();
  await page.waitForTimeout(1000);
  assert.match(await page.locator('.setup-footer [role=alert]').innerText(), /Synthetic provider connection unavailable/, 'Late cancelled responses do not overwrite a retry.');
  assert.equal(starts, 2);
  assert.equal(transcriptionRequests, 0);
  assert.equal(await page.evaluate(() => window.__microphoneRequests), 0, 'Pending, cancelled and failed startup never requests a microphone.');
  await page.locator('.setup-footer').getByRole('button', { name: 'AI settings', exact: true }).click();
  await page.getByRole('heading', { name: 'AI & voice', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log('PASS guided startup: delayed status, elapsed guidance, mobile/reduced motion, cancellation, failure/retry and connection recovery. No microphone or external requests.');
} catch (error) { console.error(logs); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); if (server.exitCode === null) await once(server, 'exit'); }
