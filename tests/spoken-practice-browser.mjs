import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

// Deterministic in-memory companion, fake AI, synthetic audio and intercepted recall assessment.
// No real microphone, browser speech recognition or provider endpoint is used.
// Build first: npm run build:web && node tests/spoken-practice-browser.mjs
const port = Number(process.env.SPOKEN_PRACTICE_PORT || 4374), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let browser, page, logs = '', currentCheck, sequence = 0;
let requiresIndependent = false, speechDestination = 'companion', failTranscription = false, failAssessmentOnce = false;
let transcript = 'I cancel stale work and assert that only the newest response updates the screen.';
const errors = [], external = [], submissions = [], clips = [];
const assessment = answer => ({ status: 'assessed', score: 75, confidence: 'medium', strengths: ['States an observable boundary.'], improvements: ['Add a delayed-response test.'], evidence: [{ quote: answer, observation: 'Synthetic saved candidate answer.' }], nextExercise: 'Write the delayed-response test.', rubricVersion: 'fixture-v1' });
const diagnosticState = () => ({ checks: currentCheck ? [currentCheck] : [], sessions: [], due: [], learnerState: { competencies: [] } });
try {
  for (let attempt = 0; ; attempt++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (attempt === 100 || server.exitCode !== null) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(url.origin); await route.abort(); return; }
    if (url.pathname === '/api/speech') return route.fulfill({ json: speechReadiness({ destination: speechDestination, playback: 'browser' }) });
    if (url.pathname === '/api/speech/transcribe') {
      clips.push(request.postDataJSON());
      return route.fulfill(failTranscription ? { status: 503, json: { error: 'Synthetic transcription failure' } } : { json: { text: transcript } });
    }
    if (url.pathname === '/api/diagnostics') {
      assert.match(request.headers().authorization || '', /^Bearer /, 'Recall uses the authenticated workspace.');
      if (request.method() === 'POST') {
        currentCheck = { id: `spoken-check-${++sequence}`, purpose: 'diagnostic', competencyId: 'cancellation', question: 'How would you verify cancellation when an older response arrives last?', status: 'awaiting_answer', exposure: 'unseen-bank-item', delay: 'immediate', assistance: 'unknown', requiresIndependent, createdAt: new Date().toISOString() };
        return route.fulfill({ json: { id: `diagnostic-${sequence}`, status: 'active', checks: [currentCheck], checkIds: [currentCheck.id] } });
      }
      return route.fulfill({ json: diagnosticState() });
    }
    if (/^\/api\/retrieval\/[^/]+\/answer$/.test(url.pathname)) {
      const submitted = request.postDataJSON(); submissions.push(submitted);
      if (failAssessmentOnce) { failAssessmentOnce = false; return route.fulfill({ status: 503, json: { error: 'Synthetic assessment failed before save' } }); }
      currentCheck = { ...currentCheck, ...submitted, status: 'assessed', assessment: assessment(submitted.answer) };
      return route.fulfill({ json: currentCheck });
    }
    if (url.pathname.startsWith('/api/diagnostics/') || url.pathname.startsWith('/api/retrieval')) throw new Error(`Unexpected recall fixture request: ${request.method()} ${url.pathname}`);
    await route.fallback();
  });
  await page.addInitScript(() => {
    const fixture = window.practiceFixture = { level: 0, tracks: [], recorders: [], voices: [], currentSpeech: null, cancels: 0, microphoneRequests: 0, recognitionStarts: 0, microphoneDenied: false, holdPermission: false, releasePermission: null };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { fixture.recognitionStarts++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Ava (Enhanced)', voiceURI: 'fixture-enhanced-ava' }],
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
        setTimeout(() => { this.ondataavailable?.({ data: new Blob(['synthetic practice audio']) }); this.onstop?.(); }, 0);
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      if (!constraints.audio || constraints.video !== false) throw new Error('Only practice microphone requests are allowed in this fixture.');
      fixture.microphoneRequests++;
      if (fixture.microphoneDenied) throw new DOMException('Synthetic microphone permission denied', 'NotAllowedError');
      if (fixture.holdPermission) await new Promise(resolve => { fixture.releasePermission = resolve; });
      const track = { stopped: false, stop() { this.stopped = true; }, addEventListener() {} };
      fixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    } });
  });
  const recall = page.locator('#recall-check');
  const button = name => recall.getByRole('button', { name, exact: true });
  const navigate = async name => {
    const menu = page.getByRole('button', { name: 'Open navigation', exact: true });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
  };
  const learning = async () => {
    await navigate('Learning');
    await page.getByRole('navigation', { name: 'Learning activities' }).getByRole('button', { name: 'My practice', exact: true }).click();
  };
  const openCheck = async () => {
    await learning();
    await page.getByRole('button', { name: 'Start short diagnostic', exact: true }).click();
    await button('Start spoken answer').waitFor();
  };
  const noComposer = async () => assert.equal(await recall.locator('textarea').count(), 0, 'A healthy spoken check has no typing composer.');
  const microphoneRequests = () => page.evaluate(() => window.practiceFixture.microphoneRequests);
  const mediaStopped = async label => {
    assert.equal(await page.evaluate(() => window.practiceFixture.tracks.every(track => track.stopped)), true, `${label}: all tracks stop.`);
    assert.equal(await page.evaluate(() => window.practiceFixture.recorders.every(recorder => recorder.state === 'inactive')), true, `${label}: no recorder stays active.`);
    assert.equal(await page.evaluate(() => window.practiceFixture.currentSpeech), null, `${label}: speech is cancelled.`);
  };
  const beginPlayback = async expected => {
    await page.waitForFunction(() => !!window.practiceFixture.currentSpeech);
    if (expected) assert.ok((await page.evaluate(() => window.practiceFixture.currentSpeech.text)).includes(expected));
    assert.equal(await page.evaluate(() => window.practiceFixture.recorders.some(recorder => recorder.state === 'recording')), false, 'Playback cannot capture microphone audio.');
    await page.evaluate(() => window.practiceFixture.currentSpeech.onstart?.());
  };
  const finishPlayback = async () => page.evaluate(() => { const speech = window.practiceFixture.currentSpeech; window.practiceFixture.currentSpeech = null; speech.onend?.(); });
  const listen = async () => button('Pause answer microphone').waitFor();
  const start = async (name = 'Start spoken answer') => { await button(name).click(); await beginPlayback(); await finishPlayback(); await listen(); };
  const voiceSample = async () => { await page.evaluate(() => window.practiceFixture.level = .12); await page.waitForTimeout(550); await page.evaluate(() => window.practiceFixture.level = 0); };
  const readback = async expected => {
    await beginPlayback(`I heard: ${expected}`);
    assert.equal(await button('Confirm transcript and assess').isDisabled(), true, 'Assessment waits until the readback is stopped or complete.');
    await noComposer();
  };
  const api = async (path, method = 'GET', data) => {
    const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
    const response = await page.request.fetch(base + path, { method, headers: { authorization: `Bearer ${token}` }, ...(data === undefined ? {} : { data }) });
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  };
  await page.goto(base);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.locator('.interviewer-home').waitFor();
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Spoken Practice Candidate', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true });
  // Persist an actual report through only the fixture's injected interview generator.
  const saved = await api('/api/interviews', 'POST', { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 });
  await api(`/api/interviews/${saved.id}/turn`, 'POST', { answer: 'I delayed an older response and asserted the newest value stayed visible.' });
  await api(`/api/interviews/${saved.id}/turn`, 'POST', { answer: 'I verified that canceling a client request does not imply server work has stopped.' });
  const savedReport = await api(`/api/interviews/${saved.id}`);
  assert.equal(savedReport.status, 'completed');
  await page.reload();

  await openCheck();
  await noComposer();
  assert.equal(await microphoneRequests(), 0, 'Opening the diagnostic never starts a device.');
  assert.equal(await recall.getByRole('group', { name: 'Help received', exact: true }).getByRole('button', { name: 'Not established', exact: true }).getAttribute('aria-pressed'), 'true');
  await start();
  await voiceSample();
  await readback(transcript);
  assert.equal(submissions.length, 0, 'Quiet-pause transcription and readback cannot submit an assessment.');
  assert.ok(clips[0].base64);
  const firstDraft = transcript;
  const requestsBeforeReadbackEnd = await microphoneRequests();
  await finishPlayback();
  await button('Continue answer aloud').waitFor();
  await mediaStopped('Completed transcript readback');
  assert.equal(await microphoneRequests(), requestsBeforeReadbackEnd, 'Readback ending never reopens a microphone.');
  await start('Continue answer aloud');
  transcript = 'I also release the older response last to reproduce the failure.';
  await voiceSample();
  const completeDraft = `${firstDraft} ${transcript}`;
  await readback(completeDraft);
  await button('Stop answer readback').click();
  await mediaStopped('Explicit readback stop');
  assert.equal(await recall.locator('.recall-transcript blockquote').innerText(), completeDraft);
  assert.equal(submissions.length, 0, 'Continuing a draft still requires explicit confirmation.');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Recall has no overflow at ${width}px.`);
    const bounds = await button('Confirm transcript and assess').boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1, 'Confirmation stays inside the viewport.');
    await page.screenshot({ path: join(tmpdir(), `interview-master-spoken-recall-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await button('Voice isn’t working').click();
  assert.equal(await recall.locator('textarea').inputValue(), completeDraft, 'Explicit typing fallback keeps all spoken draft segments.');
  await button('Confirm transcript and assess').click();
  await recall.locator('.recall-feedback').waitFor();
  assert.equal(submissions.length, 1);
  assert.equal(submissions[0].answer, completeDraft);
  assert.equal(submissions[0].transcriptionQuality, 'clear', 'Only explicit transcript confirmation marks speech clear.');
  assert.equal(submissions[0].assistance, 'unknown', 'Transcript accuracy does not invent independent work.');

  requiresIndependent = true;
  await openCheck();
  const helpNone = recall.getByRole('group', { name: 'Help received', exact: true }).getByRole('button', { name: 'No help reported', exact: true });
  assert.equal(await helpNone.getAttribute('aria-pressed'), 'true');
  assert.equal(await helpNone.isDisabled(), true);
  await start();
  transcript = 'The transcript might have missed my qualifier.';
  await voiceSample();
  await readback(transcript);
  await finishPlayback();
  await button('Continue answer aloud').waitFor();
  await button('Save transcript as uncertain').click();
  await recall.locator('.recall-feedback').waitFor();
  assert.equal(submissions.length, 2);
  assert.equal(submissions[1].transcriptionQuality, 'uncertain', 'Saving without accuracy confirmation preserves uncertainty.');
  assert.equal(submissions[1].assistance, 'none', 'An explicitly independent check retains its independent contract.');

  requiresIndependent = false;
  await openCheck();
  await start();
  transcript = 'Retry this answer as uncertain if its assessment was not saved.';
  await voiceSample();
  await readback(transcript);
  await finishPlayback();
  await button('Continue answer aloud').waitFor();
  failAssessmentOnce = true;
  await button('Confirm transcript and assess').click();
  await page.getByRole('alert').filter({ hasText: 'Synthetic assessment failed before save' }).waitFor();
  assert.equal(submissions.length, 3);
  assert.equal(submissions[2].transcriptionQuality, 'clear', 'The initial accuracy confirmation sends clear.');
  assert.equal(currentCheck.status, 'awaiting_answer', 'The failed request did not save or assess the answer.');
  await button('Save transcript as uncertain').click();
  await recall.locator('.recall-feedback').waitFor();
  assert.equal(submissions.length, 4);
  assert.equal(submissions[3].answer, transcript);
  assert.equal(submissions[3].transcriptionQuality, 'uncertain', 'An explicit uncertain retry overrides the earlier failed confirmation.');
  assert.equal(submissions[3].assistance, 'unknown');
  const submissionsBeforeRecovery = submissions.length;

  await openCheck();
  await start();
  transcript = 'Keep this spoken answer as a paused draft.';
  await voiceSample();
  await button('Pause answer microphone').click();
  await button('Resume spoken answer').waitFor();
  await noComposer();
  assert.equal(await recall.locator('.recall-transcript blockquote').innerText(), transcript);
  await mediaStopped('Microphone pause');
  await button('Resume spoken answer').click();
  await listen();
  await noComposer();
  failTranscription = true;
  await voiceSample();
  await recall.locator('textarea').waitFor();
  await button('Confirm transcript and assess').click();
  await recall.getByRole('alert').filter({ hasText: 'A recording still needs transcription' }).first().waitFor();
  assert.equal(submissions.length, submissionsBeforeRecovery, 'Assessment cannot silently throw away a failed untranscribed clip.');
  await button('Discard check recording and type').click();
  assert.equal(await recall.locator('textarea').inputValue(), transcript, 'Discarding failed audio preserves the earlier transcribed draft.');
  failTranscription = false;

  // Navigation, late permission grants, consent withdrawal and signout all settle devices.
  await start('Continue answer aloud');
  await navigate('Progress');
  await mediaStopped('Navigation from a listening check');
  await openCheck();
  await page.evaluate(() => window.practiceFixture.holdPermission = true);
  await button('Start spoken answer').click();
  await page.waitForFunction(() => !!window.practiceFixture.releasePermission);
  await navigate('Progress');
  await page.evaluate(() => { window.practiceFixture.holdPermission = false; window.practiceFixture.releasePermission(); });
  await page.waitForFunction(() => window.practiceFixture.tracks.every(track => track.stopped));
  await mediaStopped('Late permission grant after navigation');
  speechDestination = 'hosted';
  await openCheck();
  const beforeHosted = await microphoneRequests();
  await button('Start spoken answer').click();
  const consent = recall.getByRole('checkbox', { name: 'Allow audio transcription by my hosted companion', exact: true });
  await consent.waitFor();
  assert.equal(await microphoneRequests(), beforeHosted, 'Hosted consent is required before microphone permission.');
  await consent.check();
  assert.equal(await microphoneRequests(), beforeHosted, 'Consent alone starts no device.');
  await start();
  await consent.uncheck();
  await mediaStopped('Hosted permission withdrawal');
  await recall.locator('textarea').waitFor();
  speechDestination = 'companion';
  await start();
  await page.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).waitFor();
  await mediaStopped('Signout from a listening check');
  assert.equal(submissions.length, submissionsBeforeRecovery, 'Recovery and lifecycle actions never assess an unconfirmed answer.');

  // A saved debrief is playback only and must never acquire or reopen capture.
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.locator('.interviewer-home').waitFor();
  await page.goto(`${base}/interviews/report/${saved.id}`);
  const debrief = page.getByRole('region', { name: 'Spoken interview debrief', exact: true });
  await debrief.waitFor();
  const beforeDebrief = await microphoneRequests();
  const hear = () => debrief.getByRole('button', { name: 'Hear your debrief', exact: true });
  await hear().click();
  await beginPlayback('The saved feedback notes:');
  const spokenFeedback = await page.evaluate(() => window.practiceFixture.currentSpeech.text);
  assert.ok(spokenFeedback.includes(savedReport.turns[0].assessment.improvements[0]));
  assert.ok(spokenFeedback.includes(savedReport.turns[0].assessment.evidence[0].quote));
  assert.equal(await microphoneRequests(), beforeDebrief);
  await finishPlayback();
  await hear().waitFor();
  await mediaStopped('Debrief ended');
  await hear().click();
  await beginPlayback();
  await page.evaluate(() => window.practiceFixture.lateDebrief = window.practiceFixture.currentSpeech);
  await debrief.getByRole('button', { name: 'Stop spoken debrief', exact: true }).click();
  await page.evaluate(() => window.practiceFixture.lateDebrief.onend?.());
  await mediaStopped('Debrief stopped with stale completion');
  await hear().click();
  await beginPlayback();
  await page.evaluate(() => window.practiceFixture.lateDebrief = window.practiceFixture.currentSpeech);
  await navigate('Progress');
  await page.evaluate(() => window.practiceFixture.lateDebrief.onend?.());
  await mediaStopped('Debrief navigation with stale completion');
  assert.equal(await microphoneRequests(), beforeDebrief, 'Debrief end, stop and navigation never request a microphone.');
  // Interview sub-tabs also leave the report and must invalidate its speech.
  await navigate('Interviews');
  await page.locator('.history-row').first().click();
  await hear().click();
  await beginPlayback();
  await page.evaluate(() => window.practiceFixture.lateDebrief = window.practiceFixture.currentSpeech);
  await page.getByRole('navigation', { name: 'Interview sections', exact: true }).getByRole('button', { name: 'Practice rounds', exact: true }).click();
  await page.evaluate(() => window.practiceFixture.lateDebrief.onend?.());
  await mediaStopped('Interview sub-tab navigation');
  assert.equal(await page.locator('.spoken-debrief .spoken-caption').count(), 0, 'Leaving the report clears its caption.');
  await page.getByRole('navigation', { name: 'Interview sections', exact: true }).getByRole('button', { name: 'Sessions', exact: true }).click();
  await page.locator('.history-row').first().click();
  await hear().click();
  await beginPlayback();
  await page.evaluate(() => window.practiceFixture.lateDebrief = window.practiceFixture.currentSpeech);
  await debrief.getByRole('button', { name: 'Review / correct transcript', exact: true }).click();
  const correction = page.locator('.transcript-correction[open]').first();
  const correctedText = 'I corrected the transcript wording without inventing a new solution.';
  await correction.locator('textarea').fill(correctedText);
  const correctionSaved = page.waitForResponse(response => response.url() === `${base}/api/practice/corrections` && response.request().method() === 'PUT');
  await correction.getByRole('button', { name: 'Save transcript correction', exact: true }).click();
  assert.equal((await correctionSaved).status(), 200, 'The actual fixture saves the transcript correction.');
  await mediaStopped('Transcript correction invalidates spoken feedback');
  assert.equal(await debrief.locator('.spoken-caption').count(), 0, 'The invalidated debrief caption clears immediately.');
  await page.evaluate(() => window.practiceFixture.lateDebrief.onend?.());
  await mediaStopped('Late completion after transcript correction');
  const correctedReport = await api(`/api/interviews/${saved.id}`);
  assert.equal(correctedReport.turns[0].answer, correctedText);
  assert.notEqual(correctedReport.turns[0].assessment?.status, 'assessed', 'Corrected wording no longer carries the old assessment.');
  assert.equal(await microphoneRequests(), beforeDebrief, 'Report navigation and correction remain playback only.');

  // Completing a live spoken round automatically reads its saved debrief.
  await navigate('Today');
  await page.getByRole('button', { name: 'Start an interview', exact: true }).click();
  await page.getByRole('button', { name: 'Interview options', exact: true }).click();
  await page.locator('.advanced-setup > summary').click();
  await page.getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('button', { name: 'Start interview', exact: true }).click();
  await beginPlayback('explain a request boundary you owned');
  await finishPlayback();
  await page.getByRole('button', { name: 'Turn microphone off', exact: true }).waitFor();
  transcript = 'I cancel the stale response and check the newest rendered value.';
  await voiceSample();
  await beginPlayback('What failure case would you test first?');
  await finishPlayback();
  await page.getByRole('button', { name: 'Turn microphone off', exact: true }).waitFor();
  transcript = 'I release the older response last and verify that it cannot replace the newest value.';
  await voiceSample();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  const requestsAtRoundEnd = await microphoneRequests();
  await beginPlayback('The saved feedback notes:');
  assert.equal(await page.evaluate(() => window.practiceFixture.tracks.every(track => track.stopped)), true, 'Automatic debrief releases all interview microphone tracks.');
  await finishPlayback();
  await page.getByRole('button', { name: 'Hear your debrief', exact: true }).waitFor();
  await mediaStopped('Automatic completed-round debrief');
  assert.equal(await microphoneRequests(), requestsAtRoundEnd, 'Automatic debrief never starts another microphone.');
  assert.equal(await page.evaluate(() => window.practiceFixture.recognitionStarts), 0);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log('Spoken practice fixture passed: recorded recall/readback requires transcript confirmation, assistance and uncertainty preserved, continued and held drafts, failed-clip protection, recovery/lifecycle cleanup, responsive confirmation controls, and grounded saved debrief playback without microphone access. Synthetic evidence only; no external providers or real devices.');
} catch (error) {
  if (page) await page.screenshot({ path: join(tmpdir(), 'interview-master-spoken-practice-failure.png'), fullPage: true }).catch(() => {});
  console.error(logs.slice(-2000)); throw error;
} finally {
  await browser?.close(); server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
