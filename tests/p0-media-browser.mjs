import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Loopback fixture only. No model CLI, actual microphone, browser recognition or hosted media is used.
const port = Number(process.env.P0_MEDIA_TEST_PORT || 4327), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, logs = '';
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  page.setDefaultTimeout(12000);
  const errors = [], submitted = [], outside = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });
  let destination = 'companion', transcriptions = 0, heldTranscription, releaseTranscription, nextTranscript, transcriptionFails = false;
  const transcripts = ['I validate the cancellation boundary with a delayed response.', 'I assert that a stale result cannot replace the latest answer.', 'I would start with the ownership boundary.', 'Then I would verify cancellation.'];
  await page.route('**/api/speech', route => route.fulfill({ json: { ready: true, destination, message: 'Deterministic local speech fixture.', retention: 'temporary' } }));
  await page.route('**/api/speech/transcribe', async route => {
    transcriptions++;
    const snapshot=Buffer.from(route.request().postDataJSON().base64,'base64').toString()==='deterministic preview audio';
    if (heldTranscription) await new Promise(resolve => { releaseTranscription = resolve; });
    if (transcriptionFails) { await route.fulfill({ status: 503, json: { error: 'Deterministic failed speech clip.' } }); return; }
    await route.fulfill({ json: { text: snapshot?'Provisional automatic words.':nextTranscript ?? transcripts.shift() ?? 'A late fixture transcript must be ignored.' } }).catch(() => undefined);
    if(!snapshot)nextTranscript = undefined;
  });
  await page.route('**/api/interviews/*/turn', async route => { submitted.push(route.request().postDataJSON()); await route.continue(); });
  await page.addInitScript(() => {
    const fixture = window.mediaFixture = { level: 0, tracks: [], recorders: [], voices: [], browserRecognition: 0, cameraDenied: false, microphoneDenied: false, cameraRequests: 0, microphoneRequests: 0, currentSpeech: null, cancels: 0, heldPermission: false, releasePermission: null };
    window.SpeechRecognition = class { start() { fixture.browserRecognition++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Device fixture voice' }],
      cancel() { fixture.cancels++; fixture.currentSpeech = null; },
      speak(utterance) { fixture.voices.push(utterance.text); fixture.currentSpeech = utterance; setTimeout(() => { if (fixture.currentSpeech === utterance) { utterance.onstart?.(); utterance.onboundary?.({ name: 'word', charIndex: 0, charLength: 3 }); } }, 0); },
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
      start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
      stop() { if (this.state === 'inactive') return; this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({ data: new Blob(['deterministic audio clip']) }); this.onstop?.(); }, 0); }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      const camera = constraints.video !== false;
      if (camera) fixture.cameraRequests++; else fixture.microphoneRequests++;
      if (camera ? fixture.cameraDenied : fixture.microphoneDenied) throw new DOMException('Permission denied', 'NotAllowedError');
      if (fixture.heldPermission) await new Promise(resolve => { fixture.releasePermission = resolve; });
      const listeners = {};
      const track = { kind: camera ? 'video' : 'audio', stopped: false, stop() { this.stopped = true; }, addEventListener(name, callback) { listeners[name] = callback; }, disconnect() { listeners.ended?.(); } };
      fixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => camera ? [] : [track], getVideoTracks: () => camera ? [track] : [] };
    } });
  });
  await page.goto(base);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.locator('.sidebar .settings-link').click();
  await page.locator('input[name=name]').fill('Media Fixture Candidate');
  await page.locator('input[name=role]').fill('Backend engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  const prepare = async () => {
    await page.locator('.sidebar nav').getByRole('button', { name: 'Today', exact: true }).click();
    await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
    await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();
    await page.locator('.optional-checks summary').click();
    await page.getByRole('heading', { name: 'Optional audio check', exact: true }).waitFor();
  };
  const begin = async () => { await page.getByRole('button', { name: 'Start interview', exact: true }).click(); await page.locator('#answer').waitFor({ state: 'attached' }); };
  const phase = value => page.locator(`.voice-orb[data-state="${value}"]`).waitFor();
  const speak = async () => { await page.evaluate(() => { window.mediaFixture.level = .12; }); await page.waitForTimeout(500); await page.evaluate(() => { window.mediaFixture.level = 0; }); };
  const finishQuestion = async () => { await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; window.mediaFixture.currentSpeech = null; speech?.onend?.(); }); await phase('listening'); };
  const closeFinished = async () => { await page.getByRole('button', { name: 'Back to interviews', exact: true }).click(); };
  const finishEmpty = async () => { await page.getByRole('button',{name:'End interview',exact:true}).click(); await page.getByRole('button', { name: 'Discard session', exact: true }).click(); await page.locator('.app-shell').waitFor(); };

  await prepare();
  assert.equal(await page.evaluate(() => window.mediaFixture.cameraRequests), 0, 'Setup never requests camera permission automatically.');
  await page.getByRole('button', { name: 'Check camera permission', exact: true }).click();
  await page.getByText(/Camera permission and a video track are available/).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.at(-1).stopped), true, 'The clicked camera check stops its track immediately.');
  await page.evaluate(() => window.mediaFixture.cameraDenied = true);
  await page.getByRole('button', { name: 'Check camera permission', exact: true }).click();
  await page.getByText(/Camera permission was denied/).waitFor();
  await page.getByRole('button',{name:'Back to choices',exact:true}).click();
  await page.locator('.advanced-setup summary').click();
  await page.getByLabel('Audio only / text', { exact: true }).check();
  await page.getByRole('button',{name:'Check my setup',exact:true}).click();
  await begin();
  await phase('speaking');
  await page.locator('.room-options > summary').click();
  await page.locator('.playback-details summary').click();
  assert.equal(await page.getByLabel('Keep my next candidate microphone clips in this tab for playback').isChecked(), false, 'Playback retention requires explicit opt-in.');
  assert.equal(await page.locator('.interviewer-portrait').count(), 0, 'Audio-only mode is an explicit real choice.');
  await page.getByRole('button', { name: 'Show illustration', exact: true }).click();
  await page.locator('.interviewer-portrait').waitFor();
  await page.locator('.voice-settings select').selectOption({ label: '1.5 seconds' });
  assert.equal(await page.locator('.interviewer-portrait.is-speaking').count(), 1, 'Illustration speaks only after device playback starts.');
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.length), 0, 'Interviewer playback is never recorded as an answer.');
  await page.locator('.voice-transcript summary').click();
  await page.locator('.voice-transcript .spoken-caption mark').waitFor();
  await page.getByRole('button', { name: 'Interrupt interviewer', exact: true }).click();
  await phase('listening');
  assert.equal(await page.locator('.interviewer-portrait.is-speaking').count(), 0);
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.at(-1).timeslice), 250);
  await page.evaluate(()=>{
    window.mediaFixture.level=.12;
    window.mediaFixture.recorders.at(-1).ondataavailable?.({data:new Blob(['deterministic preview audio'])});
  });
  await page.locator('.spoken-caption p').filter({hasText:'Provisional automatic words.'}).waitFor({timeout:9000});
  assert.equal(await page.locator('#answer').inputValue(),'','An automatic-mode preview remains separate from the final draft.');
  assert.equal(submitted.length,0,'A provisional automatic transcript never submits an answer.');
  assert.equal(await page.locator('[data-spoken-phase="listening"]').count(),1,'The microphone stays in listening state while the provisional transcript appears.');
  await page.locator('.room-options > summary').click();
  await page.evaluate(()=>window.mediaFixture.level=0);
  await page.waitForTimeout(600);
  assert.equal(submitted.length, 0, 'A normal short pause does not end the turn.');
  await phase('speaking');
  assert.equal(submitted.length, 1, 'The first clip submits automatically without Stop/Send.');
  assert.ok(submitted[0].turnId);
  assert.equal(submitted[0].answer, 'I validate the cancellation boundary with a delayed response.');
  assert.ok(submitted[0].audioStartedElapsedSeconds >= 0 && submitted[0].audioEndedElapsedSeconds >= submitted[0].audioStartedElapsedSeconds);
  await finishQuestion();
  await speak();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(submitted.length, 2);
  assert.notEqual(submitted[0].turnId, submitted[1].turnId, 'Each automatic answer targets its server question.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Completion releases every track.');
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0, 'Default participation retains no playable microphone clips.');
  await page.locator('.answer-feedback').first().getByRole('heading', { name: /Question 1/ }).waitFor();
  await page.getByText(/Answer received at .* on the interview clock/).first().waitFor();
  await page.getByText(/Approximate detected speech span .* on the interview clock/).first().waitFor();
  await page.getByText(/This score relies on a locally transcribed answer\. Transcript accuracy is not measured\./i).first().waitFor();
  await page.getByText(/Saved reports contain transcripts only\. Any opted-in audio clips are available only in this round’s tab playback panel until cleared; video is never retained/).first().waitFor();
  await closeFinished();

  // A pause after a clearly unfinished clause continues listening rather than sending too early.
  await prepare();
  const submissionsBeforeContinuation = submitted.length;
  nextTranscript = 'I would add a retry because';
  await begin(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.waitForFunction(() => document.querySelector('#answer')?.value === 'I would add a retry because');
  await phase('listening');
  assert.equal(submitted.length, submissionsBeforeContinuation, 'A likely unfinished clause is not sent at the first quiet pause.');
  assert.equal(await page.locator('#answer').inputValue(), 'I would add a retry because');
  nextTranscript = 'the request may time out.';
  await speak(); await phase('speaking');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  assert.equal(submitted.at(-1).answer, 'I would add a retry because the request may time out.');
  await finishEmpty();

  // Empty recognition during an intentional pause must not reopen the microphone.
  nextTranscript = '';
  await prepare(); await begin(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.getByRole('button', { name: 'Turn microphone off', exact: true }).click(); await phase('paused');
  assert.match(await page.locator('.voice-stage-status').innerText(), /No clear speech was recognized/);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'An empty transcript cannot undo thinking time and reopen the mic.');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  await finishEmpty();

  // Intentional thinking time retains a recognized draft and never awards an answer by itself.
  await prepare(); await begin(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.getByRole('button', { name: 'Turn microphone off', exact: true }).click(); await phase('paused');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  assert.equal(await page.locator('#answer').inputValue(), 'I would start with the ownership boundary.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click(); await phase('listening');
  await speak(); await phase('speaking');
  assert.equal(submitted.at(-1).answer, 'I would start with the ownership boundary. Then I would verify cancellation.');
  await finishEmpty();

  // Failed speech holds the clip for retry and blocks Pause until resolved.
  await prepare();
  transcriptionFails = true;
  await begin(); await phase('speaking'); await finishQuestion();
  await speak(); await phase('error');
  assert.match(await page.locator('.voice-stage-status').innerText(), /Local transcription failed.*clip is held in this tab for retry/);
  const failedClipRequests = transcriptions, microphonesBeforeClipRetry = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click(); await phase('error');
  assert.equal(transcriptions, failedClipRequests + 1, 'Retrying retains the same clip without reopening the mic.');
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), microphonesBeforeClipRetry);
  await page.getByRole('button', { name: 'Pause interview', exact: true }).click();
  await page.getByText(/speech clip is still held in this tab/i).waitFor();
  transcriptionFails = false;
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click();
  await phase('speaking');
  await finishEmpty();

  // Hosted speech readiness cannot start local spoken mode.
  destination = 'hosted';
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await prepare();
  await page.getByRole('button', { name: 'Back to choices', exact: true }).click();
  await page.getByRole('radio', { name: /Speak automatically/ }).check();
  await page.getByRole('button', { name: 'Check my setup', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: 'Start interview', exact: true }).isDisabled(), true, 'Hosted speech cannot start local automatic spoken mode.');
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click();
  destination = 'companion';
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  const refreshedSpeech = page.waitForResponse(response => response.url() === base + '/api/speech');
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  assert.equal((await (await refreshedSpeech).json()).destination, 'companion');
  await prepare();
  await page.evaluate(() => window.mediaFixture.microphoneDenied = true);
  await begin(); await phase('error');
  await page.evaluate(() => window.mediaFixture.microphoneDenied = false);
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click(); await phase('listening');
  await page.evaluate(() => window.mediaFixture.tracks.filter(track => !track.stopped).at(-1).disconnect()); await phase('error');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Device loss releases the whole capture.');
  await finishEmpty();

  // A stopped in-flight clip after Pause/End must never submit later.
  heldTranscription = true;
  await prepare(); await begin(); await phase('speaking'); await finishQuestion();
  const beforeLate = submitted.length;
  await speak();
  await page.waitForFunction(() => document.querySelector('[data-spoken-phase="thinking"]'));
  for (let i = 0; !releaseTranscription && i < 50; i++) await page.waitForTimeout(50);
  assert.ok(releaseTranscription);
  await page.getByRole('button', { name: 'End interview', exact: true }).click();
  await page.getByRole('button', { name: 'Discard session', exact: true }).click();
  heldTranscription = false; releaseTranscription();
  await page.waitForTimeout(250);
  assert.equal(submitted.length, beforeLate);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);

  // Page lifecycle and sign-out stop device capture; resume always requires another user action.
  await prepare(); await begin(); await phase('speaking'); await finishQuestion();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  await page.getByRole('button', { name: 'Turn microphone on', exact: true }).click(); await phase('speaking');
  await page.getByRole('button', { name: 'Pause interview', exact: true }).click();
  await page.getByRole('button', { name: 'Resume interview', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Pausing stops device capture.');
  await page.goBack();
  await page.locator('.app-shell').waitFor();
  await page.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(`P0 media browser fixture passed: ${transcriptions} local clip requests, multi-turn automatic answers, unfinished-clause continuation, interruption, sound-pause tolerance, thinking-time preservation, speech-boundary captions, disclosed original interviewer, audio-only mode, camera preflight, denied microphone, device loss, stale transcription rejection, pagehide and sign-out cleanup. This is deterministic fixture evidence, not real-device or streaming-provider proof.`);
} catch (error) { console.error(logs.slice(-2000)); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]); }
