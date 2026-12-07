# Native-compatible form enhancements

Import the standalone directives into each Angular component that owns forms:

```ts
import { ModernSelectDirective, ModernDateDirective } from './ui-controls';
// @Component({ imports: [FormsModule, ModernSelectDirective, ModernDateDirective], ... })
```

The selectors are `select[ngModel]` and `input[type=date][ngModel]`. Existing templates, names, labels, required validation, Angular value accessors, `ngModelChange`, `selectOption()` and `fill()` remain usable. No dependency or global stylesheet import is needed. Shared styles are installed once per document.

Single selects show an option list with selected checks, disabled items, typeahead, arrows, Home/End, Page Up/Down, Enter/Space, Escape, normal Tab continuation and outside dismissal. Numeric, undefined and object `ngValue` values pass through the original Angular select accessor. Multiple and sized selects retain styled native list behavior.

Date fields retain manual segment editing and gain an adjacent “Open calendar” button, described by the field name. The generic button name keeps existing `getByLabel('Target date').fill(...)` queries unambiguous. Alt+Down or F4 also opens the calendar. Arrow keys move by day/week; Home/End move within the week; Page Up/Down changes month, and Shift changes year. The calendar traps Tab while open; choosing a day, Today, Clear, Cancel or Escape closes it. Month and year can also be chosen directly. Min/max/step restrictions disable unavailable days; clearing preserves native required validation. Disabled, inherited fieldset disabled and readonly states are respected.

Date-only strings are never converted through local timestamps. Arithmetic uses UTC components with an explicit UTC display formatter, while Today uses the user's local calendar day. This preserves leap days, DST boundaries and civil dates skipped by a timezone change. Calendar navigation supports years 0001–9999. Extremely sparse step constraints may require native manual entry; nearest-day searches are bounded to ten years. This is a browser-tested enhancement, not a screen-reader or WCAG conformance certification.

Popups use the native Popover API's top layer when available, with a fixed-position fallback. They stay inside the owning dialog for focus/inert compatibility, reposition on scroll/resize/visual-viewport changes, fit a 320px viewport, and remove listeners/observers on destruction.

Run the isolated local proof from the repository root:

```sh
node src/app/ui-controls/controls.browser.mjs
./node_modules/.bin/tsc --ignoreConfig --noEmit --strict --skipLibCheck --module ESNext --target ES2022 --moduleResolution bundler --experimentalDecorators --useDefineForClassFields false --lib ES2022,DOM src/app/ui-controls/index.ts
```

The harness uses the existing Angular build tool's esbuild and Playwright installation. It builds only a synthetic standalone form in memory, serves an ephemeral loopback fixture, makes no provider requests, writes no parent build artifacts, and closes its browser/server. It covers native APIs and Angular values, keyboard focus/dismissal, labels/disabled states, dynamic options, date constraints, month/year navigation, leap/DST/skipped civil days, 320px reflow, parent-dialog Escape isolation, and both popup mechanisms in America/Los_Angeles, Pacific/Kiritimati and Pacific/Apia.
