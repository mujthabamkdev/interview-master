import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Loopback and synthetic browser media only. No provider, real device, hosted speech, or external request.
const port = Number(process.env.P1_MEDIA_TEST_PORT || 4561);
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
  const turnRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });

  let recordedOutcome, measurementReads = 0, measurementRows = [], outcomeDeleteRequests = 0;
  let attachmentRequest, revisionRequest, sharedRevision, turnWorkSamples = [];
  const revisionRequests = [];
  let holdArtifactUpload = false, releaseArtifactUpload, artifactUploadStarted;
  const artifactUploadStartedPromise = new Promise(resolve => { artifactUploadStarted = resolve; });
  await page.route('**/api/practice/measurements', async route => {
    measurementReads++;
    await route.fulfill({ json: { version: 'source-measurements-v1', source: 'owner-scoped-saved-assessments', studyEvidence: false, note: 'Source-linked assessment records are not study evidence.', rows: measurementRows } });
  });
  await page.route('**/api/practice/outcomes', async route => {
    if (route.request().method() === 'POST') {
      recordedOutcome = route.request().postDataJSON();
      measurementRows = [{ id: 'fixture-row', sessionId: 'fixture-session', turnId: 'fixture-turn', sourceKind: 'interview', purpose: 'interview', at: new Date().toISOString(), competencyId: 'timer fixture', itemId: 'fixture-item', score: 82, rubricVersion: 'fixture-v1', assistance: 'unknown', exposure: 'unknown', delay: 'unknown' }];
    }
    if (route.request().method() === 'DELETE') outcomeDeleteRequests++;
    await route.continue();
  });
  await page.route('**/api/practice/artifacts', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    if (holdArtifactUpload) {
      artifactUploadStarted();
      await new Promise(resolve => { releaseArtifactUpload = resolve; });
    }
    revisionRequests.push(route.request().postDataJSON());
    const response = await route.fetch();
    if (response.ok()) sharedRevision = await response.json();
    await route.fulfill({ response, ...(sharedRevision ? { json: sharedRevision } : {}) });
  });
  await page.route('**/api/interviews', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attachmentRequest = route.request().postDataJSON();
    return route.continue();
  });
  await page.route('**/api/interviews/*/work-sample', async route => {
    revisionRequest = route.request().postDataJSON();
    const response = await route.fetch();
    await route.fulfill({ response });
  });
  await page.route('**/api/interviews/*/turn', async route => {
    const body = route.request().postDataJSON();
    submitted.push(body);
    const response = await route.fetch();
    const result = await response.json();
    const answeredTurn = result.interview?.turns?.find(turn => turn.id === body.turnId);
    turnWorkSamples.push(answeredTurn?.workSample);
    await route.fulfill({ response, json: result });
  });

  let destination = 'companion';
  let transcriptionFails = false;
  let holdTranscription = false;
  let releaseTranscription;
  let nextTranscript = '';
  const transcripts = [
    'I validate the cancellation boundary with a delayed response.',
    'I assert that a stale result cannot replace the latest answer.',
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
  const finishQuestion = async () => {
    await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; window.mediaFixture.currentSpeech = null; speech?.onend?.(); });
    await phase('listening');
  };
  const speakCandidate = async () => {
    await page.evaluate(() => { window.mediaFixture.level = .12; });
    await page.waitForTimeout(550);
    await page.evaluate(() => { window.mediaFixture.level = 0; });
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
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const sampleResponse = await page.request.post(base + '/api/practice/artifacts', {
    headers: { authorization: `Bearer ${token}` },
    data: { taskId: 'signals', kind: 'code', content: { code: 'const original = true;' } },
  });
  assert.equal(sampleResponse.status(), 200, 'The synthetic saved revision was created locally.');
  const sample = await sampleResponse.json();
  await page.reload();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  assert.equal(measurementReads,0,'Measurements are not read before consent.');
  await page.locator('.sidebar .settings-link').click();
  await page.locator('.settings-tabs').getByRole('button', { name: 'Privacy & backups', exact: true }).click();
  await page.locator('.measurement-settings > summary').click();
  await page.locator('.measurement-settings').getByLabel('Keep optional practice logs', { exact: true }).check();
  await page.locator('.source-measurements > summary').click();
  await page.getByText('No current supported assessment rows are available.',{exact:true}).waitFor();
  assert.equal(measurementReads,1,'Consent enables the read-only measurement request.');
  await page.getByText('Not established',{exact:false}).waitFor();
  await page.locator('.sidebar nav').getByRole('button', { name: 'Learning', exact: true }).click();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.curriculum-grid .curriculum-card').first().click();
  await page.locator('.exercise-workbench').waitFor();
  await page.evaluate(() => {
    const clock = window.practiceTimerClock;
    clock.now = clock.nativeNow();
    clock.enabled = true;
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    window.dispatchEvent(new Event('focus'));
    for (let second = 0; second < 45; second++) {
      clock.now += 1000;
      window.dispatchEvent(new Event('focus'));
    }
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
    window.dispatchEvent(new Event('blur'));
    for (let second = 0; second < 35; second++) {
      clock.now += 1000;
      window.dispatchEvent(new Event('focus'));
    }
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    window.dispatchEvent(new Event('focus'));
    for (let second = 0; second < 20; second++) {
      clock.now += 1000;
      window.dispatchEvent(new Event('focus'));
    }
  });
  await page.getByRole('button',{name:'Close exercise',exact:true}).click();
  await page.evaluate(() => { window.practiceTimerClock.enabled = false; });
  await page.locator('.sidebar .settings-link').click();
  await page.locator('.settings-tabs').getByRole('button', { name: 'Privacy & backups', exact: true }).click();
  await page.locator('.measurement-settings > summary').click();
  await page.locator('.measurement-settings details > summary').filter({ hasText: 'Add a practice log' }).click();
  await page.getByText(/Estimated active-tab time:\s*1 min\./).waitFor();
  await page.locator('input[name=outcomeCompetency]').fill('timer fixture');
  const firstOutcomeMeasurements = page.waitForResponse(response => response.url() === base + '/api/practice/measurements' && response.request().method() === 'GET');
  await page.getByRole('button',{name:'Save practice log',exact:true}).click();
  assert.equal((await firstOutcomeMeasurements).status(), 200);
  await page.getByText('Candidate-reported practice event saved.',{exact:false}).waitFor();
  assert.equal(recordedOutcome.activeMinutes,1,
    'One minute of focused practice, with blur excluded and focus resumed, is used in the saved practice log.');
  await page.locator('.measurement-settings details > summary').filter({ hasText: 'Add a practice log' }).click();
  await page.locator('.measurement-settings details > summary').filter({ hasText: 'Add a practice log' }).click();
  await page.locator('input[name=outcomeCompetency]').fill('timer fixture');
  await page.locator('input[name=outcomeMinutes]').fill('7');
  const secondOutcomeMeasurements = page.waitForResponse(response => response.url() === base + '/api/practice/measurements' && response.request().method() === 'GET');
  await page.getByRole('button',{name:'Save practice log',exact:true}).click();
  assert.equal((await secondOutcomeMeasurements).status(), 200);
  await page.getByText('Candidate-reported practice event saved.',{exact:false}).waitFor();
  assert.equal(recordedOutcome.activeMinutes,7,'An explicit edit overrides the local estimate in the candidate-selected report.');
  await page.locator('.source-measurements > summary').click();
  await page.getByText('fixture-item',{exact:false}).waitFor();
  assert.equal(measurementReads,3,'Saving outcomes refreshes the source-linked read.');
  const deletedResponsePromise=page.waitForResponse(response=>response.url().includes('/api/practice/outcomes')&&response.request().method()==='DELETE');
  await page.getByRole('button',{name:'Delete practice logs & turn off tracking',exact:true}).click();
  const deletedResponse=await deletedResponsePromise;
  assert.equal(deletedResponse.status(),200,'Deleting outcome reports succeeds.');
  assert.equal(outcomeDeleteRequests,1,'Deleting outcomes calls the owner-scoped delete endpoint.');
  assert.equal(measurementReads,3,'Deleting consent does not issue another measurement read.');
  await page.getByRole('button',{name:'Today',exact:true}).click();

  // Attach a saved revision through the actual setup options before starting the voice room.
  await button('Start an interview').click();
  await button('Interview options').click();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.advanced-setup').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await page.getByRole('group', { name: 'Attach saved work sample', exact: true }).locator('button.select-card-btn').filter({ hasText: sample.taskId }).first().click();
  await button('Continue').click();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), 0,
    'Setup attachment never requests microphone access.');
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  if (await button('Use audio only').isVisible()) await button('Use audio only').click();
  await phase('speaking');
  assert.equal(await page.locator('#answer').count(), 0,
    'A working voice interview does not expose the typing fallback.');
  assert.equal(attachmentRequest.artifactId, sample.id, 'Start shares only the explicitly selected revision.');
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.filter(recorder => recorder.state === 'recording').length), 0,
    'Interviewer playback is not recorded as candidate audio.');
  await page.locator('.room-options > summary').click();
  const playback = page.locator('.playback-details');
  await playback.locator('summary').click();
  const retentionToggle = playback.locator('input[type="checkbox"]');
  assert.equal(await retentionToggle.isChecked(), false,
    'Temporary answer audio is not retained unless the candidate opts in.');
  await page.locator('.attached-work-sample').getByRole('heading', { name: 'Attached work sample · code revision 1', exact: true }).waitFor();
  await page.locator('.attached-work-sample').getByText('const original = true;', { exact: true }).first().waitFor();
  await page.locator('.attached-work-sample').getByText('No saved execution checks are attached to this revision.', { exact: true }).first().waitFor();
  await finishQuestion();

  // A paused microphone allows a revision to be shared. The next interviewer turn
  // must receive that exact saved revision, and its new checks start empty.
  await button('Turn microphone off').click();
  await phase('paused');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Pausing the microphone releases the active track before sharing.');
  assert.equal(await page.locator('#answer').count(), 0,
    'Pausing the microphone alone does not expose typing.');
  await button('Voice isn’t working').click();
  await page.locator('#answer').waitFor();
  await page.getByRole('button', { name: 'Edit shared work sample', exact: true }).click();
  await page.locator('#shared-work-draft').fill('const revised = true;');
  const shareButton = page.getByRole('button', { name: 'Save & share revision', exact: true });
  assert.equal(await shareButton.isEnabled(), true,
    'The revision action is enabled while the microphone is paused.');
  await page.locator('#answer').fill('Draft retained while the revision is shared.');
  holdArtifactUpload = true;
  await shareButton.click();
  await artifactUploadStartedPromise;
  const microphoneButton = button('Turn microphone on');
  assert.equal(await microphoneButton.isDisabled(), true,
    'The microphone cannot resume while a work-sample revision is uploading.');
  assert.equal(await button('Send typed answer').isDisabled(), true);
  assert.equal(await button('Skip · I don’t know').isDisabled(), true);
  assert.equal(await button('Pause interview').isDisabled(), true,
    'Pausing cannot persist a competing update during a revision upload.');
  assert.equal(await button('End interview').isDisabled(), true,
    'Ending cannot race a revision upload or silently ignore Save session.');
  const microphoneRequestsBeforeRelease = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  releaseArtifactUpload();
  holdArtifactUpload = false;
  await page.getByRole('status').filter({ hasText: 'Revision shared.' }).waitFor();
  assert.equal(await microphoneButton.isDisabled(), false,
    'The microphone becomes available after the revision is attached.');
  assert.equal(await button('End interview').isEnabled(), true,
    'Ending becomes available after the revision is attached.');
  assert.equal(await button('Pause interview').isEnabled(), true,
    'Pausing becomes available after the revision is attached.');
  assert.equal(await page.locator('#answer').inputValue(), 'Draft retained while the revision is shared.');
  await page.locator('#answer').fill('');
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), microphoneRequestsBeforeRelease,
    'Sharing a revision does not start capture.');
  assert.equal(revisionRequests.length, 1);
  assert.deepEqual(revisionRequests[0].content, { code: 'const revised = true;' });
  assert.equal(revisionRequest.expectedContentHash, sample.contentHash,
    'Sharing is guarded by the revision currently attached to the interview.');
  assert.equal(revisionRequest.artifactId, sharedRevision.id);
  assert.equal(sharedRevision.revision, sample.revision + 1);
  assert.notEqual(sharedRevision.contentHash, sample.contentHash);
  assert.deepEqual(sharedRevision.checks, [], 'Execution checks never carry across a content revision.');
  await page.locator('.attached-work-sample').getByText('const revised = true;', { exact: true }).first().waitFor();
  assert.equal(await page.locator('.attached-work-sample').getByRole('heading', { name: 'Attached work sample · code revision 2', exact: true }).count(), 1,
    'The interviewer room now displays revision 2.');

  // Opt in before candidate capture. Clips are available only in this tab and are
  // removed immediately when the candidate withdraws consent.
  await retentionToggle.check();
  assert.equal(await retentionToggle.isChecked(), true);
  await button('Turn microphone on').click();
  await phase('speaking');
  assert.equal(await page.locator('#answer').count(), 0,
    'Restoring working voice hides the explicitly requested typing fallback.');
  await finishQuestion();
  const voicesBeforeAnswer = await page.evaluate(() => window.mediaFixture.voices.length);
  await speakCandidate();
  await page.waitForFunction(count => window.mediaFixture.voices.length > count, voicesBeforeAnswer);
  await phase('speaking');
  assert.equal(submitted.length, 1);
  assert.equal(turnWorkSamples[0]?.contentHash, sharedRevision.contentHash,
    'The interviewer receives the newly shared revision with the next answer.');

  // A retained clip is playable during the live round. Withdrawal clears it while
  // keeping the live disclosure and consent control available for later captures.
  if (await playback.getAttribute('open') === null) await playback.locator('summary').click();
  await page.locator('.local-answer-playback audio').first().waitFor();
  assert.equal(await page.locator('.local-answer-playback audio').count(), 1,
    'An opted-in candidate capture remains playable during the round.');
  await retentionToggle.uncheck();
  assert.equal(await retentionToggle.isChecked(), false);
  assert.equal(await playback.count(), 1, 'The live playback disclosure remains available after withdrawal.');
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0,
    'Withdrawing consent removes retained clips immediately.');
  await finishQuestion();
  await speakCandidate();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(submitted.length, 2);
  assert.equal(turnWorkSamples[1]?.contentHash, sharedRevision.contentHash,
    'The updated revision remains in interviewer context on continuation.');
  assert.notEqual(submitted[0].turnId, submitted[1].turnId);
  assert.equal(await page.locator('.local-answer-playback audio').count(), 0,
    'The withdrawn clip remains cleared through debrief.');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true,
    'Round completion releases all microphone tracks.');
  await page.locator('.report-transcript > summary').click();
  await page.locator('.answer-feedback').first().waitFor();
  await page.getByText(/Answer received at .* on the interview clock/).first().waitFor();
  await page.getByText(/Detected speech: approximately .* on the interview clock; not word-level alignment\./).first().waitFor();
  await page.getByText(/Scored from local transcription; accuracy is unmeasured\..*Corrections invalidate this assessment\./i).first().waitFor();
  await page.getByText(/Transcripts only\. Opted-in audio stays in this round’s tab playback panel until cleared; video is never retained\./).first().waitFor();
  assert.deepEqual(outside, [], 'Browser requests stayed within the loopback fixture.');
  assert.deepEqual(errors, [], 'No browser runtime errors occurred.');
  console.log('P1 media Chrome fixture passed: consent-gated source measurements, foreground timing, explicit practice report override, consent deletion, saved work-sample revision and interviewer continuation, opt-in playback and withdrawal, automatic voice turns, and speech-span debrief.');
} catch (error) {
  console.error(serverLogs.slice(-2500));
  if (page) {
    console.error('Browser diagnostics:', JSON.stringify({ url: page.url(), errors, outside }, null, 2));
    await page.screenshot({ path: '/private/tmp/p1-media-browser-failure.png', fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
