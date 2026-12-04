import { AfterViewInit, Directive, DoCheck, ElementRef, inject, NgZone, OnDestroy } from '@angular/core';
import { NgModel } from '@angular/forms';
import { controlId, controlLabel, installControlStyles, saveAttributes } from './control-dom';
import { ControlPopover } from './control-popover';

/** Keeps the native select as the form, label, validation and automation anchor. */
@Directive({ selector: 'select[ngModel]', standalone: true })
export class ModernSelectDirective implements AfterViewInit, DoCheck, OnDestroy {
  private readonly select = inject<ElementRef<HTMLSelectElement>>(ElementRef).nativeElement;
  private readonly zone = inject(NgZone);
  private readonly model = inject(NgModel, { self: true });
  private readonly id = controlId('options');
  private popup?: ControlPopover;
  private list?: HTMLDivElement;
  private active = -1;
  private typeahead = '';
  private typedAt = 0;
  private signature = '';
  private initialized = false;
  private destroyed = false;
  private observer?: MutationObserver;
  private disposers: (() => void)[] = [];
  private restore = () => {};

  ngAfterViewInit(): void {
    if (!this.select.ownerDocument.defaultView) return;
    this.restore = saveAttributes(this.select, ['aria-expanded', 'aria-controls', 'aria-haspopup']);
    installControlStyles(this.select.ownerDocument);
    this.select.classList.add('im-select');
    this.initialized = true;
    this.zone.runOutsideAngular(() => {
      this.listen(this.select, 'pointerdown', event => {
        const pointer = event as PointerEvent;
        if (!this.enhanced || this.disabled || pointer.button !== 0) return;
        event.preventDefault();
        this.select.focus({ preventScroll: true });
        this.popup ? this.close() : this.open();
      });
      this.listen(this.select, 'click', event => {
        if (!this.enhanced || this.disabled) return;
        event.preventDefault();
        // Label activation and assistive technology may dispatch click without pointerdown.
        if ((event as MouseEvent).detail === 0) this.popup ? this.close() : this.open();
      });
      this.listen(this.select, 'keydown', event => this.onKeydown(event as KeyboardEvent));
      this.listen(this.select, 'change', () => this.sync());
      this.listen(this.select, 'input', () => this.sync());
      this.observer = new MutationObserver(() => this.sync(true));
      this.observer.observe(this.select, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'multiple', 'size', 'label', 'value', 'selected', 'hidden', 'aria-label', 'aria-labelledby', 'aria-describedby'] });
      for (let ancestor = this.select.parentElement; ancestor; ancestor = ancestor.parentElement) {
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
    this.select.classList.remove('im-select');
  }

  private get enhanced(): boolean { return !this.select.multiple && this.select.size <= 1; }
  private get disabled(): boolean { return this.select.matches(':disabled') || !!this.select.closest('[inert]'); }
  private get options(): HTMLOptionElement[] { return Array.from(this.select.options); }
  private available(option: HTMLOptionElement): boolean {
    return !option.disabled && !option.hidden && !(option.parentElement instanceof HTMLOptGroupElement && (option.parentElement.disabled || option.parentElement.hidden));
  }

  private sync(force = false): void {
    const signature = [this.select.selectedIndex, this.disabled, this.enhanced, this.select.getAttribute('aria-label'), this.select.getAttribute('aria-labelledby')].join('|');
    if (!force && signature === this.signature) return;
    this.signature = signature;
    if (!this.enhanced) {
      this.close();
      this.restore();
      return;
    }
    if (this.disabled) this.close();
    this.select.setAttribute('aria-haspopup', 'listbox');
    this.select.setAttribute('aria-expanded', String(!!this.popup));
    this.select.setAttribute('aria-controls', this.id);
    if (this.popup) this.renderOptions();
  }

  private open(): void {
    if (this.popup || this.disabled || !this.enhanced) return;
    const document = this.select.ownerDocument, options = this.options;
    this.active = this.select.selectedIndex;
    if (this.active < 0 || !this.available(options[this.active])) this.active = options.findIndex(option => this.available(option));
    this.typeahead = '';
    const element = document.createElement('div');
    element.className = 'im-popover im-select-popover';
    const list = document.createElement('div');
    list.className = 'im-select-options';
    list.id = this.id;
    list.tabIndex = -1;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', controlLabel(this.select) + ' options');
    const describedBy = this.select.getAttribute('aria-describedby');
    if (describedBy) list.setAttribute('aria-describedby', describedBy);
    const hint = document.createElement('p');
    hint.className = 'im-control-hint';
    hint.textContent = 'Arrow keys to move · Enter to choose · Esc to close';
    element.append(list, hint);
    list.addEventListener('keydown', event => this.onKeydown(event));
    list.addEventListener('pointerdown', event => event.preventDefault());
    list.addEventListener('pointermove', event => {
      const row = (event.target as Element).closest<HTMLElement>('[data-option-index]');
      if (row && row.getAttribute('aria-disabled') !== 'true') this.setActive(Number(row.dataset['optionIndex']), false);
    });
    list.addEventListener('click', event => {
      const row = (event.target as Element).closest<HTMLElement>('[data-option-index]');
      if (row) this.choose(Number(row.dataset['optionIndex']));
    });
    this.list = list;
    this.popup = new ControlPopover(this.select, element, () => this.close(), 240);
    this.renderOptions();
    this.select.setAttribute('aria-expanded', 'true');
    this.popup.open();
    if (this.popup) {
      list.focus({ preventScroll: true });
      this.setActive(this.active);
    }
  }

  private close(restoreFocus = false): void {
    const wasOpen = !!this.popup;
    this.popup?.close();
    this.popup = undefined;
    this.list = undefined;
    this.select.setAttribute('aria-expanded', 'false');
    this.typeahead = '';
    if (restoreFocus && wasOpen && this.select.isConnected && !this.disabled) this.select.focus({ preventScroll: true });
  }

  private renderOptions(): void {
    if (!this.list) return;
    const document = this.select.ownerDocument, fragment = document.createDocumentFragment();
    let group: HTMLElement | null = null;
    this.options.forEach((option, index) => {
      if (option.hidden || option.parentElement?.hidden) return;
      const parent = option.parentElement;
      if (parent instanceof HTMLOptGroupElement && parent !== group) {
        group = parent;
        const heading = document.createElement('div');
        heading.className = 'im-select-group';
        heading.setAttribute('role', 'presentation');
        heading.textContent = parent.label;
        fragment.append(heading);
      } else if (!(parent instanceof HTMLOptGroupElement)) group = null;
      const row = document.createElement('div');
      row.className = 'im-select-option';
      row.id = this.id + '-' + index;
      row.dataset['optionIndex'] = String(index);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(option.selected));
      row.setAttribute('aria-disabled', String(!this.available(option)));
      const check = document.createElement('span');
      check.className = 'im-select-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = option.selected ? '✓' : '';
      const label = document.createElement('span');
      label.textContent = option.label || option.text;
      row.append(check, label);
      fragment.append(row);
    });
    this.list.replaceChildren(fragment);
    if (!this.options[this.active] || !this.available(this.options[this.active])) this.active = this.options.findIndex(option => this.available(option));
    this.setActive(this.active, false);
    this.popup?.position();
  }

  private setActive(index: number, scroll = true): void {
    if (!this.list) return;
    this.active = index;
    this.list.querySelectorAll('.is-active').forEach(row => row.classList.remove('is-active'));
    const row = this.list.querySelector<HTMLElement>('[data-option-index="' + index + '"]');
    if (!row) { this.list.removeAttribute('aria-activedescendant'); return; }
    row.classList.add('is-active');
    this.list.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }

  private choose(index: number): void {
    const option = this.options[index];
    if (!option || !this.available(option) || this.disabled) return;
    this.select.selectedIndex = index;
    this.zone.run(() => {
      this.select.dispatchEvent(new Event('input', { bubbles: true }));
      this.select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    this.close(true);
  }

  private onKeydown(event: KeyboardEvent): void {
    if (!this.enhanced || this.disabled) return;
    const isOpen = !!this.popup;
    if (event.key === 'Tab' && isOpen) { this.close(true); return; }
    if (event.key === 'Escape' && isOpen) { event.preventDefault(); event.stopPropagation(); this.close(true); return; }
    if (event.altKey && event.key === 'ArrowUp' && isOpen) { event.preventDefault(); event.stopPropagation(); this.close(true); return; }
    if (event.ctrlKey || event.metaKey || (event.altKey && event.key !== 'ArrowDown')) return;
    const recentTypeahead = this.typeahead && Date.now() - this.typedAt <= 700;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp', 'Enter', ' '].includes(event.key) && !(event.key === ' ' && recentTypeahead)) {
      event.preventDefault(); event.stopPropagation();
      if (!isOpen) { this.open(); if (!this.popup) return; }
      if (event.key === 'Enter' || event.key === ' ') { if (isOpen) this.choose(this.active); return; }
      const enabled = this.options.map((option, index) => this.available(option) ? index : -1).filter(index => index >= 0);
      if (!enabled.length) return;
      const current = enabled.indexOf(this.active);
      const step = event.key === 'PageDown' ? 8 : event.key === 'PageUp' ? -8 : event.key === 'ArrowDown' ? 1 : -1;
      const position = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1 : Math.max(0, Math.min(enabled.length - 1, current + (isOpen ? step : 0)));
      this.setActive(enabled[position]);
      return;
    }
    if (event.key.length === 1 && !event.altKey) {
      event.preventDefault(); event.stopPropagation();
      if (!isOpen) this.open();
      const now = Date.now();
      this.typeahead = now - this.typedAt > 700 ? event.key : this.typeahead + event.key;
      this.typedAt = now;
      const repeated = this.typeahead.split('').every(character => character.toLocaleLowerCase() === this.typeahead[0].toLocaleLowerCase());
      const query = (repeated ? event.key : this.typeahead).toLocaleLowerCase();
      const options = this.options;
      for (let offset = repeated ? 1 : 0; offset < options.length + (repeated ? 1 : 0); offset++) {
        const index = (Math.max(0, this.active) + offset) % options.length;
        if (this.available(options[index]) && (options[index].label || options[index].text).trim().toLocaleLowerCase().startsWith(query)) { this.setActive(index); break; }
      }
    }
  }

  private listen(target: EventTarget, event: string, listener: EventListener): void {
    target.addEventListener(event, listener);
    this.disposers.push(() => target.removeEventListener(event, listener));
  }
}
