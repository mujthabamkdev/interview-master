import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Deterministic local fixture only: no live microphone, browser SpeechRecognition, model CLI, or external origin.
const port = Number(process.env.VOICE_COACH_PORT || 4369), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page, logs = '';
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);

try {
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) {
      if (i === 100 || server.exitCode !== null) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);

  const errors = [], outside = [], coachRequests = [];
  const spokenInputs = [
    'Voice Onboarding Candidate',
    'Backend engineer',
    'April 1, 2027.',
    'five hours a week.',
    'Help me plan cancellation drills before Friday.',
    'What should I test first on an idempotent API?',
  ];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });
  await page.route(base + '/api/speech', route => route.fulfill({
    json: speechReadiness({ playback: 'browser' }),
  }));
  await page.route(base + '/api/speech/transcribe', route => {
    const text = spokenInputs.shift() || 'Follow up question';
    return route.fulfill({ json: { text } });
  });
  await page.route(base + '/api/coach', async route => {
    if (route.request().method() === 'POST') coachRequests.push(route.request().postDataJSON());
    await route.fallback();
  });

  await page.addInitScript(() => {
    const fixture = window.mediaFixture = {
      level: 0,
      tracks: [],
      recorders: [],
      voices: [],
      browserRecognition: 0,
      microphoneRequests: 0,
      currentSpeech: null,
      cancels: 0,
    };
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { fixture.browserRecognition++; }
    };
    window.SpeechSynthesisUtterance = class {
      constructor(text) { this.text = text; }
    };
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Ava (Enhanced)', voiceURI: 'fixture-enhanced-ava' }],
        cancel() { fixture.cancels++; fixture.currentSpeech = null; },
        speak(utterance) { fixture.voices.push(utterance.text); fixture.currentSpeech = utterance; },
      },
    });
    window.AudioContext = class {
      state = 'running';
      createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(array) { array.fill(fixture.level); } }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    };
    window.MediaRecorder = class {
      state = 'inactive';
      mimeType = 'audio/webm';
      constructor(stream) { this.stream = stream; fixture.recorders.push(this); }
      start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => {
          this.ondataavailable?.({ data: new Blob(['deterministic audio clip']) });
          this.onstop?.();
        }, 0);
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async constraints => {
        if (constraints.video !== false) throw new DOMException('Camera unused', 'NotAllowedError');
        fixture.microphoneRequests++;
        const track = { kind: 'audio', stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
        fixture.tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track], getVideoTracks: () => [] };
      },
    });
  });

  const button = name => page.getByRole('button', { name, exact: true });
  const finishSpeech = async (expectedSubstring) => {
    await page.waitForFunction(needle => !!window.mediaFixture.currentSpeech && (!needle || window.mediaFixture.currentSpeech.text.includes(needle)), expectedSubstring || '');
    await page.evaluate(() => {
      const s = window.mediaFixture.currentSpeech;
      s?.onstart?.();
      s?.onboundary?.({ name: 'word', charIndex: 0, charLength: 4 });
    });
    await page.waitForFunction(() => !!document.querySelector('[data-state="speaking"]'));
    await page.evaluate(() => {
      const s = window.mediaFixture.currentSpeech;
      window.mediaFixture.currentSpeech = null;
      s?.onend?.();
    });
    await page.locator('[data-state="listening"]').waitFor();
  };
  const speakAnswer = async () => {
    await page.evaluate(() => { window.mediaFixture.level = 0.14; });
    await page.waitForTimeout(450);
    await page.evaluate(() => { window.mediaFixture.level = 0; });
  };

  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.getByRole('heading', { name: 'Let’s get to know you', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), 0, 'Voice onboarding waits for explicit user gesture.');
  // Voice onboarding starts only from the explicit Speak gesture.
  await button('Speak').click();
  await finishSpeech('what should I call you');
  await speakAnswer();
  await finishSpeech('What role are you interviewing for');
  await speakAnswer();
  await finishSpeech('interview-ready');
  await speakAnswer();
  await finishSpeech('How many hours a week');
  await speakAnswer();
  await page.getByRole('heading', { name: 'Does this sound right?', exact: true }).waitFor();
  await page.locator('.introduction-review').getByText('Voice Onboarding Candidate', { exact: true }).waitFor();
  await page.locator('.introduction-review').getByText('Backend engineer', { exact: true }).waitFor();
  await page.locator('.introduction-review').getByText('2027-04-01', { exact: true }).waitFor();
  await page.locator('.introduction-review').getByText('5 hours a week', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(t => t.stopped)), true, 'Onboarding completion releases the microphone cleanly.');
  await button('Confirm & start interview').click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await button('Back to workspace').click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();

  // 2. Confirmed Home Coach voice conversation + barge-in + auto-read typed replies.
  await page.locator('.home-voice-coach > summary').click();
  await button('Talk with coach').click();
  await page.waitForFunction(() => !!window.mediaFixture.currentSpeech);
  await page.evaluate(() => { window.mediaFixture.currentSpeech.onstart?.(); });
  await page.locator('[data-state="speaking"]').waitFor();
  await button('Interrupt coach').click();
  await page.locator('[data-state="listening"]').waitFor();
  await button('Pause microphone').click();
  assert.equal(await page.locator('#home-coach-message').count(), 0, 'Pausing keeps the voice interface ready.');
  await button('Resume voice coach').click();
  await speakAnswer();
  await page.waitForFunction(() => window.mediaFixture.currentSpeech?.text?.includes('cancellation boundary'));
  assert.equal(coachRequests.length, 1);
  assert.match(coachRequests[0].message, /cancellation drills/);
  await button('Type instead').click();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(t => t.stopped)), true);

  await page.getByLabel('Read replies aloud automatically', { exact: true }).check();
  const countBeforeTyped = await page.evaluate(() => window.mediaFixture.voices.length);
  await page.locator('#home-coach-message').fill('Suggest a short idempotency drill.');
  await button('Send to coach').click();
  await page.waitForFunction(n => window.mediaFixture.voices.length > n, countBeforeTyped);
  await button('Stop reading aloud').click().catch(() => {});

  // 3. Learning -> Ask tutor voice mode + navigation/sign-out cleanup.
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Learning', exact: true }).click();
  await button('Ask tutor').click();
  await button('Start voice tutor').waitFor();
  await button('Start voice tutor').click();
  await finishSpeech();
  assert.equal(await page.locator('#coach-message').count(), 0, 'Starting the tutor hides its typing recovery composer.');
  await speakAnswer();
  await page.waitForFunction(() => window.mediaFixture.currentSpeech?.text?.includes('cancellation boundary'));
  assert.equal(coachRequests.length, 3);
  assert.match(coachRequests[2].message, /idempotent API/);

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Progress', exact: true }).click();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(t => t.stopped)), true, 'Navigating away from Ask tutor releases all microphone tracks.');
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('Voice coach & onboarding browser fixture passed: voice onboarding with spoken date/hours normalization, Home coach barge-in, auto-read replies, Ask tutor continuous voice loop, and navigation cleanup.');
} catch (error) {
  console.error(logs.slice(-2000));
  console.error(await page?.locator('body').innerText());
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
