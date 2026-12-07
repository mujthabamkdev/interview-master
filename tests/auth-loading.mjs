import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';

// All API work stays on the in-memory browser fixture. The only non-loopback
// requests allowed below are explicitly fulfilled mocks of Supabase endpoints.
const port = Number(process.env.AUTH_LOADING_PORT || 4337);
const base = `http://127.0.0.1:${port}`;
const authOrigin = 'https://authfixture.invalid';
const remoteConfig = { deployment: 'remote', localAuth: false, githubEnabled: true, supabase: { url: authOrigin, anonKey: 'sb_publishable_browser_fixture' } };
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, currentPage;
server.stdout.on('data', chunk => logs += chunk);
server.stderr.on('data', chunk => logs += chunk);
const blockedExternal = [];
const passed = [];

function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
async function waitForServer() {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`${base}/api/health`)).status === 200) return; } catch { /* fixture is starting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Fixture did not start: ${logs}`);
}
async function newPage({ watch = false, token, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(`${base}/`)) return route.continue();
    blockedExternal.push(url);
    return route.abort('blockedbyclient');
  });
  await context.addInitScript(({ watch, token }) => {
    if (token) { sessionStorage.setItem('im-access-token', token); sessionStorage.setItem('im-auth-label', 'Local owner'); }
    window.__watchAuthLoading = watch;
    window.__authControlFlashes = [];
    const observer = new MutationObserver(() => {
      if (window.__watchAuthLoading && document.querySelector('.login-actions')) window.__authControlFlashes.push(document.querySelector('.login-actions').textContent);
    });
    observer.observe(document, { childList: true, subtree: true, attributes: true });
  }, { watch, token });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  currentPage = page;
  return page;
}
async function gate(page, path, fulfill) {
  const seen = deferred(), release = deferred();
  let intercepted = false;
  await page.route(path.startsWith('http') ? path : `${base}${path}`, async route => {
    if (intercepted) return route.continue();
    intercepted = true;
    seen.resolve(route.request());
    await release.promise;
    if (fulfill) return route.fulfill(fulfill);
    return route.continue();
  });
  return {
    get seen() {
      let timer;
      return Promise.race([
        seen.promise,
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for gated request: ${path}`)), 12000); }),
      ]).finally(() => clearTimeout(timer));
    },
    release: () => release.resolve(),
  };
}
async function pending(page, title) {
  await page.getByRole('heading', { name: title, exact: true }).waitFor();
  assert.equal(await page.locator('.login-screen').getAttribute('aria-busy'), 'true');
  assert.equal(await page.locator('.auth-spinner').isVisible(), true);
  assert.equal(await page.locator('.login-actions').count(), 0, 'Sign-in and retry actions must be absent while work is pending');
  assert.equal(await page.getByRole('button', { name: /Retry|Use another sign-in|Unlock local workspace|Sign in with GitHub/ }).count(), 0);
  assert.equal(await page.locator('.app-shell').count(), 0, 'Private workspace must not be exposed before all hydration settles');
  assert.equal(await page.locator('.login-status').getAttribute('role'), 'status');
  assert.equal(await page.locator('.login-status').getAttribute('aria-live'), 'polite');
}
async function noFlash(page) { assert.deepEqual(await page.evaluate(() => window.__authControlFlashes), [], 'Pending automatic restoration must never flash sign-in controls'); }
async function workspace(page) {
  await page.locator('.app-shell').waitFor();
  await page.getByRole('heading', { name: /Let’s get to know you|Ready for your next interview\?/ }).waitFor();
  assert.equal(await page.locator('.login-screen').count(), 0);
}
async function localToken() {
  const response = await fetch(`${base}/api/auth/local`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 200);
  return (await response.json()).accessToken;
}
async function scenario(name, fn) {
  await fn();
  passed.push(name);
  console.log(`PASS ${name}`);
}

try {
  await waitForServer();
  await mkdir('output/qa', { recursive: true });
  browser = await chromium.launch({ headless: true });

  await scenario('delayed startup and config retain an accessible loader on desktop/mobile', async () => {
    const page = await newPage({ watch: true });
    const health = await gate(page, '/api/health');
    const config = await gate(page, '/api/config');
    await page.goto(base);
    await health.seen;
    await pending(page, 'Connecting to your workspace');
    health.release();
    await config.seen;
    await pending(page, 'Connecting to your workspace');
    assert.match(await page.locator('.auth-spinner').evaluate(element => getComputedStyle(element).animationName), /(?:^|_)auth-spin$/);
    await page.screenshot({ path: 'output/qa/auth-loading-desktop.png', fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await pending(page, 'Connecting to your workspace');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Loading view has no mobile horizontal overflow');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await page.locator('.auth-spinner').evaluate(element => getComputedStyle(element).animationName), 'none', 'Reduced motion disables spinner rotation');
    await page.screenshot({ path: 'output/qa/auth-loading-mobile.png', fullPage: true });
    await noFlash(page);
    await page.evaluate(() => window.__watchAuthLoading = false);
    config.release();
    await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
    assert.equal(await page.locator('.login-screen').getAttribute('aria-busy'), 'false');
    assert.equal(await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).isEnabled(), true);
    await page.context().close();
  });

  await scenario('local sign-in waits for token, primary data, and every optional request', async () => {
    const page = await newPage();
    const auth = await gate(page, '/api/auth/local');
    const profile = await gate(page, '/api/profile');
    const speech = await gate(page, '/api/speech');
    await page.goto(base);
    await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
    await auth.seen;
    await page.evaluate(() => window.__watchAuthLoading = true);
    await pending(page, 'Opening your workspace');
    auth.release();
    await profile.seen;
    await pending(page, 'Opening your workspace');
    assert.ok(await page.evaluate(() => sessionStorage.getItem('im-access-token')));
    profile.release();
    await speech.seen;
    await pending(page, 'Opening your workspace');
    await noFlash(page);
    speech.release();
    await workspace(page);
    await noFlash(page);
    await page.context().close();
  });

  await scenario('cached-token reload waits for full hydration and preserves recoverable credentials', async () => {
    const token = await localToken();
    const page = await newPage({ watch: true, token });
    const profile = await gate(page, '/api/profile');
    const speech = await gate(page, '/api/speech');
    await page.goto(base);
    await profile.seen;
    await pending(page, 'Opening your workspace');
    profile.release();
    await speech.seen;
    await pending(page, 'Opening your workspace');
    await noFlash(page);
    speech.release();
    await workspace(page);
    await noFlash(page);
    // A reload starts from the cached credential, then fails at primary hydration.
    await page.route(`${base}/api/profile`, route => route.fulfill({ status: 503, json: { error: 'temporary fixture hydration failure' } }));
    await page.reload();
    await page.getByRole('button', { name: 'Retry loading workspace', exact: true }).waitFor();
    assert.equal(await page.locator('.login-screen').getAttribute('aria-busy'), 'false');
    assert.equal(await page.locator('.auth-spinner').count(), 0);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), token, 'Transient failure retains a cached token');
    assert.equal(await page.getByRole('button', { name: 'Use another sign-in', exact: true }).isEnabled(), true);
    assert.equal(await page.locator('.app-shell').count(), 0);
    await page.unroute(`${base}/api/profile`);
    const retrySpeech = await gate(page, '/api/speech');
    await page.evaluate(() => { window.__watchAuthLoading = true; window.__authControlFlashes = []; });
    await page.getByRole('button', { name: 'Retry loading workspace', exact: true }).click();
    await retrySpeech.seen;
    await pending(page, 'Opening your workspace');
    retrySpeech.release();
    await workspace(page);
    await noFlash(page);
    await page.context().close();
  });

  await scenario('new sign-in hydration failure rolls back and can be retried', async () => {
    const page = await newPage();
    await page.route(`${base}/api/profile`, route => route.fulfill({ status: 503, json: { error: 'fixture vault unavailable' } }));
    await page.goto(base);
    await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
    await page.getByText('fixture vault unavailable', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), null);
    assert.equal(await page.locator('.auth-spinner').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).isEnabled(), true);
    await page.unroute(`${base}/api/profile`);
    await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
    await workspace(page);
    await page.context().close();
  });

  await scenario('config fetch failure exposes a working connection retry', async () => {
    const page = await newPage();
    await page.route(`${base}/api/config`, route => route.fulfill({ status: 503, json: { error: 'fixture config unavailable' } }));
    await page.goto(base);
    await page.getByRole('button', { name: 'Retry connection', exact: true }).waitFor();
    assert.equal(await page.locator('.auth-spinner').count(), 0);
    assert.equal(await page.locator('.login-screen').getAttribute('aria-busy'), 'false');
    await page.unroute(`${base}/api/config`);
    const config = await gate(page, '/api/config');
    await page.getByRole('button', { name: 'Retry connection', exact: true }).click();
    await config.seen;
    await pending(page, 'Connecting to your workspace');
    config.release();
    await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).waitFor();
    await page.context().close();
  });

  await scenario('Supabase implicit callback restoration never flashes sign-in controls', async () => {
    const token = await localToken();
    const page = await newPage({ watch: true });
    await page.route(`${base}/api/config`, route => route.fulfill({ json: remoteConfig }));
    const user = await gate(page, `${authOrigin}/auth/v1/user`, { json: { id: '11111111-1111-1111-1111-111111111111', aud: 'authenticated', role: 'authenticated', email: 'qa@example.invalid', app_metadata: { provider: 'github' }, user_metadata: {}, identities: [{ provider: 'github' }], created_at: '2026-01-01T00:00:00Z' } });
    const exchange = await gate(page, '/api/auth/github', { json: { accessToken: token } });
    const speech = await gate(page, '/api/speech');
    const fragment = new URLSearchParams({ access_token: 'mock-supabase-access-token-for-browser-fixture', refresh_token: 'mock-refresh-token', token_type: 'bearer', expires_in: '3600', type: 'signup' });
    await page.goto(`${base}/#${fragment}`);
    const userRequest = await user.seen;
    assert.equal(userRequest.headers().authorization, 'Bearer mock-supabase-access-token-for-browser-fixture');
    await pending(page, 'Checking your sign-in');
    user.release();
    const exchangeRequest = await exchange.seen;
    assert.equal(exchangeRequest.postDataJSON().accessToken, 'mock-supabase-access-token-for-browser-fixture');
    await pending(page, 'Checking your sign-in');
    exchange.release();
    await speech.seen;
    await pending(page, 'Opening your workspace');
    await noFlash(page);
    speech.release();
    await workspace(page);
    await noFlash(page);
    assert.equal(new URL(page.url()).hash, '', 'Callback credentials are removed from the URL');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('im-access-token')), token);
    await page.context().close();
  });

  await scenario('outbound GitHub navigation retains its wait state until the document leaves', async () => {
    const page = await newPage();
    await page.route(`${base}/api/config`, route => route.fulfill({ json: remoteConfig }));
    const navigation = await gate(page, `${authOrigin}/auth/v1/authorize?**`, { status: 200, contentType: 'text/html', body: '<title>Mock GitHub authorization</title><h1>Mock GitHub authorization</h1>' });
    await page.goto(base);
    const progress = deferred();
    await page.exposeFunction('__recordOutboundAuth', state => progress.resolve(state));
    await page.evaluate(() => {
      new MutationObserver(() => {
        const screen = document.querySelector('.login-screen');
        if (screen?.querySelector('h1')?.textContent !== 'Opening GitHub sign-in') return;
        window.__recordOutboundAuth({
          busy: screen.getAttribute('aria-busy'),
          spinner: Boolean(screen.querySelector('.auth-spinner')),
          actions: screen.querySelectorAll('.login-actions button').length,
        });
      }).observe(document, { childList: true, subtree: true, attributes: true });
    });
    await page.getByRole('button', { name: 'Sign in with GitHub', exact: true }).click({ noWaitAfter: true });
    const request = await navigation.seen;
    assert.equal(new URL(request.url()).searchParams.get('provider'), 'github');
    let progressTimer;
    const state = await Promise.race([
      progress.promise,
      new Promise((_, reject) => { progressTimer = setTimeout(() => reject(new Error('GitHub redirect did not render its loading state')), 12000); }),
    ]).finally(() => clearTimeout(progressTimer));
    assert.deepEqual(state, { busy: 'true', spinner: true, actions: 0 });
    navigation.release();
    await page.getByRole('heading', { name: 'Mock GitHub authorization', exact: true }).waitFor();
    await page.context().close();
  });

  assert.deepEqual(blockedExternal, [], 'No unmocked external request may be attempted');
  console.log(`Auth loading regressions passed (${passed.length} scenarios). No real provider or OAuth calls were made.`);
} catch (error) {
  console.error(error);
  console.error('Page diagnostic:', (await currentPage?.locator('body').innerText().catch(() => ''))?.slice(-3000));
  console.error('Fixture server:', logs.slice(-2000));
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
