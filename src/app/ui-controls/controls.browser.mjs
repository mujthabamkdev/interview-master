/** Local, isolated proof: no parent build, provider calls, or output files. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const directory = fileURLToPath(new URL('./', import.meta.url));
const workspaceStyles = await Promise.all(['../app.component.css', '../workspace-theme.css', '../spoken-interview.css', '../redesign.css'].map(path => readFile(new URL(path, import.meta.url), 'utf8')));
const globalStyles = await readFile(new URL('../../styles.css', import.meta.url), 'utf8');
const harness = `import '@angular/compiler';
import 'zone.js';
import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, provideZoneChangeDetection } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { FormsModule } from '@angular/forms';
import { ModernSelectDirective, ModernDateDirective } from './index';
import { formatDateOnly, moveDateOnly, moveMonthOnly, parseDateOnly } from './date-only';
@Component({ selector: 'controls-proof', standalone: true, changeDetection: ChangeDetectionStrategy.Eager,
  styles: ${JSON.stringify(workspaceStyles)},
  imports: [CommonModule, FormsModule, ModernSelectDirective, ModernDateDirective], template: \`
  <form ngNativeValidate>
    <label class="coach-provider">Interview stage<select name="stage" [(ngModel)]="stage">
      <option value="screen">Screen</option><option value="disabled" disabled>Unavailable</option>
      <optgroup label="Practice"><option value="technical">Technical</option><option value="behavioral">Behavioral</option></optgroup>
      <option *ngFor="let item of extra" [value]="item">{{item}}</option>
    </select></label>
    <button type="button" id="after-stage">Next field</button>
    <label for="style">Style</label><select id="style" name="style" [(ngModel)]="style"><option [ngValue]="undefined">Not specified</option><option [ngValue]="1">Supportive</option><option [ngValue]="2">Direct</option></select>
    <label>Round<select name="round" [(ngModel)]="round"><option *ngFor="let option of rounds" [ngValue]="option">{{option.title}}</option></select></label>
    <label>Target date<input name="target" type="date" [(ngModel)]="target" required></label>
    <label>Constrained date<input name="constrained" type="date" [(ngModel)]="constrained" min="2028-02-10" max="2028-03-05" step="2"></label>
    <label>Read-only date<input name="readonly" type="date" [(ngModel)]="target" readonly></label>
    <fieldset [disabled]="disabled"><legend>Disabled fields</legend>
      <label>Inherited select<select name="inherited" [(ngModel)]="stage"><option value="screen">Screen</option><option value="technical">Technical</option></select></label>
      <label>Inherited date<input name="inherited-date" type="date" [(ngModel)]="target"></label>
    </fieldset>
    <label>Study days<select multiple name="days" [(ngModel)]="days"><option [ngValue]="1">Monday</option><option [ngValue]="3">Wednesday</option></select></label>
    <button type="button" id="add-option" (click)="extra.push('Design review')">Add option</button>
    <button type="button" id="disable-fields" (click)="disabled = !disabled">Toggle fields</button>
    <button type="button" id="outside">Outside</button>
    <output id="model">{{stage}}|{{style === undefined ? 'undefined' : style}}|{{target}}|{{round.id}}|{{days.join(',')}}</output>
  </form>
  <section role="dialog" aria-label="Parent dialog" style="margin-top: 28px">
    <label>Dialog selection<select name="dialog-select" [(ngModel)]="stage"><option value="screen">Screen</option><option value="technical">Technical</option></select></label>
    <label>Dialog date<input name="dialog-date" type="date" [(ngModel)]="target"></label>
  </section>
\` })
class ControlsProof {
  stage = 'screen'; style: number | undefined = undefined; target = '2028-02-29'; constrained = '2028-02-10';
  disabled = true; days = [1]; extra: string[] = [];
  rounds = [{id: 'architecture', title: 'Architecture'}, {id: 'system-design', title: 'System design'}];
  round = this.rounds[0];
  constructor() { (window as any).controlsProof = this; }
}
(window as any).dateOnly = {formatDateOnly, moveDateOnly, moveMonthOnly, parseDateOnly};
(window as any).parentEscapes = 0;
document.addEventListener('keydown', event => { if (event.key === 'Escape') (window as any).parentEscapes++; });
bootstrapApplication(ControlsProof, { providers: [provideZoneChangeDetection()] }).then(ref => (window as any).controlsProof = ref.components[0].instance).catch(error => { (window as any).bootstrapError = String(error.stack || error); console.error(error); });
`;
const result = await build({ stdin: { contents: harness, loader: 'ts', resolveDir: directory }, bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022', tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } }, logLevel: 'silent' });
const script = result.outputFiles[0].text;
const html = '<!doctype html><html lang="en-US"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Control proof</title><style>' + globalStyles + 'body{margin:24px;font:16px/1.5 system-ui;color:#25382f}controls-proof{display:block;max-width:650px}form{display:grid;gap:12px}label{display:block}select,input{display:block;box-sizing:border-box;width:100%;font:inherit;padding:12px;border:1px solid #d6e0d5;border-radius:8px}button{font:inherit}fieldset{min-width:0;margin:0}output{overflow-wrap:anywhere}</style><controls-proof></controls-proof><script src="/controls.js"></script></html>';
const server = createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': request.url === '/controls.js' ? 'application/javascript' : 'text/html' });
  response.end(request.url === '/controls.js' ? script : html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
const evidence = [];
try {
  browser = await chromium.launch({ headless: true });
  for (const timezoneId of ['America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Apia']) {
    const context = await browser.newContext({ viewport: { width: timezoneId === 'Pacific/Kiritimati' ? 320 : 1024, height: 820 }, timezoneId });
    if (timezoneId === 'Pacific/Apia') await context.addInitScript(() => { Object.defineProperty(HTMLElement.prototype, 'showPopover', { value: undefined, configurable: true }); });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error('Browser error:', error.message); });
    page.on('console', message => { if (message.type() === 'error') console.error('Browser console:', message.text()); });
    page.setDefaultTimeout(7000);
    await page.goto(origin);
    await page.waitForFunction(() => !!window.controlsProof).catch(async error => { console.error('Harness state:', await page.evaluate(() => ({ title: document.title, content: document.body?.textContent?.slice(0, 500), scripts: Array.from(document.scripts).map(script => script.src), dateOnly: !!window.dateOnly, Angular: typeof window.ng, errors: window.bootstrapError }))); throw error; });
    const toggle = name => page.getByLabel(name, { exact: true }).locator('..').getByRole('button', { name: 'Open calendar', exact: true });
    const stage = page.getByRole('combobox', { name: 'Interview stage', exact: true });
    for (const location of ['coach-provider', 'recall-check', 'interviewer-settings', 'spoken-actions', 'form-fields', 'harness-select', 'round-select']) {
      await stage.evaluate((element, location) => { element.parentElement.className = location; }, location);
      const arrow = await stage.evaluate(element => {
        const style = getComputedStyle(element);
        return { image: style.backgroundImage, position: style.backgroundPosition, size: style.backgroundSize, repeat: style.backgroundRepeat, padding: style.paddingInlineEnd };
      });
      assert.notEqual(arrow.image, 'none', `${location}: page background must not erase the arrow`);
      assert.equal(arrow.position, 'calc(100% - 12px) 50%', `${location}: arrow stays vertically centered with a consistent inset`);
      assert.match(arrow.size, /^20px(?: auto)?$/, `${location}: arrow keeps its 20px width across browser serialization`);
      assert.equal(arrow.repeat, 'no-repeat');
      assert.equal(arrow.padding, '44px', `${location}: text reserves space for the arrow`);
    }
    await stage.evaluate(element => { element.parentElement.className = 'coach-provider'; });
    await stage.click();
    const themedMenu = page.locator('.im-select-popover');
    assert.equal(await themedMenu.evaluate(element => getComputedStyle(element).backgroundColor), await stage.evaluate(element => getComputedStyle(element).backgroundColor));
    await page.keyboard.press('Escape');
    // A scoped theme must survive portaling to body, for both popup mechanisms.
    await page.locator('controls-proof').evaluate(element => {
      element.style.setProperty('--surface', '#17251d');
      element.style.setProperty('--ink', '#edf5ef');
      element.style.setProperty('--accent-soft', '#304d3b');
      element.style.setProperty('--surface-soft', '#243d2e');
      element.style.fontFamily = 'monospace';
    });
    await stage.click();
    assert.equal(await themedMenu.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(23, 37, 29)');
    assert.equal(await themedMenu.evaluate(element => getComputedStyle(element).color), 'rgb(237, 245, 239)');
    assert.equal(await themedMenu.evaluate(element => getComputedStyle(element).fontFamily), 'monospace');
    assert.equal(await themedMenu.locator('[aria-selected="true"]').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(48, 77, 59)');
    assert.equal(await themedMenu.locator('[aria-selected="true"]').evaluate(element => getComputedStyle(element).color), 'rgb(237, 245, 239)', 'Selected option text follows the readable foreground on the selected surface.');
    await page.keyboard.press('ArrowDown');
    assert.equal(await themedMenu.locator('.is-active').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(36, 61, 46)');
    assert.equal(await themedMenu.locator('.is-active').evaluate(element => getComputedStyle(element).color), 'rgb(237, 245, 239)', 'Active and hovered option text remains readable.');
    await themedMenu.getByRole('option', { name: 'Behavioral', exact: true }).hover();
    assert.equal(await themedMenu.getByRole('option', { name: 'Behavioral', exact: true }).evaluate(element => getComputedStyle(element).color), 'rgb(237, 245, 239)', 'Pointer hover keeps option text readable.');
    await page.keyboard.press('Escape');
    await page.locator('controls-proof').evaluate(element => element.removeAttribute('style'));
    await page.getByLabel('Interview stage').selectOption('technical');
    await page.waitForFunction(() => window.controlsProof.stage === 'technical');
    await stage.click();
    let menu = page.getByRole('listbox', { name: 'Interview stage options', exact: true });
    await menu.getByRole('option', { name: 'Behavioral', exact: true }).click();
    assert.equal(await stage.inputValue(), 'behavioral');
    await page.waitForFunction(() => window.controlsProof.stage === 'behavioral');
    await stage.focus(); await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await stage.inputValue(), 'technical', 'Disabled options must be skipped');
    await stage.focus(); await page.keyboard.type('b'); await page.keyboard.press('Enter');
    assert.equal(await stage.inputValue(), 'behavioral', 'Typeahead selects actual options');
    await stage.click(); await page.keyboard.press('Escape');
    assert.equal(await page.locator('.im-select-options').count(), 0);
    assert.equal(await stage.evaluate(element => element === document.activeElement), true);
    await stage.click(); await page.keyboard.press('Tab');
    assert.equal(await page.locator('#after-stage').evaluate(element => element === document.activeElement), true, 'Tab resumes the native form order');
    await stage.click(); await page.locator('#outside').click();
    assert.equal(await page.locator('.im-select-options').count(), 0, 'Outside pointer dismisses');
    await page.locator('#add-option').click(); await stage.click();
    menu = page.getByRole('listbox', { name: 'Interview stage options', exact: true });
    await menu.getByRole('option', { name: 'Design review', exact: true }).click();
    assert.equal(await stage.inputValue(), 'Design review');
    const style = page.getByLabel('Style', { exact: true });
    await style.click(); await page.getByRole('listbox', { name: 'Style options', exact: true }).getByRole('option', { name: 'Direct', exact: true }).click();
    await page.waitForFunction(() => window.controlsProof.style === 2);
    await style.selectOption({ label: 'Not specified' });
    await page.waitForFunction(() => window.controlsProof.style === undefined);
    const round = page.getByRole('combobox', { name: 'Round', exact: true });
    await round.click(); await page.getByRole('listbox', { name: 'Round options', exact: true }).getByRole('option', { name: 'System design', exact: true }).click();
    await page.waitForFunction(() => window.controlsProof.round === window.controlsProof.rounds[1]);
    await page.getByRole('listbox', { name: 'Study days', exact: true }).selectOption({ label: 'Wednesday' });
    await page.waitForFunction(() => window.controlsProof.days.length === 1 && window.controlsProof.days[0] === 3);
    assert.equal(await toggle('Inherited date').isDisabled(), true);
    assert.equal(await toggle('Read-only date').isDisabled(), true);
    await page.locator('#disable-fields').click();
    assert.equal(await toggle('Inherited date').isDisabled(), false);
    const inherited = page.getByRole('combobox', { name: 'Inherited select', exact: true });
    await inherited.click();
    await page.locator('fieldset').evaluate(element => { element.disabled = true; });
    await page.waitForFunction(() => document.querySelectorAll('.im-select-options').length === 0);
    await page.locator('fieldset').evaluate(element => { element.disabled = false; });
    const date = page.getByLabel('Target date', { exact: true });
    await date.fill('2028-02-29');
    await toggle('Target date').click();
    let calendar = page.getByRole('dialog', { name: 'Target date calendar', exact: true });
    assert.equal(await calendar.locator('button[data-date="2028-02-29"]').evaluate(element => element === document.activeElement), true);
    const bounds = await calendar.boundingBox(), viewport = page.viewportSize();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + .1, 'Calendar must fit the viewport');
    const textSizes = await calendar.locator('.im-control-hint,.im-calendar-grid th').evaluateAll(elements => elements.map(element => parseFloat(getComputedStyle(element).fontSize)));
    assert.ok(textSizes.every(size => size >= 14), 'Calendar helper and weekday text meet the 14px readability floor');
    const dayBounds = await calendar.locator('button[data-date="2028-02-29"]').boundingBox();
    assert.ok(dayBounds.width >= 24 && dayBounds.height >= 24, 'Calendar day targets meet the 24px AA target floor');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
    assert.equal(await date.inputValue(), '2028-03-01', 'Leap-day selection must never drift');
    await page.waitForFunction(() => window.controlsProof.target === '2028-03-01');
    await date.fill('2028-03-12');
    await date.focus(); await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
    assert.equal(await date.inputValue(), '2028-03-13', 'DST must not change date arithmetic');
    await date.fill('2011-12-29');
    await toggle('Target date').click();
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('Enter');
    assert.equal(await date.inputValue(), '2011-12-30', 'Date-only arithmetic includes a locally skipped civil day');
    await toggle('Target date').click();
    calendar = page.getByRole('dialog', { name: 'Target date calendar', exact: true });
    await calendar.getByLabel('Calendar year', { exact: true }).fill('2032');
    await page.keyboard.press('Enter');
    await calendar.getByLabel('Calendar month', { exact: true }).selectOption('1');
    await calendar.locator('button[data-date="2032-02-29"]').click();
    assert.equal(await date.inputValue(), '2032-02-29', 'Month/year jump preserves leap days');
    await date.fill('2028-02-29');
    await toggle('Target date').click();
    await page.keyboard.press('PageUp'); await page.keyboard.press('Shift+PageDown');
    await page.keyboard.press('Home'); await page.keyboard.press('End');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
    assert.equal(await date.inputValue(), '2029-02-03', 'Full calendar keyboard navigation works across year/month/week boundaries');
    await toggle('Target date').click();
    calendar = page.getByRole('dialog', { name: 'Target date calendar', exact: true });
    await calendar.getByRole('button', { name: 'Cancel', exact: true }).focus();
    await page.keyboard.press('Tab');
    assert.equal(await calendar.getByRole('button', { name: 'Previous month', exact: true }).evaluate(element => element === document.activeElement), true, 'Calendar traps forward Tab');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await calendar.getByRole('button', { name: 'Cancel', exact: true }).evaluate(element => element === document.activeElement), true, 'Calendar traps reverse Tab');
    await calendar.getByRole('button', { name: 'Cancel', exact: true }).click();
    await toggle('Target date').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog', { name: 'Target date calendar', exact: true }).count(), 0);
    assert.equal(await toggle('Target date').evaluate(element => element === document.activeElement), true);
    await toggle('Constrained date').click();
    calendar = page.getByRole('dialog', { name: 'Constrained date calendar', exact: true });
    assert.equal(await calendar.locator('button[data-date="2028-02-09"]').isDisabled(), true);
    assert.equal(await calendar.locator('button[data-date="2028-02-11"]').isDisabled(), true, 'Step-mismatched days are disabled');
    await calendar.locator('button[data-date="2028-02-12"]').click();
    assert.equal(await page.getByLabel('Constrained date', { exact: true }).inputValue(), '2028-02-12');
    await toggle('Target date').click();
    calendar = page.getByRole('dialog', { name: 'Target date calendar', exact: true });
    await calendar.getByRole('button', { name: 'Clear', exact: true }).click();
    assert.equal(await date.inputValue(), '');
    assert.equal(await date.evaluate(element => element.validity.valueMissing), true, 'Native required validation remains intact');
    const dialogSelect = page.getByRole('combobox', { name: 'Dialog selection', exact: true });
    await dialogSelect.click(); await page.keyboard.press('Escape');
    await toggle('Dialog date').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.parentEscapes), 0, 'Popup Escape must not escape into parent dialog');
    const math = await page.evaluate(() => {
      const { formatDateOnly: format, moveDateOnly: day, moveMonthOnly: month, parseDateOnly: parse } = window.dateOnly;
      return [parse('2027-02-29') === null, format(month(parse('2028-01-31'), 1)), format(day(parse('2028-03-12'), 1)), format(parse('0001-01-01'))];
    });
    assert.deepEqual(math, [true, '2028-02-29', '2028-03-13', '0001-01-01']);
    assert.deepEqual(errors, [], 'No browser runtime errors');
    evidence.push({ timezoneId, viewport: page.viewportSize(), nativeCompatibility: 'selectOption/fill + numeric/undefined/object ngValue', keyboard: 'typeahead, skip disabled, Escape, Tab, calendar arrows', dates: 'leap, DST, skipped civil day, month/year, min/max/step/required', calendarWidth: Math.round(bounds.width), popoverApi: timezoneId === 'Pacific/Apia' ? 'fixed fallback' : 'native top layer', runtimeErrors: errors.length });
    await context.close();
  }
  console.log(JSON.stringify({ passed: true, evidence }, null, 2));
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
