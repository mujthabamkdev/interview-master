import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { chromium } from 'playwright';

// Emulate a static Angular host, including HTML fallback for unknown API paths.
// This test never starts the companion, unlocks a real vault, or invokes a model.
const root = resolve('dist/web/browser');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = createServer(async (request, response) => {
  let file = resolve(root, '.' + new URL(request.url, 'http://localhost').pathname);
  if (file !== root && !file.startsWith(root + sep)) {
    response.writeHead(403).end();
    return;
  }
  let data;
  try { data = await readFile(file); }
  catch { file = resolve(root, 'index.html'); data = await readFile(file); }
  response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' });
  response.end(data);
});

let browser;
try {
  await readFile(resolve(root, 'index.html'));
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Profile', exact: true }).click();
  assert.equal(await page.locator('.profile-form').getAttribute('novalidate'), null);
  for (const [name, invalid, original] of [
    ['name', '', 'QA Owner'], ['name', '   ', 'QA Owner'],
    ['role', '', 'Senior Engineer'], ['role', '   ', 'Senior Engineer'],
    ['target', '', '2027-04-01'], ['experience', '-1', '8'],
    ['hours', '0', '5'], ['hours', '41', '5'],
  ]) {
    await page.locator(`input[name=${name}]`).fill(invalid);
    await page.getByRole('button', { name: 'Save profile', exact: true }).click();
    assert.equal(await page.locator('.profile-form :invalid').first().getAttribute('name'), name);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), name);
    assert.equal(await page.locator('.toast').count(), 0, 'Invalid profile must not report success');
    await page.locator(`input[name=${name}]`).fill(original);
  }
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Profile changes are temporary and are not saved to the encrypted vault.' }).waitFor();
  await page.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in to local workspace', exact: true }).click();
  await page.getByText('Offline', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sign in as local owner', exact: true }).count(), 0, 'A static preview without a reachable API must not offer local-owner sign-in.');
  await page.getByText('Local service is unavailable. Browser practice is temporary and is not saved to the encrypted vault.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start browser practice', exact: false }).click();
  await page.getByRole('button', { name: 'Begin browser practice', exact: false }).click();
  await page.locator('#answer').fill('I would first measure the current feature boundaries and release bottlenecks.');
  await page.getByRole('button', { name: 'Send answer', exact: false }).click();
  await page.getByRole('heading', { name: 'How would you define feature boundaries and manage shared state? Explain the trade-offs.', exact: true }).waitFor();
  for (let answer = 2; answer <= 4; answer++) {
    await page.locator('#answer').fill(`QA answer ${answer}: explain the trade-off and verify it with a focused test.`);
    await page.getByRole('button', { name: 'Send answer', exact: false }).click();
  }
  const completion = await page.locator('.question-block h3').innerText();
  assert.match(completion, /This review is not saved to the encrypted vault/);
  assert.doesNotMatch(completion, /save your answers/i);
  await page.keyboard.press('Escape');
  await page.locator('.toast').filter({ hasText: 'Use Finish temporary practice to review your answers. This practice is not saved.' }).waitFor();
  await page.getByRole('button', { name: 'Finish temporary practice', exact: true }).click();
  await page.getByText('Temporary review · not saved', { exact: true }).waitFor();
  await page.getByText('Not assessed', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Static preview passed: built assets load, HTML API fallback stays offline, local unlock is disabled, profile validation blocks invalid saves, and temporary practice consistently discloses that it is not saved.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
