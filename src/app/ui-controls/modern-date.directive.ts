import { AfterViewInit, Directive, DoCheck, ElementRef, inject, NgZone, OnDestroy } from '@angular/core';
import { NgModel } from '@angular/forms';
import { controlId, controlLabel, icon, installControlStyles, saveAttributes } from './control-dom';
import { ControlPopover } from './control-popover';
import { formatDateOnly, moveDateOnly, moveMonthOnly, parseDateOnly, todayDateOnly } from './date-only';

/** Adds a keyboard calendar; the date input stays editable, fillable and validated. */
@Directive({ selector: 'input[type=date][ngModel]', standalone: true })
export class ModernDateDirective implements AfterViewInit, DoCheck, OnDestroy {
  private readonly input = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly model = inject(NgModel, { self: true });
  private readonly id = controlId('calendar');
  private field?: HTMLSpanElement;
  private fieldDescription?: HTMLSpanElement;
  private generatedLabel: string | null = null;
  private toggle?: HTMLButtonElement;
  private popup?: ControlPopover;
  private grid?: HTMLTableElement;
  private monthSelect?: HTMLSelectElement;
  private yearInput?: HTMLInputElement;
  private announcement?: HTMLElement;
  private previous?: HTMLButtonElement;
  private next?: HTMLButtonElement;
  private todayButton?: HTMLButtonElement;
  private focusedDate = todayDateOnly();
  private shownMonth = todayDateOnly();
  private signature = '';
  private initialized = false;
  private destroyed = false;
  private observer?: MutationObserver;
  private disposers: (() => void)[] = [];
  private restore = () => {};

  ngAfterViewInit(): void {
    const document = this.input.ownerDocument;
    if (!document.defaultView || !this.input.parentNode) return;
    installControlStyles(document);
    this.restore = saveAttributes(this.input, ['aria-haspopup', 'aria-controls', 'aria-expanded', 'aria-label']);
    const field = document.createElement('span');
    field.className = 'im-date-field';
    this.input.before(field);
    field.append(this.input);
    this.field = field;
    this.input.classList.add('im-date-input');
    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'im-date-toggle';
    this.toggle.dataset['imControl'] = 'calendar-toggle';
    this.toggle.setAttribute('aria-haspopup', 'dialog');
    this.toggle.setAttribute('aria-controls', this.id);
    this.toggle.setAttribute('aria-label', 'Open calendar');
    this.toggle.setAttribute('aria-describedby', this.id + '-field-name');
    this.fieldDescription = document.createElement('span');
    this.fieldDescription.id = this.id + '-field-name';
    this.fieldDescription.className = 'im-sr-only';
    this.fieldDescription.dataset['imControl'] = 'calendar-description';
    this.fieldDescription.setAttribute('aria-hidden', 'true');
    field.append(this.fieldDescription);
    this.toggle.append(icon(document, 'M8 3v4 M16 3v4 M4 10h16 M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1 M8 14h1 M12 14h1 M16 14h1 M8 17h1 M12 17h1'));
    field.append(this.toggle);
    this.initialized = true;
    this.zone.runOutsideAngular(() => {
      this.listen(this.toggle!, 'click', event => { event.preventDefault(); this.popup ? this.close(true) : this.open(); });
      this.listen(this.input, 'keydown', event => {
        const key = event as KeyboardEvent;
        if ((key.altKey && key.key === 'ArrowDown') || key.key === 'F4') {
          key.preventDefault(); key.stopPropagation(); this.open();
        } else if (key.key === 'Escape' && this.popup) {
          key.preventDefault(); key.stopPropagation(); this.close(true);
        }
      });
      this.listen(this.input, 'input', () => this.sync());
      this.listen(this.input, 'change', () => this.sync());
      this.observer = new MutationObserver(() => this.sync(true));
      this.observer.observe(this.input, { attributes: true, attributeFilter: ['disabled', 'readonly', 'min', 'max', 'step', 'required', 'aria-label', 'aria-labelledby', 'aria-describedby'] });
      for (let ancestor = this.input.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (ancestor.tagName === 'FIELDSET') this.observer.observe(ancestor, { attributes: true, attributeFilter: ['disabled'] });
      }
      const changes = this.model.valueChanges?.subscribe(() => queueMicrotask(() => { if (!this.destroyed) this.sync(); }));
      if (changes) this.disposers.push(() => changes.unsubscribe());
    });
    this.sync();
  }

  ngDoCheck(): void { if (this.initialized) this.sync(); }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.close();
    this.observer?.disconnect();
    this.disposers.splice(0).forEach(dispose => dispose());
    this.restore();
    this.toggle?.remove();
    this.fieldDescription?.remove();
    this.input.classList.remove('im-date-input');
    if (this.field?.parentNode) { this.field.before(this.input); this.field.remove(); }
  }

  private get disabled(): boolean { return this.input.matches(':disabled') || this.input.readOnly || !!this.input.closest('[inert]'); }
  private get minimum(): Date { return parseDateOnly(this.input.min) || parseDateOnly('0001-01-01')!; }
  private get maximum(): Date { return parseDateOnly(this.input.max) || parseDateOnly('9999-12-31')!; }
  private get locale(): string { return this.input.lang || this.input.ownerDocument.documentElement.lang || this.input.ownerDocument.defaultView?.navigator.language || 'en'; }
  private format(date: Date, options: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(this.locale, { ...options, timeZone: 'UTC' }).format(date);
  }

  private sync(force = false): void {
    if (!this.toggle) return;
    const label = controlLabel(this.input, this.generatedLabel);
    const signature = [this.input.value, this.disabled, this.input.min, this.input.max, this.input.step, this.input.required, label].join('|');
    if (!force && signature === this.signature) return;
    this.signature = signature;
    this.toggle.disabled = this.disabled;
    this.toggle.title = 'Open calendar for ' + label;
    if (this.fieldDescription) this.fieldDescription.textContent = label;
    // A button inside a wrapping label must not become part of the input's name.
    if (!this.input.hasAttribute('aria-labelledby') && (!this.input.hasAttribute('aria-label') || this.input.getAttribute('aria-label') === this.generatedLabel)) {
      this.generatedLabel = label;
      if (this.input.getAttribute('aria-label') !== label) this.input.setAttribute('aria-label', label);
    }
    this.toggle.setAttribute('aria-expanded', String(!!this.popup));
    this.input.setAttribute('aria-haspopup', 'dialog');
    this.input.setAttribute('aria-controls', this.id);
    this.input.setAttribute('aria-expanded', String(!!this.popup));
    if (this.disabled) this.close();
    else if (this.popup) {
      const selected = parseDateOnly(this.input.value);
      if (selected && this.allowed(selected)) { this.focusedDate = selected; this.shownMonth = selected; }
      this.renderCalendar(false);
    }
  }

  private allowed(date: Date): boolean {
    if (date < this.minimum || date > this.maximum) return false;
    const step = this.input.step === 'any' ? 1 : Number(this.input.step) || 1;
    if (step <= 0) return true;
    const base = parseDateOnly(this.input.min) || parseDateOnly(this.input.getAttribute('value') || '') || parseDateOnly('1970-01-01')!;
    const distance = (date.getTime() - base.getTime()) / 86400000 / step;
    return Math.abs(distance - Math.round(distance)) < 1e-7;
  }

  private nearest(date: Date, direction = 1): Date | null {
    let candidate = new Date(Math.max(this.minimum.getTime(), Math.min(date.getTime(), this.maximum.getTime())));
    // Native validation is retained for unusual constraints; do not loop an unbounded date range.
    for (let attempts = 0; attempts < 3660; attempts++) {
      if (this.allowed(candidate)) return candidate;
      candidate = moveDateOnly(candidate, direction);
      if (candidate < this.minimum || candidate > this.maximum) break;
    }
    return null;
  }

  private open(): void {
    if (this.popup || this.disabled || !this.field) return;
    const document = this.input.ownerDocument, selected = parseDateOnly(this.input.value);
    this.focusedDate = this.nearest(selected || todayDateOnly()) || this.nearest(selected || todayDateOnly(), -1) || selected || todayDateOnly();
    this.shownMonth = this.focusedDate;
    const element = document.createElement('div');
    element.id = this.id;
    element.className = 'im-popover im-calendar';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-modal', 'true');
    element.setAttribute('aria-labelledby', this.id + '-title');
    element.setAttribute('aria-describedby', this.id + '-help');
    const title = document.createElement('p');
    title.id = this.id + '-title';
    title.className = 'im-calendar-heading';
    title.textContent = controlLabel(this.input) + ' calendar';
    const help = document.createElement('p');
    help.id = this.id + '-help';
    help.className = 'im-control-hint';
    help.textContent = 'Arrow keys move by day or week. Page Up or Down changes month; hold Shift for year. Escape closes.';
    const controls = document.createElement('div');
    controls.className = 'im-calendar-controls';
    this.previous = this.button('Previous month', () => this.navigateMonth(-1));
    this.previous.className = 'im-calendar-nav';
    this.previous.textContent = '';
    this.previous.append(icon(document, 'm14 6-6 6 6 6'));
    this.next = this.button('Next month', () => this.navigateMonth(1));
    this.next.className = 'im-calendar-nav';
    this.next.textContent = '';
    this.next.append(icon(document, 'm10 6 6 6-6 6'));
    this.monthSelect = document.createElement('select');
    this.monthSelect.setAttribute('aria-label', 'Calendar month');
    for (let month = 0; month < 12; month++) {
      const date = parseDateOnly('2028-' + String(month + 1).padStart(2, '0') + '-01')!;
      const option = document.createElement('option');
      option.value = String(month);
      option.textContent = this.format(date, { month: 'long' });
      this.monthSelect.append(option);
    }
    this.monthSelect.addEventListener('change', () => this.jumpMonth());
    this.yearInput = document.createElement('input');
    this.yearInput.type = 'number';
    this.yearInput.inputMode = 'numeric';
    this.yearInput.min = String(this.minimum.getUTCFullYear());
    this.yearInput.max = String(this.maximum.getUTCFullYear());
    this.yearInput.setAttribute('aria-label', 'Calendar year');
    this.yearInput.addEventListener('change', () => this.jumpMonth());
    this.yearInput.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); this.jumpMonth(); this.focusDay(); } });
    controls.append(this.previous, this.monthSelect, this.yearInput, this.next);
    this.announcement = document.createElement('p');
    this.announcement.id = this.id + '-month';
    this.announcement.className = 'im-calendar-announcement';
    this.announcement.setAttribute('aria-live', 'polite');
    this.announcement.setAttribute('aria-atomic', 'true');
    this.grid = document.createElement('table');
    this.grid.className = 'im-calendar-grid';
    this.grid.setAttribute('role', 'grid');
    this.grid.setAttribute('aria-labelledby', this.announcement.id);
    this.grid.addEventListener('keydown', event => this.onGridKeydown(event));
    const footer = document.createElement('div');
    footer.className = 'im-calendar-footer';
    this.todayButton = this.button('Today', () => this.choose(todayDateOnly()));
    this.todayButton.className = 'im-calendar-today';
    const clear = this.button('Clear', () => this.commit(''));
    const cancel = this.button('Cancel', () => this.close(true));
    footer.append(this.todayButton, clear, cancel);
    element.append(title, controls, this.announcement, this.grid, footer, help);
    element.addEventListener('keydown', event => this.onPopupKeydown(event));
    this.popup = new ControlPopover(this.field, element, () => this.close(), 340, false);
    this.renderCalendar(false);
    this.input.setAttribute('aria-expanded', 'true');
    this.toggle?.setAttribute('aria-expanded', 'true');
    this.popup.open();
    if (this.popup) this.focusDay();
  }

  private renderCalendar(restoreFocus: boolean): void {
    if (!this.grid || !this.monthSelect || !this.yearInput || !this.announcement) return;
    const document = this.input.ownerDocument, currentMonth = this.shownMonth.getUTCMonth(), currentYear = this.shownMonth.getUTCFullYear();
    this.monthSelect.value = String(currentMonth);
    this.yearInput.value = String(currentYear);
    const monthName = this.format(this.shownMonth, { month: 'long', year: 'numeric' });
    if (this.announcement.textContent !== monthName) this.announcement.textContent = monthName;
    const previousMonth = moveMonthOnly(this.shownMonth, -1), nextMonth = moveMonthOnly(this.shownMonth, 1);
    if (this.previous) this.previous.disabled = previousMonth.getUTCFullYear() < 1 || previousMonth.getUTCFullYear() < this.minimum.getUTCFullYear() || (previousMonth.getUTCFullYear() === this.minimum.getUTCFullYear() && previousMonth.getUTCMonth() < this.minimum.getUTCMonth());
    if (this.next) this.next.disabled = nextMonth.getUTCFullYear() > 9999 || nextMonth.getUTCFullYear() > this.maximum.getUTCFullYear() || (nextMonth.getUTCFullYear() === this.maximum.getUTCFullYear() && nextMonth.getUTCMonth() > this.maximum.getUTCMonth());
    if (this.todayButton) this.todayButton.disabled = !this.allowed(todayDateOnly());
    const head = document.createElement('thead'), headings = document.createElement('tr');
    for (let weekday = 0; weekday < 7; weekday++) {
      const date = moveDateOnly(parseDateOnly('2028-01-03')!, weekday), cell = document.createElement('th');
      cell.scope = 'col';
      cell.setAttribute('abbr', this.format(date, { weekday: 'long' }));
      cell.textContent = this.format(date, { weekday: 'short' });
      headings.append(cell);
    }
    head.append(headings);
    const body = document.createElement('tbody'), first = new Date(this.shownMonth);
    first.setUTCDate(1);
    const start = moveDateOnly(first, -((first.getUTCDay() + 6) % 7));
    const selectedKey = this.input.value, focusedKey = formatDateOnly(this.focusedDate), todayKey = formatDateOnly(todayDateOnly());
    for (let week = 0; week < 6; week++) {
      const row = document.createElement('tr');
      for (let weekday = 0; weekday < 7; weekday++) {
        const date = moveDateOnly(start, week * 7 + weekday), key = formatDateOnly(date), cell = document.createElement('td');
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-selected', String(key === selectedKey));
        const day = this.button(String(date.getUTCDate()), () => this.choose(date));
        day.dataset['date'] = key;
        day.setAttribute('aria-label', this.format(date, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }));
        day.tabIndex = key === focusedKey && this.allowed(date) ? 0 : -1;
        day.disabled = !this.allowed(date);
        if (date.getUTCMonth() !== currentMonth) day.classList.add('is-other-month');
        if (key === todayKey) day.setAttribute('aria-current', 'date');
        day.addEventListener('focus', () => { this.focusedDate = date; });
        cell.append(day); row.append(cell);
      }
      body.append(row);
    }
    this.grid.replaceChildren(head, body);
    this.popup?.position();
    if (restoreFocus) this.focusDay();
  }

  private navigateMonth(delta: number): void {
    const candidate = moveMonthOnly(this.shownMonth, delta);
    if (candidate.getUTCFullYear() < 1 || candidate.getUTCFullYear() > 9999) return;
    this.shownMonth = candidate;
    this.focusedDate = this.nearest(candidate, delta < 0 ? -1 : 1) || candidate;
    this.renderCalendar(false);
  }

  private jumpMonth(): void {
    if (!this.monthSelect || !this.yearInput) return;
    const year = Math.max(this.minimum.getUTCFullYear(), Math.min(Number(this.yearInput.value) || this.shownMonth.getUTCFullYear(), this.maximum.getUTCFullYear()));
    const month = Number(this.monthSelect.value);
    const candidate = parseDateOnly(String(Math.trunc(year)).padStart(4, '0') + '-' + String(month + 1).padStart(2, '0') + '-01');
    if (!candidate) return;
    this.focusedDate = this.nearest(candidate) || this.nearest(candidate, -1) || candidate;
    this.shownMonth = this.focusedDate;
    this.renderCalendar(false);
  }

  private onGridKeydown(event: KeyboardEvent): void {
    let candidate: Date | null = null, direction = 1;
    if (event.key === 'ArrowLeft') { candidate = moveDateOnly(this.focusedDate, -1); direction = -1; }
    if (event.key === 'ArrowRight') candidate = moveDateOnly(this.focusedDate, 1);
    if (event.key === 'ArrowUp') { candidate = moveDateOnly(this.focusedDate, -7); direction = -1; }
    if (event.key === 'ArrowDown') candidate = moveDateOnly(this.focusedDate, 7);
    if (event.key === 'Home') { candidate = moveDateOnly(this.focusedDate, -((this.focusedDate.getUTCDay() + 6) % 7)); direction = -1; }
    if (event.key === 'End') candidate = moveDateOnly(this.focusedDate, 6 - ((this.focusedDate.getUTCDay() + 6) % 7));
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      direction = event.key === 'PageUp' ? -1 : 1;
      candidate = moveMonthOnly(this.focusedDate, direction * (event.shiftKey ? 12 : 1));
    }
    if (!candidate) return;
    event.preventDefault(); event.stopPropagation();
    const next = this.nearest(candidate, direction);
    if (next) { this.focusedDate = next; this.shownMonth = next; this.renderCalendar(true); }
  }

  private onPopupKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(true); return; }
    if (event.key !== 'Tab' || !this.popup) return;
    event.stopPropagation();
    const focusable = Array.from(this.popup.element.querySelectorAll<HTMLElement>('button:not(:disabled),select:not(:disabled),input:not(:disabled)')).filter(element => element.tabIndex >= 0);
    const first = focusable[0], last = focusable.at(-1), active = this.input.ownerDocument.activeElement;
    if (event.shiftKey && active === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first?.focus(); }
  }

  private focusDay(): void {
    const day = this.grid?.querySelector<HTMLButtonElement>('button[data-date="' + formatDateOnly(this.focusedDate) + '"]:not(:disabled)');
    (day || this.monthSelect)?.focus({ preventScroll: true });
    day?.scrollIntoView({ block: 'nearest' });
  }

  private choose(date: Date): void { if (!this.disabled && this.allowed(date)) this.commit(formatDateOnly(date)); }

  private commit(value: string): void {
    if (this.disabled) return;
    this.input.value = value;
    this.zone.run(() => {
      this.input.dispatchEvent(new Event('input', { bubbles: true }));
      this.input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    this.close(true);
  }

  private close(restoreFocus = false): void {
    const wasOpen = !!this.popup;
    this.popup?.close();
    this.popup = undefined;
    this.grid = undefined;
    this.monthSelect = undefined;
    this.yearInput = undefined;
    this.announcement = undefined;
    this.previous = undefined;
    this.next = undefined;
    this.todayButton = undefined;
    this.input.setAttribute('aria-expanded', 'false');
    this.toggle?.setAttribute('aria-expanded', 'false');
    if (restoreFocus && wasOpen && !this.disabled) this.toggle?.focus({ preventScroll: true });
  }

  private button(label: string, action: () => void): HTMLButtonElement {
    const button = this.input.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', event => { event.preventDefault(); action(); });
    return button;
  }

  private listen(target: EventTarget, event: string, listener: EventListener): void {
    target.addEventListener(event, listener);
    this.disposers.push(() => target.removeEventListener(event, listener));
  }
}
