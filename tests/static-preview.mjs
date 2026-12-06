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
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  await page.getByText('The interview service is unavailable. Try again when it is online.', { exact: true }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0, 'An unavailable API exposes no private workspace navigation.');
  assert.equal(await page.locator('.profile-form').count(), 0, 'The signed-out static preview exposes no profile form.');
  for (const name of ['Unlock local workspace', 'Start an interview', 'Start browser practice', 'Begin browser practice']) {
    assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, `Static preview must not offer ${name}.`);
  }
  await page.getByRole('button', { name: 'Retry connection', exact: true }).click();
  await page.getByText('The interview service is unavailable. Try again when it is online.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).count(), 1);
  assert.equal(await page.locator('.app-shell').count(), 0, 'An HTML fallback cannot unlock the workspace.');
  await page.getByRole('button', { name: 'Continue as guest', exact: true }).click();
  await page.getByRole('heading', { name: 'Try a default interview', exact: true }).waitFor();
  assert.equal(await page.locator('.app-shell,.sidebar').count(), 0);
  await page.getByRole('button', { name: 'Exit and sign in', exact: true }).click();
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Static preview passed: built assets load, HTML API fallback stays offline, guest entry works without an API, and the private workspace stays locked.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
