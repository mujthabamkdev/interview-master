import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// Requires npm run build:web. All network and media access is restricted to this fixture.
const port = Number(process.env.REPORT_RETRY_BROWSER_PORT || 4363), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/mc08-browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', MC08_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
const output = '/private/tmp/report-retry-review';
let logs = '', browser, page, headers;
server.stdout.on('data', v => logs += v); server.stderr.on('data', v => logs += v);
const wait = async fn => {
  let error;
  for (let i = 0; i < 150; i++) { try { return await fn(); } catch (e) { error = e; await new Promise(r => setTimeout(r, 100)); } }
  throw error;
};
const api = async (path, method = 'GET', data) => {
  const response = await page.request.fetch(base + path, { method, headers, data });
  assert.equal(response.status(), 200, await response.text()); return response.json();
};
const button = name => page.getByRole('button', { name, exact: true });
const nav = name => page.locator('.sidebar nav').getByRole('button', { name, exact: true }).click();
const capture = async (name, mobileTarget) => {
  await page.screenshot({ path: `${output}/${name}-desktop.png`, fullPage: true });
  await page.setViewportSize({ width: 320, height: 800 });
  if (mobileTarget) await mobileTarget.evaluate(element => element.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(200); // Let responsive sticky elements settle after the viewport change.
  await page.screenshot({ path: `${output}/${name}-mobile320.png`, fullPage: false });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name}: no horizontal page overflow at 320px`);
  await page.setViewportSize({ width: 1440, height: 1000 });
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => { if (server.exitCode !== null) throw new Error(logs); assert.equal((await fetch(base + '/api/health')).status, 200); });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }); page.setDefaultTimeout(15000);
  const errors = [], external = [], media = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: false, destination: 'companion', message: 'Fixture: no media.' } });
    if (/\/speech\/|\/live-voice/.test(url.pathname)) { media.push(url.pathname); return route.abort(); }
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new Error('Hardware forbidden in fixture.'); };
    speechSynthesis.speak = () => { throw new Error('Speech forbidden in fixture.'); };
  });
  await page.goto(base); await button('Unlock local workspace').click();
  await wait(async () => assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token'))));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };
  await wait(async () => assert.equal(await page.locator('.home-progress-stats article').filter({ hasText: 'Independent competencies' }).locator('strong').innerText(), '0'));
  const interview = (await api('/api/interviews'))[0];
  const original = interview.turns.find(turn => turn.answer?.includes('SOURCE_QUOTE_MC08'));
  assert.ok(original);
  await page.goto(`${base}/interviews/report/${interview.id}`);
  await page.locator('.report-disclosure summary').filter({ hasText: 'Assessment details' }).click();
  await page.locator('.report-transcript > summary').click();
  await page.locator(`[id="report-turn-${original.id}"]`).getByRole('button', { name: 'Retry this answer · linked practice', exact: true }).waitFor();
  const linked = page.waitForResponse(response => response.url() === `${base}/api/interviews/${interview.id}/answers/${original.id}/practice` && response.request().method() === 'POST');
  await button('Retry this answer · linked practice').first().click();
  const linkedResponse = await linked; assert.equal(linkedResponse.status(), 200);
  const { task } = await linkedResponse.json(); assert.ok(task.targetObservationId);
  const workbench = page.locator('.exercise-workbench');
  await workbench.getByRole('heading', { name: task.title, exact: true }).waitFor();
  const revisionText = 'REVISION_F06: persist the key before side effects, reconcile unknown outcomes, and assert replay cannot duplicate effects.';
  await page.getByLabel('Your answer and reasoning', { exact: true }).fill(revisionText);
  await workbench.getByRole('button', { name: 'Save evidence revision', exact: true }).click();
  await workbench.getByText('Evidence revisions saved.', { exact: false }).waitFor();
  await workbench.locator('.artifact-revisions summary').click();
  const assessed = page.waitForResponse(response => /\/api\/retrieval\/[^/]+\/answer$/.test(response.url()) && response.request().method() === 'POST');
  await workbench.getByRole('button', { name: 'Assess this saved revision', exact: true }).click();
  const assessedResponse = await assessed; assert.equal(assessedResponse.status(), 200);
  const practice = await assessedResponse.json(); assert.ok(practice.learnerAttemptId);
  assert.notEqual(practice.assistance, 'none');
  const backup = (await api('/api/learner-evidence')).backup;
  const source = backup.observations.find(item => item.id === task.targetObservationId);
  const retry = backup.attempts.find(item => item.id === practice.learnerAttemptId);
  assert.equal(source.candidateResponse, original.answer); assert.equal(retry.candidateResponse, revisionText);
  assert.equal(retry.targetObservationId, source.id);
  assert.ok((await api('/api/diagnostics')).learnerState.competencies.every(item => item.mastery !== 'supported'));
  await page.goto(`${base}/interviews/report/${interview.id}`); await page.reload();
  const comparisons = page.getByRole('region', { name: 'Saved answer revisions', exact: true });
  await comparisons.getByRole('heading', { name: 'Original → coached retry', exact: true }).waitFor();
  assert.deepEqual(await comparisons.locator('blockquote').allTextContents(), [source.candidateQuote, retry.candidateQuote]);
  assert.match(await comparisons.innerText(), /No numeric comparison:/);
  assert.doesNotMatch(await comparisons.innerText(), /[+-]\d+\s*(points|\/3|\/100)/);
  await capture('report-retry-comparison', comparisons);
  // A delayed linked-practice response must not replace a newer interview setup.
  await page.locator('.report-transcript > summary').click();
  let releaseResponse, markHeld;
  const responseGate = new Promise(resolve => releaseResponse = resolve);
  const responseHeld = new Promise(resolve => markHeld = resolve);
  const practiceUrl = `${base}/api/interviews/${interview.id}/answers/${original.id}/practice`;
  await page.route(practiceUrl, async route => {
    const response = await route.fetch(); markHeld(); await responseGate; await route.fulfill({ response });
  });
  await button('Retry this answer · linked practice').first().click(); await responseHeld;
  await nav('Today'); await button('Start an interview').click();
  await page.getByRole('radio', { name: /Quick text drill/ }).waitFor();
  const lateResponse = page.waitForResponse(response => response.url() === practiceUrl && response.request().method() === 'POST');
  releaseResponse(); await lateResponse;
  await page.waitForTimeout(250); // Allow the awaited request callback to settle before checking navigation.
  assert.ok(await page.getByRole('radio', { name: /Quick text drill/ }).isVisible(), 'Late retry response preserves the newer setup.');
  assert.equal(await page.locator('.exercise-workbench').count(), 0);
  await page.unroute(practiceUrl);
  await page.goto(`${base}/interviews/report/${interview.id}`);
  await api('/api/practice/corrections', 'PUT', { interviewId: interview.id, turnId: original.id, text: 'CORRECTED_F06: the saved transcript was misheard; this correction invalidates the old assessment.' });
  await page.reload(); await page.locator('.report-transcript > summary').click();
  await page.locator(`[id="report-turn-${original.id}"]`).getByText('CORRECTED_F06: the saved transcript was misheard; this correction invalidates the old assessment.', { exact: true }).waitFor();
  assert.equal(await comparisons.locator('article').count(), 0, 'Transcript correction removes the stale original/retry comparison.');
  assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(media, []);
  console.log('Report retry browser passed: linked question practice, saved revision assessment, exact original/retry quotes after reload, no fabricated numeric delta/mastery, and correction invalidation. Deterministic fixture only.');
} catch (error) { await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {}); console.error(logs.slice(-3500)); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(r => setTimeout(r, 2000))]); }
