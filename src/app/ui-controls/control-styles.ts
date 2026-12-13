export const CONTROL_STYLES = `
/* Shared dropdown and calendar popover styles aligned with the Slate + Indigo workspace palette. */
select.im-select {
  min-width: 0; min-height: 44px; border: 1px solid var(--border-strong, #cbd5e1);
  border-radius: 10px; background-color: var(--surface, #fff); color: var(--ink, #0f172a);
  padding: 10px 44px 10px 13px; font: inherit; font-size: 15px; text-overflow: ellipsis;
  -webkit-appearance: none !important; appearance: none !important; cursor: pointer;
  padding-inline-end: 44px !important;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='%23475569' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m7 10 5 5 5-5'/%3E%3C/svg%3E") !important;
  background-repeat: no-repeat !important; background-position: right 12px center !important; background-size: 20px !important;
}
select.im-select::picker-icon { display: none; }
select.im-select:dir(rtl) { background-position: left 12px center !important; }
select.im-select:disabled { cursor: not-allowed; opacity: .55; }
select.im-select[aria-expanded="true"] { border-color: var(--accent, #4f46e5); box-shadow: 0 0 0 3px rgb(79 70 229 / 14%); }
select.im-select[multiple], select.im-select[size]:not([size="0"]):not([size="1"]) { appearance: auto; background-image: none !important; padding: 6px; padding-inline-end: 6px !important; }
select.im-select option, select.im-select optgroup, .im-calendar-controls option { background: var(--surface, #fff); color: var(--ink, #0f172a); }
select.im-select[multiple] option { padding: 8px; border-radius: 6px; }
.im-date-field { display: block; position: relative; width: 100%; min-width: 0; }
.im-date-field > input.im-date-input { width: 100%; min-width: 0; min-height: 44px; padding-inline-end: 50px; }
.im-date-input::-webkit-calendar-picker-indicator { display: none; }
.im-date-input::-webkit-date-and-time-value { text-align: start; }
.im-date-toggle { position: absolute; inset-inline-end: 3px; top: 50%; transform: translateY(-50%); display: grid; place-items: center; width: 40px; height: 40px; min-width: 40px; min-height: 40px; padding: 8px; border: 1px solid var(--border, #e2e8f0); border-radius: 8px; background: var(--surface-soft, #f1f5f9); color: var(--ink, #0f172a); transition: background-color .15s, border-color .15s; }
.im-date-toggle:hover:not(:disabled) { background: var(--accent-soft, #eef2ff); border-color: var(--accent-ink, #4338ca); color: var(--accent-ink, #4338ca); }
.im-date-toggle[aria-expanded="true"] { background: var(--accent-soft, #eef2ff); border-color: var(--accent-ink, #4338ca); color: var(--accent-ink, #4338ca); }
.im-date-toggle:active:not(:disabled) { background: var(--accent-soft, #eef2ff); }
.im-date-toggle:disabled { cursor: not-allowed; opacity: .5; }
.im-date-toggle svg, .im-calendar-nav svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.im-popover { box-sizing: border-box; position: fixed; inset: auto; z-index: 10000; margin: 0; padding: 6px; border: 1px solid var(--border, #e2e8f0); border-radius: 14px; background: var(--surface, #fff); color: var(--ink, #0f172a); font: 400 15px/1.45 -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif; text-align: start; box-shadow: 0 12px 32px rgb(15 23 42 / 14%), 0 2px 8px rgb(15 23 42 / 6%); overflow: auto; overscroll-behavior: contain; }
.im-popover *, .im-popover *::before, .im-popover *::after { box-sizing: border-box; }
.im-popover button, .im-popover select, .im-popover input { font: inherit; color: inherit; }
.im-popover button { cursor: pointer; touch-action: manipulation; transition: background-color .15s, border-color .15s; }
.im-popover button:disabled { cursor: not-allowed; opacity: .5; }
.im-popover :focus-visible, .im-date-toggle:focus-visible, select.im-select:focus-visible { outline: 3px solid var(--accent-ink, #4338ca); outline-offset: 2px; }
.im-select-options { max-height: min(340px, calc(var(--im-popover-room, 380px) - 46px)); min-height: 44px; overflow-y: auto; overscroll-behavior: contain; outline: none; }
.im-select-option { position: relative; display: flex; align-items: center; min-height: 44px; margin: 2px; padding: 9px 12px 9px 36px; border-radius: 8px; line-height: 1.4; overflow-wrap: anywhere; cursor: pointer; }
.im-select-option[aria-selected="true"] { background: var(--accent-soft, #eef2ff); color: var(--ink, #0f172a); font-weight: 600; }
.im-select-option.is-active:not([aria-selected="true"]):not([aria-disabled="true"]) { background: var(--surface-soft, #f1f5f9); color: var(--ink, #0f172a); }
.im-select-option:hover:not([aria-disabled="true"]) { background: var(--surface-soft, #f1f5f9); color: var(--ink, #0f172a); }
.im-select-option.is-active { outline: 2px solid var(--accent-ink, #4338ca); outline-offset: -2px; }
.im-select-option[aria-disabled="true"] { color: var(--muted, #475569); cursor: not-allowed; opacity: .65; }
.im-select-check { position: absolute; inset-inline-start: 12px; font-weight: 600; }
.im-select-group { padding: 10px 12px 4px; color: var(--secondary, #475569); font-size: 14px; font-weight: 600; }
.im-control-hint { margin: 5px 7px 3px; padding-top: 7px; border-top: 1px solid var(--border, #e2e8f0); color: var(--secondary, #475569); font-size: 14px; line-height: 1.5; }
.im-calendar { padding: 12px; }
.im-calendar-heading { margin: 0 2px 9px; color: var(--secondary, #475569); font-size: 14px; font-weight: 600; }
.im-calendar-controls { display: grid; grid-template-columns: 40px minmax(0, 1fr) 76px 40px; align-items: center; gap: 6px; }
.im-calendar-controls .im-calendar-nav { display: grid; place-items: center; min-width: 40px; min-height: 44px; padding: 8px; border: 1px solid var(--border-strong, #cbd5e1); border-radius: 9px; background: var(--surface, #fff); color: var(--ink, #0f172a); }
.im-calendar-controls .im-calendar-nav:hover:not(:disabled) { background: var(--accent-soft, #eef2ff); border-color: var(--accent-ink, #4338ca); color: var(--accent-ink, #4338ca); }
.im-calendar-controls select, .im-calendar-controls input { width: 100%; min-width: 0; height: 44px; padding: 7px 6px; border: 1px solid var(--border-strong, #cbd5e1); border-radius: 8px; background: var(--surface, #fff); }
.im-calendar-controls input { font-variant-numeric: tabular-nums; }
.im-calendar-announcement { margin: 10px 0 6px; text-align: center; font-size: 15px; font-weight: 600; }
.im-calendar-grid { width: 100%; margin: 0; border-collapse: separate; border-spacing: 2px; table-layout: fixed; }
.im-calendar-grid th { height: 30px; padding: 2px; text-align: center; color: var(--secondary, #475569); font-size: 14px; font-weight: 500; }
.im-calendar-grid td { padding: 0; text-align: center; }
.im-calendar-grid button { display: grid; place-items: center; width: 100%; min-width: 0; min-height: 40px; padding: 5px 0; border: 1px solid transparent; border-radius: 8px; background: transparent; font-size: 14px; font-variant-numeric: tabular-nums; }
.im-calendar-grid button.is-other-month { color: var(--muted, #475569); }
.im-calendar-grid button[aria-current="date"] { border-color: var(--accent-ink, #4338ca); }
.im-calendar-grid button:hover:not(:disabled) { background: var(--accent-soft, #eef2ff); border-color: var(--border-strong, #cbd5e1); color: var(--ink, #0f172a); }
.im-calendar-grid td[aria-selected="true"] > button { background: var(--accent, #4f46e5); border-color: var(--accent, #4f46e5); color: #ffffff; font-weight: 700; }
.im-calendar-footer { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; margin-top: 8px; padding-top: 9px; border-top: 1px solid var(--border, #e2e8f0); }
.im-calendar-footer button { min-height: 44px; padding: 8px 13px; border: 1px solid var(--border-strong, #cbd5e1); border-radius: 9px; background: var(--surface, #fff); color: var(--ink, #0f172a); font-size: 14px; font-weight: 600; }
.im-calendar-footer button:hover:not(:disabled) { background: var(--surface-soft, #f1f5f9); border-color: var(--accent-ink, #4338ca); }
.im-calendar-footer .im-calendar-today { margin-inline-end: auto; background: var(--accent-soft, #eef2ff); border-color: transparent; color: var(--accent-ink, #4338ca); }
.im-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
@media (max-width: 380px) { .im-calendar { padding: 6px; } .im-calendar-controls { grid-template-columns: 40px minmax(0, 1fr) 70px 40px; gap: 3px; } .im-calendar-controls .im-calendar-nav { min-width: 40px; padding: 6px; } .im-calendar-grid { border-spacing: 0; } .im-calendar-grid button { min-height: 40px; } }
@media (prefers-reduced-motion: reduce) { .im-popover button, .im-date-toggle { transition: none; } }
@media (forced-colors: active) { .im-popover, .im-calendar-grid td[aria-selected="true"] > button { border: 1px solid CanvasText; } .im-select-option[aria-selected="true"], .im-calendar-grid td[aria-selected="true"] > button { outline: 2px solid Highlight; } }
`;
