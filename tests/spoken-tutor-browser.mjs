import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Uses only the injected AI generators, in-memory vault, synthetic devices and mocked STT.
// No real microphone, browser speech recognition, external network or provider is used.
// Build first: npm run build:web && node tests/spoken-tutor-browser.mjs
const port = Number(process.env.SPOKEN_TUTOR_PORT || 4373);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page, logs = '';
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
const errors = [], external = [], messages = [], transcriptions = [];
let speechReady = true, speechDestination = 'companion', transcript = 'I cancelled the stale request and tested that only the latest response updates the view.';
let failTranscription = false;
try {
  for (let attempt = 0; ; attempt++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) {
      if (attempt === 100 || server.exitCode !== null) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(url.origin); await route.abort(); return; }
    if (url.pathname === '/api/speech') {
      await route.fulfill({ json: { ready: speechReady, destination: speechDestination, ...(speechReady ? { capabilities: { native: { state: 'unavailable', reason: 'Synthetic' }, transcription: { state: 'ready', reason: 'Synthetic' }, playback: { state: 'ready', engine: 'browser', reason: 'Synthetic' } }, voices: [] } : {}), message: 'Deterministic tutor speech fixture.', retention: 'temporary' } });
      return;
    }
    if (url.pathname === '/api/speech/transcribe') {
      transcriptions.push(request.postDataJSON());
      await route.fulfill(failTranscription ? { status: 503, json: { error: 'Synthetic transcription unavailable' } } : { json: { text: transcript } });
      return;
    }
    if (url.pathname === '/api/coach' && request.method() === 'POST') messages.push(request.postDataJSON());
    await route.fallback();
  });
  await page.addInitScript(() => {
    const fixture = window.tutorFixture = { level: 0, tracks: [], recorders: [], voices: [], currentSpeech: null, cancels: 0, microphoneRequests: 0, recognitionStarts: 0, microphoneDenied: false, holdPermission: false, releasePermission: null };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { fixture.recognitionStarts++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Natural device fixture voice' }],
      cancel() { fixture.cancels++; fixture.currentSpeech = null; },
      speak(utterance) { fixture.voices.push(utterance.text); fixture.currentSpeech = utterance; },
    } });
    window.AudioContext = class {
      state = 'running';
      createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(array) { array.fill(fixture.level); } }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      constructor(stream) { this.stream = stream; fixture.recorders.push(this); }
      start() { this.state = 'recording'; }
      stop() {
        if (this.state === 'inactive') return;
        this.state = 'inactive';
        setTimeout(() => { this.ondataavailable?.({ data: new Blob(['synthetic tutor audio']) }); this.onstop?.(); }, 0);
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      if (!constraints.audio || constraints.video !== false) throw new Error('Only tutor microphone requests are allowed in this fixture.');
      fixture.microphoneRequests++;
      if (fixture.microphoneDenied) throw new DOMException('Synthetic microphone permission denied', 'NotAllowedError');
      if (fixture.holdPermission) await new Promise(resolve => { fixture.releasePermission = resolve; });
      const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
      fixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } });
  });
  const tutor = page.locator('.coach-panel');
  const button = name => tutor.getByRole('button', { name, exact: true });
  const navigate = name => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
  const phase = value => tutor.locator(`.voice-orb[data-state="${value}"]`).waitFor();
  const microphoneRequests = () => page.evaluate(() => window.tutorFixture.microphoneRequests);
  const noComposer = async () => assert.equal(await tutor.locator('#coach-message').count(), 0, 'Healthy voice keeps the typing composer hidden.');
  const mediaStopped = async label => {
    assert.equal(await page.evaluate(() => window.tutorFixture.tracks.every(track => track.stopped)), true, `${label}: every microphone track stops.`);
    assert.equal(await page.evaluate(() => window.tutorFixture.recorders.every(recorder => recorder.state === 'inactive')), true, `${label}: no recorder remains active.`);
    assert.equal(await page.evaluate(() => window.tutorFixture.currentSpeech), null, `${label}: queued/playback speech is cancelled.`);
  };
  const beginPlayback = async () => {
    await page.waitForFunction(() => !!window.tutorFixture.currentSpeech);
    assert.equal(await tutor.locator('.voice-orb.is-speaking').count(), 0, 'Queued synthesis does not claim to be speaking.');
    await page.evaluate(() => { const utterance = window.tutorFixture.currentSpeech; utterance.onstart?.(); utterance.onboundary?.({ name: 'word', charIndex: 0, charLength: 3 }); });
    await phase('speaking');
    assert.equal(await page.evaluate(() => window.tutorFixture.recorders.some(recorder => recorder.state === 'recording')), false, 'Tutor playback never records an answer.');
  };
  const finishPlayback = async () => {
    await page.evaluate(() => { const utterance = window.tutorFixture.currentSpeech; window.tutorFixture.currentSpeech = null; utterance.onend?.(); });
    await phase('listening');
  };
  const voiceSample = async () => {
    await page.evaluate(() => window.tutorFixture.level = .12);
    await page.waitForTimeout(550);
    await page.evaluate(() => window.tutorFixture.level = 0);
  };
  const start = async () => { await button('Start voice tutor').click(); await beginPlayback(); await finishPlayback(); };

  await page.goto(base);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await navigate('Learning');
  await tutor.waitFor();
  await noComposer();
  assert.equal(await microphoneRequests(), 0, 'Opening the tutor never requests a microphone.');
  const captions = tutor.locator('details').filter({ has: page.getByText('Tutor captions and conversation', { exact: true }) });
  assert.equal(await captions.count(), 1);
  assert.equal(await captions.getAttribute('open'), null, 'Tutor captions and conversation are collapsed on entry.');
  await button('Start voice tutor').click();
  await beginPlayback();
  assert.match(await page.evaluate(() => window.tutorFixture.currentSpeech.text), /What would you like to practise/);
  assert.equal(await microphoneRequests(), 1, 'The explicit Start click requests microphone access once.');
  await noComposer();
  await finishPlayback();
  await voiceSample();
  await page.waitForFunction(() => !!window.tutorFixture.currentSpeech);
  assert.equal(messages.length, 1, 'A quiet pause submits exactly one spoken tutor message without clicking Send.');
  assert.equal(messages[0].message, transcript);
  assert.equal(messages[0].provider, 'codex');
  assert.ok(messages[0].requestId, 'Automatic tutor turns keep the normal keyed request contract.');
  assert.equal(transcriptions.length, 1);
  assert.ok(transcriptions[0].base64, 'The companion receives an encoded clip.');
  assert.match(await page.evaluate(() => window.tutorFixture.currentSpeech.text), /Let us practise a cancellation boundary/);
  await noComposer();
  await beginPlayback();
  await tutor.getByText('Tutor captions and conversation', { exact: true }).click();
  assert.equal(await tutor.locator('.coach-message.from-user').last().locator('p').innerText(), transcript);
  await tutor.locator('.coach-message').filter({ hasText: 'Let us practise a cancellation boundary' }).waitFor();
  await tutor.getByText('Tutor captions and conversation', { exact: true }).click();
  const cancelsBeforeInterrupt = await page.evaluate(() => window.tutorFixture.cancels);
  await button('Interrupt tutor').click();
  await phase('listening');
  assert.ok(await page.evaluate(() => window.tutorFixture.cancels) > cancelsBeforeInterrupt);

  // Explicit recovery settles voiced audio into the draft without submitting it.
  transcript = 'Keep my spoken tutor draft until I deliberately send it.';
  await voiceSample();
  await button('Voice isn’t working').click();
  await tutor.locator('#coach-message').waitFor();
  assert.equal(await tutor.locator('#coach-message').inputValue(), transcript);
  assert.equal(messages.length, 1, 'Switching to typing never sends the held recording to the coach.');
  await mediaStopped('Typing recovery');
  await navigate('Progress');
  await navigate('Learning');
  assert.equal(await tutor.locator('#coach-message').inputValue(), transcript, 'Navigation preserves the unsent tutor draft.');
  await start();
  await noComposer();
  assert.equal(messages.length, 2, 'An explicit voice restart sends the preserved practice prompt once.');
  assert.equal(messages.at(-1).message, transcript);

  // Pausing retains a spoken draft; permission failure exposes it for typing.
  transcript = 'The next assertion checks that a late response cannot win.';
  await voiceSample();
  await button('Pause tutor microphone').click();
  await phase('paused');
  await noComposer();
  const messagesBeforeDenial = messages.length;
  await page.evaluate(() => window.tutorFixture.microphoneDenied = true);
  await button('Resume voice tutor').click();
  await phase('error');
  assert.equal(await tutor.locator('#coach-message').inputValue(), transcript, 'Permission denial keeps the draft editable.');
  assert.match(await tutor.innerText(), /permission denied/);
  await mediaStopped('Permission denial');
  assert.equal(messages.length, messagesBeforeDenial);
  await page.evaluate(() => window.tutorFixture.microphoneDenied = false);
  await button('Resume voice tutor').click();
  await phase('listening');
  await noComposer();
  await button('Voice isn’t working').click();
  assert.equal(await tutor.locator('#coach-message').inputValue(), transcript, 'Successful resume hides the composer without clearing its draft.');
  await tutor.locator('#coach-message').fill('');
  await start();

  // Normal navigation and browser history must release both capture and output.
  await navigate('Progress');
  await mediaStopped('Navigation while listening');
  await navigate('Today');
  await navigate('Learning');
  await button('Start voice tutor').click();
  await beginPlayback();
  await page.evaluate(() => window.tutorFixture.lateSpeech = window.tutorFixture.currentSpeech);
  const recordersBeforeBack = await page.evaluate(() => window.tutorFixture.recorders.length);
  await page.goBack();
  await page.locator('.interviewer-home').waitFor();
  await mediaStopped('Browser Back while speaking');
  await page.evaluate(() => window.tutorFixture.lateSpeech.onend?.());
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.tutorFixture.recorders.length), recordersBeforeBack, 'Late playback completion cannot reopen capture after Back.');

  // A permission grant arriving after leaving must also be stopped immediately.
  await navigate('Learning');
  await page.evaluate(() => window.tutorFixture.holdPermission = true);
  await button('Start voice tutor').click();
  await page.waitForFunction(() => !!window.tutorFixture.releasePermission);
  await navigate('Progress');
  await page.evaluate(() => { window.tutorFixture.holdPermission = false; window.tutorFixture.releasePermission(); });
  await page.waitForFunction(() => window.tutorFixture.tracks.every(track => track.stopped));
  await mediaStopped('Late microphone grant after navigation');

  // Hosted audio stays inert until explicit consent, and withdrawal stops a live loop.
  speechDestination = 'hosted';
  await navigate('Learning');
  const beforeHosted = await microphoneRequests();
  await button('Start voice tutor').click();
  await tutor.locator('#coach-message').waitFor();
  const consent = tutor.getByRole('checkbox', { name: 'Allow audio transcription by my hosted companion', exact: true });
  await consent.waitFor();
  assert.equal(await consent.isChecked(), false);
  assert.equal(await microphoneRequests(), beforeHosted, 'Hosted consent is checked before requesting any device.');
  await consent.check();
  assert.equal(await microphoneRequests(), beforeHosted, 'Consent alone never starts capture.');
  await start();
  await noComposer();
  const beforeWithdrawal = { messages: messages.length, transcriptions: transcriptions.length };
  await consent.uncheck();
  await tutor.locator('#coach-message').waitFor();
  await mediaStopped('Hosted consent withdrawal');
  assert.deepEqual({ messages: messages.length, transcriptions: transcriptions.length }, beforeWithdrawal, 'Withdrawal does not send a silent recording or coach message.');

  // Readiness failure exposes typing without requesting another microphone.
  speechReady = false;
  speechDestination = 'companion';
  const beforeUnavailable = await microphoneRequests();
  await button('Start voice tutor').click();
  await tutor.getByText(/Spoken mode requires a ready companion/).waitFor();
  assert.equal(await tutor.locator('#coach-message').isVisible(), true);
  assert.equal(await microphoneRequests(), beforeUnavailable);
  speechReady = true;
  await start();

  // Failed transcription must retain its audio until retry or explicit discard.
  failTranscription = true;
  const beforeFailedClip = messages.length;
  await voiceSample();
  await phase('error');
  await tutor.locator('#coach-message').waitFor();
  assert.equal(messages.length, beforeFailedClip);
  await mediaStopped('Transcription failure');
  // The normal recovery action is hidden after errors; typing is already offered.
  // Submitting a typed draft must first disclose the held untranscribed recording.
  await tutor.locator('#coach-message').fill('Typed replacement stays separate from the failed recording.');
  await button('Send to tutor').click();
  await tutor.getByRole('alert').filter({ hasText: 'A recording still needs transcription' }).waitFor();
  assert.equal(messages.length, beforeFailedClip, 'Held audio cannot be silently discarded by typed submission.');
  await button('Discard tutor recording and type').click();
  assert.equal(await tutor.locator('#coach-message').inputValue(), 'Typed replacement stays separate from the failed recording.');
  assert.equal(await button('Discard tutor recording and type').count(), 0);
  await tutor.locator('#coach-message').fill('');
  failTranscription = false;

  await button('Start voice tutor').click();
  await page.waitForFunction(() => !!window.tutorFixture.currentSpeech);
  await page.evaluate(() => window.tutorFixture.currentSpeech.onerror?.({ error: 'audio-busy' }));
  await phase('error');
  await tutor.locator('#coach-message').waitFor();
  await mediaStopped('Synthesis failure');
  // An errored spoken loop and manual dictation cannot own microphones together.
  await button('Dictate message').click();
  await button('Stop and review dictation').waitFor();
  const beforeDictationResume = await microphoneRequests();
  assert.equal(await button('Resume voice tutor').isDisabled(), true, 'Voice resume is disabled while legacy dictation owns the microphone.');
  assert.equal(await page.evaluate(() => window.tutorFixture.recorders.filter(recorder => recorder.state === 'recording').length), 1);
  assert.equal(await microphoneRequests(), beforeDictationResume, 'Dictation does not start a second spoken loop.');
  await button('Stop and review dictation').click();
  await page.waitForFunction(() => document.querySelector('#coach-message')?.value.includes('The next assertion'));
  await navigate('Progress');
  await mediaStopped('Navigation after legacy dictation');
  await navigate('Learning');
  await button('Voice isn’t working').click();
  await tutor.locator('#coach-message').fill('');

  // Startup owns a granted stream even before the first spoken loop adopts it.
  // Deliberately hold unrelated refreshes after the coach has saved its reply.
  const heldStartup = async (path, leave, label) => {
    let entered, release, finished;
    const requested = new Promise(resolve => entered = resolve);
    const gate = new Promise(resolve => release = resolve);
    const handled = new Promise(resolve => finished = resolve);
    await page.route(base + path, async route => {
      entered();
      try {
        const response = await route.fetch();
        await gate;
        await route.fulfill({ response });
      } finally { finished(); }
    });
    try {
      await tutor.locator('#coach-message').fill(`Tutor startup refresh fixture for ${label}.`);
      await button('Start voice tutor').click();
      await requested;
      assert.equal(await page.evaluate(() => window.tutorFixture.tracks.at(-1).stopped), false, `${label}: startup actually acquired the microphone.`);
      await leave();
      await mediaStopped(label);
    } finally {
      release();
      await handled;
      await page.unroute(base + path);
    }
    await page.waitForTimeout(100);
    await mediaStopped(`${label} after delayed refresh completes`);
  };
  await heldStartup('/api/tasks', () => navigate('Progress'), 'Navigation during startup refresh');
  await navigate('Learning');
  await page.waitForFunction(() => !document.querySelector('.tutor-voice-stage button')?.disabled);
  speechDestination = 'hosted';
  await button('Start voice tutor').click();
  await consent.waitFor();
  await consent.check();
  await heldStartup('/api/learning-plan', () => consent.uncheck(), 'Consent withdrawal during startup refresh');

  // Back from a listening loop is a separate teardown path from a speaking loop.
  speechDestination = 'companion';
  await navigate('Today');
  await navigate('Learning');
  await tutor.locator('#coach-message').fill('');
  await start();
  await page.goBack();
  await page.locator('.interviewer-home').waitFor();
  await mediaStopped('Browser Back while listening');
  assert.equal(await page.evaluate(() => window.tutorFixture.recognitionStarts), 0, 'Browser-vendor recognition is never used as a hidden fallback.');
  assert.deepEqual(external, [], 'Every browser request stays inside the isolated fixture.');
  assert.deepEqual(errors, []);
  console.log('Spoken tutor fixture passed: automatic speech/STT/coach loop, captions, interruption, held draft, typing recovery, pause/resume, permission denial, navigation and Back teardown, late permission grants, hosted consent/withdrawal, unavailable STT, retained failed audio and synthesis failure. Synthetic devices and in-memory AI only; no real audio quality or hosted-provider claim.');
} catch (error) {
  if (page) await page.screenshot({ path: join(tmpdir(), 'interview-master-spoken-tutor-failure.png'), fullPage: true }).catch(() => {});
  console.error(logs.slice(-2500));
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
