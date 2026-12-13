import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Real frontend with an isolated Chromium profile and an in-memory fixture server.
// Voice credentials, discovery, synthesis and devices are intercepted; no provider is contacted.
// npm run build:web && node tests/deepgram-voice-browser.mjs
const port = Number(process.env.DEEPGRAM_VOICE_PORT || 4389);
const base = `http://127.0.0.1:${port}`;
const webRoot = process.env.DEEPGRAM_VOICE_WEB_ROOT || 'dist/web/browser';
const output = process.env.DEEPGRAM_VOICE_SCREENSHOT_DIR || '/private/tmp/interview-master-deepgram-voice';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
const errors = [], external = [], mutations = [], syntheses = [];
const fakeKey = 'synthetic-deepgram-browser-test-key';
const voices = [
  { id: 'aura-2-thalia-en', name: 'Thalia fixture', language: 'en-US', description: 'American' },
  { id: 'aura-2-apollo-en', name: 'Apollo fixture', language: 'en-US', description: 'American' },
];
let configured = false, discovered = false, failDiscovery = false, failSave = true, voiceReads = 0;
const deepgram = () => ({ id: 'deepgram', name: 'Deepgram', configured, ready: configured && discovered, message: !configured ? 'Add a Deepgram API key to list available voices.' : discovered ? 'Synthetic cloud voice available.' : 'Load available voices before speaking.', voices: discovered ? voices : [] });
const providers = () => ({ providers: [
  { id: 'piper', name: 'Piper (on this computer)', ready: true, message: 'Installed local voice available.', voices: [{ id: 'joe', name: 'Joe', language: 'en-US' }] },
  { id: 'browser', name: 'Browser (on this device)', ready: true, message: 'Device voice available.', voices: [] },
  deepgram(),
] });
const wait = async check => {
  let last;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { return await check(); } catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw last;
};
const button = name => page.getByRole('button', { name, exact: true });
const settings = async () => {
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await button('Guided voice').click();await page.locator('#voice-provider').waitFor();
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.equal((await fetch(base + '/api/health')).status, 200));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(request.url()); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech/voices') { voiceReads++; return route.fulfill({ json: providers() }); }
    if (url.pathname === '/api/speech/providers/deepgram') {
      if (request.method() === 'POST') { mutations.push({ method: 'save', ...request.postDataJSON() }); if (failSave) return route.fulfill({ status: 503, json: { error: 'Synthetic encrypted credential storage unavailable.' } }); configured = true; discovered = false; }
      else if (request.method() === 'DELETE') { mutations.push({ method: 'delete' }); configured = false; discovered = false; }
      else assert.fail('Unexpected credential request method');
      return route.fulfill({ json: deepgram() });
    }
    if (url.pathname === '/api/speech/providers/deepgram/voices') {
      assert.equal(request.method(), 'POST');
      mutations.push({ method: 'discover' });
      if (failDiscovery) return route.fulfill({ status: 503, json: { error: 'Synthetic voice discovery unavailable.' } });
      assert.equal(configured, true, 'Discovery requires an explicitly saved key.');
      discovered = true;
      return route.fulfill({ json: deepgram() });
    }
    if (url.pathname === '/api/speech/synthesize') { syntheses.push(request.postDataJSON()); return route.fulfill({ status: 503, json: { error: 'Synthesis is disabled in this fixture.' } }); }
    if (url.pathname === '/api/speech') return route.fulfill({ json: speechReadiness({ defaultVoiceId: 'joe' }) });
    if (url.pathname.startsWith('/api/local-models')) return route.fulfill({ json: { runtime: 'missing', message: 'Optional runtime is absent.', models: [], catalog: [] } });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ response: await route.fetch({ url: base + url.pathname + url.search }) });
    const path = url.pathname === '/' || !url.pathname.split('/').at(-1).includes('.') ? 'index.html' : url.pathname.slice(1);
    assert.ok(!path.includes('..'));
    const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', ico: 'image/x-icon' };
    try { return route.fulfill({ body: await readFile(`${webRoot}/${path}`), contentType: types[path.split('.').at(-1)] || 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
  });
  await page.routeWebSocket('**/*', socket => { external.push(socket.url()); socket.close(); });
  await page.addInitScript(() => {
    window.voiceFixture = { microphoneRequests: 0, browserSpeech: 0, tracks: [] };
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      window.voiceFixture.microphoneRequests++;
      const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
      window.voiceFixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } });
    window.AudioContext = class {
      state = 'running';
      createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(array) { array.fill(0); } }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    };
    window.MediaRecorder = class { state = 'inactive'; start() { this.state = 'recording'; } stop() { this.state = 'inactive'; } };
    Object.defineProperty(window, 'speechSynthesis', { value: { getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Device fixture voice', voiceURI: 'fixture-voice' }], addEventListener() {}, removeEventListener() {}, cancel() {}, speak() { window.voiceFixture.browserSpeech++; } } });
  });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.interviewer-home').waitFor();
  await settings();
  const provider = page.locator('#voice-provider'), voice = page.locator('#speech-voice'), charVoiceGroup = page.getByRole('group', { name: 'Interviewer and tutor voice', exact: true });
  assert.equal(await provider.locator('[data-voice-provider="piper"]').getAttribute('aria-pressed'), 'true', 'Piper remains the default interviewer voice.');
  await wait(async () => assert.equal(await charVoiceGroup.locator('[data-voice-id="joe"]').getAttribute('aria-pressed'), 'true'));
  assert.ok(voiceReads > 0, 'Settings reads provider availability.');
  assert.deepEqual(mutations, [], 'Opening settings does not save credentials or discover cloud voices.');
  assert.deepEqual(syntheses, [], 'Opening settings never synthesizes speech.');
  assert.equal(await page.evaluate(() => window.voiceFixture.microphoneRequests), 0, 'Opening Settings never requests a microphone.');
  await provider.locator('[data-voice-provider="browser"]').click();
  assert.equal(await charVoiceGroup.locator('[aria-pressed="true"]').count(), 0, 'An empty Browser provider clears the previous Piper voice instead of retaining a different provider.');
  assert.equal(await button('Preview voice').isDisabled(), true, 'A provider with no qualifying voices cannot preview the prior provider.');
  assert.deepEqual(syntheses, [], 'Switching to an unavailable voice provider does not synthesize.');
  await provider.locator('[data-voice-provider="piper"]').click();
  assert.equal(await charVoiceGroup.locator('[data-voice-id="lessac"]').getAttribute('aria-pressed'), 'true');
  await provider.locator('[data-voice-provider="deepgram"]').click();
  const key = page.locator('#deepgram-api-key');
  assert.equal(await key.getAttribute('type'), 'password');
  assert.equal(await button('Load available voices').isDisabled(), true, 'Discovery stays unavailable without a configured key.');
  await key.fill(fakeKey);
  await button('Save Deepgram key').click();
  await wait(async () => assert.equal(await key.inputValue(), '', 'Saving clears the key from the form.'));
  await page.getByText('Synthetic encrypted credential storage unavailable.', { exact: true }).waitFor();
  assert.equal(await button('Load available voices').isDisabled(), true, 'A failed key save cannot enable discovery.');
  failSave = false;
  await key.fill(fakeKey);
  await button('Save Deepgram key').click();
  await wait(async () => assert.equal(await button('Load available voices').isEnabled(), true));
  assert.deepEqual(mutations, [{ method: 'save', apiKey: fakeKey }, { method: 'save', apiKey: fakeKey }]);
  assert.equal(await button('Load available voices').isEnabled(), true);
  assert.deepEqual(syntheses, [], 'Saving a key never sends text for synthesis.');
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  assert.ok(!storage.includes(fakeKey), 'API credentials never enter browser persistent storage.');
  assert.ok(!(await page.locator('body').innerText()).includes(fakeKey), 'The API key is not echoed in visible content.');
  failDiscovery = true;
  await button('Load available voices').click();
  await page.getByText('Synthetic voice discovery unavailable.', { exact: true }).waitFor();
  assert.equal(await button('Load available voices').isEnabled(), true, 'A failed discovery can be retried.');
  failDiscovery = false;
  await button('Load available voices').click();
  await wait(async () => assert.equal(await voice.locator('button').count(), 2));
  await voice.locator(`[data-voice-id="${voices[1].id}"]`).click();
  assert.equal(await voice.locator(`[data-voice-id="${voices[1].id}"]`).getAttribute('aria-pressed'), 'true', 'A discovered voice can be chosen by its opaque provider ID.');
  assert.deepEqual(mutations, [{ method: 'save', apiKey: fakeKey }, { method: 'save', apiKey: fakeKey }, { method: 'discover' }, { method: 'discover' }]);
  assert.deepEqual(syntheses, [], 'Changing provider, voice or consent does not automatically synthesize.');
  const learning = () => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Learning', exact: true }).click();
  await learning();
  await button('Start voice tutor').click();
  await page.locator('.coach-panel').getByText(/Allow interviewer text to be sent to Deepgram in AI & voice settings first\./).first().waitFor();
  assert.deepEqual(syntheses, [], 'Absent consent blocks the real tutor synthesis path before any request.');
  assert.equal(await page.evaluate(() => window.voiceFixture.browserSpeech), 0, 'Missing cloud consent does not silently speak through a different provider.');
  await settings();
  assert.equal(await provider.locator('[data-voice-provider="deepgram"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await voice.locator(`[data-voice-id="${voices[1].id}"]`).getAttribute('aria-pressed'), 'true', 'The chosen provider and voice survive in-tab navigation.');
  await page.locator('#deepgram-cloud-consent').check();
  await page.screenshot({ path: `${output}/deepgram-selected.png`, fullPage: true });
  await learning();
  await button('Start voice tutor').click();
  await page.locator('.coach-panel').getByText(/Synthesis is disabled in this fixture\./).first().waitFor();
  assert.equal(syntheses.length, 1, 'An explicit voice tutor start with consent sends one mocked request.');
  assert.equal(syntheses[0].provider, 'deepgram');
  assert.equal(syntheses[0].voice, voices[1].id);
  assert.equal(syntheses[0].cloudConsent, true);
  assert.ok(syntheses[0].text.length > 0);
  assert.equal(await page.evaluate(() => window.voiceFixture.browserSpeech), 0, 'A selected cloud voice failure remains explicit without silent fallback.');
  await settings();
  await button('Remove Deepgram key').click();
  await wait(() => assert.equal(configured, false));
  assert.equal(await button('Load available voices').isDisabled(), true);
  assert.equal(syntheses.length, 1, 'Credential removal never starts playback.');
  await wait(async () => assert.equal(await page.locator('#deepgram-cloud-consent').isChecked(), false, 'Removing the key clears cloud consent.'));
  assert.equal(await voice.locator('button').count(), 0, 'Removing the key clears discovered voices.');
  await provider.locator('[data-voice-provider="piper"]').click();
  assert.equal(await charVoiceGroup.locator('[data-voice-id="lessac"]').getAttribute('aria-pressed'), 'true', 'The local Piper voice remains selectable after cloud setup is removed.');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Voice settings fit mobile width.');
  await page.screenshot({ path: `${output}/piper-mobile.png`, fullPage: true });
  await page.reload();
  await button('Guided voice').click();await page.locator('#voice-provider').waitFor();
  assert.equal(await provider.locator('[data-voice-provider="piper"]').getAttribute('aria-pressed'), 'true', 'A new page defaults back to local Piper rather than restoring cloud preferences.');
  await provider.locator('[data-voice-provider="deepgram"]').click();
  assert.equal(await key.inputValue(), '', 'No secret is restored into the form after reload.');
  assert.equal(await page.locator('#deepgram-cloud-consent').isChecked(), false);
  assert.deepEqual(external, [], 'The fixture contacted no external service.');
  assert.deepEqual(errors, []);
  console.log('PASS optional Deepgram voice: Piper default; explicit private key save; discovery failure/retry; available voice selection; in-tab preferences; consent gating and explicit playback errors; key removal and local fallback; no automatic synthesis, external requests or real devices.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(logs, JSON.stringify({ errors, external, mutations: mutations.map(({apiKey, ...item}) => item), syntheses }, null, 2));
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  if (server.exitCode === null) await once(server, 'exit');
}
