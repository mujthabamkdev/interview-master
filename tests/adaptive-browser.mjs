import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

// Uses its own deterministic API fixture. It never invokes a real model or vault.
const port = Number(process.env.ADAPTIVE_BROWSER_PORT || 4326);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/adaptive-browser-server.ts'], { env: { ...process.env, ADAPTIVE_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);
let browser;
let page;
const wait = async (fn, timeout = 15_000) => {
  const start = Date.now();
  let failure;
  while (Date.now() - start < timeout) {
    try { return await fn(); } catch (error) { failure = error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw failure ?? new Error('Timed out');
};
const nav = async label => {
  if (await page.getByRole('button', { name: 'Open navigation', exact: true }).isVisible()) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await page.locator('.sidebar nav').getByRole('button', { name: label, exact: true }).click();
};
const privateGet = async path => {
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const response = await page.request.get(base + path, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(response.status(), 200, await response.text());
  return response.json();
};
const sendTutor = async message => {
  await page.locator('#coach-message').fill(message);
  const response = page.waitForResponse(item => item.url() === `${base}/api/coach` && item.request().method() === 'POST');
  await page.getByRole('button', { name: 'Send to tutor', exact: true }).click();
  return response;
};
const closeToast = async () => { if (await page.getByRole('button', { name: 'Dismiss notification', exact: true }).count()) await page.getByRole('button', { name: 'Dismiss notification', exact: true }).click(); };

try {
  await wait(async () => assert.equal((await fetch(`${base}/api/health`)).status, 200));
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await mkdir('output/qa', { recursive: true });
  await page.goto(base);
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0, 'Only the login screen is exposed before authentication.');
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  assert.equal((await privateGet('/api/profile')).name, '');
  assert.deepEqual(await privateGet('/api/tasks'), []);

  await nav('Profile');
  assert.equal(await page.locator('input[name=name]').inputValue(), '');
  assert.equal(await page.locator('input[name=role]').inputValue(), '');
  assert.equal(await page.locator('input[name=hours]').inputValue(), '', 'New accounts have no preset weekly goal.');
  assert.equal(await page.locator('textarea[name=stack]').inputValue(), '');
  await nav('Today');
  await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
  assert.equal(await page.getByRole('button', { name: 'Begin AI interview', exact: false }).isDisabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Begin browser practice', exact: true }).count(), 0, 'Fixed sample practice is unavailable.');
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();

  await nav('Learning');
  await page.getByRole('heading', { name: 'No tasks yet', exact: true }).waitFor();
  assert.equal(await page.locator('.learning-task').count(), 0);
  assert.deepEqual((await privateGet('/api/learning-plan')).schedule, []);
  assert.equal((await privateGet('/api/profile')).confirmed, false);
  assert.equal((await sendTutor('I am a platform engineer with 3 years of Rust experience. Help me understand cancellation.')).status(), 200);
  await page.locator('.coach-message').filter({ hasText: 'client cancellation may leave server work running' }).waitFor();
  assert.equal((await privateGet('/api/profile')).role, '', 'Tutor suggestions are not persisted as confirmed profile facts.');
  await page.getByRole('heading', { name: 'Review suggested profile details', exact: true }).waitFor();
  const pendingProposals = (await privateGet('/api/learning-plan')).profileSuggestions;
  await page.reload();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  await nav('Learning');
  await page.getByRole('heading', { name: 'Review suggested profile details', exact: true }).waitFor();
  await wait(async () => assert.equal(await page.locator('.coach-message').count(), 2));
  assert.ok((await page.locator('.coach-suggestions').innerText()).includes(pendingProposals.role), 'Pending profile proposals remain reviewable after reload.');
  assert.ok((await page.locator('.coach-suggestions').innerText()).includes(pendingProposals.stack.join(', ')));
  assert.equal((await privateGet('/api/profile')).role, '');
  await page.getByRole('button', { name: 'Apply suggestions to profile draft', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  assert.equal(await page.locator('input[name=role]').inputValue(), 'Platform engineer');
  assert.equal(await page.locator('textarea[name=stack]').inputValue(), 'Rust\nPostgreSQL');
  assert.equal((await privateGet('/api/profile')).confirmed, false, 'Applying a draft must not confirm it.');
  await page.locator('input[name=name]').fill('Deterministic Browser Candidate');
  await page.locator('input[name=target]').fill('2027-06-01');
  await page.locator('input[name=hours]').fill('5');
  const profileSave = page.waitForResponse(response => response.url() === `${base}/api/profile` && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  assert.equal((await profileSave).status(), 200);
  await page.locator('.toast').filter({ hasText: 'Profile confirmed and saved' }).waitFor();
  assert.equal((await privateGet('/api/profile')).confirmed, true);
  assert.equal((await privateGet('/api/profile')).weeklyHours, 5, 'The saved weekly goal comes from the explicit input.');
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  const afterConfirmation = await privateGet('/api/learning-plan');
  assert.deepEqual(afterConfirmation.profileSuggestions, {});
  assert.equal(afterConfirmation.coachMessages.length, 2, 'Profile confirmation retains tutor history.');
  await closeToast();
  await nav('Profile');
  await page.screenshot({ path: 'output/qa/adaptive-profile-desktop.png', fullPage: true });

  await nav('Learning');
  assert.equal(await page.locator('.coach-suggestions').count(), 0, 'Confirmed profile saves dismiss stale pending proposals.');
  const beforeFailure = await privateGet('/api/learning-plan');
  assert.ok((await sendTutor('Please trigger deterministic failure once.')).status() >= 400);
  await page.getByRole('button', { name: 'Retry tutor message', exact: true }).waitFor();
  assert.deepEqual((await privateGet('/api/learning-plan')).coachMessages, beforeFailure.coachMessages);
  assert.equal(await page.locator('.learning-task').count(), 1);
  const retry = page.waitForResponse(response => response.url() === `${base}/api/coach` && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Retry tutor message', exact: true }).click();
  assert.equal((await retry).status(), 200);
  await wait(async () => assert.equal((await privateGet('/api/learning-plan')).coachMessages.length, 4));
  assert.equal(await page.getByRole('button', { name: 'Retry tutor message', exact: true }).count(), 0);

  const assigned = page.locator('.learning-task').filter({ hasText: 'Deterministic cancellation drill' }).first();
  await assigned.locator('.task-open').click();
  await assigned.getByRole('button', { name: 'Work on this exercise', exact: true }).click();
  const savedTaskAnswer = 'My delayed-response test releases old work last and asserts the newest value stays visible.';
  await page.getByRole('textbox', { name: 'Your answer and reasoning', exact: true }).fill(savedTaskAnswer);
  const taskSave = page.waitForResponse(response => response.url().includes('/api/tasks/') && response.request().method() === 'PUT');
  const tutorReview = page.waitForResponse(response => response.url() === `${base}/api/coach` && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Get tutor feedback', exact: true }).click();
  assert.equal((await taskSave).status(), 200);
  const reviewed = await tutorReview;
  assert.equal(reviewed.status(), 200);
  const reviewRequest = reviewed.request().postDataJSON();
  assert.ok(reviewRequest.message.includes('Deterministic cancellation drill'));
  assert.ok(reviewRequest.message.includes(savedTaskAnswer), 'The explicit tutor review includes the current saved reasoning.');
  await page.locator('.coach-message').filter({ hasText: 'received saved task evidence' }).waitFor();
  assert.ok((await privateGet('/api/tasks')).some(task => task.answer?.includes(savedTaskAnswer)), 'Tutor refresh keeps answered assignments, including the saved work envelope.');
  await closeToast();
  await page.screenshot({ path: 'output/qa/adaptive-tutor-desktop.png', fullPage: true });

  await nav('Today');
  await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
  await page.getByRole('button', { name: 'Begin AI interview', exact: false }).click();
  await page.getByRole('heading', { name: 'Deterministic fixture: as a Platform engineer using Rust, PostgreSQL, how would you verify cancellation?', exact: true }).waitFor();
  const firstAnswer = 'I cancel the previous request and release an old response after the newest response.';
  await page.locator('#answer').fill(firstAnswer);
  await page.getByRole('button', { name: 'Send answer', exact: false }).click();
  await page.getByRole('heading', { name: 'Deterministic fixture: which delayed-response failure would you test next?', exact: true }).waitFor();
  assert.equal(await page.getByText('82/100', { exact: true }).count(), 0, 'Strict-mode feedback stays hidden during the round.');
  const secondAnswer = 'I would test that cancellation does not imply that server work has already stopped.';
  await page.locator('#answer').fill(secondAnswer);
  await page.getByRole('button', { name: 'Send answer', exact: false }).click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  await page.getByText('Not assessed', { exact: true }).waitFor();
  assert.match(await page.locator('.debrief-assessment').innerText(), /do not share one anchored competency rubric/, 'Unrelated answers receive no aggregate score.');
  assert.equal(await page.locator('.answer-feedback').count(), 2);
  await page.locator('.answer-feedback').first().locator(':scope > summary').click();
  assert.equal(await page.locator('.answer-feedback').first().locator('.feedback-answer').innerText(), firstAnswer);
  assert.ok((await page.locator('.answer-feedback').first().innerText()).includes('Exact saved answer'));
  await page.screenshot({ path: 'output/qa/adaptive-report-desktop.png', fullPage: true });
  await page.getByRole('button', { name: 'View transcript', exact: true }).click();
  await page.locator('.transcript-card').waitFor();
  assert.ok((await page.locator('.transcript-card').innerText()).includes('report'));
  assert.equal(await page.locator('.history-row').count(), 1);
  const messagesBeforeRedo = (await privateGet('/api/learning-plan')).coachMessages.length;
  await page.getByRole('button', { name: 'Prepare a spoken redo with your tutor', exact: true }).click();
  await page.getByRole('heading', { name: 'Your learning plan', exact: true }).waitFor();
  const redoDraft = await page.locator('#coach-message').inputValue();
  assert.match(redoDraft, /one spoken correction exercise/i);
  assert.match(redoDraft, /retry the answer aloud in my own words/i);
  assert.match(redoDraft, /one different no-help follow-up question/i);
  assert.ok(redoDraft.includes(firstAnswer), 'Redo draft includes the saved answer evidence.');
  assert.equal((await privateGet('/api/learning-plan')).coachMessages.length, messagesBeforeRedo, 'Preparing the redo does not send tutor dialogue automatically.');

  await nav('Learning');
  assert.equal((await sendTutor('Use my completed interview to choose the next challenge.')).status(), 200);
  await page.locator('.coach-message').filter({ hasText: 'Deterministic tutor review of your interview' }).waitFor();
  assert.ok((await page.locator('.coach-message').last().innerText()).includes(secondAnswer));
  const expectedMessages = (await privateGet('/api/learning-plan')).coachMessages.length;
  await page.reload();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await nav('Learning');
  await wait(async () => assert.equal(await page.locator('.coach-message').count(), expectedMessages));
  assert.ok((await privateGet('/api/tasks')).some(task => task.answer?.includes(savedTaskAnswer)));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'Mobile tutor fits the viewport.');
  await page.screenshot({ path: 'output/qa/adaptive-tutor-mobile.png', fullPage: true });
  const leaked = await page.evaluate(() => Object.values(localStorage).join('').includes('Deterministic Browser Candidate') || Object.values(localStorage).join('').includes('My delayed-response test'));
  assert.equal(leaked, false, 'Private profile and task work are not copied into localStorage.');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await nav('Connections');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0, 'Sign-out hides private workspace navigation.');
  assert.equal(await page.locator('.coach-message').count(), 0, 'Sign-out clears private tutor dialogue.');
  assert.equal(await page.locator('.learning-task').count(), 0);
  assert.deepEqual(errors, [], 'No browser runtime errors.');
  console.log('Adaptive deterministic browser checks passed: blank onboarding, tutor retry/context, reviewed profile, saved task work, provider-generated interview, private report, persistence, mobile, and sign-out.');
} catch (error) {
  await page?.screenshot({ path: 'output/qa/adaptive-browser-failure.png', fullPage: true }).catch(() => {});
  console.error(error);
  console.error('Page:', (await page?.locator('body').innerText().catch(() => '') ?? '').slice(-5000));
  console.error('Fixture:', logs.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
