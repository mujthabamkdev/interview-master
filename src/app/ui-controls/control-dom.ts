import { CONTROL_STYLES } from './control-styles';

let nextId = 0;
export const controlId = (kind: string): string => 'im-' + kind + '-' + ++nextId;

/** Remove option/control text before reading wrapping labels. */
export function controlLabel(control: HTMLInputElement | HTMLSelectElement, ignoredAriaLabel: string | null = null): string {
  const document = control.ownerDocument;
  const labelledBy = control.getAttribute('aria-labelledby')?.trim().split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(' ');
  if (labelledBy) return labelledBy;
  if (control.getAttribute('aria-label') && control.getAttribute('aria-label') !== ignoredAriaLabel) return control.getAttribute('aria-label')!;
  const labels = Array.from(control.labels || []).map(label => {
    const clone = label.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('select,input,textarea,button,[data-im-control]').forEach(node => node.remove());
    return clone.textContent?.replace(/\s+/g, ' ').trim() || '';
  }).filter(Boolean);
  return labels.join(' ') || control.name || 'Date';
}

export function icon(document: Document, path: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', path);
  svg.append(line);
  return svg;
}

export function saveAttributes(element: HTMLElement, names: string[]): () => void {
  const original = names.map(name => [name, element.getAttribute(name)] as const);
  return () => original.forEach(([name, value]) => value === null ? element.removeAttribute(name) : element.setAttribute(name, value));
}

export function installControlStyles(document: Document): void {
  if (document.getElementById('im-native-control-styles')) return;
  const style = document.createElement('style');
  style.id = 'im-native-control-styles';
  style.textContent = CONTROL_STYLES;
  document.head.append(style);
}
