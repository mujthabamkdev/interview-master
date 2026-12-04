import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Loopback fixture only. No model CLI, actual microphone, browser recognition or hosted media is used.
const port = Number(process.env.P1_MEDIA_TEST_PORT || 4561), base = `http://127.0.0.1:${port}`;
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
  let recordedOutcome, measurementReads=0, measurementRows=[], outcomeDeleteRequests=0;
  await page.route('**/api/practice/measurements',async route=>{measurementReads++;await route.fulfill({json:{version:'source-measurements-v1',source:'owner-scoped-saved-assessments',studyEvidence:false,note:'These are source-linked assessment records, not validated learning outcomes or study evidence.',rows:measurementRows}});});
  await page.route('**/api/practice/outcomes',async route=>{if(route.request().method()==='POST'){recordedOutcome=route.request().postDataJSON();measurementRows=[{id:'fixture-row',sessionId:'fixture-session',turnId:'fixture-turn',sourceKind:'interview',purpose:'interview',at:new Date().toISOString(),competencyId:'timer fixture',itemId:'fixture-item',score:82,rubricVersion:'fixture-v1',assistance:'unknown',exposure:'unknown',delay:'unknown'}];}if(route.request().method()==='DELETE')outcomeDeleteRequests++;await route.continue();});
  let sample={id:'fixture-artifact',taskId:'fixture-task',kind:'code',revision:1,contentHash:'old-hash',content:{code:'const original = true;'},checks:[]};
  let sharedRevision;
  await page.route('**/api/interviews',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const response=await route.fetch();const interview=await response.json();interview.workSample=sample;
    await route.fulfill({response,json:interview});
  });
  await page.route('**/api/practice/artifacts',async route=>{
    if(route.request().method()!=='POST')return route.continue();
    const input=route.request().postDataJSON();sample={...sample,id:'fixture-revision',revision:2,contentHash:'new-hash',content:input.content};
    await route.fulfill({json:sample});
  });
  await page.route('**/api/interviews/*/work-sample',async route=>{
    sharedRevision=route.request().postDataJSON();
    await route.fulfill({json:{interview:{id:route.request().url().split('/').at(-2),status:'active',workSample:sample}}});
  });
  let destination = 'companion', transcriptions = 0, heldTranscription, releaseTranscription, nextTranscript;
  const transcripts = ['I validate the cancellation boundary with a delayed response.', 'I assert that a stale result cannot replace the latest answer.', 'I would start with the ownership boundary.', 'Then I would verify cancellation.'];
  await page.route('**/api/speech', route => route.fulfill({ json: { ready: true, destination, message: 'Deterministic local speech fixture.', retention: 'temporary' } }));
  await page.route('**/api/speech/transcribe', async route => {
    transcriptions++;
    if (heldTranscription) await new Promise(resolve => { releaseTranscription = resolve; });
    await route.fulfill({ json: { text: nextTranscript ?? transcripts.shift() ?? 'A late fixture transcript must be ignored.' } }).catch(() => undefined);
    nextTranscript = undefined;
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
  await page.locator('input[name=name]').fill('Media Fixture Candidate');
  await page.locator('input[name=role]').fill('Backend engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  assert.equal(measurementReads,0,'Measurements are not read before consent.');
  await page.getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('heading',{name:'Your learning plan',exact:true}).waitFor();
  await page.getByLabel('Allow learning-outcome measurement').check();
  await page.locator('summary').filter({hasText:'Source-linked assessment measurements'}).click();
  await page.getByText('No current supported assessment rows are available.',{exact:true}).waitFor();
  assert.equal(measurementReads,1,'Consent enables the read-only measurement request.');
  await page.getByText('No (studyEvidence=false)',{exact:false}).waitFor();
  await page.locator('summary').filter({hasText:'Record a practice event'}).click();
  await page.locator('.curriculum-grid .curriculum-card').first().click();
  const activeTime=page.getByText(/Locally measured foreground time:/);
  await activeTime.waitFor();
  const readActiveSeconds=async()=>Number((await activeTime.textContent()).match(/time:\s*(\d+) sec/)?.[1]||0);
  await page.waitForTimeout(2200);
  const visibleSeconds=await readActiveSeconds();
  assert.ok(visibleSeconds>=1,'Consented, focused active practice accumulates tab-local foreground time.');
  await page.evaluate(()=>{Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>false});window.dispatchEvent(new Event('blur'));});
  await page.waitForTimeout(1800);
  assert.ok((await readActiveSeconds())<=visibleSeconds+1,'Window blur pauses the timer.');
  await page.evaluate(()=>{Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});window.dispatchEvent(new Event('focus'));});
  await page.waitForTimeout(2600);
  assert.ok((await readActiveSeconds())>=visibleSeconds+1,'Returning to the focused tab resumes timing.');
  await page.getByRole('button',{name:'Close exercise',exact:true}).click();
  await page.locator('input[name=outcomeCompetency]').fill('timer fixture');
  await page.locator('input[name=outcomeMinutes]').fill('7');
  await page.getByRole('button',{name:'Save candidate report',exact:true}).click();
  await page.getByText('Candidate-reported practice event saved.',{exact:false}).waitFor();
  assert.equal(recordedOutcome.activeMinutes,7,'An explicit edit overrides the local estimate in the candidate-selected report.');
  await page.getByText('fixture-item',{exact:false}).waitFor();
  assert.equal(measurementReads,2,'Saving an outcome refreshes the source-linked read.');
  const deletedResponsePromise=page.waitForResponse(response=>response.url().includes('/api/practice/outcomes')&&response.request().method()==='DELETE');
  await page.getByRole('button',{name:'Delete outcome reports and consent'}).click();
  const deletedResponse=await deletedResponsePromise;
  assert.equal(deletedResponse.status(),200,'Deleting outcome reports succeeds.');
  assert.equal(outcomeDeleteRequests,1,'Deleting outcomes calls the owner-scoped delete endpoint.');
  assert.equal(measurementReads,2,'Deleting consent does not issue another measurement read.');
  await page.getByRole('button',{name:'Today',exact:true}).click();
  const prepare = async () => { await page.getByRole('button', { name: 'Start an interview', exact: false }).click(); await page.getByRole('heading', { name: 'Optional audio check', exact: true }).waitFor(); };
  const begin = async () => { await page.getByRole('button', { name: 'Begin AI interview', exact: true }).click(); await page.locator('#answer').waitFor(); };
  const phase = value => page.locator(`[data-spoken-phase="${value}"]`).waitFor();
  const speak = async () => { await page.evaluate(() => { window.mediaFixture.level = .12; }); await page.waitForTimeout(500); await page.evaluate(() => { window.mediaFixture.level = 0; }); };
  const finishQuestion = async () => { await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; window.mediaFixture.currentSpeech = null; speech?.onend?.(); }); await phase('listening'); };
  const closeFinished = async () => { await page.getByRole('button', { name: 'Close dialog', exact: true }).click(); };
  const finishEmpty = async () => { await page.locator('.finish-button').click(); const discard = page.getByRole('button', { name: 'Finish & discard unsent answer', exact: true }); if (await discard.count()) await discard.click(); await closeFinished(); };

  await prepare();
  assert.equal(await page.evaluate(() => window.mediaFixture.cameraRequests), 0, 'Setup never requests camera permission automatically.');
  await page.getByRole('button', { name: 'Check camera permission', exact: true }).click();
  await page.getByText(/Camera permission and a video track are available/).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.at(-1).stopped), true, 'The clicked camera check stops its track immediately.');
  await page.evaluate(() => window.mediaFixture.cameraDenied = true);
  await page.getByRole('button', { name: 'Check camera permission', exact: true }).click();
  await page.getByText(/Camera permission was denied/).waitFor();
  await page.getByLabel('Audio only / text', { exact: true }).check();
  await begin();
  await page.getByText('Attached work sample', {exact:false}).click();
  await page.getByRole('button',{name:'Edit shared work sample',exact:true}).click();
  await page.locator('#shared-work-draft').fill('const revised = true;');
  assert.equal(sharedRevision,undefined,'Draft is not automatically shared');
  await page.getByRole('button',{name:'Save & share revision',exact:true}).click();
  await page.getByText('Revision shared.',{exact:false}).waitFor();
  assert.deepEqual(sharedRevision,{artifactId:'fixture-revision',expectedContentHash:'old-hash'});
  await page.getByText('Attached work sample', {exact:false}).click();
  await page.getByRole('button',{name:'Request thinking time',exact:true}).click();
  await page.getByRole('button',{name:'Repeat current question',exact:true}).click();
  assert.equal(await page.locator('.interviewer-portrait').count(), 0, 'Audio-only mode is an explicit real choice.');
  await page.getByRole('button', { name: 'Show illustration', exact: true }).click();
  await page.locator('.interviewer-portrait').waitFor();
  await page.locator('.spoken-actions select').selectOption({ label: '1.5 seconds' });
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click();
  await phase('speaking');
  assert.equal(await page.locator('.interviewer-portrait.is-speaking').count(), 1, 'Illustration speaks only after device playback starts.');
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.length), 0, 'Interviewer playback is never recorded as an answer.');
  await page.locator('.spoken-caption mark').waitFor();
  await page.getByRole('button', { name: 'Interrupt interviewer', exact: true }).click();
  await phase('listening');
  assert.equal(await page.locator('.interviewer-portrait.is-speaking').count(), 0);
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.at(-1).timeslice), 250);
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0);
  await page.getByLabel('Keep my next candidate microphone clips in this tab for playback').check();
  // Consent begins after this capture started: it must not retain it retroactively.
  await speak();
  await page.waitForTimeout(600);
  assert.equal(submitted.length, 0, 'A normal short pause does not end the turn.');
  await phase('speaking');
  assert.equal(submitted.length, 1, 'The first clip submits automatically without Stop/Send.');
  assert.ok(submitted[0].turnId);
  assert.equal(submitted[0].answer, 'I validate the cancellation boundary with a delayed response.');
  assert.ok(submitted[0].audioStartedElapsedSeconds >= 0 && submitted[0].audioEndedElapsedSeconds >= submitted[0].audioStartedElapsedSeconds);
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0, 'No retroactive consent');
  await finishQuestion();
  await speak();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(await page.locator('.local-answer-playback audio').count(), 1, 'Consented clip survives into round debrief');
  await page.evaluate(()=>{const audio=document.querySelector('.local-answer-playback audio');window.retiredClip=audio;audio.pause=()=>{window.playbackPaused=true;};audio.load=()=>{window.playbackEmptied=true;};});
  await page.getByLabel('Keep my next candidate microphone clips in this tab for playback').uncheck();
  assert.equal(await page.evaluate(()=>window.playbackPaused && window.playbackEmptied && !window.retiredClip.hasAttribute('src')),true,'Withdrawal stops and unloads buffered playback');
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0, 'Withdrawal removes playback');
  assert.equal(submitted.length, 2);
  assert.notEqual(submitted[0].turnId, submitted[1].turnId, 'Each automatic answer targets its server question.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Completion releases every track.');
  await page.locator('.answer-feedback summary').first().click();
  await page.getByText(/Answer received at .* on the interview clock/).first().waitFor();
  await page.getByText(/Approximate detected speech span .* on the interview clock/).first().waitFor();
  await page.getByText(/This score relies on a locally transcribed answer. Transcript accuracy is not measured/i).first().waitFor();
  await page.getByText(/Saved reports contain transcripts only/).first().waitFor();
  await closeFinished();

  // A pause after a clearly unfinished clause continues listening rather than sending too early.
  await prepare(); await begin();
  await page.locator('.spoken-actions select').selectOption({ label: '1.5 seconds' });
  const submissionsBeforeContinuation = submitted.length;
  nextTranscript = 'I would add a retry because';
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.waitForFunction(() => document.querySelector('#answer')?.value === 'I would add a retry because');
  await phase('listening');
  assert.equal(submitted.length, submissionsBeforeContinuation, 'A likely unfinished clause is not sent at the first quiet pause.');
  assert.equal(await page.locator('#answer').inputValue(), 'I would add a retry because');
  nextTranscript = 'the request may time out.';
  await speak(); await phase('speaking');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  assert.equal(submitted.at(-1).answer, 'I would add a retry because the request may time out.');
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  await finishEmpty();

  // Empty recognition during an intentional pause must not reopen the microphone.
  nextTranscript = '';
  await prepare(); await begin();
  await page.locator('.spoken-actions select').selectOption({ label: '1.5 seconds' });
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.getByRole('button', { name: 'Take thinking time', exact: true }).click(); await phase('paused');
  assert.match(await page.locator('.spoken-state').innerText(), /clip is held in this tab for retry/);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'An empty transcript cannot undo thinking time and reopen the mic.');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  await finishEmpty();

  // Finish first settles local capture, then requires an explicit discard decision.
  nextTranscript = 'I need time to verify the captured draft.';
  await prepare(); await begin();
  await page.locator('.spoken-actions select').selectOption({ label: '1.5 seconds' });
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.getByRole('button', { name: 'Take thinking time', exact: true }).click(); await phase('paused');
  const retainedDraft = 'I need time to verify the captured draft.';
  assert.equal(await page.locator('#answer').inputValue(), retainedDraft);
  await page.locator('.finish-button').click();
  await page.getByText(/Your draft has not been submitted for assessment/).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Finish stops the mic before showing the discard choice.');
  await page.getByRole('button', { name: 'Return to interview', exact: true }).click();
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  assert.equal(await page.locator('#answer').inputValue(), retainedDraft, 'Stopping the loop preserves the recognized draft.');
  await page.locator('.finish-button').click();
  await page.getByRole('button', { name: 'Finish & discard unsent answer', exact: true }).click();
  await closeFinished();

  // Intentional thinking time retains a recognized draft and never awards an answer by itself.
  await prepare(); await begin();
  await page.locator('.spoken-actions select').selectOption({ label: '1.5 seconds' });
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await speak();
  await page.getByRole('button', { name: 'Take thinking time', exact: true }).click(); await phase('paused');
  assert.equal(submitted.length, submissionsBeforeContinuation + 1);
  assert.equal(await page.locator('#answer').inputValue(), 'I would start with the ownership boundary.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  await page.getByRole('button', { name: 'Resume local spoken mode', exact: true }).click(); await phase('listening');
  await speak(); await phase('speaking');
  assert.equal(submitted.at(-1).answer, 'I would start with the ownership boundary. Then I would verify cancellation.');
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  await finishEmpty();

  // Hosted speech readiness cannot start this explicitly local mode.
  destination = 'hosted';
  await prepare(); await begin();
  const microphonesBefore = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click();
  await page.getByText(/Spoken mode requires a ready companion on this computer/).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), microphonesBefore);
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  destination = 'companion';
  await page.evaluate(() => window.mediaFixture.microphoneDenied = true);
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('error');
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  await page.evaluate(() => window.mediaFixture.microphoneDenied = false);
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await page.evaluate(() => window.mediaFixture.tracks.filter(track => !track.stopped).at(-1).disconnect()); await phase('error');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Device loss releases the whole capture.');
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();

  // A stopped in-flight clip must never submit or repopulate the draft later.
  heldTranscription = true;
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  const beforeLate = submitted.length;
  await speak();
  await page.waitForFunction(() => document.querySelector('[data-spoken-phase="thinking"]'));
  for (let i = 0; !releaseTranscription && i < 50; i++) await page.waitForTimeout(50);
  assert.ok(releaseTranscription);
  await page.getByRole('button', { name: 'Stop spoken mode', exact: true }).click();
  heldTranscription = false; releaseTranscription();
  await page.waitForTimeout(250);
  assert.equal(submitted.length, beforeLate);
  assert.equal(await page.locator('#answer').inputValue(), '');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);

  // Page lifecycle and sign-out stop device capture; resume always requires another user action.
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking'); await finishQuestion();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  assert.equal(await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).count(), 1);
  await page.getByRole('button', { name: 'Start local spoken mode', exact: true }).click(); await phase('speaking');
  await page.evaluate(() => document.querySelector('.workspace-auth').click());
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log(`P1 media browser fixture passed (consent, debrief, withdrawal plus P0 regression): ${transcriptions} local clip requests, multi-turn automatic answers, unfinished-clause continuation, interruption, sound-pause tolerance, thinking-time preservation, speech-boundary captions, disclosed original interviewer, audio-only mode, camera preflight, denied microphone, device loss, stale transcription rejection, pagehide and sign-out cleanup. This is deterministic fixture evidence, not real-device or streaming-provider proof.`);
} catch (error) { console.error(logs.slice(-2000)); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]); }
