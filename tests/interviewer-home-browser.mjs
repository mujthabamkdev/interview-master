import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// In-memory server with injected coach/interview generators. Never use a real provider or device.
// Build the frontend first: npm run build:web && node tests/interviewer-home-browser.mjs
const port = Number(process.env.INTERVIEWER_HOME_PORT || 4367);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  await mkdir('output/simple-experience/existing-home', { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) {
      if (attempt === 100 || server.exitCode !== null) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  const errors = [], external = [], saves = [], interviewStarts = [], interviewTurns = [], coachRequests = [], deviceRequests = [];
  let profileAuthorization;
  let holdProfileSave = false, notifyHeldSave, releaseSave;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(url.origin); await route.abort(); return; }
    if (url.pathname === '/api/speech') {
      await route.fulfill({ json: { ready: false, destination: 'unavailable', message: 'Speech unavailable in synthetic fixture.', retention: 'temporary' } });
      return;
    }
    if (url.pathname === '/api/speech/transcribe') { deviceRequests.push('transcription'); await route.abort(); return; }
    if (url.pathname === '/api/profile' && request.headers().authorization) profileAuthorization = request.headers().authorization;
    if (url.pathname === '/api/profile' && request.method() === 'PUT') {
      saves.push(request.postDataJSON()); profileAuthorization = request.headers().authorization;
      if (holdProfileSave) {
        const response = await route.fetch();
        await new Promise(resolve => { releaseSave = resolve; notifyHeldSave(); });
        await route.fulfill({ response });
        return;
      }
    }
    if (url.pathname === '/api/interviews' && request.method() === 'POST') interviewStarts.push(request.postDataJSON());
    if (/^\/api\/interviews\/[^/]+\/turn$/.test(url.pathname) && request.method() === 'POST') interviewTurns.push(request.postDataJSON());
    if (url.pathname === '/api/coach' && request.method() === 'POST') coachRequests.push(request.postDataJSON());
    await route.fallback();
  });
  await page.addInitScript(() => {
    window.fixtureDeviceRequests = [];
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      window.fixtureDeviceRequests.push('getUserMedia'); throw new DOMException('Synthetic devices disabled', 'NotAllowedError');
    } });
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { window.fixtureDeviceRequests.push('SpeechRecognition'); throw new Error('Browser recognition disabled'); }
    };
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const home = page.locator('.interviewer-home');
  const input = page.locator('.interviewer-compose #home-message');
  const navigate = name => page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name, exact: true }).click();
  const tutorDraft = 'Tutor-only draft: explain cancellation, not my introduction answer.';
  const dismissToast = async () => { if (await page.locator('.toast button').count()) await page.locator('.toast button').click(); };
  const answer = async value => {
    await input.fill(value);
    await button('Continue').click();
  };
  const noAI = () => {
    assert.equal(interviewStarts.length, 0, 'Setup and introduction never generate an interview opening.');
    assert.equal(coachRequests.length, 0, 'Introduction never calls the coach/provider.');
  };
  const fits = async width => {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `Home fits ${width}px without horizontal overflow.`);
    const launch = home.getByRole('button', { name: /^(Start an interview|Continue round)$/ }).first();
    const box = await launch.boundingBox();
    assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width + 1, `Voice interview launch fits ${width}px.`);
  };
  const voiceHome = async () => {
    assert.equal(await home.locator('textarea:visible').count(), 0, 'Confirmed home launches voice interviews; the optional coach composer stays closed.');
    assert.equal(await home.getByRole('button', { name: 'Send message', exact: true }).count(), 0);
    assert.equal(await home.getByRole('button', { name: /^(Start an interview|Continue round)$/ }).count(), 1, 'Home offers one primary interview launch or resume action.');
    await home.getByRole('button', { name: 'Open voice tutor', exact: true }).waitFor();
  };
  await page.goto(base);
  await button('Unlock local workspace').click();
  await home.waitFor();
  assert.equal(new URL(page.url()).pathname, '/today');
  assert.equal(new URL(page.url()).hash, '', 'Application routes use clean paths without a hash.');
  await dismissToast();
  await page.getByRole('heading', { name: 'Let’s get to know you', exact: true }).waitFor();
  assert.equal(await page.locator('input[name=name]').count(), 0, 'Unlock leads into conversation, without forcing the profile form.');
  await home.getByRole('button', { name: 'Type', exact: true }).click();
  assert.equal(await button('Continue').isDisabled(), true);
  await input.fill('   ');
  assert.equal(await button('Continue').isDisabled(), true, 'Whitespace cannot advance the introduction.');
  await answer('QA Interview Candidate');
  await home.getByText(/What role are you interviewing for/).last().waitFor();
  const roleDraft = 'Backend engineer';
  await input.fill(roleDraft);
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('heading', { name: 'Your profile', exact: true }).waitFor();
  assert.equal(await page.locator('input[name=name]').inputValue(), 'QA Interview Candidate');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Today', exact: true }).click();
  await home.waitFor();
  assert.equal(await input.inputValue(), roleDraft, 'Navigation keeps the unfinished answer.');
  await navigate('Learning');
  assert.equal(new URL(page.url()).pathname, '/learning/tutor');
  const tutorInput = page.locator('#coach-message');
  if (await button('Voice isn’t working').isVisible()) await button('Voice isn’t working').click();
  await tutorInput.waitFor();
  assert.equal(await page.locator('#coach-provider').count(), 0, 'Provider setup lives only in Settings.');
  await button('AI settings').waitFor();
  assert.equal(await tutorInput.inputValue(), '', 'Introduction draft must not leak into the tutor composer.');
  await tutorInput.fill(tutorDraft);
  await navigate('Today');
  assert.equal(new URL(page.url()).pathname, '/today');
  assert.equal(await input.inputValue(), roleDraft, 'Tutor edits must not overwrite the pending introduction answer.');
  await button('Continue').click();
  await home.getByText(/When would you like to be interview-ready/).last().waitFor();
  for (const date of ['not-a-date', '2027-02-30']) {
    await answer(date);
    await home.getByRole('alert').filter({ hasText: /real calendar date/ }).waitFor();
    assert.equal(await input.inputValue(), date, 'Invalid dates remain editable.');
    assert.equal(await page.locator('.introduction-review').count(), 0);
  }
  await answer('2027-04-01');
  await home.getByText(/How many hours a week/).last().waitFor();
  for (const hours of ['2.5', '0', '41']) {
    await answer(hours);
    await home.getByRole('alert').filter({ hasText: /whole number from 1 to 40/ }).waitFor();
    assert.equal(await page.locator('.introduction-review').count(), 0);
  }
  await answer('5');
  const review = page.locator('.introduction-review');
  await review.waitFor();
  assert.equal(saves.length, 0, 'Intake remains a draft until the candidate confirms.');
  noAI();
  await button('Change my details').click();
  await home.getByRole('button', { name: 'Type', exact: true }).click();
  await home.getByText(/what should I call you/).last().waitFor();
  assert.equal(await review.count(), 0, 'Amending returns to the introduction.');
  assert.equal(saves.length, 0, 'Changing the draft never overwrites the backend profile.');
  await navigate('Learning');
  assert.equal(await tutorInput.inputValue(), tutorDraft, 'Revising the introduction must preserve the separate tutor draft.');
  await navigate('Today');
  assert.equal(await input.inputValue(), '', 'Revising clears only the introduction draft.');
  for (const value of ['QA Amended Candidate', 'Platform engineer', '2027-05-10', '8']) await answer(value);
  await review.waitFor();
  const summary = await review.innerText();
  assert.match(summary, /QA Amended Candidate/);
  assert.match(summary, /Platform engineer/);
  assert.match(summary, /2027-05-10|May 10, 2027|10 May 2027/);
  assert.match(summary, /8/);
  await page.screenshot({ path: 'output/simple-experience/existing-home/introduction.png', fullPage: true });
  await button('Confirm & start interview').click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].name, 'QA Amended Candidate');
  assert.equal(saves[0].role, 'Platform engineer');
  assert.equal(saves[0].targetDate, '2027-05-10');
  assert.equal(saves[0].weeklyHours, 8);
  assert.equal(saves[0].confirmed, true);
  const stored = await page.request.get(base + '/api/profile', { headers: { authorization: profileAuthorization } });
  assert.equal(stored.status(), 200);
  assert.deepEqual(await stored.json(), saves[0], 'Confirmation reaches the fixture vault, not only local UI state.');
  noAI();
  assert.ok(await button('Set up guided voice').isEnabled());
  assert.equal(await button('Start interview').count(), 0, 'Unavailable Guided voice cannot start without ready transcription and playback.');
  await button('Interview options').click();
  await page.locator('input[name=interview-format][value=text]').check();
  await page.getByRole('spinbutton', { name: 'Number of questions', exact: true }).fill('2');
  await button('Continue').click();
  await button('Start text drill').click();
  await page.locator('.live-text-chat').waitFor();
  await page.locator('#answer').waitFor({ state: 'visible' });
  assert.equal(interviewStarts.length, 1, 'Only explicit Start creates the fixture interview.');
  assert.equal(await page.getByRole('button', { name: 'Turn microphone on', exact: true }).count(), 0, 'Quick text drill needs no microphone control.');
  assert.equal(interviewStarts[0].textDrill.questionCount, 2);
  assert.equal(interviewStarts[0].liveVoice, false);
  assert.equal(await page.getByRole('button', { name: /read.*aloud/i }).count(), 0, 'The interview room does not expose a separate read-aloud control.');
  assert.equal(await page.locator('.live-text-chat').getByText('For your Platform engineer goal, explain a request boundary you owned.', { exact: true }).count(), 1);
  assert.deepEqual(await page.evaluate(() => window.fixtureDeviceRequests), [], 'Unavailable local speech does not request a microphone or browser speech.');
  await page.screenshot({ path: 'output/simple-experience/existing-home/live.png', fullPage: true });
  const firstTranscript = 'I cancel the previous request and make sure a stale response cannot replace the latest result.';
  await page.locator('#answer').fill(firstTranscript);
  assert.equal(interviewTurns.length, 0, 'Typing keeps the answer as an unsent draft.');
  const firstTurn = page.waitForResponse(response => /\/api\/interviews\/[^/]+\/turn$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST');
  await button('Send answer').click();
  assert.equal((await firstTurn).status(), 200);
  assert.equal(interviewTurns[0].answer, firstTranscript);
  await page.locator('.live-text-chat').getByText('What failure case would you test first?', { exact: true }).waitFor();
  assert.equal(await page.locator('.live-text-chat .from-candidate').filter({ hasText: firstTranscript }).count(), 1, 'The exact sent answer remains in the drill transcript.');
  await page.locator('#answer').fill('I delay the first response, submit a second request, and verify only the latest result appears.');
  await button('Send answer').click();
  await page.getByText('Planned questions resolved. Finish your drill or return to a skipped question.', { exact: true }).waitFor();
  await button('Finish text drill').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  assert.equal(interviewTurns.length, 2, 'Each follow-up waits for a separate explicit send.');
  await button('View saved report').click();
  await navigate('Today');
  await home.waitFor();
  await home.getByRole('heading', { name: 'Practise one correction from your last round', exact: true }).waitFor();
  await voiceHome();
  await home.getByRole('button', { name: 'Open voice tutor', exact: true }).click();
  if (await button('Voice isn’t working').isVisible()) await button('Voice isn’t working').click();
  await tutorInput.waitFor();
  assert.equal(await tutorInput.inputValue(), tutorDraft, 'After confirmation Learning preserves the separate tutor draft, without using the completed introduction answer.');
  await tutorInput.fill('');
  await navigate('Today');
  await voiceHome();
  await dismissToast();
  await page.screenshot({ path: 'output/simple-experience/existing-home/desktop.png', fullPage: true });
  await fits(390);
  await page.screenshot({ path: 'output/simple-experience/existing-home/mobile.png', fullPage: true });
  await fits(320);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await home.getByRole('button', { name: 'Start an interview', exact: true }).click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  assert.equal(interviewStarts.length, 1, 'The primary home launch opens setup without silently creating a session.');
  await button('Back to workspace').click();
  await voiceHome();
  for (const [label, round] of [['Technical interview', 'Technical interview'], ['Behavioral interview', 'Leading an engineering team'], ['Project deep dive', 'Project deep dive']]) {
    await page.locator('.interviewer-prompts').getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
    assert.ok((await page.locator('.prepare-content > p').first().innerText()).startsWith(round), `${label} selects its corresponding interview round.`);
    assert.equal(interviewStarts.length, 1, `${label} opens setup without creating a session.`);
    await button('Back to workspace').click();
    await home.waitFor();
  }
  await home.getByRole('button', { name: 'Open voice tutor', exact: true }).click();
  await tutorInput.fill('Help me explain cancellation boundaries.');
  await button('Send to tutor').click();
  if (!await page.locator('.coach-panel details.voice-transcript').evaluate(element => element.open)) await page.getByText('Tutor captions and conversation', { exact: true }).click();
  await page.locator('.coach-conversation').getByText('Let us practise a cancellation boundary, then use your answer to adapt the next task.', { exact: true }).waitFor();
  assert.equal(coachRequests.length, 1);
  assert.equal(coachRequests[0].message, 'Help me explain cancellation boundaries.');
  assert.equal(await tutorInput.inputValue(), '');
  await tutorInput.fill('Private unsent coach draft');
  await page.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await home.count(), 0);
  assert.equal(await page.locator('.sidebar').count(), 0);
  assert.doesNotMatch(await page.locator('body').innerText(), /QA Amended Candidate|Private unsent coach draft|cancellation boundar/);
  await button('Unlock local workspace').click();
  await home.getByRole('heading', { name: 'Practise one correction from your last round', exact: true }).waitFor();
  await voiceHome();
  assert.equal(await home.getByText('Private unsent coach draft', { exact: true }).count(), 0);
  await home.getByRole('button', { name: 'Open voice tutor', exact: true }).click();
  if (await button('Voice isn’t working').isVisible()) await button('Voice isn’t working').click();
  await tutorInput.waitFor();
  assert.equal(await tutorInput.inputValue(), '', 'Sign-out clears the private unsent tutor draft.');
  await navigate('Today');
  // Hold a successful confirmation response until after sign-out: stale work must not reopen setup.
  const unconfirmed = await page.request.put(base + '/api/profile', { headers: { authorization: profileAuthorization }, data: { ...saves[0], confirmed: false } });
  assert.equal(unconfirmed.status(), 200);
  await page.reload();
  await button('Confirm & start interview').waitFor();
  holdProfileSave = true;
  const heldSave = new Promise(resolve => notifyHeldSave = resolve);
  await button('Confirm & start interview').click();
  await heldSave;
  await page.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  const releasedResponse = page.waitForResponse(response => response.url() === base + '/api/profile' && response.request().method() === 'PUT');
  releaseSave();
  await releasedResponse;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.getByRole('heading', { name: 'Check your setup', exact: true }).count(), 0, 'Stale confirmation cannot open setup after sign-out.');
  assert.equal(await home.count(), 0, 'Stale confirmation cannot restore the signed-out private workspace.');
  assert.doesNotMatch(await page.locator('body').innerText(), /QA Amended Candidate/);
  assert.deepEqual(await page.evaluate(() => window.fixtureDeviceRequests), [], 'Devices and browser recognition never start implicitly.');
  assert.deepEqual(deviceRequests, []);
  assert.deepEqual(external, [], 'All browser requests remain inside the no-provider loopback fixture.');
  assert.deepEqual(errors, []);
  console.log('Interviewer home fixture passed: conversational unlock, validated introduction, separate drafts, voice-only home launch, blocked unavailable Guided voice, explicit Quick text drill, exact saved transcript, all round shortcuts, dedicated Learning tutor, sign-out privacy/reset, stale confirmation isolation, and 390/320px layout. No real providers or devices used.');
} catch (error) {
  await page?.screenshot({ path: 'output/simple-experience/existing-home/failure.png', fullPage: true }).catch(() => {});
  console.error('Page:', (await page?.locator('body').innerText().catch(() => '') || '').slice(-4500));
  console.error(logs.slice(-2000));
  throw error;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
