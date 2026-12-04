import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

const port = Number(process.env.FRONTEND_REGRESSION_PORT || 4322);
const base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let browser;
let page;
let logs = '';
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);

const wait = async (fn, timeout = 12000) => {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try { return await fn(); } catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw last || new Error('Timed out');
};
const settings = async section => {
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: section, exact: true }).click();
};
const learningTab = async name => page.getByRole('navigation', { name: 'Learning activities' }).getByRole('button', { name, exact: true }).click();

try {
  await wait(async () => assert.equal((await fetch(`${base}/api/health`)).status, 200));
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => {
    let resolveCamera;
    let stopped = false;
    let microphoneCalls = 0;
    let microphoneTrackStops = 0;
    window.__cameraPending = false;
    window.__cameraStopped = () => stopped;
    window.__resolveCamera = () => resolveCamera?.({ getTracks: () => [{ stop: () => { stopped = true; } }] });
    window.__microphoneCalls = () => microphoneCalls;
    window.__microphoneTrackStops = () => microphoneTrackStops;
    window.__recorderConstructed = 0;
    window.__microphoneConstraints = [];
    navigator.mediaDevices.getUserMedia = constraints => {
      if (constraints?.audio === true && constraints?.video === false) {
        microphoneCalls++;
        window.__microphoneConstraints.push(constraints);
        if (microphoneCalls === 1) {
          const track = { kind: 'audio', stop: () => { microphoneTrackStops++; } };
          return Promise.resolve({ getAudioTracks: () => [track], getTracks: () => [track] });
        }
        return Promise.reject(Object.assign(new Error('permission denied'), { name: 'NotAllowedError' }));
      }
      window.__cameraPending = true;
      return new Promise(resolve => { resolveCamera = resolve; });
    };
    window.__toneStarted = 0;
    window.AudioContext = class {
      state = 'running';
      currentTime = 0;
      destination = {};
      createOscillator() {
        const oscillator = { frequency: { value: 0 }, onended: undefined, connect() {}, start: () => { window.__toneStarted++; }, stop: () => setTimeout(() => oscillator.onended?.(), 0) };
        return oscillator;
      }
      createGain() { return { gain: { value: 0 }, connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    };
    window.MediaRecorder = class {
      constructor() { window.__recorderConstructed++; }
    };
  });
  await page.goto(base);
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  await mkdir('output/qa', { recursive: true });
  await page.screenshot({path:'output/qa/login-desktop.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'output/qa/login-mobile.png',fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.setViewportSize({width:1440,height:1000});
  assert.equal(await page.getByRole('button', { name: 'Today', exact: true }).count(), 0, 'Unauthenticated users see only the sign-in screen.');
  assert.equal(await page.getByRole('button', { name: 'Start an interview', exact: false }).count(), 0, 'Guest practice is not available before sign-in.');
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  const account = page.getByRole('button', { name: 'Account options', exact: true });
  await settings('Connections');
  await page.getByRole('heading', { name: 'Your workspace is unlocked', exact: true }).waitFor();
  await page.waitForTimeout(500);
  await page.waitForLoadState('networkidle');

  // Account actions are discoverable and dismissible with keyboard and pointer.
  await account.focus();
  await page.keyboard.press('Enter');
  await page.locator('#account-actions').getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await account.getAttribute('aria-expanded'), 'false');
  assert.equal(await account.evaluate(element => element === document.activeElement), true, 'Escape returns focus to the account');
  await account.click();
  await page.getByRole('heading', { name: 'Connections', exact: true }).click();
  assert.equal(await account.getAttribute('aria-expanded'), 'false', 'Clicking outside closes account actions');
  await account.click();
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#account-actions button').first().evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  assert.equal(await account.getAttribute('aria-expanded'), 'false', 'Tabbing outside closes account actions');

  // Every primary vault request can fail temporarily without locking the current session.
  for (const path of ['/api/profile', '/api/providers', '/api/interviews', '/api/tasks', '/api/curriculum']) {
    let failed = false;
    let intercepted = false;
    const route = `${base}${path}`;
    await page.route(route, async request => {
      intercepted = true;
      if (failed) return request.continue();
      failed = true;
      return request.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporary hydration failure' }) });
    });
    await page.getByRole('button', { name: 'Check connection', exact: true }).click();
    await wait(() => assert.equal(intercepted, true, `${path} request should be intercepted`));
    await page.getByText('The interview service is available, but your private workspace could not be refreshed. Try again.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sign out', exact: true }).count(), 1);
    assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token')), 'Temporary failures preserve the current credential');
    await page.unroute(route);
  }

  // Optional companion hydration can fail independently without losing the account session.
  for (const path of ['/api/learning-plan', '/api/native-labs', '/api/speech']) {
    let intercepted = false;
    const route = `${base}${path}`;
    await page.route(route, async request => {
      intercepted = true;
      return request.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'temporary optional failure' }) });
    });
    await page.getByRole('button', { name: 'Check connection', exact: true }).click();
    await wait(() => assert.equal(intercepted, true, `${path} request should be intercepted`));
    await page.getByText('Workspace unlocked. A CLI harness is ready for interviews.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sign out', exact: true }).count(), 1);
    await page.unroute(route);
  }

  // Confirmed auth rejection clears credentials and private state.
  const authFailureRoute = `${base}/api/providers`;
  await page.route(authFailureRoute, intercepted => intercepted.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'expired' }) }));
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await page.getByText('Your session expired. Sign in again to open your workspace.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Confirmed auth rejection clears the credential');
  await page.unroute(authFailureRoute);

  // A newly issued token is rolled back when its first vault hydration fails.
  const signInFailureRoute = `${base}/api/profile`;
  await page.route(signInFailureRoute, intercepted => intercepted.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'vault unavailable' }) }));
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByText('vault unavailable', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).count(), 1);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Failed sign-in hydration rolls back the new credential');
  await page.unroute(signInFailureRoute);

  // Reconnect for the camera, lock, and reload checks.
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  await page.locator('input[name=name]').fill('QA Candidate');
  await page.locator('input[name=role]').fill('Backend Engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Profile confirmed and saved to your encrypted vault.' }).waitFor();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
  await page.getByRole('radio', { name: 'Strict mock', exact: false }).check();
  await page.getByRole('radio', { name: 'Type & review', exact: false }).check();
  await page.getByRole('button', { name: 'Check my setup', exact: true }).click();
  await page.locator('.optional-checks > summary').click();
  await page.getByRole('heading', { name: 'Optional audio check', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__microphoneCalls()), 0, 'Opening the prepare screen does not request microphone permission');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'The prepare screen remains within a mobile viewport');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Check microphone permission', exact: true }).click();
  await page.getByText(/Microphone permission granted and browser recording support is available/).waitFor();
  assert.equal(await page.evaluate(() => window.__microphoneCalls()), 1, 'Microphone permission is requested only after the user clicks the check');
  assert.equal(await page.evaluate(() => window.__microphoneTrackStops()), 1, 'Preflight immediately stops every microphone track it acquires');
  assert.equal(await page.evaluate(() => window.__recorderConstructed), 1, 'The browser recorder is constructed only for the explicit check and is never started');
  assert.equal(await page.evaluate(() => window.__microphoneConstraints[0].video), false, 'The microphone check does not request camera access');
  await page.getByRole('button', { name: 'Play a short speaker test tone', exact: true }).click();
  await page.getByText(/Confirm whether you heard it; this does not automatically verify your speakers or output hardware/).waitFor();
  assert.equal(await page.evaluate(() => window.__toneStarted), 1, 'The speaker test plays a browser-generated tone without using a media device');
  await page.getByRole('button', { name: 'I did not hear it', exact: true }).click();
  await page.getByText(/You did not hear the tone/).waitFor();
  await page.getByRole('button', { name: 'Check microphone permission', exact: true }).click();
  await page.getByText(/Microphone permission was denied or blocked/).waitFor();
  assert.equal(await page.evaluate(() => window.__microphoneCalls()), 2);
  assert.equal(await page.getByRole('button', { name: 'Begin AI interview', exact: false }).isEnabled(), true, 'Microphone denial does not block the interview start action');
  await page.getByRole('button', { name: 'Back to choices', exact: true }).click();
  await page.locator('.choice-card').filter({ hasText: 'Guided practice' }).click();
  assert.equal(await page.getByRole('radio', { name: 'Strict mock', exact: false }).isChecked(), false, 'Strict mode remains operable through its visible label');
  await page.getByRole('button', { name: 'Check my setup', exact: true }).click();
  await page.getByRole('button', { name: 'Begin AI interview', exact: false }).click();
  await page.locator('#answer').waitFor();
  assert.equal(await page.locator('#answer').isEnabled(), true, 'A denied microphone preflight does not block typed participation');
  await page.locator('#answer').fill('I would first clarify the constraints, then describe a small testable approach.');
  await page.locator('.room-options > summary').click();
  await page.getByRole('button', { name: 'Enable camera preview', exact: true }).click();
  await page.waitForFunction(() => window.__cameraPending === true);
  await page.getByRole('button', { name: 'Pause & save', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Pause & save', exact: true }).click();
  await page.getByRole('button', { name: 'Start an interview', exact: false }).waitFor();
  await page.evaluate(() => window.__resolveCamera());
  await page.waitForFunction(() => window.__cameraStopped() === true);

  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await learningTab('Ask tutor');
  await page.locator('#coach-message').fill('Create a focused exercise for request cancellation.');
  await page.getByRole('button', {name:'Send to tutor',exact:true}).click();
  await page.locator('.coach-message').filter({ hasText: 'Let us practise a cancellation boundary' }).waitFor();
  await learningTab('My practice');
  await page.locator('.learning-task').first().waitFor();
  const taskSave = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/tasks/'));
  await page.locator('.task-check').first().click();
  const savedTaskResponse = await taskSave;
  assert.equal(savedTaskResponse.status(), 200, 'Task completion is stored in the encrypted vault');
  const completedTask = await savedTaskResponse.json();
  assert.equal(completedTask.completed, true);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByText('0.5 / 5h', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('im-task-dates')), null);
  // Reviewing a saved gap offers a draft tutor question or an explicitly linked no-help check.
  const sourceCheck = { id: 'fixture-workbench-check', purpose: 'practice', competencyId: 'backend.idempotency.v1', goalFingerprint: 'fixture-goal', learnerObservationId: 'fixture-observation', learnerAttemptId: 'fixture-attempt', status: 'assessed', answer: 'I retry without reconciling the earlier request.', assessment: { status: 'assessed', score: 45 }, assistance: 'none' };
  const observation = { id: 'fixture-memory', source: { checkId: sourceCheck.id, observationId: sourceCheck.learnerObservationId, turnId: sourceCheck.id }, competencyId: sourceCheck.competencyId, quote: sourceCheck.answer, observation: 'The recovery boundary is not yet explained.', uncertainty: 'high', assisted: false, rubricVersion: 'fixture-v1', evaluator: 'local-fixture' };
  const learningRoute = `${base}/api/learning-plan`, diagnosticRoute = `${base}/api/diagnostics`, retrievalRoute = `${base}/api/retrieval`;
  await page.route(learningRoute, async intercepted => { const response = await intercepted.fetch(); const data = await response.json(); await intercepted.fulfill({ response, json: { ...data, profileSuggestions: { role: 'backend role' }, profileSuggestionSources: { role: ['I am targeting a backend role.'] }, memory: { version: 'learner-context-v1', observations: [observation], unresolved: [{ id: 'fixture-gap', sourceId: observation.id, text: observation.observation }], context: { estimatedCharacters: 400, omitted: 0 } } } }); });
  await page.route(diagnosticRoute, intercepted => intercepted.fulfill({ json: { goalFingerprint: 'fixture-goal', checks: [sourceCheck], sessions: [], due: [] } }));
  let selectedTarget, tutorCalls = 0;
  const countTutorCalls = request => { if (request.url() === `${base}/api/coach` && request.method() === 'POST') tutorCalls++; };
  page.on('request', countTutorCalls);
  await page.route(retrievalRoute, async intercepted => { selectedTarget = intercepted.request().postDataJSON(); await intercepted.fulfill({ json: { id: 'fixture-independent-check', competencyId: sourceCheck.competencyId, question: 'How would you reconcile an unknown retry outcome?', status: 'awaiting_answer', requiresIndependent: true, targetObservationId: sourceCheck.learnerObservationId, retestOfAttemptId: sourceCheck.learnerAttemptId, exposure: 'unseen-bank-item', delay: 'immediate', assistance: 'unknown', notBeforeAt: '2026-12-01T00:00:00.000Z' } }); });
  await page.reload();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await learningTab('Ask tutor');
  await page.getByText(/Your statement: “I am targeting a backend role\.”/).waitFor();
  await learningTab('My practice');
  await page.locator('.learner-memory > summary').click();
  await page.getByRole('button', { name: 'Draft a tutor question about this gap', exact: true }).click();
  assert.match(await page.locator('#coach-message').inputValue(), /fixture-observation/);
  assert.ok((await page.locator('#coach-message').inputValue()).includes(sourceCheck.answer));
  assert.equal(tutorCalls, 0, 'Choosing tutor support drafts a reviewable message without making a model call.');
  await learningTab('My practice');
  await page.locator('.learner-memory > summary').click();
  await page.getByRole('button', { name: 'Check this gap with a new question', exact: true }).click();
  await page.getByRole('heading', { name: 'How would you reconcile an unknown retry outcome?', exact: true }).waitFor();
  assert.equal(selectedTarget.targetObservationId, sourceCheck.learnerObservationId);
  assert.equal(selectedTarget.competencyId, sourceCheck.competencyId);
  assert.equal(await page.locator('select[name=recallAssistance]').inputValue(), 'none');
  assert.equal(await page.locator('select[name=recallAssistance]').isDisabled(), true);
  // An authoritative empty tutor result removes old suggestions and their citations.
  await page.unroute(learningRoute);
  let learningRevision = 0;
  await page.route(learningRoute, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), profileSuggestions: {}, profileSuggestionSources: {}, planReason: `Refreshed evidence revision ${learningRevision}`, teachingAction: { action: 'diagnostic' } } });
  });
  const coachRoute = `${base}/api/coach`;
  await page.route(coachRoute, route => route.fulfill({ json: { reply: 'Suggestions withdrawn.', profileSuggestions: {}, profileSuggestionSources: {} } }));
  await learningTab('Ask tutor');
  await page.locator('#coach-message').fill('Withdraw the earlier profile suggestion.');
  await page.getByRole('button', { name: 'Send to tutor', exact: true }).click();
  await page.getByText('Suggestions withdrawn.', { exact: true }).waitFor();
  await wait(async () => assert.equal(await page.locator('.coach-suggestions').count(), 0));
  await page.unroute(coachRoute);
  // Check assessment and transcript correction refresh the plan and tasks without discarding tutor drafts.
  const tasksRoute = `${base}/api/tasks`;
  await page.route(tasksRoute, async route => {
    const response = await route.fetch();
    const tasks = await response.json();
    await route.fulfill({ response, json: tasks.map((task, index) => index ? task : { ...task, title: `Evidence task revision ${learningRevision}` }) });
  });
  const answerRoute = `${base}/api/retrieval/fixture-independent-check/answer`;
  await page.route(answerRoute, route => { learningRevision++; return route.fulfill({ json: { id: 'fixture-independent-check', purpose: 'retrieval', question: 'How would you reconcile an unknown retry outcome?', answer: route.request().postDataJSON().answer, status: 'assessed', assessment: { status: 'assessed', score: 70 } } }); });
  await page.route(`${base}/api/retrieval/fixture-independent-check/correction`, route => route.fulfill({ json: {} }));
  await page.locator('#coach-message').fill('Keep this unsent tutor draft.');
  await learningTab('My practice');
  if (!await page.getByText('Evidence task revision 0', { exact: true }).count()) await page.locator('.backlog-toggle').click();
  await page.locator('textarea[name=recallAnswer]').fill('Reconcile the stored operation before retrying.');
  await page.locator('#recall-check button[type=submit]').click();
  await page.getByText('Evidence task revision 1', { exact: true }).waitFor();
  await learningTab('Ask tutor');
  await page.getByText('Refreshed evidence revision 1', { exact: true }).waitFor();
  assert.equal(await page.locator('#coach-message').inputValue(), 'Keep this unsent tutor draft.');
  await learningTab('My practice');
  await page.getByRole('button', { name: 'Correct a misunderstanding', exact: true }).click();
  await page.locator('textarea[name=recallAnswer]').fill('Reconcile the persisted operation before retrying.');
  await page.locator('#recall-check button[type=submit]').click();
  await page.getByText('Evidence task revision 2', { exact: true }).waitFor();
  await learningTab('Ask tutor');
  await page.getByText('Refreshed evidence revision 2', { exact: true }).waitFor();
  assert.equal(await page.locator('#coach-message').inputValue(), 'Keep this unsent tutor draft.');
  await learningTab('My practice');
  await page.unroute(tasksRoute);
  await page.unroute(answerRoute);
  await page.unroute(`${base}/api/retrieval/fixture-independent-check/correction`);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Source-linked gap support fits the mobile viewport.');
  await page.screenshot({ path: 'output/qa/evidence-support-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.unroute(learningRoute); await page.unroute(diagnosticRoute); await page.unroute(retrievalRoute);
  page.off('request', countTutorCalls);
  await page.reload();
  await page.getByRole('heading', { name: 'Your learning plan', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  const oldToken = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  await account.click();
  await mkdir('output/qa', { recursive: true });
  await page.screenshot({ path: 'output/qa/account-menu-desktop.png', fullPage: true });
  const logoutResponse = page.waitForResponse(response => response.url() === `${base}/api/auth/logout`);
  await page.locator('#account-actions').getByRole('button', { name: 'Sign out', exact: true }).click();
  assert.equal((await logoutResponse).status(), 200);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Account sign-out clears the browser token');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-auth-label')), null, 'Account sign-out clears the browser identity');
  assert.equal((await page.request.get(`${base}/api/profile`, { headers: { Authorization: `Bearer ${oldToken}` } })).status(), 401, 'Account sign-out revokes the local session');
  assert.equal(await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).count(), 1, 'Account sign-out returns to the login-only screen');
  assert.equal(await page.getByRole('heading', { name: 'Your interview practice', exact: true }).count(), 0, 'Private workspace content is hidden after sign-out');
  await page.reload();
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByText('0.0 / 5h', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await learningTab('My practice');
  await page.locator('.backlog-toggle').click();
  await page.locator('.learning-task').first().waitFor();
  const restoredTasksResponse = await page.request.get(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${await page.evaluate(() => sessionStorage.getItem('im-access-token'))}` } });
  assert.equal(restoredTasksResponse.status(), 200);
  const restoredTasks = await restoredTasksResponse.json();
  assert.equal(restoredTasks.filter(task => task.completed).length, 1, 'Exactly one vault task remains completed after relocking');
  assert.equal(restoredTasks.find(task => task.id === completedTask.id)?.completed, true, 'The same completed task persists after relocking');
  assert.equal(await page.locator('.learning-task.task-done').count(), 1, 'The completed task is shown after relocking');
  assert.equal(await page.locator('.learning-task').count(), restoredTasks.length, 'The saved assignment backlog shows every vault task');
  await page.reload();
  await page.getByRole('heading', { name: 'Your learning plan', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('im-task-dates')), null);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByText('0.0 / 5h', { exact: true }).waitFor();

  // The account menu also works inside the mobile navigation drawer.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
  await account.click();
  await page.locator('#account-actions').getByRole('button', { name: 'Sign out', exact: true }).waitFor();
  const menuBounds = await page.locator('#account-actions').boundingBox();
  assert.ok(menuBounds && menuBounds.x >= 0 && menuBounds.y >= 0 && menuBounds.x + menuBounds.width <= 390 && menuBounds.y + menuBounds.height <= 844, 'Mobile account actions fit within the viewport');
  await page.screenshot({ path: 'output/qa/account-menu-mobile.png', fullPage: true });
  await page.keyboard.press('Escape');
  assert.equal(await account.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.getByRole('button', { name: 'Open navigation', exact: true }).getAttribute('aria-expanded'), 'true', 'Escape closes the account before the drawer');
  await account.click();
  await page.locator('#account-actions').getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Open navigation', exact: true }).count(), 0, 'Mobile sign-out removes the navigation');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await settings('Connections');
  // Discovery suggestions require confirmation before the explicit diagnostic handoff.
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await learningTab('Ask tutor');
  await page.getByRole('button', { name: 'Discover missing profile details', exact: true }).click();
  assert.match(await page.locator('#coach-message').inputValue(), /Known profile facts/);
  const discoveredRole = 'Backend engineer';
  const discoveryPlanRoute = `${base}/api/learning-plan`;
  await page.route(discoveryPlanRoute, async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), profileSuggestions: { role: discoveredRole }, profileSuggestionSources: { role: ['I am targeting a backend engineer role.'] } } }); });
  await page.route(`${base}/api/coach`, route => route.fulfill({ json: { reply: 'Review your discovered role.', profileSuggestions: { role: discoveredRole }, profileSuggestionSources: { role: ['I am targeting a backend engineer role.'] } } }));
  await page.locator('#coach-message').fill('I am targeting a backend engineer role.');
  await page.getByRole('button', { name: 'Send to tutor', exact: true }).click();
  await page.getByRole('button', { name: 'Apply suggestions to profile draft', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Apply suggestions to profile draft', exact: true }).click();
  await page.unroute(discoveryPlanRoute);
  await page.unroute(`${base}/api/coach`);
  const confirmedDiscovery = page.waitForResponse(response => response.url() === `${base}/api/profile` && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  const confirmedProfile = await (await confirmedDiscovery).json();
  assert.equal(confirmedProfile.role, discoveredRole);
  assert.equal(confirmedProfile.confirmed, true);
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await learningTab('Ask tutor');
  let diagnosticStarts = 0;
  const discoveryCheck = { id: 'discovery-check', purpose: 'diagnostic', competencyId: 'backend.idempotency.v1', question: 'Explain safe backend retry recovery.', status: 'awaiting_answer' };
  await page.route(`${base}/api/diagnostics`, route => {
    if (route.request().method() === 'POST') { diagnosticStarts++; return route.fulfill({ json: { id: 'discovery-session', status: 'active', checks: [discoveryCheck] } }); }
    return route.fulfill({ json: { checks: [discoveryCheck], sessions: [], due: [] } });
  });
  assert.equal(diagnosticStarts, 0, 'Discovery and confirmation do not automatically invoke a diagnostic.');
  await page.getByRole('button', { name: 'Check where to start', exact: true }).click();
  await page.getByRole('heading', { name: discoveryCheck.question, exact: true }).waitFor();
  assert.equal(diagnosticStarts, 1, 'The handoff starts the real diagnostic endpoint.');
  const discoveryRefresh = page.waitForResponse(response => response.url() === discoveryPlanRoute);
  await page.route(`${base}/api/retrieval/discovery-check/answer`, route => route.fulfill({ json: { ...discoveryCheck, answer: route.request().postDataJSON().answer, status: 'assessed', assessment: { status: 'assessed', score: 65 } } }));
  await page.locator('textarea[name=recallAnswer]').fill('Persist an operation identity and reconcile the earlier result.');
  await page.locator('#recall-check button[type=submit]').click();
  assert.equal((await discoveryRefresh).status(), 200, 'Diagnostic assessment reloads the existing learning plan.');
  await settings('Data & privacy');
  const resetDialog = page.waitForEvent('dialog').then(async dialog => { assert.match(dialog.message(), /Permanently delete all personal data/); await dialog.accept(); });
  await page.getByRole('button', { name: 'Delete my data and sign out', exact: true }).click();
  await resetDialog;
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Reset deletes user data and clears the browser session.');
  assert.equal(await page.getByRole('heading', { name: 'Your interview practice', exact: true }).count(), 0, 'The reset path returns to the login-only page.');
  console.log('Frontend regressions passed: login-only gating, account-menu sign-out, keyboard dismissal, token revocation, owner-scoped reset, audio preflight track cleanup, speaker confirmation, microphone denial with typed participation, delayed camera permission, transient hydration, auth rollback, and lock/reload task dates.');
} catch (error) {
  console.error(error);
  console.error('Page diagnostic:', (await page?.locator('body').innerText().catch(() => ''))?.slice(-2500));
  console.error('Fixture server:', logs.slice(-2500));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
