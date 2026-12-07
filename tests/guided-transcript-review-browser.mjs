import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Loopback and synthetic browser media only. No provider, real device, hosted speech, or external request.
const port = Number(process.env.GUIDED_REVIEW_TEST_PORT || 4567);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page, serverLogs = '';
let errors = [], outside = [], submitted = [];
server.stdout.on('data', data => serverLogs += data);
server.stderr.on('data', data => serverLogs += data);

try {
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => {
    const nativeNow = performance.now.bind(performance);
    const clock = window.practiceTimerClock = { enabled: false, now: 0, nativeNow };
    Object.defineProperty(performance, 'now', {
      configurable: true,
      value: () => clock.enabled ? clock.now : nativeNow(),
    });
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });

  await page.addInitScript(() => {
    const fixture = window.mediaFixture = {
      level: 0, tracks: [], recorders: [], voices: [], browserRecognition: 0,
      microphoneDenied: false, microphoneRequests: 0, currentSpeech: null, cancels: 0,
    };
    window.SpeechRecognition = class { start() { fixture.browserRecognition++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Synthetic Enhanced voice', voiceURI: 'fixture-enhanced-en-gb' }],
      cancel() { fixture.cancels++; fixture.currentSpeech = null; },
      speak(utterance) {
        fixture.voices.push(utterance.text);
        fixture.currentSpeech = utterance;
        setTimeout(() => {
          if (fixture.currentSpeech === utterance) {
            utterance.onstart?.();
            utterance.onboundary?.({ name: 'word', charIndex: 0, charLength: 3 });
          }
        }, 0);
      },
    } });
    window.AudioContext = class {
      state = 'running';
      createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: samples => samples.fill(fixture.level) }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      constructor(stream) { this.stream = stream; fixture.recorders.push(this); }
      start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
          this.ondataavailable?.({ data: new Blob(['deterministic final audio']) });
          this.onstop?.();
        }, 0);
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      if (constraints.video !== false) throw new Error('Unexpected camera request from voice interview.');
      fixture.microphoneRequests++;
      if (fixture.microphoneDenied) throw new DOMException('Permission denied', 'NotAllowedError');
      const listeners = {};
      const track = {
        kind: 'audio', stopped: false,
        stop() { this.stopped = true; },
        addEventListener(name, callback) { listeners[name] = callback; },
        disconnect() { listeners.ended?.(); },
      };
      fixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
    } });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const phase = state => page.locator(`.voice-stage .voice-orb[data-state="${state}"], .voice-stage app-interviewer-visual .participant[data-phase="${state}"]`).waitFor();
  const finishQuestion = async () => {
    await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; window.mediaFixture.currentSpeech = null; speech?.onend?.(); });
    await phase('listening');
  };
  const speakCandidate = async () => {
    await page.evaluate(() => { window.mediaFixture.level = .12; });
    await page.waitForTimeout(550);
    await page.evaluate(() => { window.mediaFixture.level = 0; });
  };

  let nextTranscript = 'I checked the wrong queue.';
  let pendingTurn, releaseTurn, initialTurnId;
  const turnStarted = new Promise(resolve => { pendingTurn = resolve; });
  await page.route('**/api/speech', route => route.fulfill({ json: {
    ready: true, destination: 'companion', message: 'Synthetic local speech only.',
    capabilities: {
      native: { state: 'ready', reason: 'Synthetic readiness only', voices: [{ id: 'NATF1', name: 'Synthetic native voice', description: 'Fixture only', engine: 'personaplex' }], defaultVoiceId: 'NATF1' },
      transcription: { state: 'ready', reason: 'Synthetic local transcription' },
      playback: { state: 'ready', engine: 'browser', reason: 'Synthetic playback' },
    },
  } }));
  await page.route('**/api/speech/transcribe', route => route.fulfill({ json: { text: nextTranscript } }));
  await page.route('**/api/interviews', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    const interview = await response.json();
    initialTurnId = (interview.interview || interview).turns.at(-1).id;
    await route.fulfill({ response, json: interview });
  });
  await page.route('**/api/interviews/*/turn', async route => {
    submitted.push(route.request().postDataJSON());
    pendingTurn();
    await new Promise(resolve => { releaseTurn = resolve; });
    const response = await route.fetch();
    await route.fulfill({ response });
  });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.sidebar .settings-link').click();
  await page.locator('input[name=name]').fill('Transcript Review Fixture');
  await page.locator('input[name=role]').fill('Backend engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await button('Save profile').click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await button('Start an interview').click();
  const setting = page.getByRole('combobox', { name: /^Guided answer sending/ });
  await page.getByRole('radio', { name: /^Live voice/ }).check();
  assert.equal(await setting.count(), 0, 'Native call setup does not display guided-only review controls.');
  await page.getByRole('radio', { name: /^Guided voice/ }).check();
  assert.equal(await setting.locator('option:checked').innerText(), 'Send after a quiet pause');
  assert.equal(await setting.isEnabled(), true, 'Choose answer sending before starting.');
  await setting.selectOption({ label: 'Review transcript before sending' });
  await button('Start interview').click();
  await phase('speaking');
  await page.locator('.room-options > summary').click();
  assert.equal(await setting.isDisabled(), true, 'Submission mode is frozen while the loop is active.');
  assert.equal(await setting.locator('option:checked').innerText(), 'Review transcript before sending');
  await page.locator('.room-options > summary').click();
  await finishQuestion();
  assert.equal(await page.locator('.voice-stage-status').innerText(), 'Your turn — speak naturally');
  await speakCandidate();
  const draft = page.getByRole('textbox', { name: 'Review your spoken answer', exact: true });
  await draft.waitFor();
  await phase('paused');
  assert.equal(await draft.inputValue(), 'I checked the wrong queue.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Review releases every microphone track.');
  assert.equal(submitted.length, 0, 'Silence prepares a draft without issuing a turn request.');
  await page.waitForTimeout(1700);
  assert.equal(submitted.length, 0, 'An additional quiet pause cannot auto-confirm review.');

  await page.setViewportSize({ width: 320, height: 740 });
  await draft.fill('I checked the retry queue.');
  await draft.focus();
  await page.keyboard.press('Tab');
  assert.equal(await button('Keep speaking').evaluate(node => document.activeElement === node), true,
    'The continuation action follows the editable draft in keyboard order.');
  const continuedMicrophones = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  nextTranscript = 'Then I isolated the delayed consumer.';
  await page.keyboard.press('Enter');
  await phase('listening');
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), continuedMicrophones + 1);
  await speakCandidate();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'I checked the retry queue. Then I isolated the delayed consumer.',
    'Continuing speech appends to the candidate-edited draft for this turn.');
  assert.equal(submitted.length, 0);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  const reviewed = 'I checked the retry queue. Then I isolated and tested the delayed consumer.';
  await draft.fill(reviewed);
  await draft.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const send = button('Send reviewed answer');
  assert.equal(await send.evaluate(node => document.activeElement === node), true, 'Confirmation is reachable by keyboard.');
  for (const control of [draft, button('Keep speaking'), send]) {
    const bounds = await control.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 321, 'Review controls fit a 320px viewport.');
  }
  await page.screenshot({ path: '/private/tmp/guided-review-320.png', fullPage: true });
  await page.keyboard.press('Enter');
  await turnStarted;
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  assert.equal(submitted.length, 1, 'Repeated confirmation cannot duplicate an in-flight answer.');
  assert.equal(submitted[0].answer, reviewed);
  assert.equal(submitted[0].turnId, initialTurnId, 'Edited and continued speech confirms the original interview turn.');
  assert.equal(typeof submitted[0].audioStartedElapsedSeconds, 'number');
  assert.equal(typeof submitted[0].audioEndedElapsedSeconds, 'number');
  assert.ok(submitted[0].audioEndedElapsedSeconds >= submitted[0].audioStartedElapsedSeconds);
  releaseTurn();
  await phase('speaking');
  await finishQuestion();
  assert.equal(await draft.count(), 0, 'The confirmed draft clears for the next turn.');
  assert.equal(submitted.length, 1);
  await button('Turn microphone off').click();
  await phase('paused');
  await page.locator('.room-options > summary').click();
  assert.equal(await setting.isDisabled(), true, 'A paused active loop cannot change sending mode.');
  await page.locator('.room-options > summary').click();
  await button('Voice isn’t working').click();
  await page.getByRole('textbox', { name: 'Typing fallback · voice unavailable', exact: true }).waitFor();
  await page.locator('.room-options > summary').click();
  assert.equal(await setting.isEnabled(), true, 'Stopping guided voice permits choosing a mode before restart.');
  await setting.selectOption({ label: 'Send after a quiet pause' });
  await page.locator('.room-options > summary').click();
  await button('Turn microphone on').click();
  await phase('speaking');
  await page.locator('.room-options > summary').click();
  assert.equal(await setting.isDisabled(), true, 'Restart freezes the newly selected sending mode.');
  assert.equal(await setting.inputValue(), 'automatic');
  await page.locator('.room-options > summary').click();
  await finishQuestion();
  assert.equal(submitted.length, 1, 'Restart itself cannot submit another answer.');
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('Guided transcript review Chrome fixture passed: automatic default, guided-only mode, active-mode lock and restart selection, silence review with released mic, edited continuation, keyboard confirmation once with audio timing, and 320px controls.');
} catch (error) {
  console.error(serverLogs.slice(-2500));
  if (page) {
    console.error('Browser diagnostics:', JSON.stringify({ url: page.url(), errors, outside, controls: await page.locator('select').evaluateAll(nodes => nodes.map(node => ({ label: node.labels?.[0]?.textContent, value: node.value, disabled: node.disabled }))) }, null, 2));
    await page.screenshot({ path: '/private/tmp/guided-review-browser-failure.png', fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
