import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

// Requires npm run build. Only localhost fixtures are allowed; no live model or media services.
const port = Number(process.env.TEXT_DRILL_BROWSER_PORT || 4337);
const base = `http://127.0.0.1:${port}`;
const output = 'output/qa/text-drill';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/text-drill-browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', TEXT_DRILL_BROWSER_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page, headers;
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);
const wait = async (fn, timeout = 15_000) => {
  let error;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { return await fn(); } catch (failure) { error = failure; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw error ?? new Error('Timed out');
};
const button = name => page.getByRole('button', { name, exact: true });
const announcement = () => page.getByRole('region', { name: 'Typed interview', exact: true }).locator('[role="status"][aria-live="polite"][aria-atomic="true"]');
const api = async (path, method = 'GET', data) => {
  const response = await page.request.fetch(base + path, { method, headers, data });
  assert.equal(response.status(), 200, await response.text());
  return response.json();
};
const overflow = async label => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: no horizontal page overflow at 320px`);
const keyboardReach = async locator => {
  // Traverse real Tab order; do not focus the target directly.
  for (let attempt = 0; attempt < 100; attempt++) {
    await page.keyboard.press('Tab');
    if (await locator.evaluate(element => element === document.activeElement)) return;
  }
  assert.fail('Control is not reachable in the keyboard Tab order.');
};
const clarification = 'By request boundary, I mean where one request stops being allowed to update the result.';
const presented = () => page.getByRole('region', { name: 'Interview transcript', exact: true }).locator('.from-interviewer').last().locator(':scope > p').first();
const assertPresented = async text => {
  await presented().waitFor({ state: 'visible' });
  await wait(async () => assert.equal(await presented().innerText(), text));
  // Check the browser viewport and every clipping ancestor. Neither this check nor
  // the viewport screenshot scrolls the message into view on behalf of the app.
  await wait(async () => assert.equal(await presented().evaluate(node => {
    const message = node.getBoundingClientRect();
    const visual = window.visualViewport;
    let left = visual?.offsetLeft ?? 0, top = visual?.offsetTop ?? 0;
    let right = left + (visual?.width ?? innerWidth), bottom = top + (visual?.height ?? innerHeight);
    for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor), bounds = ancestor.getBoundingClientRect();
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowX)) {
        left = Math.max(left, bounds.left + ancestor.clientLeft);
        right = Math.min(right, bounds.left + ancestor.clientLeft + ancestor.clientWidth);
      }
      if (/^(auto|scroll|hidden|clip|overlay)$/.test(style.overflowY)) {
        top = Math.max(top, bounds.top + ancestor.clientTop);
        bottom = Math.min(bottom, bounds.top + ancestor.clientTop + ancestor.clientHeight);
      }
    }
    left = Math.max(left, message.left); right = Math.min(right, message.right);
    top = Math.max(top, message.top); bottom = Math.min(bottom, message.bottom);
    if (right <= left || bottom <= top) return false;
    // Fixed docks or overlays can cover an otherwise intersecting paragraph.
    const front = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return front === node || node.contains(front);
  }), true, 'The latest interviewer paragraph is exposed through all clipping ancestors and the viewport without test scrolling.'));
};
const start = async ({ count, strict = false, targetSession, packet } = {}) => {
  await page.goto(base + '/#/today');
  await button('Start an interview').click();
  const format = page.getByRole('radio', { name: /Quick text drill/ });
  await keyboardReach(page.getByRole('radio', { name: /^Guided voice/ }));
  await page.keyboard.press('ArrowRight');
  assert.equal(await format.isChecked(), true, 'Native format radio group supports keyboard arrows.');
  if (await button('Interview options').isVisible()) await button('Interview options').click();
  const target = page.getByRole('combobox', { name: 'Target packet (saved snapshot)', exact: true });
  assert.equal(await target.inputValue(), '', 'New drills default to the current confirmed profile.');
  if (targetSession) {
    await keyboardReach(target);
    await target.selectOption(targetSession.id);
    await page.locator('.text-drill-setup details > summary').click();
    const preview = await page.locator('.text-drill-setup details').innerText();
    assert.ok(preview.includes(targetSession.profileSnapshot.role));
    assert.ok(preview.includes(targetSession.profileSnapshot.jobDescription));
    assert.equal(preview.includes('CHANGED_TARGET_FIXTURE'), false, 'Saved target preview does not use the changed profile.');
    assert.match(await page.getByRole('combobox', { name: 'Interview round', exact: true }).locator('option:checked').innerText(), /Technical interview/, 'Saved target restores a visible selected round.');
    await page.screenshot({ path: `${output}/saved-target-320.png`, fullPage: true });
  }
  if (packet) {
    await page.getByRole('combobox', { name: /^Named target packet/ }).selectOption(packet.id);
    await page.getByRole('combobox', { name: /^Question source/ }).selectOption('candidate');
  }
  const countInput = page.getByRole('spinbutton', { name: 'Number of questions', exact: true });
  assert.equal(await countInput.inputValue(), '5', 'Five questions are the deliberate text default.');
  assert.equal(await countInput.getAttribute('min'), '1');
  assert.equal(await countInput.getAttribute('max'), '10');
  assert.ok(await countInput.evaluate(element => element.labels.length > 0), 'Question count has an associated label.');
  if (count !== undefined) await countInput.fill(String(count));
  if (strict) await page.getByRole('radio', { name: /Strict mock/ }).check();
  await overflow('Text setup');
  await button('Continue').click();
  const created = page.waitForResponse(response => response.url() === base + '/api/interviews' && response.request().method() === 'POST');
  await button('Start text drill').click();
  const response = await created;
  assert.equal(response.status(), 200, await response.text());
  assert.equal(response.request().postDataJSON().liveVoice, false);
  assert.equal(response.request().postDataJSON().textDrill.questionCount, count ?? 5);
  assert.equal(response.request().postDataJSON().targetSessionId, targetSession?.id);
  if (packet) {
    assert.equal(response.request().postDataJSON().targetPacketId, packet.id);
    assert.equal(response.request().postDataJSON().questionMode, 'candidate');
  }
  const interview = await response.json();
  await page.getByRole('region', { name: 'Typed interview', exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Your answer', exact: true }).waitFor();
  await page.getByRole('region', { name: 'Interview transcript', exact: true }).waitFor();
  await wait(async () => assert.match(await announcement().innerText(), /Quick text drill started/));
  assert.equal(await page.locator('#answer').evaluate(element => [...element.labels].some(label => label.textContent.trim() === 'Your answer')), true);
  await page.locator('footer[aria-label="Text drill controls"]').waitFor();
  assert.equal(await page.locator('footer .call-controls').count(), 0, 'Deliberate text drills omit phone controls.');
  assert.equal(interview.textDrill.questionCount, count ?? 5);
  assert.equal(interview.liveVoice, false);
  assert.equal(interview.profileSnapshot.jobDescription, 'TARGET_PACKET_FIXTURE: protect stale request boundaries.');
  assert.ok(interview.textDrill.targetVersion);
  if (targetSession) {
    assert.deepEqual(interview.profileSnapshot, targetSession.profileSnapshot);
    assert.equal(interview.textDrill.sourceSessionId, targetSession.id);
    assert.equal(interview.textDrill.targetVersion, targetSession.textDrill.targetVersion);
    assert.equal(interview.round, targetSession.round);
    assert.equal(interview.settings.stage, targetSession.settings.stage);
  }
  assert.equal(await page.getByText('FIXTURE EXEMPLAR:', { exact: false }).count(), 0, 'No exemplar before submitting or skipping.');
  await overflow('Active text drill');
  return interview;
};
const submit = async (id, answer, label = 'Send answer') => {
  if (answer !== undefined) await page.locator('#answer').fill(answer);
  const response = page.waitForResponse(item => item.url() === `${base}/api/interviews/${id}/turn` && item.request().method() === 'POST');
  await button(label).click();
  const result = await response;
  assert.equal(result.status(), 200, await result.text());
  return result.json();
};
const finish = async id => {
  await button('Finish text drill').click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  const saved = await api(`/api/interviews/${id}`);
  assert.equal(saved.status, 'completed');
  return saved;
};

try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.equal((await fetch(base + '/api/health')).status, 200));
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  page.setDefaultTimeout(15_000);
  const errors = [], external = [], mediaRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    // Readiness discovery is shared by the workspace; intercept it without touching speech services.
    if (url.pathname === '/api/speech' && route.request().method() === 'GET') return route.fulfill({ json: { ready: false, destination: 'companion', message: 'Fixture: text only.' } });
    if (/\/speech\/|\/live-voice/.test(url.pathname)) { mediaRequests.push(url.pathname); return route.abort(); }
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await page.addInitScript(() => {
    window.__mediaCalls = JSON.parse(sessionStorage.getItem('qa-media-calls') || '[]');
    const record = name => { window.__mediaCalls.push(name); sessionStorage.setItem('qa-media-calls', JSON.stringify(window.__mediaCalls)); };
    navigator.mediaDevices.getUserMedia = async () => { record('getUserMedia'); throw new Error('Hardware forbidden.'); };
    navigator.mediaDevices.getDisplayMedia = async () => { record('getDisplayMedia'); throw new Error('Hardware forbidden.'); };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { record('SpeechRecognition'); throw new Error('Speech forbidden.'); } };
    speechSynthesis.speak = () => { record('speechSynthesis'); throw new Error('Speech forbidden.'); };
  });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await wait(async () => assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token'))));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Text Fixture Candidate', role: 'Backend Engineer', confirmed: true, targetDate: '2027-06-01', weeklyHours: 5,
    stack: ['TypeScript'], goal: 'Explain cancellation', jobDescription: 'TARGET_PACKET_FIXTURE: protect stale request boundaries.', resumeText: 'Owned a request cancellation boundary.' });
  await page.reload();
  const learned = await start({ count: 2 });
  const sessionPath = `/api/interviews/${learned.id}`;
  const draft = 'My draft persists across reload and pause.';
  await page.locator('#answer').fill(draft);
  await wait(async () => assert.equal((await api(sessionPath)).draft, draft));
  await page.reload();
  await page.locator('#answer').waitFor();
  assert.equal(await page.locator('#answer').inputValue(), draft);
  await keyboardReach(button('Pause text drill'));
  await page.keyboard.press('Enter');
  await button('Resume text drill').waitFor();
  await wait(async () => assert.match(await announcement().innerText(), /Interview paused/));
  assert.equal(await page.locator('#answer').isDisabled(), true);
  assert.equal((await api(sessionPath)).draft, draft);
  await keyboardReach(button('Resume text drill'));
  await page.keyboard.press('Enter');
  await wait(async () => assert.equal(await page.locator('#answer').isEnabled(), true));
  await wait(async () => assert.match(await announcement().innerText(), /Text drill resumed/));
  await keyboardReach(page.getByRole('textbox', { name: 'Your answer', exact: true }));
  await page.locator('#answer').fill('');
  await submit(learned.id, undefined, 'Skip question');
  await page.getByRole('heading', { name: 'Coaching after skipped question', exact: true }).waitFor();
  await page.getByRole('region', { name: 'Answer coaching', exact: true }).waitFor();
  await wait(async () => assert.match(await announcement().innerText(), /Question 2 is ready/));
  await keyboardReach(page.getByRole('textbox', { name: 'Your answer', exact: true }));
  await page.getByText('Exemplar · coaching only', { exact: true }).waitFor();
  let saved = await api(sessionPath);
  const skippedId = saved.turns[0].id;
  assert.equal(saved.turns[0].assessment.status, 'not_assessed');
  assert.equal(saved.turns[0].assessment.score, undefined);
  assert.equal(await button('Return to skipped question 1').count(), 0, 'Resolve fresh questions before returning.');
  const failedAnswer = 'FAIL_ONCE: I release the old response last and assert the newest result wins.';
  const failure = await submit(learned.id, failedAnswer);
  assert.ok(failure.recoverableError);
  await button('Retry saved answer').waitFor();
  saved = await api(sessionPath);
  assert.equal(saved.turns.at(-1).answer, failedAnswer);
  assert.equal(saved.turns.at(-1).assessment.status, 'not_assessed');
  assert.equal(saved.turns.at(-1).assessment.score, undefined);
  assert.equal(saved.turns.length, 2, 'Failed assessment does not advance a question.');
  await page.reload();
  await button('Retry saved answer').waitFor();
  saved = await api(sessionPath);
  assert.equal(saved.turns.at(-1).answer, failedAnswer, 'Recoverable answer survives reload.');
  assert.equal(saved.turns.at(-1).assessment.score, undefined);
  await submit(learned.id, undefined, 'Retry saved answer');
  await wait(async () => assert.equal(await button('Return to skipped question 1').isEnabled(), true));
  saved = await api(sessionPath);
  assert.equal(saved.status, 'active', 'Quota completion waits for explicit finish or return.');
  assert.equal(saved.turns.length, 2);
  await button('Return to skipped question 1').click();
  await page.locator('#answer').waitFor();
  saved = await api(sessionPath);
  assert.equal(saved.turns.at(-1).question, learned.turns[0].question);
  assert.equal(saved.turns.at(-1).returnOfTurnId, skippedId);
  await page.getByText(/This repeats the original question/).waitFor();
  const firstReturnId = saved.turns.at(-1).id;
  const returnSource = saved.turns.at(-1).questionSource;
  const coachingBefore = await page.locator('.text-drill-coaching article').count();
  await submit(learned.id, 'CLARIFY_FIXTURE');
  await assertPresented(clarification);
  saved = await api(sessionPath);
  assert.equal(saved.turns.length, 4, 'Clarification creates a continuation, not another fresh question.');
  const clarifiedReturnId = saved.turns.at(-1).id;
  assert.deepEqual(saved.turns.at(-1).interviewerMessage, { action: 'clarify', text: clarification });
  assert.equal(saved.turns.at(-1).question, learned.turns[0].question);
  assert.deepEqual(saved.turns.at(-1).questionSource, returnSource);
  assert.equal(saved.turns.at(-1).returnOfTurnId, skippedId);
  assert.equal(await page.locator('.text-drill-coaching article').count(), coachingBefore, 'A clarification is not a coaching card.');
  await page.getByText('Quick text drill · 2/2 questions resolved', { exact: true }).waitFor();
  await page.reload();
  await page.locator('#answer').waitFor();
  await assertPresented(clarification); // The presented clarification survives reload.
  assert.equal(await page.locator('.text-drill-coaching article').count(), coachingBefore);
  await page.screenshot({ path: `${output}/returned-clarification-viewport-320.png`, fullPage: false });
  await page.screenshot({ path: `${output}/returned-clarification-320.png`, fullPage: true });
  await submit(learned.id, undefined, 'Skip question');
  await wait(async () => assert.equal(await button('Return to skipped question 1').isEnabled(), true));
  await button('Return to skipped question 1').click();
  await page.locator('#answer').waitFor();
  saved = await api(sessionPath);
  assert.equal(saved.turns.length, 5, 'Skipping the clarification continuation permits another explicit return.');
  assert.notEqual(saved.turns.at(-1).id, firstReturnId);
  assert.equal(saved.turns.at(-1).returnOfTurnId, skippedId);
  assert.equal(saved.turns.at(-1).question, learned.turns[0].question);
  assert.equal(saved.turns.find(turn => turn.id === clarifiedReturnId).skipped, true);
  assert.equal(saved.turns.find(turn => turn.id === clarifiedReturnId).assessment.status, 'not_assessed');
  assert.equal(saved.turns.at(-1).interviewerMessage, undefined, 'Explicit return presents the original question again.');
  await submit(learned.id, 'I test the returned boundary by resolving the older request last.');
  await wait(async () => assert.equal((await api(sessionPath)).turns.at(-1).assessment.status, 'assessed'));
  assert.equal(await button('Return to skipped question 1').count(), 0, 'An actual answer resolves the original skipped question.');
  await overflow('Learn feedback');
  await page.screenshot({ path: `${output}/learn-320.png`, fullPage: true });
  saved = await finish(learned.id);
  assert.deepEqual(saved.textDrill, learned.textDrill);
  assert.deepEqual(saved.profileSnapshot, learned.profileSnapshot);
  assert.ok(saved.turns.filter(turn => turn.assessment?.status === 'assessed').every(turn => turn.assessment.evidence.every(item => turn.answer.includes(item.quote) && !item.quote.includes('FIXTURE EXEMPLAR'))));
  await button('View saved report').click();
  await button('Back to results').waitFor();
  await page.getByRole('heading', { name: 'Technical interview report', exact: true }).waitFor();
  assert.equal((await api(sessionPath)).status, 'completed', 'The opened report is backed by the saved completed session.');
  await page.locator('.transcript-card').waitFor();
  assert.ok((await page.locator('.transcript-card').innerText()).includes(failedAnswer));
  await page.screenshot({ path: `${output}/report-320.png`, fullPage: true });
  const messagesBefore = (await api('/api/learning-plan')).coachMessages.length;
  await button('Practise this correction').click();
  const correction = await page.locator('#coach-message').inputValue();
  assert.match(correction, /typed correction exercise/);
  assert.ok(correction.includes(failedAnswer));
  assert.equal((await api('/api/learning-plan')).coachMessages.length, messagesBefore, 'Correction draft does not send itself.');
  await overflow('Text correction');

  const changedProfile = { ...await api('/api/profile'), role: 'Data Engineer', jobDescription: 'CHANGED_TARGET_FIXTURE: design a warehouse pipeline.' };
  await api('/api/profile', 'PUT', changedProfile);
  await page.reload();
  const strict = await start({ strict: true, targetSession: learned });
  assert.notEqual(strict.turns[0].question, learned.turns[0].question, 'Repeated target sessions use fresh questions.');
  for (let index = 0; index < 5; index++) {
    if (index === 0) await submit(strict.id, 'I assert that the newest result remains visible.');
    else await submit(strict.id, undefined, 'Skip question');
    await wait(async () => assert.equal((await api(`/api/interviews/${strict.id}`)).turns.filter(turn => turn.answer !== undefined).length, index + 1));
    const privateState = await api(`/api/interviews/${strict.id}`);
    assert.equal(privateState.assessment, undefined, 'Strict API hides round feedback.');
    for (const turn of privateState.turns) {
      if (turn.assessment) {
        assert.equal(turn.assessment.status, 'not_assessed', 'An explicit skip may expose its unassessed state only.');
        assert.equal(turn.assessment.score, undefined);
        assert.deepEqual(turn.assessment.evidence, []);
        assert.deepEqual(turn.assessment.strengths, []);
        assert.deepEqual(turn.assessment.improvements, []);
        assert.equal(turn.assessment.nextExercise, '');
      }
      assert.equal(turn.coachingExample, undefined);
    }
    assert.equal(await page.getByRole('region', { name: 'Answer coaching', exact: true }).count(), 0);
    assert.equal(await page.getByText('FIXTURE EXEMPLAR:', { exact: false }).count(), 0);
  }
  await overflow('Strict quota');
  const strictReport = await finish(strict.id);
  assert.deepEqual(strictReport.profileSnapshot, learned.profileSnapshot, 'Completed report keeps the selected immutable target.');
  assert.equal(strictReport.textDrill.sourceSessionId, learned.id);
  assert.equal((await api('/api/profile')).jobDescription, changedProfile.jobDescription, 'Reusing a target does not overwrite the current profile.');
  assert.equal(strictReport.turns[0].assessment.status, 'assessed');
  assert.ok(strictReport.turns[0].coachingExample.includes('FIXTURE EXEMPLAR'));
  await page.getByText('Full interview transcript', { exact: true }).click();
  await page.getByText('Exemplar · coaching only', { exact: true }).first().waitFor();
  await page.screenshot({ path: `${output}/strict-report-320.png`, fullPage: true });
  // A saved candidate-authored question has the same canonical/presented distinction.
  const packet = await api('/api/target-packets', 'POST', {
    name: 'Clarification boundary packet', reviewed: true,
    source: { kind: 'manual', label: 'Synthetic reviewed question' }, stages: ['technical'],
    overrides: { jobDescription: 'TARGET_PACKET_FIXTURE: protect stale request boundaries.' },
    questions: [{ id: 'boundary-question', text: 'Describe the request boundary you owned.', enabled: true }],
  });
  await page.reload();
  for (const strictPacket of [false, true]) {
    const candidate = await start({ count: 1, packet, strict: strictPacket });
    const candidatePath = `/api/interviews/${candidate.id}`;
    await assertPresented(packet.questions[0].text);
    const canonical = candidate.turns[0].question;
    const source = candidate.turns[0].questionSource;
    await submit(candidate.id, 'CLARIFY_FIXTURE');
    let state = await api(candidatePath);
    const continuation = state.turns.at(-1);
    assert.equal(state.turns.length, 2);
    assert.equal(continuation.question, canonical);
    assert.deepEqual(continuation.questionSource, source);
    assert.equal(continuation.interviewerMessage.action, 'clarify');
    if (strictPacket) assert.notEqual(continuation.interviewerMessage.text, clarification, 'Strict mode replaces the provider wording with a fixed neutral response.');
    else assert.equal(continuation.interviewerMessage.text, clarification);
    await assertPresented(continuation.interviewerMessage.text);
    await page.getByText('Quick text drill · 0/1 questions resolved', { exact: true }).waitFor();
    assert.equal(await page.locator('.text-drill-coaching article').count(), 0);
    if (strictPacket) assert.equal((await page.locator('body').innerText()).includes(clarification), false, 'Strict room does not expose provider clarification wording.');
    await page.reload();
    await page.locator('#answer').waitFor();
    await assertPresented(continuation.interviewerMessage.text);
    await submit(candidate.id, 'I revoked the old request permission before applying the newest result.');
    await page.getByText('Quick text drill · 1/1 questions resolved', { exact: true }).waitFor();
    state = await api(candidatePath);
    assert.equal(state.turns.length, 2, 'The real answer resolves the single packet question without creating a fresh one.');
    const packetReport = await finish(candidate.id);
    assert.equal(packetReport.turns.at(-1).question, canonical);
    assert.deepEqual(packetReport.turns.at(-1).questionSource, source);
    await page.getByText('Full interview transcript', { exact: true }).click();
    // The response is a named section, while the original canonical prompt remains a heading.
    await page.locator('section[aria-label="Interviewer response"]').waitFor();
    assert.equal(await page.locator('section[aria-label="Interviewer response"]').locator(':scope > p').first().innerText(), continuation.interviewerMessage.text);
    await page.getByRole('heading', { name: canonical, exact: true }).last().waitFor();
    await overflow('Packet clarification report');
    await page.screenshot({ path: `${output}/packet-${strictPacket ? 'strict' : 'learn'}-clarification-320.png`, fullPage: true });
  }
  assert.deepEqual(await page.evaluate(() => window.__mediaCalls), [], 'No microphone, camera, screen capture, recognition, or synthesis calls.');
  assert.deepEqual(mediaRequests, [], 'No speech generation/transcription/live voice requests.');
  assert.deepEqual(external, [], 'No external HTTP or WebSocket traffic.');
  assert.deepEqual(errors, [], 'No browser runtime errors.');
  console.log('CR-02 browser passed: default five/custom two, saved target selection after profile changes, keyboard, 320px, autosave/reload/pause, skip/return with persisted clarification and unchanged quota/coaching, candidate packet clarification, exact evidence, exemplar embargo, failure/retry, history/report, text correction, and zero media calls. Readiness GET is locally stubbed.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(error);
  console.error('Page:', (await page?.locator('body').innerText().catch(() => '') ?? '').slice(-6500));
  console.error('Fixture:', logs.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
