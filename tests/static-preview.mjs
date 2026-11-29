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
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByText('Offline', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Continue as local owner', exact: true }).isDisabled(), true);
  await page.getByText('Local service is unavailable. Browser practice is temporary and is not saved to the encrypted vault.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Start browser practice', exact: false }).click();
  await page.getByRole('button', { name: 'Begin browser practice', exact: false }).click();
  await page.locator('#answer').fill('I would first measure the current feature boundaries and release bottlenecks.');
  await page.getByRole('button', { name: 'Send answer', exact: false }).click();
  await page.getByRole('heading', { name: 'How would you define feature boundaries and manage shared state? Explain the trade-offs.', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Finish temporary practice', exact: true }).click();
  await page.getByText('Temporary review · not saved', { exact: true }).waitFor();
  await page.getByText('Not assessed', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Static preview passed: built assets load, HTML API fallback stays offline, local unlock is disabled, and temporary practice completes without an invented assessment.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
