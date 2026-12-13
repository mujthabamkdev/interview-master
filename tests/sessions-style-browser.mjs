import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';

// Focused presentation acceptance: disposable in-memory companion, synthetic
// interview records, no .env, provider credentials, network services or devices.
const port = Number(process.env.SESSIONS_STYLE_PORT || 4391);
const base = `http://127.0.0.1:${port}`;
const output = 'output/sessions-style';
const now = Date.parse('2026-12-06T12:00:00.000Z');
const profile = {
  name: 'Sessions Fixture', role: 'Software engineer', experience: '', employer: '',
  stack: [], markets: [], goal: 'Practise explaining engineering decisions.',
  targetDate: '2027-04-01', weeklyHours: 5, gaps: [], projects: [], confirmed: true,
};
const assessment = {
  status: 'assessed', score: 82, strengths: ['Identifies the boundary.'],
  improvements: ['Show the failure case.'], evidence: [], nextExercise: '', rubricVersion: 'fixture',
};
const interview = (id, round, ageMinutes, patch = {}) => ({
  id, provider: 'codex', round, mode: 'learn', durationMinutes: 30,
  createdAt: new Date(now - ageMinutes * 60000).toISOString(),
  updatedAt: new Date(now - ageMinutes * 60000).toISOString(),
  status: 'completed', elapsedSeconds: 660, integrity: [], profileSnapshot: profile,
  turns: [{ id: `${id}-turn`, question: 'Describe an engineering decision.', answer: 'I cancelled the stale request.', at: new Date(now - ageMinutes * 60000).toISOString() }],
  ...patch,
});
const recent = interview('fixture-recent', 'technical', 0.5);
recent.turns[0].assessment = assessment; // Feedback need not have a round score.
const strict = interview('fixture-strict', 'design', 17, { mode: 'exam', elapsedSeconds: 1261 });
strict.turns.push({ ...strict.turns[0], id: 'strict-second', answer: 'I checked the retry outcome.' });
const scored = interview('fixture-scored', 'behavioral', 120, { assessment, elapsedSeconds: 900 });
const empty = interview('fixture-empty', 'hr', 3 * 1440, { turns: [], elapsedSeconds: 0 });
const older = interview('fixture-older', 'coding', 14 * 1440);
const completed = [older, strict, empty, recent, scored]; // Deliberately unsorted.
const active = interview('fixture-active', 'writing', 4, {
  status: 'active', liveVoice: false, draft: 'A saved draft to continue.',
  turns: [{ id: 'active-question', question: 'Explain your saved design note.', at: new Date(now).toISOString() }],
});
let records = completed;
let logs = '', spawnError, browser, page;
const errors = [], external = [], inference = [], deletes = [], devices = [];
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { PATH: process.env.PATH || '', HOME: tmpdir(), TMPDIR: tmpdir(), NODE_ENV: 'test', SMOKE_PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
server.on('error', error => { spawnError = error; });
const button = name => page.getByRole('button', { name, exact: true });
const rows = () => page.locator('.sessions-surface .history-row');
const wait = async fn => {
  let last;
  for (let attempt = 0; attempt < 150; attempt++) {
    if (spawnError) throw spawnError;
    if (server.exitCode !== null) throw new Error(`Fixture exited: ${logs.slice(-2000)}`);
    try { return await fn(); } catch (error) { last = error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  throw last;
};
const settle = () => page.evaluate(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const transitions = document.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running' && typeof animation.transitionProperty === 'string');
  await Promise.allSettled(transitions.map(animation => animation.finished));
});
const capture = async name => {
  await page.evaluate(() => scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await settle();
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
  console.log(`Screenshot: ${output}/${name}.png`);
};
const goSessions = async () => {
  await page.goto(base + '/interviews');
  await page.getByRole('heading', { name: 'Previous sessions', exact: true }).waitFor();
  await wait(async () => assert.equal(await rows().count(), records.filter(record => record.status === 'completed').length));
};
const fits = async width => {
  await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
  await settle();
  const geometry = await page.evaluate(() => ({
    width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
    rows: [...document.querySelectorAll('.sessions-surface .history-row,.sessions-surface .continue-round')].map(element => {
      const rect = element.getBoundingClientRect();
      const lines = [...element.querySelectorAll(':scope > .session-row-top,:scope > .session-row-title,:scope > .history-snapshot-context,:scope > .session-row-bottom')].map(line => {
        const box = line.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, snapshot: line.classList.contains('history-snapshot-context'), scrollWidth: line.scrollWidth, clientWidth: line.clientWidth, scrollHeight: line.scrollHeight, clientHeight: line.clientHeight };
      });
      return { left: rect.left, right: rect.right, height: rect.height, gap: parseFloat(getComputedStyle(element).rowGap), scrollWidth: element.scrollWidth, clientWidth: element.clientWidth, history: element.classList.contains('history-row'), titleSize: getComputedStyle(element.querySelector('.session-row-title,h3')).fontSize, bodySize: getComputedStyle(element).getPropertyValue('--type-body').trim(), lines };
    }),
    report: [...document.querySelectorAll('.transcript-card')].map(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, scrollWidth: element.scrollWidth, clientWidth: element.clientWidth };
    }),
  }));
  assert.ok(geometry.scrollWidth <= width + 1, `${width}px: no horizontal page overflow: ${JSON.stringify(geometry)}`);
  for (const row of geometry.rows) {
    assert.ok(row.left >= -1 && row.right <= width + 1, `${width}px: row stays inside viewport`);
    assert.ok(row.scrollWidth <= row.clientWidth + 1, `${width}px: row content fits`);
    assert.equal(row.titleSize, row.bodySize, `${width}px: session titles use the default project body size`);
    if (row.history) {
      assert.equal(row.lines.length, 4, 'Each saved session retains its three content groups plus frozen snapshot context');
      const snapshot = row.lines.find(line => line.snapshot);
      assert.ok(snapshot && snapshot.bottom > snapshot.top && Number.isFinite(row.gap), 'Snapshot context is visible with measurable spacing');
      // Preserve the original three-group compactness budget, allowing only the
      // measured new context and its one additional flex gap.
      const originalContentHeight = row.height - (snapshot.bottom - snapshot.top) - row.gap;
      assert.ok(originalContentHeight <= (width >= 768 ? 160 : 225), `${width}px: saved session stays compact around its snapshot context (${originalContentHeight}px)`);
      for (const line of row.lines) assert.ok(line.left >= row.left && line.right <= row.right + 1 && line.scrollWidth <= line.clientWidth + 1 && line.scrollHeight <= line.clientHeight + 1, `${width}px: content group stays inside its row without clipping`);
      for (let index = 1; index < row.lines.length; index++) assert.ok(row.lines[index].top >= row.lines[index - 1].bottom - 1, 'Session groups do not overlap');
    }
  }
  for (const report of geometry.report) {
    assert.ok(report.left >= -1 && report.right <= width + 1, `${width}px: focused report stays inside the viewport`);
    assert.ok(report.scrollWidth <= report.clientWidth + 1, `${width}px: focused report content fits`);
  }
};

try {
  await mkdir(output, { recursive: true });
  // Requiring this process's ready marker avoids accidentally using an occupied port.
  await wait(async () => { assert.match(logs, /SMOKE_READY/); assert.equal((await fetch(base + '/api/health')).status, 200); });
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'UTC', serviceWorkers: 'block' });
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { external.push(url.href); return route.abort(); }
    if (url.pathname === '/runtime-config.js') return route.fulfill({ contentType: 'text/javascript', body: "window.__INTERVIEW_API_BASE__ = '';" });
    if (url.pathname === '/api/speech') return route.fulfill({ json: { ready: false, destination: 'unavailable', message: 'Synthetic speech unavailable; no capture.', retention: 'temporary' } });
    if (url.pathname === '/api/native-labs') return route.fulfill({ json: { ready: false, exercises: {}, message: 'No lab runner in session style fixture.' } });
    if (url.pathname === '/api/speech/transcribe') { devices.push(url.pathname); return route.abort(); }
    if (request.method() === 'POST' && (url.pathname === '/api/interviews' || url.pathname === '/api/coach' || /\/api\/interviews\/[^/]+\/(turn|recap|live-voice)$/.test(url.pathname))) {
      inference.push(url.pathname); return route.abort();
    }
    if (request.method() === 'DELETE') { deletes.push(url.pathname); return route.abort(); }
    if (url.pathname === '/api/interviews' && request.method() === 'GET') return route.fulfill({ json: records });
    if (url.pathname === `/api/interviews/${active.id}` && request.method() === 'GET') return route.fulfill({ json: active });
    if (url.pathname === `/api/interviews/${active.id}/save-progress`) return route.fulfill({ json: { ok: true, interview: active } });
    return route.continue();
  });
  await context.addInitScript(fixedNow => {
    Date.now = () => fixedNow;
    window.__sessionFixtureDevices = [];
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      window.__sessionFixtureDevices.push('getUserMedia'); throw new DOMException('Fixture devices disabled', 'NotAllowedError');
    } });
    window.SpeechRecognition = window.webkitSpeechRecognition = class {
      start() { window.__sessionFixtureDevices.push('SpeechRecognition'); throw new Error('Fixture recognition disabled'); }
    };
  }, now);
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  // Keep device observations across reloads rather than checking only the last page.
  await page.exposeFunction('recordFixtureDevices', captured => devices.push(...captured));
  await page.addInitScript(() => addEventListener('pagehide', () => window.recordFixtureDevices(window.__sessionFixtureDevices)));
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.sidebar').waitFor();
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  assert.ok(token, 'Fixture workspace is authenticated');
  const saved = await page.request.put(base + '/api/profile', { headers: { authorization: `Bearer ${token}` }, data: profile });
  assert.equal(saved.status(), 200, 'Confirmed synthetic profile is stored only in the disposable fixture');
  await goSessions();
  assert.deepEqual(await rows().locator('.session-row-title').allTextContents(), ['Technical interview', 'Full-stack system design', 'Leading an engineering team', 'Recruiter & HR screen', 'Live coding & debugging']);
  assert.deepEqual(await rows().locator('time').allTextContents(), ['now', '17m', '2h', '3d', '22 Nov']);
  assert.deepEqual(await rows().locator('time').evaluateAll(times => times.map(time => time.getAttribute('datetime'))), [recent, strict, scored, empty, older].map(record => record.createdAt));
  assert.ok((await rows().locator('time').evaluateAll(times => times.map(time => time.title))).every(Boolean), 'Relative timestamps retain exact date tooltips');
  assert.match(await rows().nth(0).locator('.session-row-meta').innerText(), /Practice round\s+11 min/);
  assert.match(await rows().nth(1).locator('.session-row-meta').innerText(), /Strict mock\s+22 min/);
  assert.deepEqual(await rows().locator('.session-answer-count').evaluateAll(counts => counts.map(count => count.getAttribute('aria-label'))), ['1 answer', '2 answers', '1 answer', '0 answers', '1 answer']);
  assert.deepEqual(await rows().locator('.session-feedback-icon').evaluateAll(icons => icons.map(icon => icon.title)), ['Feedback available', 'Not assessed', 'Feedback available', 'Not assessed', 'Not assessed']);
  assert.equal(await rows().locator('.session-feedback-icon.has-feedback').count(), 2, 'Per-answer feedback and round feedback both retain their indicator');
  assert.deepEqual(await rows().locator('.history-snapshot-context').allTextContents(), ['assessed', 'unassessed', 'assessed', 'unassessed', 'unassessed'].map(status => `Software engineer · General practice · Participation not recorded · ${status}`), 'Rows expose the saved role, target, participation and assessment context');
  assert.equal(await page.locator('.round-card').count(), 0, 'Sessions does not mix in practice round cards');
  const appearance = await rows().first().evaluate(row => {
    const surface = getComputedStyle(row.closest('.sessions-surface'));
    const color = variable => {
      const probe = document.createElement('span');
      probe.style.color = `var(${variable})`;
      row.appendChild(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    };
    return { background: surface.backgroundColor, font: getComputedStyle(row).fontFamily, accent: getComputedStyle(row.querySelector('.session-answer-count')).color, icon: getComputedStyle(row.querySelector('.session-project-mark')).color, themeSurface: color('--surface'), themeAccent: color('--accent-ink') };
  });
  assert.equal(appearance.background, appearance.themeSurface, 'Sessions surface uses the normal application theme');
  assert.match(appearance.font, /avenir|sans-serif/i, 'Session rows use clean studio sans type');
  assert.equal(appearance.accent, appearance.themeAccent, 'Answer count uses the theme accent');
  assert.equal(appearance.icon, appearance.themeAccent, 'IM mark uses the theme accent');
  await fits(1440); await capture('desktop');
  for (const width of [768, 390, 320]) { await fits(width); if (width === 390) await capture('mobile'); }

  await fits(1440);
  const heading = page.locator('#previous-sessions-heading');
  await heading.focus();
  const filters = page.getByRole('form', { name: 'Filter saved interviews', exact: true });
  const groupStops = async name => {
    const buttons = filters.getByRole('group', { name, exact: true }).getByRole('button');
    const count = await buttons.count();
    return Array.from({ length: count }, (_, idx) => ({ name: `${name} option ${idx + 1}`, control: buttons.nth(idx) }));
  };
  const filterControl = name => ({ name, control: filters.getByLabel(name, { exact: true }) });
  const calendarToggle = index => filters.getByRole('button', { name: 'Open calendar', exact: true }).nth(index);
  assert.equal(await calendarToggle(0).getAttribute('title'), 'Open calendar for From date (UTC)');
  assert.equal(await calendarToggle(1).getAttribute('title'), 'Open calendar for Through date (UTC)');
  const tabOrder = [
    filterControl('Search saved interviews'),
    ...(await groupStops('Saved role')),
    ...(await groupStops('Saved target')),
    ...(await groupStops('Round')),
    filterControl('From date (UTC)'),
    { name: 'From date calendar', control: calendarToggle(0) },
    filterControl('Through date (UTC)'),
    { name: 'Through date calendar', control: calendarToggle(1) },
    ...(await groupStops('Participation')),
    ...(await groupStops('Assessment state')),
    { name: 'Clear filters', control: filters.getByRole('button', { name: 'Clear filters', exact: true }) },
    { name: 'First saved result', control: rows().first() },
  ];
  let previous = heading;
  for (const { name, control } of tabOrder) {
    await page.keyboard.press('Tab');
    // Chromium exposes native date segments as multiple Tab stops on the same
    // input. Leave those segments using real Tab without skipping another control.
    for (let segment = 0; segment < 6 && await previous.evaluate(element => element === document.activeElement && element instanceof HTMLInputElement && element.type === 'date'); segment++) await page.keyboard.press('Tab');
    assert.equal(await control.evaluate(element => element === document.activeElement), true, `${name} is the next control in the saved-history keyboard order`);
    previous = control;
  }
  const focus = await rows().first().evaluate(row => {
    const css = getComputedStyle(row);
    return { active: document.activeElement === row, visible: row.matches(':focus-visible'), outline: css.outlineStyle, width: parseFloat(css.outlineWidth) };
  });
  assert.ok(focus.active && focus.visible && focus.outline !== 'none' && focus.width >= 2, 'Keyboard focus has a visible outline on session rows');
  await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Technical interview report', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/interviews/report/' + recent.id, 'Keyboard activation opens the saved report');
  assert.equal(await page.locator('.transcript-card').count(), 1, 'Keyboard activation displays one focused report');
  assert.equal(await rows().count(), 0, 'The focused report hides the results list');
  await button('Back to results').click();
  await page.getByRole('heading', { name: 'Previous sessions', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/interviews');
  await wait(async () => assert.equal(await page.locator(`#history-result-${recent.id}`).evaluate(row => row === document.activeElement), true, 'Returning restores focus to the activated result'));
  assert.equal(await rows().count(), completed.length, 'Returning preserves every saved result');
  await page.locator(`#history-result-${strict.id}`).click();
  await page.getByRole('heading', { name: 'Full-stack system design report', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/interviews/report/' + strict.id);
  assert.equal(await page.locator('.transcript-card').count(), 1, 'A different result replaces the focused report');
  assert.equal(await rows().count(), 0);
  assert.match(await page.locator('.transcript-card > p').innerText(), /22 min.*2 answers.*Strict mode/, 'The focused report belongs to the activated result');
  await capture('selected');
  await page.reload();
  await page.getByRole('heading', { name: 'Full-stack system design report', exact: true }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/interviews/report/' + strict.id, 'The focused report route survives reload');
  assert.equal(await page.locator('.transcript-card').count(), 1);
  assert.equal(await rows().count(), 0, 'Reload keeps the report focused');
  for (const width of [768, 390, 320]) await fits(width);
  await button('Back to results').click();
  await page.getByRole('heading', { name: 'Previous sessions', exact: true }).waitFor();
  await wait(async () => assert.equal(await page.locator(`#history-result-${strict.id}`).evaluate(row => row === document.activeElement), true, 'Return focus survives the report reload'));
  assert.equal(await rows().count(), completed.length);

  records = [active, ...completed];
  await page.setViewportSize({ width: 1440, height: 1000 });
  await goSessions();
  const continuing = page.locator('.sessions-surface .continue-round');
  await continuing.getByText('In progress', { exact: true }).waitFor();
  await capture('active');
  for (const width of [1440, 768, 390, 320]) await fits(width);
  await continuing.getByRole('button', { name: 'Discard', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await confirmation.waitFor();
  await confirmation.getByRole('button', { name: 'Keep round', exact: true }).click();
  await confirmation.waitFor({ state: 'detached' });
  assert.equal(await continuing.count(), 1, 'Cancelling discard retains the saved round');
  await wait(async () => assert.equal(await continuing.getByRole('button', { name: 'Discard', exact: true }).evaluate(control => control === document.activeElement), true, 'Cancel restores focus to its action'));
  assert.deepEqual(deletes, [], 'Cancelling discard never sends deletion');
  await continuing.getByRole('button', { name: 'Continue round', exact: true }).click();
  await page.locator('.session-workspace.in-live-round').waitFor();
  assert.equal(new URL(page.url()).pathname, '/interview/' + active.id);
  assert.equal(await page.locator('#answer').inputValue(), active.draft, 'Continue restores the saved draft');
  // The compact mobile interview renders the prompt as a conversation bubble.
  await page.locator('.session-workspace').getByText(active.turns[0].question, { exact: true }).filter({ visible: true }).first().waitFor();

  records = [];
  await goSessions();
  await page.getByRole('heading', { name: 'No sessions yet', exact: true }).waitFor();
  assert.equal(await continuing.count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 }); await capture('empty');
  for (const width of [1440, 768, 390, 320]) await fits(width);
  await button('Explore practice rounds').click();
  await page.locator('.round-card').first().waitFor();
  assert.equal(new URL(page.url()).pathname, '/interviews/rounds', 'Empty-state action opens practice rounds');
  devices.push(...await page.evaluate(() => window.__sessionFixtureDevices));
  assert.deepEqual(errors, [], 'No browser runtime errors');
  assert.deepEqual(external, [], 'No external requests');
  assert.deepEqual(inference, [], 'Session browsing and resuming never request model generation');
  assert.deepEqual(devices, [], 'No microphone, recognition or transcription requests');
  console.log('PASS sessions: synthetic metadata, timestamps, feedback, focused reports/reload/return focus, keyboard focus, responsive rows, active controls and empty state. No external requests or inference.');
} catch (error) {
  await page?.screenshot({ path: `${output}/failure.png`, fullPage: true, timeout: 10000 }).catch(() => {});
  console.error('Fixture logs:', logs.slice(-2500));
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode === null && !server.killed) {
    server.kill('SIGTERM');
    await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
  }
}
