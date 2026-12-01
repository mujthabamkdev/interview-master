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

try {
  await wait(async () => assert.equal((await fetch(`${base}/api/health`)).status, 200));
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(12000);
  await page.addInitScript(() => {
    let resolveCamera;
    let stopped = false;
    window.__cameraPending = false;
    window.__cameraStopped = () => stopped;
    window.__resolveCamera = () => resolveCamera?.({ getTracks: () => [{ stop: () => { stopped = true; } }] });
    navigator.mediaDevices.getUserMedia = () => {
      window.__cameraPending = true;
      return new Promise(resolve => { resolveCamera = resolve; });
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
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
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
  await page.locator('.strict-toggle input').uncheck();
  await page.getByRole('button', { name: 'Begin AI interview', exact: false }).click();
  await page.getByRole('button', { name: 'Enable camera preview', exact: true }).click();
  await page.waitForFunction(() => window.__cameraPending === true);
  await page.getByRole('button', { name: 'Save & pause round', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Save & pause round', exact: true }).click();
  await page.getByRole('button', { name: 'Start an interview', exact: false }).waitFor();
  await page.evaluate(() => window.__resolveCamera());
  await page.waitForFunction(() => window.__cameraStopped() === true);

  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await page.locator('#coach-message').fill('Create a focused exercise for request cancellation.');
  await page.getByRole('button', {name:'Send to tutor',exact:true}).click();
  await page.locator('.learning-task').first().waitFor();
  const taskSave = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().includes('/api/tasks/'));
  await page.locator('.task-check').first().click();
  const savedTaskResponse = await taskSave;
  assert.equal(savedTaskResponse.status(), 200, 'Task completion is stored in the encrypted vault');
  assert.equal((await savedTaskResponse.json()).completed, true);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByText('0.5 / 5h', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('im-task-dates')), null);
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
  await page.locator('.backlog-toggle').click();
  await page.locator('.learning-task').first().waitFor();
  assert.match(await page.locator('.page-heading .target-pill').innerText(), /^1 of \d+ completed$/, 'Vault task completion persists after relocking');
  await page.reload();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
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
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  const resetDialog = page.waitForEvent('dialog').then(async dialog => { assert.match(dialog.message(), /Permanently delete all personal data/); await dialog.accept(); });
  await page.getByRole('button', { name: 'Delete my data and sign out', exact: true }).click();
  await resetDialog;
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null, 'Reset deletes user data and clears the browser session.');
  assert.equal(await page.getByRole('heading', { name: 'Your interview practice', exact: true }).count(), 0, 'The reset path returns to the login-only page.');
  console.log('Frontend regressions passed: login-only gating, account-menu sign-out, keyboard dismissal, token revocation, owner-scoped reset, delayed camera permission, transient hydration, auth rollback, and lock/reload task dates.');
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
