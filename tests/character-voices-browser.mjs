import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// In-memory server, synthetic devices and mocked audio only: no providers or real microphone.
const port = Number(process.env.CHARACTER_VOICES_PORT || 4377), base = `http://127.0.0.1:${port}`;
const output = 'output/character-voices';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '', browser, page;
server.stdout.on('data', data => logs += data); server.stderr.on('data', data => logs += data);
try {
  await mkdir(output, { recursive: true });
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(10000);
  const errors = [], outside = [], requests = [];
  let available = true, synthesisFails = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== base) { outside.push(route.request().url()); return route.abort(); }
    return route.fallback();
  });
  const voices = [
    { id: 'lessac', name: 'Lessac', description: 'American English female neural voice', engine: 'piper' },
    { id: 'joe', name: 'Joe', description: 'American English male neural voice', engine: 'piper' },
  ];
  const liveVoices = [
    { id: 'NATF1', name: 'Female voice 2', description: 'Natural female voice', engine: 'personaplex' },
    { id: 'NATM1', name: 'Male voice 2', description: 'Natural male voice', engine: 'personaplex' },
  ];
  await page.route(base + '/api/speech', route => route.fulfill({ json: {
    ready: true, destination: 'companion', playback: 'piper', liveVoice: 'ready', message: 'Synthetic natural voice inventory.',
    voices: available ? voices : [], defaultVoiceId: 'joe', capabilities: {
      native: { state: 'ready', reason: 'Synthetic live voices.', voices: available ? liveVoices : [], defaultVoiceId: 'NATM1' },
      transcription: { state: 'ready', reason: 'Fixture only.' }, playback: { state: 'ready', engine: 'piper', reason: 'Fixture only.' },
    },
  } }));
  await page.route(base + '/api/speech/synthesize', route => {
    requests.push(route.request().postDataJSON());
    return synthesisFails ? route.fulfill({ status: 503, json: { error: 'Selected voice unavailable.' } }) : route.fulfill({ contentType: 'audio/wav', body: Buffer.from('synthetic audio; Audio is stubbed') });
  });
  await page.addInitScript(() => {
    const state = window.characterFixture = { mic: 0, played: 0, paused: 0, spoken: [], current: null, natural: sessionStorage.getItem('fixture-no-natural') !== 'true' };
    window.Audio = class {
      play() { state.played++; state.current = this; this.onplaying?.(); return Promise.resolve(); }
      pause() { state.paused++; }
      removeAttribute() {}
    };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [
        { name: 'Robot Basic', voiceURI: 'robot', lang: 'en-US', localService: true },
        { name: 'Samantha', voiceURI: 'unmarked', lang: 'en-US', localService: true },
        { name: 'Remote Natural', voiceURI: 'remote', lang: 'en-US', localService: false },
        ...(state.natural ? [{ name: 'Ava Enhanced', voiceURI: 'ava-enhanced', lang: 'en-US', localService: true }] : []),
      ],
      addEventListener() {}, removeEventListener() {}, cancel() {},
      speak(utterance) { state.spoken.push(utterance.voice?.voiceURI); state.current = utterance; utterance.onstart?.(); },
    } });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { state.mic++; throw new Error('Preview must never request microphone'); } });
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const settings = async () => {
    await page.locator('.sidebar .settings-link').click();
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
    await button('Guided voice').click();
    await page.getByRole('group', { name: 'Interviewer and tutor voice', exact: true }).waitFor();
  };
  const picker = () => page.getByRole('group', { name: 'Interviewer and tutor voice', exact: true });
  const livePicker = () => page.getByRole('group', { name: 'Live call voice', exact: true });
  await page.goto(base); await button('Unlock local workspace').click(); await settings();
  await picker().getByRole('button', { name: /Joe/ }).waitFor();
  assert.equal(await picker().getByRole('button', { name: /Joe/ }).getAttribute('aria-pressed'), 'true', 'The server default wins even when another voice is listed first');
  assert.deepEqual(await picker().locator('button strong').allTextContents(), ['Lessac', 'Joe']);
  await button('Live voice').click();
  assert.deepEqual(await livePicker().locator('button strong').allTextContents(), ['Female voice 2', 'Male voice 2']);
  // Optional offline-model setup has its own commands; keep voice settings free of implementation labels.
  assert.doesNotMatch(await page.locator('.settings-voice').innerText(), /AI-generated voice|AI interviewer|npm run/i, 'Voice settings avoid avatar implementation labels and setup commands');
  assert.equal(await livePicker().getByRole('button', { name: /Male voice 2/ }).getAttribute('aria-pressed'), 'true', 'The non-first native default is honored');
  await button('Guided voice').click();
  for (const [id, name] of [['lessac', /Lessac/], ['joe', /Joe/]]) {
    await picker().getByRole('button', { name }).click();
    const playedBefore = await page.evaluate(() => window.characterFixture.played);
    await button('Preview voice').click();
    await page.waitForFunction(expected => window.characterFixture.played > expected, playedBefore);
    assert.equal(requests.at(-1).voiceId, id);
    assert.ok(requests.at(-1).text.length > 0);
    await button('Stop voice preview').click();
  }
  assert.ok(await page.evaluate(() => window.characterFixture.paused >= 2), 'Stop preview cancels audio');
  await button('Live voice').click();
  await livePicker().getByRole('button', { name: /Male voice 2/ }).click();
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('im-character-voice'), localStorage.getItem('im-live-character-voice')]), ['joe', 'NATM1']);
  await page.reload(); await settings();
  assert.equal(await picker().getByRole('button', { name: /Joe/ }).getAttribute('aria-pressed'), 'true');
  await button('Live voice').click();
  assert.equal(await livePicker().getByRole('button', { name: /Male voice 2/ }).getAttribute('aria-pressed'), 'true');
  await button('Guided voice').click();
  await page.screenshot({ path: `${output}/settings-desktop.png`, fullPage: true });
  synthesisFails = true; await button('Preview voice').click();
  await page.getByRole('alert').filter({ hasText: /selected natural voice is unavailable/i }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.characterFixture.spoken), [], 'Companion failure cannot fall back to enhanced browser voice');
  synthesisFails = false;
  await page.locator('#voice-provider').getByRole('button', { name: /Browser/ }).click();
  await picker().getByRole('button', { name: /Ava \(Enhanced\)/ }).click(); await button('Preview voice').click();
  await page.waitForFunction(() => window.characterFixture.spoken.length === 1);
  assert.deepEqual(await page.evaluate(() => window.characterFixture.spoken), ['ava-enhanced']);
  await button('Stop voice preview').click(); await page.locator('#voice-provider').getByRole('button', { name: /Piper/ }).click(); await picker().getByRole('button', { name: /Joe/ }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Your profile', exact: true }).click();
  for (const [name, value] of Object.entries({ name: 'Voice QA', role: 'Backend engineer', target: '2027-04-01', hours: '5' })) await page.locator(`input[name=${name}]`).fill(value);
  await button('Save profile').click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await button('Start an interview').click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await page.getByRole('radio', { name: /^Live voice/ }).check();
  await button('Change voice').click();
  assert.equal(await livePicker().getByRole('button', { name: /Male voice 2/ }).getAttribute('aria-pressed'), 'true', 'Live setup uses the saved live choice');
  assert.deepEqual(await livePicker().locator('button strong').allTextContents(), ['Female voice 2', 'Male voice 2']);
  assert.doesNotMatch(await page.locator('body').innerText(), /AI-generated voice|AI interviewer|npm run/i, 'Live setup stays focused on voice selection');
  await button('Return to interview setup').click();
  await page.getByRole('radio', { name: /^Guided voice/ }).check();
  await button('Change voice').click();
  assert.equal(await picker().getByRole('button', { name: /Joe/ }).getAttribute('aria-pressed'), 'true', 'Guided setup uses the saved tutor/interviewer choice');
  await button('Return to interview setup').click();
  await page.screenshot({ path: `${output}/setup-desktop.png`, fullPage: true });
  await button('Back to workspace').click(); await settings();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${output}/settings-mobile.png`, fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  available = false; await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload(); await settings();
  assert.equal(await picker().getByRole('button', { name: /Ava \(Enhanced\)/ }).getAttribute('aria-pressed'), 'true', 'Missing saved voice resolves to an available local device voice');
  assert.equal(await page.locator('#voice-provider').getByRole('button', { name: /Browser/ }).getAttribute('aria-pressed'), 'true');
  assert.equal(await button('Preview voice').isEnabled(), true);
  await button('Live voice').click(); assert.equal(await livePicker().count(), 0);
  await button('Guided voice').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${output}/unavailable-mobile.png`, fullPage: true });
  await page.evaluate(() => { sessionStorage.setItem('fixture-no-natural', 'true'); localStorage.removeItem('im-character-voice'); });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.reload(); await settings();
  assert.equal(await picker().locator('button').count(), 0, 'Only robotic and unmarked browser voices means no choices');
  assert.match(await picker().innerText(), /No natural voices available/);
  assert.equal(await button('Preview voice').isDisabled(), true);
  assert.equal(await page.evaluate(() => window.characterFixture.mic), 0);
  assert.deepEqual(outside, []); assert.deepEqual(errors, []);
  console.log('Character voice browser checks passed: two Piper choices route voiceId, live/device choices, persistence, previews cancel without microphone, fail-closed synthesis, missing selection and mobile layout. Synthetic audio only.');
} catch (error) {
  if (page) await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(logs.slice(-2000)); throw error;
} finally {
  await browser?.close(); server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
