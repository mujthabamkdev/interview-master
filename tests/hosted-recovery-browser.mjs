import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const port = Number(process.env.HOSTED_RECOVERY_BROWSER_PORT || 4338);
const base = `http://127.0.0.1:${port}`;
const authOrigin = 'https://authfixture.invalid';
const users = {
  'synthetic-github-account-a-access-token': { id: '11111111-1111-4111-8111-111111111111', email: 'a@example.test' },
  'synthetic-github-account-b-access-token': { id: '22222222-2222-4222-8222-222222222222', email: 'b@example.test' },
};
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/hosted-recovery-browser-server.ts'], {
  env: { ...process.env, HOSTED_RECOVERY_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser;
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);
const externalRequests = [];
const waitForServer = async () => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${base}/api/health`)).status === 200) return; } catch { /* fixture starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Hosted recovery fixture did not start: ${logs}`);
};
const authFragment = token => `#${new URLSearchParams({ access_token: token, refresh_token: `synthetic-refresh-${token.slice(-10)}`, token_type: 'bearer', expires_in: '3600', type: 'signup' })}`;
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(`${base}/`)) return route.continue();
    if (url.startsWith(`${authOrigin}/auth/v1/user`)) {
      const token = route.request().headers().authorization?.replace(/^Bearer\s+/, '');
      const user = users[token];
      if (!user) return route.fulfill({ status: 401, json: { error: 'unknown synthetic test identity' } });
      return route.fulfill({ json: {
        id: user.id, aud: 'authenticated', role: 'authenticated', email: user.email,
        app_metadata: { provider: 'github', providers: ['github'] },
        user_metadata: { full_name: user.email }, identities: [{ provider: 'github' }],
        created_at: '2026-01-01T00:00:00Z',
      } });
    }
    if (url.startsWith(`${authOrigin}/auth/v1/logout`)) return route.fulfill({ status: 204, body: '' });
    externalRequests.push(url);
    return route.abort('blockedbyclient');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  return page;
}
async function signIn(page, token) {
  await page.goto(`${base}/${authFragment(token)}`);
  await page.locator('.app-shell').waitFor();
  await page.getByRole('heading', { name: /Let’s get to know you|Ready for your next interview\?/ }).waitFor();
}
async function settings(page, section) {
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: section, exact: true }).click();
}
async function saveProfile(page, { name, role }) {
  await settings(page, 'Your profile');
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=role]').fill(role);
  await page.locator('input[name=target]').fill('2027-01-15');
  await page.locator('input[name=hours]').fill('5');
  const saved = page.waitForResponse(response => response.url() === `${base}/api/profile` && response.request().method() === 'PUT');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  assert.equal((await saved).status(), 200);
  await page.locator('.toast').filter({ hasText: 'Profile confirmed and saved to your encrypted vault.' }).waitFor();
}

try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });

  const ownerA = await newPage();
  await signIn(ownerA, 'synthetic-github-account-a-access-token');
  await saveProfile(ownerA, { name: 'Synthetic Account A', role: 'Platform Engineer A' });
  await ownerA.reload();
  await ownerA.locator('.app-shell').waitFor();
  await settings(ownerA, 'Your profile');
  assert.equal(await ownerA.locator('input[name=name]').inputValue(), 'Synthetic Account A');
  assert.equal(await ownerA.locator('input[name=role]').inputValue(), 'Platform Engineer A');

  // Lock clears the browser credential and private UI; after reload the same
  // synthetic OAuth callback recovers the server-persisted profile.
  await ownerA.getByRole('button', { name: 'Sign out of local workspace', exact: true }).click();
  await ownerA.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await ownerA.evaluate(() => sessionStorage.getItem('im-access-token')), null);
  assert.equal(await ownerA.locator('.sidebar').count(), 0);
  await ownerA.reload();
  await ownerA.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  await signIn(ownerA, 'synthetic-github-account-a-access-token');
  await settings(ownerA, 'Your profile');
  assert.equal(await ownerA.locator('input[name=name]').inputValue(), 'Synthetic Account A');

  const ownerB = await newPage();
  await signIn(ownerB, 'synthetic-github-account-b-access-token');
  await settings(ownerB, 'Your profile');
  assert.equal(await ownerB.locator('input[name=name]').inputValue(), '');
  assert.equal(await ownerB.locator('input[name=role]').inputValue(), '');
  await saveProfile(ownerB, { name: 'Synthetic Account B', role: 'Designer B' });

  await settings(ownerA, 'Privacy & backups');
  ownerA.once('dialog', dialog => dialog.accept());
  const deleted = ownerA.waitForResponse(response => response.url() === `${base}/api/data` && response.request().method() === 'DELETE');
  await ownerA.getByRole('button', { name: 'Delete my data and sign out', exact: true }).click();
  assert.equal((await deleted).status(), 200);
  await ownerA.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();

  // Deleting A leaves B's saved profile alone; A returns to the default profile.
  await settings(ownerB, 'Your profile');
  assert.equal(await ownerB.locator('input[name=name]').inputValue(), 'Synthetic Account B');
  await signIn(ownerA, 'synthetic-github-account-a-access-token');
  await settings(ownerA, 'Your profile');
  assert.equal(await ownerA.locator('input[name=name]').inputValue(), '');
  assert.equal(await ownerA.locator('input[name=role]').inputValue(), '');

  assert.deepEqual(externalRequests, [], 'Only synthetic loopback and fulfilled Supabase-user requests are allowed');
  assert.equal(await ownerA.evaluate(() => sessionStorage.getItem('im-access-token')), 'synthetic-github-account-a-access-token');
  console.log('Hosted recovery browser passed: synthetic GitHub auth, account isolation, save/relock/reload, and account-scoped deletion. No real provider calls were made.');
  await ownerA.context().close();
  await ownerB.context().close();
} catch (error) {
  console.error(error);
  console.error('Hosted recovery fixture:', logs.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
}
