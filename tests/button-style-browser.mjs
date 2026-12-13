import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile, readFile, stat, unlink, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Presentation acceptance only. Local in-memory store and injected generators;
// no .env, private vault, provider process, external network or device capture.
const port = Number(process.env.BUTTON_STYLE_PORT || 4386);
const smokeOnly = process.env.BUTTON_STYLE_SMOKE === '1';
const focusOnly = process.env.BUTTON_STYLE_FOCUS === '1';
const base = `http://127.0.0.1:${port}`, output = focusOnly ? 'output/button-style/focus-supplement' : smokeOnly ? 'output/button-style/final-smoke' : 'output/button-style';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page;
const buildPath = 'dist/web/browser/index.html';
const build = { path: buildPath, sha256: createHash('sha256').update(await readFile(buildPath)).digest('hex'), modifiedAt: (await stat(buildPath)).mtime.toISOString(), assets: await Promise.all((await readdir('dist/web/browser')).filter(name => /\.(?:js|css)$/.test(name)).sort().map(async name => { const bytes = await readFile('dist/web/browser/' + name); return { name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; })) };
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
const issues = [], observations = [], states = [], errors = [], external = [];
const check = (condition, message, detail) => { if (!condition) issues.push({ message, ...(detail ? { detail } : {}) }); };
const wait = async fn => { let last; for (let n = 0; n < 150; n++) { try { return await fn(); } catch (error) { last = error; if (server.exitCode !== null) break; await new Promise(resolve => setTimeout(resolve, 100)); } } throw last; };
const button = name => page.getByRole('button', { name, exact: true });
const settle = () => page.waitForTimeout(180);
const look = locator => locator.evaluate(element => {
  const css = getComputedStyle(element), rect = element.getBoundingClientRect();
  return { background: css.backgroundColor, color: css.color, border: css.borderColor, shadow: css.boxShadow, opacity: css.opacity, cursor: css.cursor, radius: css.borderRadius, width: rect.width, height: rect.height, outlineStyle: css.outlineStyle, outlineWidth: css.outlineWidth, outlineColor: css.outlineColor, focusVisible: element.matches(':focus-visible'), active: document.activeElement === element, activeElement: document.activeElement?.outerHTML.slice(0,250) };
});
const hover = async (locator, name) => {
  await page.mouse.move(0, 0); await settle(); const normal = await look(locator);
  await locator.hover(); await settle(); const hovered = await look(locator);
  check(['background', 'border', 'shadow', 'color'].some(key => normal[key] !== hovered[key]), name + ': hover has a visible style change', { normal, hovered });
  states.push({ name, normal, hovered });
  await page.mouse.move(0, 0); await settle();
};
const focus = async (locator, name) => {
  await settle(); await locator.focus();
  // Verify keyboard traversal reaches this control, including views that move
  // initial focus to their heading after hydration. Do not force CSS states.
  await page.keyboard.press('Shift+Tab');
  for (let step = 0; step < 60; step++) {
    await page.keyboard.press('Tab');
    if (await locator.evaluate(element => document.activeElement === element)) break;
  }
  await settle(); const focused = await look(locator);
  check(focused.focusVisible && focused.outlineStyle !== 'none' && parseFloat(focused.outlineWidth) >= 2 && focused.outlineColor !== 'rgba(0, 0, 0, 0)', name + ': keyboard focus has a visible outline', focused);
  states.push({ name, focused });
};
const disabled = async (locator, name) => {
  assert.equal(await locator.isDisabled(), true, name);
  const normal = await look(locator);
  await locator.hover({ force: true }); await settle(); const hovered = await look(locator);
  check(normal.cursor === 'not-allowed' && Number(normal.opacity) <= .7, name + ': disabled style is visibly muted with unavailable cursor', normal);
  check(['background', 'border', 'shadow'].every(key => normal[key] === hovered[key]), name + ': disabled control does not acquire hover styling', { normal, hovered });
  states.push({ name, disabled: normal });
  await page.mouse.move(0, 0);
};
const selected = async (active, idle, name) => {
  await page.mouse.move(0, 0); await page.evaluate(() => document.activeElement?.blur()); await settle();
  const a = await look(active), b = await look(idle);
  check(['background', 'border', 'color'].some(key => a[key] !== b[key]), name + ': selected state differs from adjacent unselected control', { active: a, idle: b });
  states.push({ name, active: a, idle: b });
};
const capture = async name => {
  if (await button('Dismiss notification').count()) await button('Dismiss notification').click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const result = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('button,.call-control')].filter(element => {
      const r = element.getBoundingClientRect(), c = getComputedStyle(element);
      return element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && r.width && r.height && r.left < innerWidth && r.right > 0 && c.visibility !== 'hidden' && c.display !== 'none' && !element.matches('.navigation-backdrop');
    });
    return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, controls: visible.map(element => {
      const r = element.getBoundingClientRect(); return { text: (element.getAttribute('aria-label') || element.textContent.trim()).replace(/\s+/g, ' ').slice(0, 85), className: element.className, width: r.width, height: r.height, dense: element.matches('.im-date-toggle,.im-calendar-grid button,.im-calendar-nav'), call: element.matches('.call-control') };
    }) };
  });
  check(result.scrollWidth <= result.width + 1, name + ': no horizontal page overflow', result);
  for (const control of result.controls) {
    const minimum = control.call ? 52 : control.dense ? 40 : 44;
    check(control.width >= minimum - 1 && control.height >= minimum - 1, name + ': action target meets ' + minimum + 'px minimum', control);
    if (control.call) check(Math.abs(control.width - 52) <= 1 && Math.abs(control.height - 52) <= 1, name + ': circular call control remains 52px', control);
  }
  if (await page.locator('.app-shell').count()) {
    if (result.width >= 1024) {
      check(!await button('Open navigation').isVisible(), name + ': desktop menu toggle stays hidden');
      check(!await button('Close navigation').isVisible(), name + ': desktop sidebar close stays hidden');
    } else {
      check(await button('Open navigation').isVisible(), name + ': mobile menu toggle remains reachable');
    }
  }
  observations.push({ name, ...result });
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
};
const screens = async name => {
  await page.setViewportSize({ width: 1440, height: 1000 }); await capture(name + '-desktop');
  for (const width of [390, 320]) { await page.setViewportSize({ width, height: 844 }); await capture(name + '-' + width); }
  await page.setViewportSize({ width: 1440, height: 1000 });
};
const go = async path => { await page.goto(base + path); await page.locator('.sidebar .settings-link').waitFor({ state: 'attached' }); };
const api = async (path, method = 'GET', data) => {
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const response = await page.request.fetch(base + path, { method, headers: { Authorization: 'Bearer ' + token }, ...(data ? { data } : {}) });
  assert.equal(response.status(), 200, method + ' ' + path); return response.json();
};
const compactSmoke = async () => {
  await page.goto(base); await button('Continue as guest').waitFor();
  await hover(button('Unlock local workspace'), 'Login primary'); await focus(button('Continue as guest'), 'Guest entry secondary');
  await capture('login-desktop');
  await button('Continue as guest').click(); await page.locator('#guest-name').waitFor();
  await page.getByLabel('Name', { exact: true }).fill('Synthetic style guest');
  await page.getByLabel('Target role', { exact: true }).fill('Engineer');
  await page.getByRole('button', { name: 'Early career (0–2 years)', exact: true }).click();
  await button('Start default interview').click(); await page.locator('#guest-answer').waitFor();
  await disabled(button('Save answer and continue'), 'Guest disabled primary');
  await page.setViewportSize({ width: 320, height: 844 }); await capture('guest-disabled-320');
  await page.locator('#guest-answer').fill('Synthetic local style evidence.');
  await hover(button('Save answer and continue'), 'Guest enabled primary'); await focus(button('Save answer and continue'), 'Guest primary focus'); await capture('guest-enabled-320');
  await button('Exit and sign in').click(); await button('Unlock local workspace').click();
  await page.locator('.sidebar .settings-link').waitFor({ state: 'attached' });
  const profile = await api('/api/profile'); await api('/api/profile', 'PUT', { ...profile, name: 'Button Style Fixture', role: 'Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true });
  await page.setViewportSize({ width: 1440, height: 1000 }); await go('/today');
  await hover(button('Start an interview'), 'Home primary'); await focus(button('Open voice tutor'), 'Home text action'); await capture('home-desktop');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 }); await button('Open navigation').click();
    await button('Close navigation').waitFor();
    const drawer = await page.locator('.sidebar.mobile-open nav button').evaluateAll(buttons => buttons.map(element => ({ text: element.textContent.trim(), height: element.getBoundingClientRect().height })));
    check(drawer.length >= 4 && drawer.every(item => item.height >= 44 && item.height <= 64), 'Mobile drawer items remain compact ' + width, drawer);
    check(await page.locator('.sidebar.mobile-open .settings-link').isVisible(), 'Mobile drawer Settings reachable ' + width);
    await focus(page.locator('.sidebar.mobile-open .settings-link'), 'Drawer Settings ' + width);
    await focus(button('Close navigation'), 'Drawer close ' + width); await capture('navigation-' + width);
    await button('Close navigation').click(); await capture('home-' + width);
  }
  await page.setViewportSize({ width: 1440, height: 1000 }); await go('/settings/connections'); await page.locator('#settings-provider').waitFor();
  await selected(page.locator('.settings-tabs button.active'), page.locator('.settings-tabs button').first(), 'Settings tabs');
  await hover(button('Check selected AI'), 'Settings primary'); await focus(button('Check selected AI'), 'Settings primary'); await screens('settings');
  await go('/settings/profile'); await page.locator('input[name=target]').waitFor();
  await page.setViewportSize({ width: 320, height: 844 }); await settle();
  await page.locator('input[name=target]').evaluate(element => element.scrollIntoView({ block: 'center' })); await settle();
  await page.locator('[data-im-control=calendar-toggle]').click(); const calendar = page.getByRole('dialog', { name: 'Interview date calendar', exact: true }); await calendar.waitFor();
  await focus(calendar.locator('[data-date="2027-04-01"]'), 'Calendar day'); await capture('calendar-320'); await calendar.getByRole('button', { name: 'Cancel', exact: true }).click();
  await go('/settings/privacy'); const danger = button('Delete my data and sign out'); await hover(danger, 'Delete danger'); await focus(danger, 'Delete danger'); await capture('privacy-320');
  await page.setViewportSize({ width: 1440, height: 1000 }); await go('/interviews/rounds'); await page.locator('.round-card .button').first().waitFor();
  await hover(page.locator('.round-card .button').first(), 'Round CTA'); await focus(page.locator('.round-card .button').first(), 'Round CTA'); await screens('interviews');
  await go('/today'); await button('Start an interview').click(); await button('Start interview').waitFor(); await focus(button('Start interview'), 'Setup primary'); await capture('setup-desktop');
  await button('Start interview').click(); await button('Voice isn’t working · use typing').waitFor(); await button('Voice isn’t working · use typing').click(); await page.locator('.call-dock').waitFor();
  await focus(button('End call'), 'Call danger'); await capture('call-desktop'); await page.setViewportSize({ width: 320, height: 844 }); await capture('call-320');
};
try {
  await mkdir(output, { recursive: true });
  await wait(async () => assert.equal((await fetch(base + '/api/health')).status, 200));
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { external.push(url.origin); return route.abort('blockedbyclient'); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.__INTERVIEW_API_BASE__ = "";' });
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: true, destination: 'companion', playback: 'piper', liveVoice: 'ready', voices: [{ id: 'joe', name: 'Joe', description: 'Natural voice', engine: 'piper' }], defaultVoiceId: 'joe', capabilities: { native: { state: 'ready', reason: 'Fixture', voices: [{ id: 'NATM1', name: 'Male voice 2', description: 'Natural male voice', engine: 'personaplex' }], defaultVoiceId: 'NATM1' }, transcription: { state: 'ready', reason: 'Fixture' }, playback: { state: 'ready', engine: 'piper', reason: 'Fixture' } }, message: 'Button style fixture: speech ready.' } });
    return route.continue();
  });
  await context.routeWebSocket('**/*', socket => { external.push('websocket:' + socket.url()); socket.close(); });
  await context.addInitScript(() => {
    window.__deviceRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => { window.__deviceRequests++; throw new Error('Physical devices disabled in style fixture'); };
    window.SpeechRecognition = window.webkitSpeechRecognition = class { start() { window.__deviceRequests++; throw new Error('Browser recognition disabled'); } };
  });
  page = await context.newPage(); page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  if (focusOnly) {
    await page.goto(base); await button('Unlock local workspace').click(); await page.locator('.sidebar .settings-link').waitFor();
    const profile = await api('/api/profile'); await api('/api/profile', 'PUT', { ...profile, name: 'Button Style Fixture', role: 'Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true });
    await go('/interviews/rounds'); const roundButton = page.locator('.round-card .button').first(); await roundButton.waitFor();
    await page.waitForTimeout(800);
    await focus(roundButton, 'Round CTA');
    console.log('FOCUS DIAGNOSTIC', JSON.stringify(await look(roundButton)));
    await capture('round-keyboard-desktop');
  }
  else if (smokeOnly) await compactSmoke();
  else {
  await page.goto(base); await button('Continue as guest').waitFor();
  await hover(button('Unlock local workspace'), 'Login primary');
  await focus(button('Continue as guest'), 'Guest entry secondary');
  await screens('login');
  await button('Continue as guest').click(); await page.locator('#guest-name').waitFor();
  await hover(button('Start default interview'), 'Guest form primary');
  await focus(button('Exit and sign in'), 'Guest exit secondary');
  await screens('guest-details');
  await page.getByLabel('Name', { exact: true }).fill('Synthetic style guest');
  await page.getByLabel('Target role', { exact: true }).fill('Engineer');
  await page.getByRole('button', { name: 'Early career (0–2 years)', exact: true }).click();
  await button('Start default interview').click(); await page.locator('#guest-answer').waitFor();
  await disabled(button('Save answer and continue'), 'Guest empty-answer disabled primary');
  await screens('guest-disabled');
  await page.locator('#guest-answer').fill('A synthetic answer used to show the enabled button.');
  await hover(button('Save answer and continue'), 'Guest enabled answer primary');
  await focus(button('Save answer and continue'), 'Guest enabled answer primary');
  await screens('guest-enabled');
  await button('Exit and sign in').click(); await button('Unlock local workspace').click();
  await page.locator('.sidebar .settings-link').waitFor({ state: 'attached' });
  const profile = await api('/api/profile');
  await api('/api/profile', 'PUT', { ...profile, name: 'Button Style Fixture', role: 'Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true });
  await go('/today'); await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await hover(button('Start an interview'), 'Home primary');
  await focus(button('Open voice tutor'), 'Home text action');
  await selected(page.locator('.sidebar nav button[aria-current=page]'), page.locator('.sidebar nav button').filter({ hasText: 'Interviews' }), 'Main navigation');
  await screens('home');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await button('Open navigation').click(); await button('Close navigation').waitFor();
    await focus(button('Close navigation'), 'Mobile navigation close ' + width);
    await capture('navigation-' + width);
    await button('Close navigation').click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await go('/settings/profile'); await page.locator('input[name=target]').waitFor();
  await focus(button('Save profile'), 'Profile primary'); await screens('profile');
  const optionalDetails = page.locator('.details-toggle');
  await hover(optionalDetails, 'Profile optional details'); await focus(optionalDetails, 'Profile optional details');
  await optionalDetails.click();
  await page.locator('.day-choices button').first().click();
  await selected(page.locator('.day-choices button[aria-pressed=true]').first(), page.locator('.day-choices button:not([aria-pressed=true])').first(), 'Practice days');
  await screens('profile-optional');
  await optionalDetails.click();
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await settle();
    await page.locator('input[name=target]').evaluate(element => element.scrollIntoView({ block: 'center' }));
    await settle();
    await page.locator('[data-im-control=calendar-toggle]').click();
    const calendar = page.getByRole('dialog', { name: 'Interview date calendar', exact: true });
    await calendar.waitFor();
    const day = calendar.locator('[data-date="2027-04-01"]');
    await focus(day, 'Calendar day ' + width);
    await hover(calendar.getByRole('button', { name: 'Next month', exact: true }), 'Calendar nav ' + width);
    const selectedDay = calendar.locator('td[aria-selected=true] button'), idleDay = calendar.locator('td:not([aria-selected=true]) button:not(:disabled)').first();
    await selected(selectedDay, idleDay, 'Calendar selected day ' + width);
    await capture('calendar-' + width);
    const box = await calendar.boundingBox(); check(box && box.x >= 0 && box.x + box.width <= width + 1, 'Calendar fits viewport ' + width, box);
    await calendar.getByRole('button', { name: 'Cancel', exact: true }).click();
    await calendar.waitFor({ state: 'detached' });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await go('/settings/connections'); await page.locator('#settings-provider').waitFor();
  await hover(button('Check selected AI'), 'Provider check primary');
  await focus(button('Check selected AI'), 'Provider check primary'); await screens('settings');
  await go('/settings/privacy'); await button('Delete my data and sign out').waitFor();
  const danger = button('Delete my data and sign out'); const dangerLook = await look(danger);
  check(dangerLook.background !== 'rgba(0, 0, 0, 0)' && dangerLook.color !== (await look(button('Download backup'))).color, 'Destructive action has a distinct palette', dangerLook);
  await hover(danger, 'Destructive delete action'); await focus(danger, 'Destructive delete action'); await screens('privacy-danger');
  await go('/interviews/rounds'); await page.locator('.round-card').first().waitFor();
  const interviewNav = page.getByRole('navigation', { name: 'Interview sections' });
  await selected(interviewNav.getByRole('button', { name: 'Practice rounds', exact: true }), interviewNav.getByRole('button', { name: 'Sessions', exact: true }), 'Interview tabs');
  await hover(page.locator('.round-card .button').first(), 'Round card primary'); await screens('interviews');
  await go('/interviews/panels'); await page.locator('.expansion[data-area=interviews]').waitFor();
  const refresh = page.locator('.expansion').getByRole('button', { name: 'Refresh', exact: true });
  await hover(refresh, 'Expansion classless action'); await focus(refresh, 'Expansion classless action');
  await screens('expansion');
  await go('/learning/library'); await page.locator('.curriculum-card').first().waitFor();
  await hover(page.locator('.curriculum-card').first(), 'Whole-row learning card');
  await focus(page.locator('.curriculum-card').first(), 'Whole-row learning card'); await screens('learning');
  await go('/today'); await button('Start an interview').click();
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  await focus(button('Start interview'), 'Setup primary'); await screens('setup');
  await button('Start interview').click();
  await button('Voice isn’t working · use typing').waitFor();
  await focus(button('Voice isn’t working · use typing'), 'Explicit typing recovery');
  await screens('typing-recovery');
  await button('Voice isn’t working · use typing').click(); await page.locator('#answer').waitFor();
  await page.locator('#answer').fill('Synthetic style answer: I verified the cancellation boundary.');
  await focus(button('Send answer'), 'Interview dock primary'); await screens('interview-dock');
  await button('Send answer').click(); await page.getByText('What failure case would you test first?', { exact: true }).first().waitFor();
  await page.locator('#answer').fill('I delayed an older response and verified that the newer response won.');
  await button('Send answer').click(); await page.getByRole('heading', { name: 'Round complete', exact: true }).waitFor();
  await focus(button('View saved report'), 'Report secondary action');
  await screens('report'); await button('View saved report').click();
  await go('/today');
  await button('Start an interview').click(); await button('Start interview').click();
  await button('Voice isn’t working · use typing').waitFor();
  await button('Voice isn’t working · use typing').click();
  await page.locator('.call-dock').waitFor();
  await focus(button('End call'), 'Circular call danger action');
  await screens('call-dock');
  await page.locator('summary.call-control').click();
  await hover(button('Pause call'), 'Call options action'); await focus(button('Pause call'), 'Call options action');
  await screens('call-options');
  await button('Discard session…').click();
  await focus(button('Discard session'), 'Explicit discard danger action'); await screens('discard-confirm');
  await button('Continue interview').click();
  }
  check(createHash('sha256').update(await readFile(buildPath)).digest('hex') === build.sha256, 'Build remains stable during acceptance');
  assert.equal(await page.evaluate(() => window.__deviceRequests), 0, 'No physical devices or browser recognition requested');
  check(errors.length === 0, 'No browser runtime errors', errors);
  check(external.length === 0, 'No external browser requests or WebSockets', external);
  await writeFile(`${output}/verification.json`, JSON.stringify({ passed: issues.length === 0, build, issues, observations, states, runtimeErrors: errors, externalRequests: external, scope: 'Local synthetic presentation acceptance, not physical-device or full assistive-technology conformance.' }, null, 2));
  assert.equal(issues.length, 0, 'Button style acceptance issues: ' + [...new Set(issues.map(issue => issue.message))].join('; '));
  await Promise.allSettled(['failure.png', 'failure.json'].map(file => unlink(`${output}/${file}`)));
  console.log(focusOnly ? 'PASS isolated round CTA keyboard focus: actual Tab traversal,3px outline,44px target, stable build; no providers/devices/external traffic.' : smokeOnly ? 'PASS compact shared-button smoke: guest, Home, mobile drawer, Settings, calendar, rounds, setup and call; no providers/devices/external traffic.' : 'PASS full button style acceptance: guest, Home, Settings, private tabs/cards, expansion, setup/report, calendar, desktop/390/320, hover/focus/disabled/selected/danger, target sizes and52px call circles; no providers/devices/external traffic.');
} catch (error) {
  console.error(error); console.error('Fixture:', logs.slice(-2000));
  if (page) { console.error((await page.locator('body').innerText().catch(() => '')).slice(-5000)); await page.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {}); }
  await writeFile(`${output}/failure.json`, JSON.stringify({ issues, states, runtimeErrors: errors, externalRequests: external }, null, 2)).catch(() => {});
  process.exitCode = 1;
} finally { await browser?.close(); server.kill('SIGTERM'); await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]); }
