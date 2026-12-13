import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Loopback and synthetic browser media only. No provider, real device, hosted speech, or external request.
const port = Number(process.env.P0_MEDIA_TEST_PORT || 4327);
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
  const turnRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });

  let destination = 'companion';
  let transcriptionFails = false;
  let holdTranscription = false;
  let releaseTranscription;
  let nextTranscript = '';
  const transcripts = [
    'I validate the cancellation boundary with a delayed response.',
    'I assert that a stale result cannot replace the latest answer.',
    'I would add a retry because',
    'the request may time out.',
    'I need time to verify the captured draft.',
  ];
  await page.route('**/api/speech', route => route.fulfill({ json: speechReadiness({ destination, playback: 'browser' }) }));
  await page.route('**/api/speech/transcribe', async route => {
    const body = route.request().postDataJSON();
    const preview = Buffer.from(body.base64, 'base64').toString() === 'deterministic preview audio';
    if (holdTranscription) await new Promise(resolve => { releaseTranscription = resolve; });
    if (transcriptionFails) { await route.fulfill({ status: 503, json: { error: 'Deterministic speech failure.' } }); return; }
    const text = preview ? 'Provisional automatic words.' : (nextTranscript || transcripts.shift() || 'Late fixture transcript.');
    if (!preview) nextTranscript = '';
    await route.fulfill({ json: { text } }).catch(() => undefined);
  });
  await page.route('**/api/interviews/*/turn', async route => {
    const body = route.request().postDataJSON();
    submitted.push(body);
    turnRequests.push(route.request());
    await route.continue();
  });

  await page.addInitScript(() => {
    const fixture = window.mediaFixture = {
      level: 0, tracks: [], recorders: [], voices: [], browserRecognition: 0,
      microphoneDenied: false, microphoneRequests: 0, currentSpeech: null, cancels: 0,
    };
    window.SpeechRecognition = class { start() { fixture.browserRecognition++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Ava (Enhanced)', voiceURI: 'fixture-enhanced-ava' }],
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
  const phase = state => page.locator(`.voice-orb[data-state="${state}"]`).waitFor();
  const routeToken = () => page.evaluate(() => location.hash || `#${location.pathname}${location.search}`);
  let returnHashBeforeInterview = '';
  const playbackStarted = async () => {
    await page.waitForFunction(() => Boolean(window.mediaFixture.currentSpeech));
    await phase('speaking');
    assert.equal(await page.evaluate(() => window.mediaFixture.recorders.filter(recorder => recorder.state === 'recording').length), 0,
      'The interviewer playback is not captured as candidate audio.');
  };
  const playbackEnded = async () => {
    await page.evaluate(() => {
      const speech = window.mediaFixture.currentSpeech;
      window.mediaFixture.currentSpeech = null;
      speech?.onend?.();
    });
    await phase('listening');
  };
  const speakCandidate = async () => {
    await page.evaluate(() => { window.mediaFixture.level = .12; });
    await page.waitForTimeout(550);
    await page.evaluate(() => { window.mediaFixture.level = 0; });
  };
  const openInterview = async () => {
    returnHashBeforeInterview = await routeToken();
    await button('Start an interview').click();
    await page.getByRole('button', { name: 'Interview options', exact: true }).click();
    await page.locator('.advanced-setup > summary').click();
    await page.getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await button('Start interview').click();
    await page.locator('.voice-stage').waitFor();
    if (await button('Use audio only').isVisible()) await button('Use audio only').click();
    await playbackStarted();
    assert.equal(await page.locator('#answer').count(), 0,
      'A working voice interview does not expose the typing fallback.');
  };
  const endWithDiscard = async () => {
    const liveHash = await routeToken();
    const discardedId = liveHash.match(/^#\/interview\/([^/?]+)/)?.[1];
    assert.ok(discardedId, `Expected an active interview route before discard, got ${liveHash}`);
    await button('End interview').click();
    await page.getByRole('dialog').getByRole('heading', { name: 'End this interview?', exact: true }).waitFor();
    await button('Discard session').click();
    await page.waitForFunction(expected => (location.hash || `#${location.pathname}${location.search}`) === expected, returnHashBeforeInterview);
    const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
    const response = await page.request.get(`${base}/api/interviews`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status(), 200, 'The local interview list is readable after discard.');
    const interviews = await response.json();
    assert.equal(interviews.some(interview => interview.id === discardedId), false,
      'Discard removes the active session from the local interview store.');
  };

  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.sidebar .settings-link').click();
  await page.locator('input[name=name]').fill('Media Fixture Candidate');
  await page.locator('input[name=role]').fill('Backend engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await button('Save profile').click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();

  // Start is explicitly user initiated; one synthetic mic request auto-starts the first voice turn.
  await openInterview();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), 1);
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0,
    'The browser speech-recognition API is never used.');
  assert.equal(await page.locator('.voice-transcript').getAttribute('open'), null,
    'Captions and transcript remain available on demand.');
  await page.locator('.room-options > summary').click();
  assert.equal(await page.locator('.voice-settings button').first().isDisabled(), true, 'Quiet-pause settings cannot change silently during an active call.');
  await page.locator('.voice-transcript summary').click();
  await playbackEnded();

  // Provisional snapshots are visible but never overwrite the answer draft or submit a turn.
  const recorderCount = await page.evaluate(() => window.mediaFixture.recorders.length);
  await page.evaluate(() => {
    const active = window.mediaFixture.recorders.at(-1);
    active.ondataavailable?.({ data: new Blob(['deterministic preview audio']) });
    window.mediaFixture.level = .12;
  });
  await page.getByText('Provisional automatic words.', { exact: true }).waitFor();
  assert.equal(await page.locator('#answer').count(), 0,
    'Provisional recognition does not expose a typing composer.');
  assert.equal(await page.locator('.voice-transcript .transcript-turn').count(), 1,
    'Provisional words are not committed to the saved conversation.');
  assert.equal(submitted.length, 0, 'A provisional transcript is display-only.');
  assert.equal(await page.locator('.voice-orb[data-state="listening"]').count(), 1,
    'A provisional snapshot does not end listening.');
  assert.ok(recorderCount > 0, 'A recorder is active for the candidate turn.');

  await speakCandidate();
  await page.waitForFunction(() => window.mediaFixture.voices.length >= 2);
  await phase('speaking');
  assert.equal(submitted.length, 1, 'A quiet pause automatically submits the first answer.');
  assert.equal(submitted[0].answer, 'I validate the cancellation boundary with a delayed response.');
  assert.ok(submitted[0].turnId, 'Automatic answers carry the current server turn ID.');
  assert.ok(submitted[0].audioStartedElapsedSeconds >= 0 && submitted[0].audioEndedElapsedSeconds >= submitted[0].audioStartedElapsedSeconds,
    'The submitted answer carries a valid detected speech span.');
  assert.equal(await page.locator('.voice-transcript .transcript-turn').count(), 3,
    'The visible transcript advances with the submitted answer and follow-up.');

  // A second answer is addressed to the follow-up turn and naturally completes the fixture round.
  await playbackEnded();
  await speakCandidate();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(submitted.length, 2);
  assert.notEqual(submitted[0].turnId, submitted[1].turnId, 'Each voice answer targets its question turn.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Completing a round releases microphone tracks.');
  assert.deepEqual(outside, [], 'All browser requests stayed on the loopback fixture.');
  assert.deepEqual(errors, [], 'The browser reported no runtime errors.');
  assert.equal(turnRequests.length, 2);

  // Open a fresh round to verify interruption, user-controlled pause/resume and capture settlement.
  await button('Back to interviews').click();
  await openInterview();
  await button('Interrupt interviewer').click();
  await phase('listening');
  assert.equal(await page.evaluate(() => window.mediaFixture.cancels > 0), true,
    'Interrupt cancels on-device interviewer playback.');
  await speakCandidate();
  await button('Turn microphone off').click();
  await phase('paused');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Turning the microphone off stops its track.');
  assert.equal(await page.locator('#answer').count(), 0,
    'Pausing the microphone keeps the voice-first interface.');
  assert.equal(await page.locator('.spoken-caption').textContent(), 'I would add a retry because',
    'The unfinished spoken clause remains available in captions.');
  await button('Send spoken answer').waitFor();
  await button('Pause interview').click();
  await button('Resume interview').waitFor();
  const micCountBeforeResume = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await button('Resume interview').click();
  await page.waitForFunction(() => document.querySelector('.voice-orb')?.dataset.state === 'listening' || !!window.mediaFixture.currentSpeech);
  assert.ok(await page.evaluate(() => window.mediaFixture.microphoneRequests) > micCountBeforeResume,
    'Resuming requires a new user action and microphone request.');
  assert.equal(await page.locator('#answer').count(), 0,
    'Resuming working voice does not expose a typing composer.');
  await button('Voice isn’t working').click();
  await page.locator('#answer').waitFor();
  assert.equal(await page.locator('#answer').inputValue(), 'I would add a retry because',
    'Explicit typing recovery preserves the spoken draft through pause and resume.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Explicit typing recovery releases every microphone track.');
  await endWithDiscard();

  // Permission denial and device loss both expose a recoverable error and release capture.
  await page.evaluate(() => { window.mediaFixture.microphoneDenied = true; });
  await button('Start an interview').click();
  await page.getByRole('button', { name: 'Interview options', exact: true }).click();
  await page.locator('.advanced-setup > summary').click();
  await page.getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  if (await button('Use audio only').isVisible()) await button('Use audio only').click();
  await page.locator('#answer').waitFor();
  await page.locator('.speech-error[role="alert"]').waitFor();
  await phase('off');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  await page.evaluate(() => { window.mediaFixture.microphoneDenied = false; });
  await button('Turn microphone on').click();
  await playbackStarted();
  await playbackEnded();
  await page.evaluate(() => window.mediaFixture.tracks.filter(track => !track.stopped).at(-1).disconnect());
  await phase('error');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Device loss closes every track.');

  // A late transcript from a stopped capture cannot populate a draft or submit an answer.
  holdTranscription = true;
  await button('Turn microphone on').click();
  await phase('listening');
  await speakCandidate();
  for (let i = 0; !releaseTranscription && i < 60; i++) await page.waitForTimeout(50);
  assert.ok(releaseTranscription, 'The local transcribe fixture held the in-flight request.');
  const beforeDiscard = submitted.length;
  await button('End interview').click();
  await button('Discard session').click();
  releaseTranscription();
  holdTranscription = false;
  await page.waitForTimeout(250);
  assert.equal(submitted.length, beforeDiscard, 'A stopped stale transcript is never submitted.');
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);

  // Page lifecycle cleanup releases a fresh capture; sign-out also leaves no active track.
  await openInterview();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Page hide releases every interview track.');
  await endWithDiscard();
  await button('Sign out of local workspace').click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Sign-out releases every interview track.');
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(`P0 media Chrome fixture passed: ${submitted.length} automatic turn submissions, provisional transcript separation, continuation, interruption, microphone pause/resume, capture settlement, denial/device-loss recovery, and stale-result cancellation.`);
} catch (error) {
  console.error(serverLogs.slice(-2500));
  if (page) {
    console.error('Browser diagnostics:', JSON.stringify({ url: page.url(), errors, outside }, null, 2));
    await page.screenshot({ path: '/private/tmp/p0-media-browser-failure.png', fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
