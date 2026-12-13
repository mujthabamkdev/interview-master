import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

const port = Number(process.env.P1_WORKBENCH_PORT || 4563), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/p1-workbench-browser-server.ts'], { env: { ...process.env, P1_WORKBENCH_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, logs = '';
server.stdout.on('data', value => logs += value);
server.stderr.on('data', value => logs += value);
try {
  for (let attempt = 0; ; attempt++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (attempt >= 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  const errors = [], outside = [], reviews = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    if (new URL(route.request().url()).origin !== base) { outside.push(route.request().url()); await route.abort(); return; }
    await route.fallback();
  });
  await page.route('**/api/speech', route => route.fulfill({ json: {
    ready: true, destination: 'companion', playback: 'piper', voices: [{ id: 'joe', name: 'Joe', description: 'Natural voice', engine: 'piper' }], defaultVoiceId: 'joe', capabilities: { native: { state: 'unavailable', reason: 'Synthetic' }, transcription: { state: 'ready', reason: 'Synthetic' }, playback: { state: 'ready', engine: 'piper', reason: 'Synthetic' } }, message: 'Local speech is ready in this browser fixture; headless mic denied.', retention: 'temporary',
  } }));
  await page.route('**/api/native-labs', route => route.fulfill({ json: { ready: false, exercises: {}, message: 'No runner in this fixture.' } }));
  await page.route('**/api/practice/artifacts/*/review', async route => { reviews.push(route.request().postDataJSON()); await route.continue(); });
  const nav = name => page.locator('.sidebar nav').getByRole('button', { name, exact: true }).click();
  const get = async path => {
    const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
    const response = await page.request.get(base + path, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(response.status(), 200, await response.text()); return response.json();
  };
  const openTask = async () => {
    await page.getByRole('button', { name: 'My practice', exact: true }).click();
    const generatedTask = page.locator('.learning-task').filter({ hasText: 'Design an overload boundary' });
    await generatedTask.waitFor();
    await generatedTask.getByRole('button', { name: 'Work on this exercise', exact: true }).click();
  };
  const workbench = page.locator('.exercise-workbench');
  const save = async () => {
    const refreshed = page.waitForResponse(response => response.url() === base + '/api/practice' && response.request().method() === 'GET');
    await workbench.getByRole('button', { name: 'Save evidence revision', exact: true }).click();
    assert.equal((await refreshed).status(), 200);
    await workbench.getByText('Evidence revisions saved.', { exact: false }).waitFor();
  };
  const addNode = async label => {
    await page.getByLabel('New component name').fill(label);
    await page.getByRole('button', { name: 'Add component', exact: true }).click();
  };
  await page.goto(base);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.locator('.sidebar .settings-link').click();
  await page.locator('input[name=name]').fill('Workbench Fixture Candidate');
  await page.locator('input[name=role]').fill('Platform engineer');
  await page.locator('input[name=target]').fill('2027-06-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await nav('Learning');
  await page.getByRole('button', { name: 'Voice isn’t working', exact: true }).click();
  await page.locator('#coach-message').fill('Add a focused overload drill.');
  await page.getByRole('button', { name: 'Send to tutor', exact: true }).click();
  await openTask();
  await page.getByRole('group', { name: 'Work sample format', exact: true }).getByRole('button', { name: /^Code\b/ }).click();
  await page.getByLabel('Exercise code', { exact: true }).fill('const queueLimit = 8;');
  assert.equal(await workbench.getByRole('button', { name: 'Run tests', exact: true }).count(), 0);
  assert.equal(await workbench.getByRole('button', { name: 'Run Angular test', exact: true }).count(), 0);
  await page.getByRole('group', { name: 'Work sample format', exact: true }).getByRole('button', { name: /^System sketch\b/ }).click();
  await addNode('Client'); await addNode('Queue');
  await page.getByRole('button', { name: 'Select Client', exact: true }).click();
  await page.getByRole('button', { name: 'Select Queue', exact: true }).click();
  await page.getByLabel('Architecture notes').fill('Reject excess work at eight queued requests.');
  await page.getByLabel('Your answer and reasoning').fill('Bound work before dispatch.');
  await page.getByRole('group', { name: 'Work sample format', exact: true }).getByRole('button', { name: /^Code\b/ }).click();
  assert.equal(await page.getByLabel('Exercise code', { exact: true }).inputValue(), 'const queueLimit = 8;');
  await page.getByRole('group', { name: 'Work sample format', exact: true }).getByRole('button', { name: /^System sketch\b/ }).click();
  await save();
  let artifacts = (await get('/api/practice')).artifacts;
  const generated = artifacts.find(item => item.kind === 'diagram');
  assert.ok(generated); assert.equal(generated.content.edges.length, 1);
  assert.deepEqual(artifacts.map(item => item.kind).sort(), ['code', 'diagram', 'text']);
  await page.reload(); await nav('Learning'); await openTask();
  assert.equal(await page.getByRole('group', { name: 'Work sample format', exact: true }).getByRole('button', { name: /^System sketch\b/ }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.getByLabel('Architecture notes').inputValue(), generated.content.note);
  assert.equal(await page.locator('.diagram-surface line').count(), 1);
  await page.getByLabel('Architecture notes').fill('Reject excess work at four queued requests.');
  await save();
  artifacts = (await get('/api/practice')).artifacts;
  const revised = artifacts.find(item => item.kind === 'diagram' && item.id !== generated.id);
  assert.ok(revised); assert.notEqual(revised.contentHash, generated.contentHash);
  assert.deepEqual(revised.checks, []);
  assert.deepEqual(artifacts.find(item => item.id === generated.id), generated);
  await page.getByRole('button', { name: 'Close exercise', exact: true }).click();

  // A library system-design task can save prose without an empty diagram error.
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.curriculum-grid').getByRole('button', { name: /Handle an overloaded service/ }).click();
  await page.getByLabel('Your answer and reasoning').fill('Bound each queue and give requests a deadline.');
  await page.getByLabel('Architecture notes').fill('Notes remain a draft until components are added.');
  await save();
  assert.equal((await get('/api/practice')).artifacts.filter(item => item.taskId === 'backpressure').length, 1);
  await addNode('Gateway'); await addNode('Worker');
  await page.getByRole('button', { name: 'Select Gateway', exact: true }).click();
  await page.getByRole('button', { name: 'Select Worker', exact: true }).click();
  await page.getByLabel('Architecture notes').fill('Gateway bounds admitted work.');
  await save();
  await page.reload(); await nav('Learning');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.curriculum-grid').getByRole('button', { name: /Handle an overloaded service/ }).click();
  assert.equal(await page.getByLabel('Architecture notes').inputValue(), 'Gateway bounds admitted work.');
  await workbench.locator('.artifact-revisions summary').click();
  const diagramRow = workbench.locator('.artifact-revisions article').filter({ hasText: /Revision 1 · diagram/ });
  await diagramRow.getByRole('button', { name: 'Assess this saved revision', exact: true }).click();
  await page.locator('#recall-check').getByText('Provisional assessment', { exact: false }).first().waitFor();
  assert.equal(reviews.at(-1).competencyId, 'platform.overload.v1');
  let checks = (await get('/api/diagnostics')).checks;
  assert.ok(checks.some(item => item.artifactKind === 'diagram' && item.status === 'assessed'));
  assert.ok(await workbench.getByRole('button', { name: 'Assess this saved revision', exact: true }).count(), 'Library mapping survives the task refresh after assessment.');
  await page.getByRole('button', { name: 'Close exercise', exact: true }).click();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.locator('.curriculum-grid').getByRole('button', { name: /Roll out a risky change/ }).click();
  await page.getByLabel('Your answer and reasoning').fill('Retain the old reader until rollback is verified.');
  await save();
  await workbench.locator('.artifact-revisions summary').click();
  const assessed = page.waitForResponse(response => response.url().includes('/api/retrieval/') && response.request().method() === 'POST');
  await workbench.getByRole('button', { name: 'Assess this saved revision', exact: true }).click();
  assert.equal((await assessed).status(), 200);
  await page.locator('#recall-check').getByText('Observable rollout and recovery', { exact: false }).first().waitFor();
  assert.equal(reviews.at(-1).competencyId, 'platform.rollout.v1');
  checks = (await get('/api/diagnostics')).checks;
  assert.ok(checks.some(item => item.artifactKind === 'text' && item.status === 'assessed'));
  await page.screenshot({ path: '/private/tmp/p1-workbench-types.png', fullPage: true });
  await nav('Today');
  await page.getByRole('button', { name: 'Start an interview', exact: true }).click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Interview options', exact: true }).click();
  await page.getByRole('heading', { name: 'Choose your practice', exact: true }).waitFor();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.advanced-setup').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await page.getByRole('group', { name: 'Attach saved work sample', exact: true }).locator('button.select-card-btn').filter({ hasText: `Revision ${revised.revision}` }).first().click();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start interview', exact: true }).click();
  await page.locator('#answer').waitFor();
  await page.locator('.speech-error[role="alert"]').waitFor();
  const sample = page.locator('.attached-work-sample');
  await sample.waitFor();
  await sample.getByText(revised.content.note, { exact: false }).first().waitFor();
  assert.ok((await sample.innerText()).includes('Client → Queue'));
  assert.ok((await sample.innerText()).includes(revised.contentHash));
  await sample.getByText(revised.content.note, { exact: false }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: '/private/tmp/p1-workbench-shared-diagram.png', fullPage: true });
  await page.getByRole('button', { name: 'End interview', exact: true }).click();
  await page.getByRole('button', { name: 'Discard session', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.getByLabel('Exercise code', { exact: true }).count(), 0);
  assert.deepEqual(errors, []); assert.deepEqual(outside, []);
  console.log('P1 workbench browser passed: generated code/diagram/text authoring, draft switching, encrypted reload, exact immutable revisions, mapped library diagram/text assessments and sign-out. Deterministic fixture only.');
} catch (error) { console.error(logs.slice(-2000)); throw error; }
finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]); }
