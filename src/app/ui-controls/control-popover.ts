/** One top-layer popup at a time; fixed fallback for browsers without Popover API. */
export class ControlPopover {
  private readonly document: Document;
  private readonly window: Window;
  private disposers: (() => void)[] = [];
  private frame = 0;
  private closed = false;

  constructor(readonly anchor: HTMLElement, readonly element: HTMLElement, private readonly dismiss: () => void, private readonly preferredWidth: number, private readonly matchAnchor = true) {
    this.document = anchor.ownerDocument;
    this.window = this.document.defaultView!;
  }

  open(): void {
    this.document.dispatchEvent(new CustomEvent('im-control-open'));
    const root = this.anchor.closest('dialog,[role="dialog"]') || this.document.body;
    // The popup is portaled out of the field's subtree; carry its theme with it.
    const theme = this.window.getComputedStyle(this.anchor);
    for (const token of ['--surface', '--surface-soft', '--ink', '--border', '--accent', '--accent-ink', '--accent-soft', '--secondary', '--muted']) {
      const value = theme.getPropertyValue(token);
      if (value.trim()) this.element.style.setProperty(token, value);
    }
    this.element.style.fontFamily = theme.fontFamily;
    this.element.style.direction = theme.direction;
    this.element.style.visibility = 'hidden';
    root.append(this.element);
    if (typeof this.element.showPopover === 'function') {
      this.element.setAttribute('popover', 'manual');
      try { this.element.showPopover(); } catch { this.element.removeAttribute('popover'); }
    }
    this.position();
    if (this.closed) return;
    this.element.style.visibility = '';
    this.listen(this.document, 'im-control-open', () => this.dismiss());
    this.listen(this.document, 'pointerdown', event => {
      const target = event.target as Node | null;
      if (target && !this.element.contains(target) && !this.anchor.contains(target)) this.dismiss();
    }, true);
    this.listen(this.document, 'focusin', event => {
      const target = event.target as Node | null;
      if (target && !this.element.contains(target) && !this.anchor.contains(target)) this.dismiss();
    });
    this.listen(this.document, 'scroll', event => {
      if (!this.element.contains(event.target as Node)) this.schedulePosition();
    }, true);
    this.listen(this.window, 'resize', () => this.schedulePosition());
    if (this.window.visualViewport) {
      this.listen(this.window.visualViewport, 'resize', () => this.schedulePosition());
      this.listen(this.window.visualViewport, 'scroll', () => this.schedulePosition());
    }
  }

  position(): void {
    if (this.closed) return;
    const rect = this.anchor.getBoundingClientRect(), viewport = this.window.visualViewport;
    const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
    const width = viewport?.width || this.window.innerWidth, height = viewport?.height || this.window.innerHeight;
    if (!this.anchor.isConnected || !this.anchor.getClientRects().length || rect.bottom < top || rect.top > top + height || this.anchor.closest('[inert]')) {
      this.dismiss(); return;
    }
    const gap = 7, edge = 12;
    this.element.style.width = Math.max(0, Math.min(Math.max(this.preferredWidth, this.matchAnchor ? rect.width : 0), width - edge * 2)) + 'px';
    const below = top + height - rect.bottom - gap - edge, above = rect.top - top - gap - edge;
    const useBelow = below >= Math.min(300, height / 2) || below >= above;
    const room = Math.max(0, Math.min(height - edge * 2, useBelow ? below : above));
    this.element.style.setProperty('--im-popover-room', room + 'px');
    this.element.style.maxHeight = room + 'px';
    const popupHeight = this.element.getBoundingClientRect().height;
    this.element.style.left = Math.max(left + edge, Math.min(rect.left, left + width - edge - this.element.getBoundingClientRect().width)) + 'px';
    this.element.style.top = Math.max(top + edge, Math.min(useBelow ? rect.bottom + gap : rect.top - gap - popupHeight, top + height - edge - popupHeight)) + 'px';
  }

  close(): void {
    this.closed = true;
    this.window.cancelAnimationFrame(this.frame);
    this.disposers.splice(0).forEach(dispose => dispose());
    this.element.remove();
  }

  private schedulePosition(): void {
    if (this.frame) return;
    this.frame = this.window.requestAnimationFrame(() => { this.frame = 0; this.position(); });
  }

  private listen(target: EventTarget, event: string, listener: EventListener, capture = false): void {
    target.addEventListener(event, listener, capture);
    this.disposers.push(() => target.removeEventListener(event, listener, capture));
  }
}
