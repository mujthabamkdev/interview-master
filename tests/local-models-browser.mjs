import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Real frontend, isolated browser and in-memory vault. All model operations are intercepted:
// no real runtime, downloads, devices, provider accounts, or inference are used.
// npm run build:web && node tests/local-models-browser.mjs
const port = Number(process.env.LOCAL_MODELS_PORT || 4387);
const base = `http://127.0.0.1:${port}`;
const webRoot = process.env.LOCAL_MODELS_WEB_ROOT || 'dist/web/browser';
const output = process.env.LOCAL_MODELS_SCREENSHOT_DIR || '/private/tmp/interview-master-local-models';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
const wait = async check => {
  let last;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { return await check(); } catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw last;
};
const installed = { id: 'opaque-installed-42', name: 'Existing personal model', sizeBytes: 2e9, quality: 'unverified' };
const downloadedId = 'opaque-downloaded-77';
const candidate = { id: 'qwen3:8b', name: 'Qwen3 8B', downloadBytes: 5e9, minimumMemoryBytes: 12 * 1024 ** 3, installed: false, quality: 'failed', message: 'Qwen3 8B failed the interview quality checks. Experimental use only.' };
let status = { runtime: 'running', message: 'Synthetic local runtime available.', models: [installed], catalog: [candidate] };
const localProvider = { id: 'local', name: 'Local models', installed: true, ready: true, models: [installed.id], message: 'Runtime available; quality unverified.' };
const external = [], errors = [], starts = [], setupRequests = [], hostedLocalRequests = [];
let pollRequests = 0, releaseProviderCheck, holdProviderCheck = 'codex';
const providerChecks = [];
const installRoutes = async (target, origin, remote = false) => {
  target.on('pageerror', error => errors.push(error.message));
  await target.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { external.push(request.url()); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname.startsWith('/api/local-models')) {
      if (remote) { hostedLocalRequests.push(request.url()); return route.fulfill({ status: 403, json: { error: 'Hosted page must not access local models.' } }); }
      if (request.method() === 'POST') {
        setupRequests.push(request.postDataJSON());
        status = { ...status, job: { id: `job-${setupRequests.length}`, modelId: candidate.id, state: 'downloading', message: 'Synthetic download in progress.', completedBytes: 1e9, totalBytes: 5e9 } };
      } else if (request.method() === 'DELETE') {
        setupRequests.push({ cancel: true });
        status = { ...status, job: { ...status.job, state: 'cancelled', message: 'Synthetic download cancelled.' } };
      } else if (url.pathname.endsWith('/setup')) pollRequests++;
      return route.fulfill({ json: status });
    }
    if (url.pathname === '/api/providers') return route.fulfill({ json: [localProvider, { id: 'codex', name: 'Codex', ready: true, installed: true, models: [], message: 'Synthetic CLI.' }, { id: 'antigravity', name: 'Antigravity', ready: true, installed: true, models: [], message: 'Synthetic CLI.' }] });
    if (url.pathname === '/api/providers/codex/check') {
      providerChecks.push('codex');
      if (holdProviderCheck === 'codex') {
        holdProviderCheck = undefined;
        await new Promise(resolve => { releaseProviderCheck = resolve; });
        releaseProviderCheck = undefined;
      }
      return route.fulfill({ json: { id: 'codex', name: 'Codex', ready: true, installed: true, models: [], message: 'Synthetic availability check completed.' } });
    }
    if (url.pathname === '/api/providers/local/check') {
      providerChecks.push('local');
      if (holdProviderCheck === 'local') {
        holdProviderCheck = undefined;
        await new Promise(resolve => { releaseProviderCheck = resolve; });
        releaseProviderCheck = undefined;
      }
      return route.fulfill({ json: localProvider });
    }
    if (url.pathname === '/api/speech') return route.fulfill({ json: speechReadiness() });
    if (url.pathname === '/api/interviews' && request.method() === 'POST') {
      starts.push(request.postDataJSON());
      return route.fulfill({ status: 503, json: { error: 'Synthetic interview start captured.' } });
    }
    if (url.pathname.startsWith('/api/')) {
      // Even the synthetic hosted origin forwards solely to our in-memory fixture.
      const response = await route.fetch({ url: base + url.pathname + url.search });
      if (url.pathname === '/api/config' && remote) return route.fulfill({ json: { ...await response.json(), deployment: 'remote' } });
      return route.fulfill({ response });
    }
    const path = url.pathname === '/' || !url.pathname.split('/').at(-1).includes('.') ? 'index.html' : url.pathname.slice(1);
    assert.ok(!path.includes('..'));
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', ico: 'image/x-icon' };
    try { return route.fulfill({ body: await readFile(`${webRoot}/${path}`), contentType: types[path.split('.').at(-1)] || 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await target.routeWebSocket('**/*', socket => { external.push(socket.url()); socket.close(); });
  await target.addInitScript(() => {
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { throw new Error('Devices disabled in local model fixture.'); } });
  });
};
const button = name => page.getByRole('button', { name, exact: true });
const chooseLocal = async target => {
  await target.locator('#settings-provider [data-provider="local"]').click();
};
const settings = async () => {
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await chooseLocal(page);
  await page.getByLabel('Use an installed model', { exact: true }).waitFor();
};
const startInterview = async (model, blocked = false) => {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Today', exact: true }).click();
  await button('Start an interview').click();
  await button('Interview options').click();
  await page.locator('.advanced-setup > summary').click();
  await page.getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await button('Continue').click();
  if (blocked === 'cli') {
    assert.equal(await button('Start interview').isEnabled(), true, 'A ready CLI can start guided practice with no Ollama model selected.');
    assert.equal(await page.locator('.start-blocker').count(), 0);
    assert.equal(starts.length, 0, 'CLI availability is verified without sending an inference request.');
    await button('Back to workspace').click();
    return;
  }
  if (blocked) {
    await page.getByText('Choose an installed local model.', { exact: true }).waitFor();
    assert.equal(await button('Start interview').count(), 0); assert.ok(await button('AI settings').isEnabled());
    assert.equal(starts.length, 0, 'An absent or stale local model selection never starts inference.');
    await button('Back to workspace').click();
    return;
  }
  await button('Start interview').click();
  await page.locator('.setup-footer [role=alert]').filter({ hasText: 'Synthetic interview start captured.' }).waitFor();
  assert.equal(starts.at(-1).provider, 'local');
  assert.equal(starts.at(-1).model, model, 'The displayed model name must not replace its opaque model ID.');
  await button('Back to workspace').click();
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.equal((await fetch(base + '/api/health')).status, 200));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  await installRoutes(page, base);
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.interviewer-home').waitFor();
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const headers = { authorization: `Bearer ${token}` };
  const profile = await (await page.request.get(base + '/api/profile', { headers })).json();
  assert.equal((await page.request.put(base + '/api/profile', { headers, data: { ...profile, name: 'Local Model QA', role: 'Backend engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true } })).status(), 200);
  await page.reload();
  for (const modelId of ['', 'opaque-stale-model']) {
    await page.evaluate(modelId => { sessionStorage.setItem('im-provider', 'local'); sessionStorage.setItem('im-local-model', modelId); }, modelId);
    await page.reload();
    await startInterview(undefined, true);
  }
  for (const providerId of ['codex', 'antigravity']) {
    await page.evaluate(providerId => { sessionStorage.setItem('im-provider', providerId); sessionStorage.setItem('im-local-model', ''); }, providerId);
    await page.reload();
    await startInterview(undefined, 'cli');
  }
  await settings();
  assert.deepEqual(setupRequests, [], 'Opening AI settings never starts, downloads or cancels an Ollama model.');
  await page.getByRole('heading', { name: 'Optional offline AI', exact: true }).waitFor();
  const optionalModels = page.locator('.local-model-alternative');
  assert.match(await optionalModels.innerText(), /optional|Codex|Antigravity/i, 'Offline models are described as an optional path.');
  await optionalModels.getByText(candidate.message, { exact: true }).waitFor();
  assert.ok((await optionalModels.locator('.local-model-download').innerText()).includes(`at least ${(candidate.minimumMemoryBytes / 1e9).toFixed(1)} GB memory`), 'The download displays its memory requirement before starting.');
  const modelGroup = page.getByRole('group', { name: 'Use an installed model', exact: true });
  const installedBtn = modelGroup.getByRole('button', { name: /Existing personal model/ });
  await wait(async () => assert.equal(await installedBtn.isEnabled(), true));
  const provider = page.locator('#settings-provider');
  await provider.locator('[data-provider="codex"]').click();
  await button('Check selected AI').click();
  await wait(() => assert.equal(typeof releaseProviderCheck, 'function', 'Hold the actual availability request before testing overlap.'));
  assert.equal(await modelGroup.count(), 0, 'Installed models are hidden when another provider is selected.');
  assert.ok(await provider.locator('[data-provider="local"]').isDisabled(), 'A provider check locks the model source.');
  await assert.rejects(provider.locator('[data-provider="local"]').click({ timeout: 300 }), { name: 'TimeoutError' }, 'An attempted selection cannot overlap the held provider check.');
  assert.equal(await provider.locator('[data-provider="codex"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(providerChecks, ['codex'], 'A blocked model selection sends no alternate provider check.');
  assert.equal(starts.length, 0, 'Checking availability never starts inference.');
  releaseProviderCheck();
  await chooseLocal(page);
  assert.ok(await installedBtn.isEnabled(), 'Model selection becomes available after the provider check finishes.');
  await installedBtn.click();
  await wait(() => assert.deepEqual(providerChecks, ['codex', 'local'], 'Selecting a model after the held check completes checks the local provider.'));
  await wait(async () => assert.equal(await provider.locator('[data-provider="local"]').getAttribute('aria-pressed'), 'true'));
  assert.equal(await page.locator('.provider-command').count(), 0, 'Local models require no CLI login command.');
  assert.equal(await page.getByRole('heading', { name: 'Sign in on the service computer', exact: true }).count(), 0);
  await startInterview(installed.id);
  await settings();
  await button('Download Qwen3 8B').click();
  const progress = page.getByRole('progressbar', { name: 'Model download progress' });
  await progress.waitFor();
  assert.equal(await progress.getAttribute('value'), '1000000000');
  assert.equal(await progress.getAttribute('max'), '5000000000');
  assert.equal(await installedBtn.isDisabled(), true, 'An active setup cannot switch the selected model.');
  assert.equal(await button('Download Qwen3 8B').isDisabled(), true, 'An active setup cannot start a duplicate download.');
  await wait(() => assert.ok(pollRequests > 0, 'Download status is refreshed automatically.'));
  await button('Cancel setup').click();
  await page.getByText('cancelled · Synthetic download cancelled.', { exact: true }).waitFor();
  assert.equal(await progress.count(), 0);
  assert.equal(await installedBtn.getAttribute('aria-pressed'), 'true', 'Cancelling setup preserves the previously selected model.');
  await button('Download Qwen3 8B').click();
  status = { ...status, job: { ...status.job, state: 'failed', message: 'Synthetic disk full.' } };
  await page.getByText('failed · Synthetic disk full.', { exact: true }).waitFor();
  await button('Retry download Qwen3 8B').click();
  await progress.waitFor();
  holdProviderCheck = 'local';
  await button('Check selected AI').click();
  await wait(() => assert.equal(typeof releaseProviderCheck, 'function'));
  const checksAtCompletion = providerChecks.length;
  localProvider.models = [installed.id, downloadedId];
  status = { ...status, models: [installed, { id: downloadedId, name: candidate.id, sizeBytes: 5e9, quality: 'failed' }], catalog: [{ ...candidate, installed: true }], job: { ...status.job, state: 'complete', message: 'Synthetic model ready.', completedBytes: 5e9 } };
  await page.getByText('complete · Synthetic model ready.', { exact: true }).waitFor();
  assert.equal(await installedBtn.isDisabled(), true, 'Completed setup must not switch models during an existing provider check.');
  assert.equal(await installedBtn.getAttribute('aria-pressed'), 'true', 'Selection is deferred while availability is pending.');
  assert.equal(providerChecks.length, checksAtCompletion, 'Setup completion does not send an overlapping provider check.');
  releaseProviderCheck();
  await wait(async () => assert.equal(await modelGroup.locator(`[data-model-id="${downloadedId}"]`).getAttribute('aria-pressed'), 'true', 'Completed setup refreshes installed models and selects the downloaded model.'));
  await wait(async () => assert.equal(await button('Check selected AI').isEnabled(), true));
  const settledChecks = providerChecks.length;
  await page.waitForTimeout(2200);
  assert.equal(providerChecks.length, settledChecks, 'Completed setup settles without a repeating availability-check loop.');
  assert.equal(await progress.count(), 0);
  assert.match(await modelGroup.locator(`[data-model-id="${downloadedId}"]`).innerText(), /experimental, quality checks failed/, 'An installed failed-quality model retains its experimental warning.');
  assert.deepEqual(setupRequests, [{ modelId: candidate.id }, { cancel: true }, { modelId: candidate.id }, { modelId: candidate.id }]);
  await page.screenshot({ path: `${output}/local-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Local model settings fit mobile width.');
  await page.screenshot({ path: `${output}/local-mobile.png`, fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await startInterview(downloadedId);
  assert.equal(starts.length, 2);

  const hosted = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await installRoutes(hosted, 'https://hosted.fixture.test', true);
  await hosted.addInitScript(token => { sessionStorage.setItem('im-access-token', token); }, token);
  await hosted.goto('https://hosted.fixture.test/settings/connections');
  await chooseLocal(hosted);
  await hosted.getByRole('heading', { name: 'Optional offline AI', exact: true }).waitFor();
  await hosted.getByText('This hosted page cannot access models on your computer.', { exact: false }).waitFor();
  const instructions = hosted.getByRole('link', { name: 'Local setup instructions and project download', exact: true });
  assert.match(await instructions.getAttribute('href'), /^https:\/\/github.com\//);
  assert.equal(await hosted.getByRole('group', { name: 'Use an installed model', exact: true }).count(), 0);
  assert.equal(await hosted.getByRole('button', { name: 'Refresh installed models', exact: true }).count(), 0);
  await hosted.screenshot({ path: `${output}/hosted-instructions.png`, fullPage: true });
  assert.deepEqual(hostedLocalRequests, [], 'Hosted settings never probe a local runtime or setup route.');
  assert.deepEqual(external, [], 'Browser never requests any external origin or loopback runtime.');
  assert.deepEqual(errors, []);
  console.log('PASS local models: optional Ollama with no automatic setup and CLI usable without a model; experimental warning; overlapping provider check blocks model selection; installed selection and interview payload; download progress/poll/cancel/failure/retry/completion; mobile layout; hosted instructions without local probes. No real downloads or inference.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(logs);
  throw error;
} finally {
  releaseProviderCheck?.();
  await browser?.close();
  server.kill('SIGTERM');
  if (server.exitCode === null) await once(server, 'exit');
}
