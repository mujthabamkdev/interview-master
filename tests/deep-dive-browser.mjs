import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

// Run npm run build first. No provider, hardware, cloud, or native runner is used.
const port = Number(process.env.DEEP_DIVE_BROWSER_PORT || 4339);
const base = `http://127.0.0.1:${port}`;
const output = 'output/qa/deep-dive';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/deep-dive-browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', DEEP_DIVE_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page, headers;
server.stdout.on('data', c => logs += c);
server.stderr.on('data', c => logs += c);
const wait = async fn => { let error; for (let i = 0; i < 150; i++) { try { return await fn(); } catch (e) { error = e; await new Promise(r => setTimeout(r, 100)); } } throw error; };
const button = name => page.getByRole('button', { name, exact: true });
const api = async (path, method = 'GET', data) => { const r = await page.request.fetch(base + path, { method, headers, data }); assert.equal(r.status(), 200, await r.text()); return r.json(); };
const overflow = async label => {
  const { viewport, width } = await page.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth }));
  assert.ok(width <= viewport + 1, label + ' exceeds viewport (' + width + 'px vs ' + viewport + 'px)');
};
const samplePanel = () => page.locator('.attached-work-sample');
const revealSample = async () => { await samplePanel().waitFor(); return samplePanel(); };
const start = async (artifact, { strict = false, count = 2 } = {}) => {
  await page.goto(base + '/#/today');
  await button('Start an interview').click();
  await page.getByRole('radio', { name: /Quick text drill/ }).check();
  if (await button('Interview options').isVisible()) await button('Interview options').click();
  await page.getByRole('spinbutton', { name: 'Number of questions', exact: true }).fill(String(count));
  if (strict) await page.getByRole('radio', { name: /Strict mock/ }).check();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.advanced-setup').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  const sampleGroup = page.getByRole('group', { name: 'Attach saved work sample', exact: true });
  assert.equal(await sampleGroup.getByRole('button', { name: 'No saved work sample', exact: true }).getAttribute('aria-pressed'), 'true', 'Nothing shared by default');
  await sampleGroup.locator('button.select-card-btn').filter({ hasText: `${artifact.taskId} · ${artifact.kind}` }).filter({ hasText: `Revision ${artifact.revision}` }).first().click();
  const preview = page.locator('.setup-work-sample-preview');
  await preview.waitFor();
  assert.ok((await preview.innerText()).includes(artifact.contentHash));
  if (artifact.content.code) assert.ok((await preview.innerText()).includes(artifact.content.code));
  for (const check of artifact.checks) { assert.ok((await preview.innerText()).includes(check.testVersion)); assert.ok((await preview.innerText()).includes(check.error)); }
  await page.screenshot({ path: `${output}/setup-${artifact.taskId}-320.png`, fullPage: true });
  await overflow('Setup');
  await button('Continue').click();
  const request = page.waitForResponse(r => r.url() === base + '/api/interviews' && r.request().method() === 'POST');
  await button('Start text drill').click();
  const response = await request;
  assert.equal(response.status(), 200, await response.text());
  assert.equal(response.request().postDataJSON().artifactId, artifact.id);
  const session = await response.json();
  assert.deepEqual(session.workSample, artifact);
  await page.locator('#answer').waitFor();
  await revealSample();
  return session;
};
const submit = async (id, answer) => {
  await page.locator('#answer').fill(answer);
  const response = page.waitForResponse(r => r.url() === `${base}/api/interviews/${id}/turn` && r.request().method() === 'POST');
  await button('Send answer').click();
  const r = await response; assert.equal(r.status(), 200, await r.text()); return r.json();
};
const finish = async id => { await button('Finish text drill').click(); await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor(); return api(`/api/interviews/${id}`); };
try {
  await mkdir(output, { recursive: true });
  await wait(async () => { assert.ok(logs.includes('DEEP_DIVE_BROWSER_READY'), logs.slice(-2000)); assert.equal((await fetch(base + '/api/health')).status, 200); });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage({ viewport: { width: 320, height: 800 } });
  page.setDefaultTimeout(15000);
  const external = [], media = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech' && route.request().method() === 'GET') return route.fulfill({ json: { ready: false, destination: 'companion', message: 'Synthetic text fixture.' } });
    if (url.pathname === '/api/native-labs' && route.request().method() === 'GET') return route.fulfill({ json: { ready: false, message: 'No execution in fixture.', exercises: {} } });
    if (/\/speech\/|\/live-voice|\/native-labs\/run/.test(url.pathname)) { media.push(url.pathname); return route.abort(); }
    return route.continue();
  });
  await page.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await page.addInitScript(() => {
    window.__qaMedia = [];
    const forbidden = name => () => { window.__qaMedia.push(name); throw new Error('Hardware/speech forbidden in local fixture'); };
    navigator.mediaDevices.getUserMedia = forbidden('microphone'); navigator.mediaDevices.getDisplayMedia = forbidden('screen');
    speechSynthesis.speak = forbidden('synthesis'); window.SpeechRecognition = window.webkitSpeechRecognition = class { constructor() { forbidden('recognition')(); } };
  });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await wait(async () => assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token'))));
  headers = { authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('im-access-token')) };
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Synthetic Deep Dive Candidate', role: 'Platform Engineer', confirmed: true, stack: ['TypeScript'], jobDescription: 'Explain candidate-owned decisions.', targetDate: '2027-06-01', weeklyHours: 5 });
  const artifacts = (await api('/api/practice')).artifacts;
  const code = artifacts.find(a => a.taskId === 'dedupe');
  assert.ok(code); assert.equal(code.checks[0].codeHash, code.contentHash);
  await page.reload();
  const learned = await start(code);
  let panel = await revealSample();
  assert.ok((await panel.innerText()).includes(code.content.code));
  assert.ok((await panel.innerText()).includes(code.contentHash));
  assert.match(await panel.innerText(), /browser-reported/);
  assert.match(await panel.innerText(), /SYNTHETIC_BROWSER_FAILURE/);
  assert.match(await panel.innerText(), /Execution error: SYNTHETIC_BROWSER_ERROR/);
  assert.match(await panel.innerText(), /Stale browser-reported check: test version is outdated or unavailable/);
  assert.match(await panel.innerText(), /Browser-reported check · current test version/);
  await page.screenshot({ path: `${output}/code-320.png`, fullPage: true });
  await submit(learned.id, 'I preserve first-seen identity and test repeated ids.');
  await wait(async () => assert.equal((await api(`/api/interviews/${learned.id}`)).turns[0].workSample.id, code.id));
  panel = await revealSample();
  await panel.getByRole('button', { name: 'Edit shared work sample', exact: true }).click();
  const revisedCode = 'function uniqueById(items) {\n  // CANDIDATE_CODE_V2 explicit revision\n  return Array.from(new Map(items.map(item => [item.id, item])).values());\n}';
  await page.locator('#shared-work-draft').fill(revisedCode);
  assert.deepEqual((await api(`/api/interviews/${learned.id}`)).workSample, code, 'Draft does not replace shared material');
  assert.equal((await api('/api/practice')).artifacts.length, artifacts.length, 'Typing does not save a revision');
  await page.locator('#shared-work-draft').fill('');
  await panel.getByRole('button', { name: 'Save & share revision', exact: true }).click();
  await wait(async () => assert.match(await panel.innerText(), /nonempty/));
  assert.equal((await api(`/api/interviews/${learned.id}`)).workSample.id, code.id);
  await page.locator('#shared-work-draft').fill(revisedCode);
  await panel.getByRole('button', { name: 'Save & share revision', exact: true }).click();
  let revised;
  await wait(async () => { revised = (await api(`/api/interviews/${learned.id}`)).workSample; assert.equal(revised.revision, 2); });
  assert.equal(revised.content.code, revisedCode); assert.deepEqual(revised.checks, []);
  const savedThird = await api('/api/practice/artifacts', 'POST', { taskId: code.taskId, kind: 'code', content: { code: revisedCode + '\n// CANDIDATE_CODE_V3 saved separately' } });
  assert.equal((await api(`/api/interviews/${learned.id}`)).workSample.id, revised.id, 'Separately saved artifact does not attach itself');
  await panel.getByRole('button', { name: 'Refresh saved revisions', exact: true }).click();
  const savedGroup = panel.getByRole('group', { name: 'Saved revision to share', exact: true });
  await wait(async () => assert.ok((await savedGroup.locator('button.select-card-btn').allTextContents()).some(t => /Revision 3/i.test(t))));
  await savedGroup.locator('button.select-card-btn').filter({ hasText: /Revision 3/i }).first().click();
  assert.equal((await api(`/api/interviews/${learned.id}`)).workSample.id, revised.id, 'Selecting saved revision is only a preview');
  await panel.getByRole('button', { name: 'Share selected revision', exact: true }).click();
  await wait(async () => { revised = (await api(`/api/interviews/${learned.id}`)).workSample; assert.equal(revised.id, savedThird.id); });
  await button('Pause text drill').click();
  await button('Resume text drill').waitFor();
  await page.reload();
  await page.locator('#answer').waitFor();
  if (await button('Resume text drill').isVisible()) await button('Resume text drill').click();
  assert.deepEqual((await api(`/api/interviews/${learned.id}`)).workSample, revised);
  await revealSample();
  assert.match(await samplePanel().innerText(), /CANDIDATE_CODE_V2/);
  await submit(learned.id, 'The revised implementation uses a map; I still need to verify first occurrence.');
  let saved = await finish(learned.id);
  assert.deepEqual(saved.turns[0].workSample, code); assert.deepEqual(saved.turns[1].workSample, revised);
  assert.equal(saved.turns[0].questionWorkSampleReference.id, code.id);
  assert.equal(saved.turns[1].questionWorkSampleReference.id, code.id, 'Question retains original generation revision after explicit share');
  assert.equal(saved.turns[1].workSample.id, revised.id, 'Answer assessment retains the later explicitly shared revision');
  assert.equal(saved.turns[0].assessment.status, 'assessed');
  await button('View saved report').click();
  await page.locator('.transcript-card').waitFor();
  await page.getByText('Full interview transcript', { exact: true }).click();
  const snapshots = page.locator('.answer-work-sample');
  assert.equal(await snapshots.count(), 2);
  for (let i = 0; i < 2; i++) { await snapshots.nth(i).locator('summary').click(); assert.ok((await snapshots.nth(i).innerText()).includes(i ? revised.contentHash : code.contentHash)); }
  assert.match(await page.locator('.transcript-card').innerText(), /answer snapshot differs from the question reference/i);
  await overflow('Report');
  await page.screenshot({ path: `${output}/report-320.png`, fullPage: true });
  const backup = await api('/api/export', 'POST', { passphrase: 'synthetic-deep-dive-passphrase' });
  assert.equal(JSON.stringify(backup).includes('CANDIDATE_CODE_V1'), false);
  await api('/api/import', 'POST', { passphrase: 'synthetic-deep-dive-passphrase', backup });
  assert.deepEqual((await api(`/api/interviews/${learned.id}`)).turns.map(t => t.workSample), saved.turns.map(t => t.workSample));

  for (const taskId of ['race', 'release', 'backpressure']) {
    const artifact = artifacts.find(a => a.taskId === taskId);
    await page.reload();
    const session = await start(artifact, { strict: true, count: 1 });
    const text = await samplePanel().innerText();
    if (taskId === 'race') { assert.match(text, /restricted-container/); assert.match(text, /SYNTHETIC_RESTRICTED_FAILURE/); assert.match(text, /Execution error: SYNTHETIC_RESTRICTED_ERROR/); assert.match(text, /runner currency unverified/); }
    if (taskId === 'release') { assert.ok(text.includes(artifact.content.text)); assert.ok(text.includes(artifact.content.note)); }
    if (taskId === 'backpressure') { assert.match(text, /CANDIDATE_INGRESS/); assert.match(text, /CANDIDATE_QUEUE/); assert.match(text, /CANDIDATE_DIAGRAM_NOTE/); }
    assert.equal(await page.getByText('SYNTHETIC_SOLUTION_SENTINEL', { exact: false }).count(), 0);
    await submit(session.id, `I explain the ${artifact.kind} boundaries and the candidate decision.`);
    saved = await api(`/api/interviews/${session.id}`);
    assert.equal(saved.assessment, undefined, 'Strict round hides evaluation before finish');
    assert.equal(saved.turns[0].coachingExample, undefined);
    assert.equal(await page.getByText('SYNTHETIC_SOLUTION_SENTINEL', { exact: false }).count(), 0);
    await overflow(`${taskId} active`);
    await page.screenshot({ path: `${output}/${taskId}-320.png`, fullPage: true });
    saved = await finish(session.id);
    assert.deepEqual(saved.turns[0].workSample, artifact);
    await button('View saved report').click();
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await overflow('Desktop report');
  await page.screenshot({ path: `${output}/report-desktop.png`, fullPage: true });
  assert.deepEqual(await page.evaluate(() => window.__qaMedia), []); assert.deepEqual(media, []); assert.deepEqual(external, []); assert.deepEqual(errors, []);
  console.log('CR-04 browser passed: explicit code/text/diagram previews, current/historical browser and restricted labels/errors, local draft isolation, empty draft error, edit/save and refresh/select/share, reload/pause, question-versus-answer snapshots and reports, strict embargo, encrypted roundtrip, 320px and desktop. Checks and inference are synthetic; no container/provider/media calls.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  console.error(error); console.error('Page:', (await page?.locator('body').innerText().catch(() => '') ?? '').slice(-7000)); console.error('Fixture:', logs.slice(-3000)); process.exitCode = 1;
} finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(r => setTimeout(r, 2000))]); }
