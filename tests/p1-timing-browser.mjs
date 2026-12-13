import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// Disposable loopback fixture; every model response comes from browser-server.ts.
const port = Number(process.env.P1_TIMING_PORT || 4564), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, logs = '';
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  for (let attempt = 0; ; attempt++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (attempt >= 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  const errors = [], outside = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== base) { outside.push(route.request().url()); await route.abort(); return; }
    await route.fallback();
  });
  await page.route('**/api/native-labs', route => route.fulfill({ json: { ready: false, exercises: {}, message: 'No runner in this fixture.' } }));
  const nav = name => page.locator('.sidebar nav').getByRole('button', { name, exact: true }).click();
  const api = async (path, data) => {
    const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
    const response = await page.request.fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}` }, ...(data === undefined ? {} : { data }) });
    assert.equal(response.status(), 200, await response.text()); return response.json();
  };
  await page.route('**/api/speech', route => route.fulfill({json:{ready:false,destination:'companion',message:'Speech unavailable in this fixture; use typing fallback.'}}));
  await page.goto(base);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.locator('.sidebar .settings-link').click();
  await page.locator('input[name=name]').fill('Timing Fixture Candidate');
  await page.locator('input[name=role]').fill('Backend engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start an interview', exact: true }).click();
  await page.getByRole('button', { name: 'Interview options', exact: true }).click();
  await page.locator('.advanced-setup > summary').click();
  await page.getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await page.getByRole('group', { name: 'Time pressure', exact: true }).getByRole('button', { name: 'Timeboxed', exact: true }).click();
  await page.getByText(/timebox ends after your current answer is submitted and assessed/).waitFor();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click();

  // A saved duration that differs from the round's suggested duration catches resume regressions.
  const interview = await api('/api/interviews', { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 5, settings: { stage: 'work_sample', persona: 'neutral', pressure: 'timeboxed' } });
  // A legacy record has no settings; explicit typing recovery avoids converting it into a native call.
  const legacy = await api('/api/interviews', { provider: 'codex', round: 'hr', mode: 'learn', durationMinutes: 10, liveVoice: false });
  assert.equal(legacy.settings, undefined, 'The legacy fixture has no persisted interviewer settings.');
  await api(`/api/interviews/${interview.id}/save-progress`, { elapsedSeconds: 295, draft: 'I validate the cancellation boundary with a delayed response.' });
  await page.reload(); await nav('Interviews');
  await page.locator('.continue-round').filter({ hasText: 'Technical interview' }).getByRole('button', { name: 'Continue round', exact: true }).click();
  await page.getByText(/0:0[1-5] remaining/).waitFor();
  assert.equal(await page.locator('#answer').inputValue(), 'I validate the cancellation boundary with a delayed response.');
  await page.getByText('Time is up. Submit your current answer to finish.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Send typed answer', exact: true }).isEnabled(), true, 'Expiry must preserve the editable final answer.');
  await mkdir('output/qa', { recursive: true });
  await page.screenshot({ path: 'output/qa/p1-interview-timebox.png', fullPage: true });
  await page.getByRole('button', { name: 'Send typed answer', exact: true }).click();
  await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  const saved = await api(`/api/interviews/${interview.id}`);
  assert.equal(saved.status, 'completed'); assert.equal(saved.turns.length, 1);
  assert.equal(saved.turns[0].answer, 'I validate the cancellation boundary with a delayed response.');
  assert.equal(saved.turns[0].assessment.status, 'assessed');
  assert.equal(saved.turns[0].interviewerAction, 'finish');
  assert.ok(saved.elapsedSeconds >= 300);
  await page.getByRole('button', { name: 'Back to interviews', exact: true }).click();
  await page.getByRole('button', { name: 'Back to results', exact: true }).click();
  assert.equal(await page.locator('.continue-round').count(), 1, 'The history list retains the other active legacy round.');
  await page.locator('.continue-round').getByRole('button', { name: 'Continue round', exact: true }).click();
  await page.locator('.live-heading').waitFor();
  assert.equal(await page.getByText(/\d+:\d{2} remaining|Time is up/).count(), 0, 'A legacy session must not inherit the previous session’s timeboxed setting.');
  assert.equal((await api(`/api/interviews/${legacy.id}`)).status, 'active');
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  console.log('P1 timebox browser passed: saved duration, countdown, final-answer preservation, completion and legacy settings.');
} catch (error) { console.error(logs); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]); }
