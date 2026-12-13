import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';

// All state is synthetic and held by browser-server.ts in memory. Never load .env,
// a real vault, provider credentials, a live AI harness or microphone hardware.
const port = Number(process.env.SIMPLE_EXPERIENCE_PORT || 4364);
const base = `http://127.0.0.1:${port}`;
const output = 'output/simple-experience';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
const errors = [], external = [], observations = [], completed = [];
const wait = async (fn, timeout = 15000) => {
  const start = Date.now(); let last;
  while (Date.now() - start < timeout) {
    try { return await fn(); } catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 80)); }
  }
  throw last || new Error('Timed out');
};
const button = name => page.getByRole('button', { name, exact: true });
const heading = name => page.getByRole('heading', { name, exact: true });
const capture = async name => {
  if (await page.getByRole('button', { name: 'Dismiss notification', exact: true }).count()) await page.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const metrics = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
  assert.ok(metrics.scrollWidth <= metrics.width + 1, `${name}: no horizontal overflow (${JSON.stringify(metrics)})`);
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
  observations.push({ name, ...metrics });
};
const mobile = async name => {
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await capture(`${name}-${width}`);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
};
const storage = () => page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
const assertGuestBoundary = async () => {
  assert.equal(await page.locator('.sidebar,.app-shell,#settings-provider,#coach-message,.history-row').count(), 0, 'Guest cannot navigate to private workspace');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Guest never receives a token');
};
const newPage = async ({ disconnected = false } = {}) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort('blockedbyclient'); }
    if (disconnected && url.pathname.startsWith('/api/')) return route.abort('failed');
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: false, destination: 'companion', liveVoice: 'ready', capabilities: { native: { state: 'ready', reason: 'Synthetic live voice ready.', voices: [{ id: 'NATF1', name: 'Female voice 2', description: 'Natural female voice', engine: 'personaplex' }], defaultVoiceId: 'NATF1' }, transcription: { state: 'unavailable', reason: 'Synthetic fixture' }, playback: { state: 'unavailable', engine: 'piper', reason: 'Synthetic fixture' } }, voices: [], message: 'Synthetic fixture: voice unavailable, use typing.' } });
    return route.continue();
  });
  await context.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await context.addInitScript(() => {
    window.__mediaRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => { window.__mediaRequests++; throw new Error('Hardware disabled in acceptance fixture'); };
  });
  const result = await context.newPage();
  result.setDefaultTimeout(15000);
  result.on('pageerror', error => errors.push(error.message));
  return result;
};
const startGuest = async () => {
  await button('Continue as guest').click();
  await heading('Try a default interview').waitFor();
  await assertGuestBoundary();
  assert.equal(await page.locator('.details-form input,.details-form select,.details-form textarea').count(), 2);
  assert.equal(await page.locator('.details-form .experience-tile').count(), 4);
};
const fillGuest = async () => {
  await page.getByLabel('Name', { exact: true }).fill('Guest Synthetic');
  await page.getByLabel('Target role', { exact: true }).fill('Software engineer');
  await page.getByRole('button', { name: 'Early career (0–2 years)', exact: true }).click();
  await button('Start default interview').click();
  await page.getByLabel('Your answer', { exact: true }).waitFor();
};
const settings = async section => {
  if (await button('Open navigation').isVisible()) await button('Open navigation').click();
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: section, exact: true }).click();
};
const api = async (path, method = 'GET', data) => {
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const response = await page.request.fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token }, ...(data ? { data } : {}) });
  assert.equal(response.status(), 200, `${method} ${path}: ${await response.text()}`);
  return response.json();
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.equal((await fetch(base + '/api/health')).status, 200));
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] });

  // The disconnected login screen must still offer the entirely local guest flow.
  page = await newPage({ disconnected: true });
  const guestRequests = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) guestRequests.push(new URL(request.url()).pathname); });
  await page.goto(base);
  await button('Continue as guest').waitFor();
  const before = await storage();
  await capture('login-disconnected');
  await startGuest();
  const initialRequests = guestRequests.length;
  await mobile('guest-details');
  await fillGuest();
  const questions = [
    'Tell me about yourself and why you are interested in your target role.',
    'Walk me through a project you are proud of. What did you personally contribute, and what was the outcome?',
    'Describe a difficult problem you faced. How did you decide what to do, and what did you learn?',
    'Tell me about a time you worked through a disagreement or helped a team move forward.',
    'What skill would you like to develop for your target role, and how would you start improving it?',
  ];
  for (let index = 0; index < questions.length; index++) {
    await heading(questions[index]).waitFor();
    await page.getByRole('progressbar', { name: 'Questions answered', exact: true }).waitFor();
    assert.equal(await page.locator('progress').getAttribute('value'), String(index));
    const next = button(index === 4 ? 'Finish interview' : 'Save answer and continue');
    assert.equal(await next.isDisabled(), true, 'Blank answers cannot advance');
    await page.getByLabel('Your answer', { exact: true }).fill(`Synthetic answer ${index + 1}: I explained my own decision, the observed result, and a next step.`);
    if (index === 0) await mobile('guest-question');
    await next.click();
  }
  await heading('Default interview complete').waitFor();
  assert.match(await page.locator('.guest-practice .coverage').innerText(), /5\s*\/\s*5[\s\S]*100%/);
  await page.getByText('This shows completion only. Your answers have not been assessed by AI.', { exact: true }).waitFor();
  assert.equal(await page.locator('.saved-answer').count(), 5);
  await page.locator('.saved-answer summary').first().click();
  await page.getByText(/Synthetic answer 1:/).waitFor();
  await mobile('guest-review');
  await assertGuestBoundary();
  assert.equal(guestRequests.length, initialRequests, 'Guest details, answers and review make no API calls');
  assert.deepEqual(await storage(), before, 'Guest details and answers are never stored');
  await button('Restart guest practice').click();
  await heading('Try a default interview').waitFor();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), '');
  assert.equal(await page.locator('.saved-answer,#guest-answer').count(), 0);
  await fillGuest();
  await page.getByLabel('Your answer', { exact: true }).fill('Discard this guest draft on exit.');
  await button('Exit and sign in').click();
  await button('Continue as guest').waitFor();
  await startGuest();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), '');
  await fillGuest();
  await page.getByLabel('Your answer', { exact: true }).fill('Discard this guest draft on reload.');
  await page.reload();
  await button('Continue as guest').waitFor();
  await startGuest();
  assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), '');
  assert.deepEqual(await storage(), before);
  await assertGuestBoundary();
  assert.equal(await page.evaluate(() => window.__mediaRequests), 0);
  completed.push('Disconnected guest: three details, five fixed questions, completion-only review, mobile, restart/exit/reload, no API calls or persisted private data');
  await page.context().close();

  // Default login and private flow remain separate from guest access.
  page = await newPage();
  await page.goto(base);
  await button('Unlock local workspace').waitFor();
  await startGuest();
  await button('Exit and sign in').click();
  await button('Unlock local workspace').click();
  await page.locator('.sidebar .settings-link').waitFor();
  assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token')));
  assert.equal(await page.locator('.guest-practice').count(), 0);
  await settings('Your profile');
  await page.locator('input[name=name]').fill('Private Synthetic');
  await page.locator('input[name=role]').fill('Software engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await button('Save profile').click();
  await heading('Ready for your next interview?').waitFor();
  await settings('AI & voice');
  await heading('AI & voice').waitFor();
  const provider = page.locator('#settings-provider');
  assert.equal(await provider.count(), 1);
  assert.equal(await provider.locator('.provider-tile').count(), 4);
  assert.equal(await page.locator('.provider-card,#coach-provider,.harness-select').count(), 0);
  await provider.getByRole('button', { name: /Claude Code/ }).click();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-provider')), 'claude');
  const check = page.waitForResponse(response => response.url() === base + '/api/providers/claude/check');
  await button('Check selected AI').click();
  assert.equal((await check).status(), 200);
  await page.locator('.provider-result').getByText('Claude Code · Needs setup', { exact: true }).waitFor();
  await mobile('ai-settings');
  await page.reload();
  await provider.waitFor();
  assert.equal(await provider.getByRole('button', { name: /Claude Code/ }).getAttribute('aria-pressed'), 'true', 'Selected provider survives reload');
  await page.locator('.sidebar nav').getByRole('button', { name: 'Learning', exact: true }).click();
  await button('Ask tutor').click();
  await page.locator('#coach-message').waitFor();
  assert.equal(await page.locator('#settings-provider,#coach-provider,.harness-select,.provider-card').count(), 0, 'Tutor has no provider chooser');
  await page.locator('.sidebar nav').getByRole('button', { name: 'Today', exact: true }).click();
  await button('Start an interview').click();
  await heading('Check your setup').waitFor();
  assert.equal(await button('Start interview').isDisabled(), false, 'Local live voice does not depend on CLI provider readiness');
  assert.equal(await button('Voice isn’t working · use typing').count(), 0, 'Typing recovery is hidden before voice fails');
  await button('Start interview').click();
  await page.getByRole('alert').getByText(/Live voice requires the local companion|Live voice could not start/).waitFor();
  assert.equal(await button('Voice isn’t working · use typing').isDisabled(), true, 'Typing recovery requires a ready AI provider');
  assert.equal((await api('/api/interviews')).length, 0, 'Failed voice startup creates no silent substitute');
  await button('Interview options').click();
  const round = page.locator('.round-select');
  await round.getByRole('button', { name: /Leading an engineering team/ }).click();
  await page.getByRole('radio', { name: /Strict mock/ }).check();
  assert.equal(await page.locator('#settings-provider,#coach-provider,.harness-select,.provider-card').count(), 0, 'Setup has no provider chooser');
  await button('Continue').click();
  await button('AI settings').click();
  await heading('AI & voice').waitFor();
  await provider.getByRole('button', { name: /Codex/ }).click();
  const repaired = page.waitForResponse(response => response.url() === base + '/api/providers/codex/check');
  await button('Check selected AI').click();
  assert.equal((await repaired).status(), 200);
  await page.locator('.provider-result').getByText('Codex · CLI available', { exact: true }).waitFor();
  await button('Return to interview setup').click();
  await heading('Check your setup').waitFor();
  assert.equal(await button('Start interview').isDisabled(), false);
  await button('Interview options').click();
  assert.equal(await round.getByRole('button', { name: /Leading an engineering team/ }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByRole('radio', { name: /Strict mock/ }).isChecked(), true);
  await page.getByRole('radio', { name: /Guided practice/ }).check();
  await button('Continue').click();
  await mobile('private-setup');
  completed.push('Private sign-in/profile, one provider selector in settings, fixture checks and persistence, no selector in tutor/setup, setup repair retains round and mode');

  await button('Start interview').click();
  await page.getByRole('alert').getByText(/Live voice requires the local companion|Live voice could not start/).waitFor();
  assert.equal(await button('Voice isn’t working · use typing').isDisabled(), false);
  const microphonesBeforeRecovery = await page.evaluate(() => window.__mediaRequests);
  await button('Voice isn’t working · use typing').click();
  await page.locator('#answer').waitFor();
  assert.equal(await page.evaluate(() => window.__mediaRequests), microphonesBeforeRecovery, 'Explicit typing startup cannot request microphone access');
  const id = new URL(page.url()).pathname.split('/').at(-1);
  await page.locator('#answer').fill('I cancelled stale requests and verified the latest response won.');
  await button('Send answer').click();
  await page.getByRole('region', { name: 'Interview transcript', exact: true }).getByText('What failure case would you test first?', { exact: true }).waitFor();
  const paused = page.waitForResponse(response => response.url() === base + '/api/interviews/' + id + '/save-progress');
  await page.getByLabel('More call controls', { exact: true }).click();
  await button('Pause call').click();
  assert.equal((await paused).status(), 200);
  await page.goto(base + '/settings/connections');
  await provider.waitFor();
  await provider.getByRole('button', { name: /Claude Code/ }).click();
  await page.goto(base + '/interview/' + id);
  await page.locator('#answer').waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-provider')), 'claude', 'Resuming the Codex round preserves the chosen default Claude provider');
  await page.getByRole('region', { name: 'Interview transcript', exact: true }).getByText('What failure case would you test first?', { exact: true }).waitFor();
  await page.locator('#answer').fill('I would delay the first response, send a second filter, and assert only the newest result appears.');
  await button('Send answer').click();
  await heading('Round complete').waitFor();
  const report = page.getByRole('region', { name: 'Round results at a glance', exact: true });
  await report.waitFor();
  const saved = await api('/api/interviews/' + id);
  assert.equal(saved.status, 'completed');
  assert.equal(saved.provider, 'codex');
  assert.equal(saved.settings.stage, 'behavioral');
  const scored = saved.turns.filter(turn => turn.answer && turn.assessment?.status === 'assessed');
  assert.equal(scored.length, 2);
  for (const turn of scored) assert.ok((await report.innerText()).includes(`${turn.assessment.score}/100`), 'Graph shows saved numeric answer score');
  assert.ok(await report.locator('svg').count() >= 3, 'Coverage and answer scores are graphical');
  await report.getByRole('heading', { name: 'Answer coverage', exact: true }).waitFor();
  await report.getByRole('region', { name: 'Saved answer results', exact: true }).waitFor();
  assert.match(await report.locator('.coverage-total').innerText(), /2\s*\/\s*2 answered/);
  await report.getByText('No round score', { exact: true }).waitFor();
  assert.equal(await report.locator('.round-score').count(), 0, 'Unrelated per-answer scores do not invent an aggregate');
  await capture('report-default-desktop');
  await mobile('report-default');
  const example = page.locator('.debrief-example');
  assert.equal(await example.getAttribute('open'), null, 'Example starts collapsed');
  await example.locator('summary').click();
  await example.getByRole('button', { name: 'Get example answer', exact: true }).click();
  await example.getByText('Make the older request finish last. Check that the screen still shows the newer result.', { exact: true }).waitFor();
  await example.locator('summary').click();
  await example.locator('summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await example.evaluate(element => element.open), true, 'Example disclosure supports keyboard');
  await capture('report-desktop');
  await mobile('report');
  await button('View saved report').click();
  await page.locator('.transcript-card').waitFor();
  await page.reload();
  await page.locator('.transcript-card').waitFor();
  await page.getByRole('region', { name: 'Round results at a glance', exact: true }).waitFor();
  assert.ok((await page.locator('.transcript-card').innerText()).includes('82/100'), 'Saved graphical report survives reload');
  // A second, explicit HTTP fixture exercises saved round-level zero and rubric
  // visuals. These values are synthetic, never calculated from answer averages.
  await page.route(base + '/api/interviews', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const sessions = await response.json();
    const roundAssessment = {
      ...scored[0].assessment, score: 0,
      dimensionScores: [{ dimensionId: 'ownership', label: 'Ownership', level: 2, evidence: [{ quote: scored[0].answer.slice(0, 30), observation: 'Synthetic saved rubric evidence.' }] }],
    };
    await route.fulfill({ json: sessions.map(session => session.id === id ? { ...session, assessment: roundAssessment } : session) });
  });
  await page.reload();
  const syntheticChart = page.getByRole('region', { name: 'Round results at a glance', exact: true });
  await syntheticChart.locator('.round-score .score-value strong').getByText('0', { exact: true }).waitFor();
  assert.equal(await syntheticChart.locator('.ring-value').getAttribute('stroke-dasharray'), '0 100', 'Genuine saved zero has a score ring');
  await syntheticChart.getByRole('region', { name: 'Saved competency rubric levels', exact: true }).waitFor();
  await syntheticChart.getByText('Ownership', { exact: true }).waitFor();
  await syntheticChart.getByText('2/3', { exact: true }).waitFor();
  await capture('synthetic-round-score-desktop');
  await mobile('synthetic-round-score');
  await settings('AI & voice');
  assert.equal(await provider.getByRole('button', { name: /Claude Code/ }).getAttribute('aria-pressed'), 'true', 'Completing and reviewing the resumed round preserves the default provider');
  await button('Sign out of local workspace').click();
  await button('Continue as guest').waitFor();
  assert.equal(await page.locator('.sidebar,.history-row').count(), 0);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null);
  assert.equal(await page.evaluate(() => window.__mediaRequests), 0);
  completed.push('Synthetic round resume preserves default provider, completion, graphical saved scores and coverage, explicit synthetic zero-score/rubric fixture, accessible chart sections, keyboard example disclosure, report reload, 320/390 widths, sign-out');
  assert.deepEqual(errors, [], 'No browser runtime errors');
  assert.deepEqual(external, [], 'No external requests or WebSockets');
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: true, completed, observations, runtimeErrors: errors, externalRequests: external, scope: 'Synthetic in-memory fixture only. No AI/provider calls, external network, private vault, physical microphone or screen-reader conformance test.' }, null, 2));
  console.log('Simple experience browser passed:\n' + completed.map(item => '- ' + item).join('\n'));
} catch (error) {
  console.error(error);
  console.error('Fixture:', logs.slice(-1800));
  if (page) {
    console.error((await page.locator('body').innerText().catch(() => '')).slice(-6500));
    await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  }
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
