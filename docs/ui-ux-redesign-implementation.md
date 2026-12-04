# UI/UX redesign implementation

Implemented December 4, 2026 in the existing Angular application. All twelve interface implementation items are complete in the [tracked checklist](../TODO.md). The [research brief](ui-ux-redesign-research.md) records the earlier baseline and proposed study, rather than describing the current implemented UI.

## Delivered journeys

| Checklist | Implemented behavior |
| --- | --- |
| UX-01 | Profile starts with name, role, target date and weekly hours. Optional experience/CV/preferences are disclosed separately. Unsaved fields and day-only changes survive navigation and connection refresh. Existing required API values are preserved. |
| UX-02 | Setup separates practice choices from readiness. A visible action area keeps Begin and its blocker together on mobile. Profile/provider repairs retain round, mode and answer choices, with an explicit return action. |
| UX-03 | The interview occupies a dedicated page. Question, capture state, draft and named thinking/repeat/pause/end actions have distinct places. The mobile action dock accounts for the visual viewport and has reflow/scroll room. Camera, illustration and playback options are secondary. |
| UX-04 | Learning has My practice, Ask tutor and Library. Open work leads My practice; feedback opens the tutor. Drafts survive tab switches and exercise Back/Forward. Report-linked redos keep the exact quote and a return-to-source action. |
| UX-05 | New rounds recommend Guided practice. Strict mock explicitly explains withheld feedback, paste blocking and tab logging. Resuming restores the stored mode. Camera-off and typed participation remain valid. |
| UX-06 | Type & review distinguishes editable dictation from automatic Speak. Automatic Speak requires the ready local companion and is described as stopped-clip transcription. Switching from captured speech settles the clip and preserves recognized words; untranscribed failures require retry or an explicitly named discard. History and direct report navigation stop tutor capture and reject late results. |
| UX-07 | Reports lead with one supported correction, its exact quote, coverage/uncertainty and a redo. An independent follow-up appears only when the persisted learning target identifies an eligible current check/observation/competency. Other rounds explicitly state the limit and offer a separate starting diagnostic. No round-name competency inference is introduced. |
| UX-08 | Today prioritizes saved rounds, due recall, supported report corrections and queued practice before starting another round. Recent evidence and its report are reachable. |
| UX-09 | Progress leads with competency evidence and comparison limits. Interview counts, clock time, self-marked tasks and task estimates remain labeled as activity. Hidden editors do not accumulate foreground practice time in other Learning tabs. |
| UX-10 | Four primary destinations remain. Settings contains Profile & goals, Connections, Data & privacy and Advanced diagnostics. Panels live under Interviews; communication/reflections in Library; selected local review packets beside their report. Candidate rows show evidence and attribution; diagnostic JSON stays in closed technical details. |
| UX-11 | Shared native-compatible dropdowns include styled option rows, selected checks, disabled items, typeahead and keyboard dismissal. Date fields retain direct editing and add month/year calendars with keyboard navigation and date-only arithmetic. Practice days use individual toggle buttons. |
| UX-12 | Hash URLs preserve page, Learning tab, exercise and saved report locations. Back/Forward and reload restore owner-scoped records without a new routing framework. Focus, small viewports, media cleanup and negative auth loading are covered by local browser regressions. |

## Visual and control system

Mist #F5F7F9, Paper #FFFFFF, Ink #20332A, Slate #526057, Fir #315F47 and Sage #E7F0E9 form the shared palette. The local Avenir Next/system stack, 16px form text and visible focus remain. Key actions use 44px comfort targets; compact calendar cells still meet the automated 24px minimum check at 320px. These checks do not certify WCAG conformance.

The shared [form-control integration notes](../src/app/ui-controls/README.md) document native Angular value/validation compatibility, keyboard behavior, constraints, fallback and supported date bounds. No dependency, external font or paid asset was added. Advanced tools and the optional authentication SDK are deferred; the final initial build is about 770 kB raw, within the existing 1 MB warning budget.

## Verification

All listed commands completed successfully using local synthetic fixtures. No real model invocation, OAuth flow, microphone/camera hardware, candidate contact, billing change or deployment was performed.

- `npm test`: 255 tests; 252 passed, 3 environment-specific tests skipped, 0 failed.
- Backend TypeScript: `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.server.json` passed.
- `INTERVIEW_API_BASE_URL= npm run build:web` passed without budget warnings.
- `npm run test:ux` passed: staged profile, day-only refresh recovery, dropdown/calendar keyboard use, setup repair/readiness, mobile actions, tabs, source return, drafts, Back/Forward/reload, Progress, privacy and optional-auth-chunk failure cleanup.
- `npm run test:controls` passed: native select/fill APIs, numeric/undefined/object Angular values, keyboard/focus, disabled/read-only state, date constraints, leap/DST/skipped civil days, desktop/320px and native-popover/fixed fallback in Los Angeles, Kiritimati and Apia.
- Six existing browser suites passed: `npm run test:e2e`, `npm run test:frontend`, `npm run test:adaptive`, `npm run test:p2`, `npm run test:speech` and `node tests/p0-media-browser.mjs`. Existing substantive assertions were retained and adapted to the new locations.
- New speech regressions cover active/pending tutor capture on browser Back and source-report return; voiced-capture-to-Type draft preservation; busy-mode restrictions; and retry versus explicit discard for a failed held clip.
- Integrated source review found and resolved capture cleanup, speech-switch loss, queue/history restoration, day-only draft loss, unsupported report-check eligibility and lazy-auth session cleanup issues. No unresolved findings remained.
- Final `git diff --check` passed. Test browsers and fixture servers were shut down; no persistent service was started.

The [machine-readable UX evidence](../output/ui-ux-implementation/verification.json) includes viewports 1440, 390 and 320 px, no horizontal overflow in captured states, no runtime errors and no external requests. Representative captures: [Today desktop](../output/ui-ux-implementation/today-desktop.png), [profile desktop](../output/ui-ux-implementation/profile-desktop.png), [mobile setup](../output/ui-ux-implementation/setup-mobile.png), [mobile interview](../output/ui-ux-implementation/interview-390.png), [report](../output/ui-ux-implementation/report-desktop.png).

## Validation that remains separate

The proposed 6–8-candidate study, screen-reader use, real mobile keyboards/zoom, physical media devices and provider-backed recognition/teaching quality still require evaluation. Automated geometry, keyboard and fixture tests establish implementation behavior; they do not prove usability improvement, learning outcomes or WCAG conformance. Existing MC/media/release acceptance gates remain open where previously open.
