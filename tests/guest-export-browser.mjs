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
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base);
  await page.getByRole('button', { name: 'Continue as guest', exact: true }).click();
  await page.getByLabel('Name', {exact:true}).fill('Sam');
  await page.getByLabel('Target role').fill('Engineer');
  await page.getByRole('group', { name: 'Experience level', exact: true }).getByRole('button').first().click();
  await page.getByRole('button', {name:'Start default interview',exact:true}).click();
  const first = '  Exact candidate answer\nwith line breaks  ';
  await page.getByLabel('Your answer', {exact:true}).fill(first);
  await page.getByRole('button', {name:'Save answer and continue',exact:true}).click();
  await page.getByLabel('Your answer', {exact:true}).fill(' Current draft ');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{writeText:async () => { throw new Error('denied'); }}});
    window.exportUrls = {created:[], revoked:[]};
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.exportUrls.created.push(url); return url; };
    URL.revokeObjectURL = url => { window.exportUrls.revoked.push(url); revoke(url); };
  });
  await page.getByRole('button', {name:'Exit and sign in',exact:true}).click();
  await page.getByRole('heading', {name:'Keep a copy before exiting'}).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'clear-title');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Keep practising');
  await page.getByRole('button', {name:'Copy answers',exact:true}).click();
  await page.getByText(/Clipboard unavailable/).waitFor();
  const text = await page.getByLabel('Answers for manual copying').inputValue();
  assert.ok(text.includes(first));
  assert.ok(text.includes('Answer (draft, not submitted):\n Current draft '));
  assert.equal((text.match(/empty \/ not answered/g) || []).length,3);
  assert.ok(!text.includes('Sam'));
  await page.evaluate(() => { window.originalCreate = URL.createObjectURL; URL.createObjectURL = () => {throw new Error('download denied');}; });
  await page.getByRole('button', {name:'Download answers (.txt)',exact:true}).click();
  await page.getByText(/Download unavailable/).waitFor();
  assert.equal(await page.getByLabel('Answers for manual copying').inputValue(),text);
  await page.evaluate(() => { URL.createObjectURL = window.originalCreate; });
  for (let i=0;i<2;i++) {
    const event = page.waitForEvent('download');
    await page.getByRole('button', {name:'Download answers (.txt)',exact:true}).click();
    const download = await event;
    assert.equal(await readFile(await download.path(), 'utf8'), text);
  }
  await page.getByRole('button', {name:'Keep practising',exact:true}).click();
  assert.equal(await page.getByLabel('Your answer', {exact:true}).inputValue(),' Current draft ');
  await page.getByRole('button', {name:'Exit and sign in',exact:true}).click();
  await page.getByRole('button', {name:'Clear answers and exit',exact:true}).click();
  await page.getByRole('heading', {name:'Sign in to continue',exact:true}).waitFor();
  const urls = await page.evaluate(() => window.exportUrls);
  assert.deepEqual(urls.revoked,urls.created);
  await page.getByRole('button', {name:'Continue as guest',exact:true}).click();
  assert.equal(await page.getByLabel('Name', {exact:true}).inputValue(),'');
  await page.getByLabel('Name', {exact:true}).fill('Sam');
  await page.getByLabel('Target role').fill('Engineer');
  await page.getByRole('group', { name: 'Experience level', exact: true }).getByRole('button').first().click();
  await page.getByRole('button', {name:'Start default interview',exact:true}).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:async text => { window.copied = text; }}}));
  for (let i=0;i<5;i++) {
    await page.getByLabel('Your answer', {exact:true}).fill('Answer '+i);
    await page.getByRole('button', {name:i===4?'Finish interview':'Save answer and continue',exact:true}).click();
  }
  await page.getByRole('button', {name:'Restart guest practice',exact:true}).click();
  await page.getByRole('heading', {name:'Keep a copy before restarting'}).waitFor();
  await page.getByRole('button', {name:'Copy answers',exact:true}).click();
  await page.getByText(/Answers copied/).waitFor();
  assert.ok((await page.evaluate(() => window.copied)).includes('Answer 4'));
  await page.getByRole('button', {name:'Keep practising',exact:true}).click();
  await page.getByRole('heading', {name:'Default interview complete',exact:true}).waitFor();
  await page.getByRole('button', {name:'Restart guest practice',exact:true}).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable:true,value:{writeText:() => new Promise(resolve => { window.finishCopy = resolve; })}}));
  await page.getByRole('button', {name:'Copy answers',exact:true}).click();
  await page.getByRole('button', {name:'Copying…',exact:true}).waitFor();
  await page.getByRole('button', {name:'Clear answers and restart',exact:true}).click();
  await page.evaluate(() => window.finishCopy());
  assert.equal(await page.getByText(/Answers copied/).count(),0);
  assert.equal(await page.getByLabel('Answers for manual copying').count(),0);
  assert.equal(await page.getByLabel('Name', {exact:true}).inputValue(),'');
  assert.deepEqual(errors, []);
  console.log('Guest export passed: exact answers/drafts, denied clipboard fallback, text downloads, URL cleanup, canceled exit/restart preservation, and confirmed clearing.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
