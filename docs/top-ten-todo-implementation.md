# Ten priority TODO implementations — December 7, 2026

The next actionable implementation slice from `TODO.md` covers HURU-U04, U05, U06, F03, U02, U09, U01, F04, F06 and U10. The higher-priority physical-device, human-calibration and hosted-release gates remain open because local fixtures cannot supply that evidence.

## Delivered behavior

- **U04:** Labelled microphone, captions, exact-question repeat, thinking time, interrupt, pause, typing and end controls remain directly reachable. Full interviewer utterances are separate from bounded live captions, keyed by stable turn/snapshot identity and safe against replay. Readback uses the explicitly selected guided voice while the native call is held. A long question can be scrolled through its final character above the dock at 320/390px with enlarged text.
- **U05:** Named answer buttons open and focus the corresponding saved evidence. Stable selection survives Back and reload; transcript correction is a separate action. Missing media offers usable transcript navigation.
- **U06:** The first debrief section presents a supported strength, priority correction, exact quote and practice action. Transcript/recording/assessment readiness and separately assessed turn scope remain explicit. Illustrative examples cannot become confirmed candidate experience; unsupported score weighting and deltas are withheld.
- **F03:** Existing named target packets gain archive/restore and bounded HTTP(S) source URLs, explicit story targets and read-only target-plan previews. Source-linked task filtering excludes incompatible or unknown work. Target changes preserve the global confirmed profile, saved work and historical snapshots. No URL is fetched.
- **U02/U09:** Voice and text setup show the reviewed target role/company/JD/CV, version and distinct skill focus, plus round/stage, length, style, persona, pressure, participation and recording. Saved reports retain frozen context. Editing uses existing reviewed packet/setup controls.
- **U01:** Speak and Type are ordinary onboarding choices before microphone startup. Type preserves the existing settling, draft and confirmation behavior, including explicit recovery for unsubmitted recordings.
- **F04:** The catalog derives from the project's authored role-pack questions. Search combines text, roles, skills and software synonyms, with stage and attempted filters. Favorites and ordered sets retain item/version references and frozen text. Difficulty is explicitly uncalibrated; there is no fabricated difficulty filter. Prompt text stays hidden until the server records viewing. Viewing, saving, importing, editing or deleting packet questions/favorites cannot reset their exposure or turn repetition into independent evidence.
- **F06:** Each supported current assessed answer can open idempotent source-linked practice, including positive answers. Saved revisions reuse the existing task/artifact/evidence ledger. Original and revised quotes, help/exposure, outcomes and comparison limitations appear together after reload. Transcript corrections invalidate stale comparisons. Assisted or repeated practice cannot establish independent mastery. Late responses cannot close a newly opened interview.
- **U10:** Today and Progress expose all seven dates, minutes and counts in a text list outside image semantics, with explicit activity-estimate and assessment distinctions. Existing loading/unavailable and comparable-evidence rules remain in place.

## Contracts and storage

`POST /api/practice/catalog-exposure` validates current item/version references atomically before returning prompt text. `GET /api/practice/catalog-history` separates viewed and attempted items. Frozen exposure records share the encrypted owner-scoped vault and portable backup; old backups default safely and cannot erase known exposure. Owner data deletion includes them.

`POST /api/interviews/:id/answers/:turnId/practice` requires a completed interview and exact current supported source assessment. It reuses or preserves the existing generated task/revision, returns its link, and performs no model call or assessment write. Missing, corrected and superseded sources fail explicitly. Target-plan previews and story references resolve exact reviewed packet revisions; stale versions fail rather than silently switching context.

## Local verification

- `npm test`: **554 passed, 9 skipped, 0 failed** (563 total). Skips cover platform-specific or explicitly optional installed MLX/speech, Docker/native-lab and Windows integrations.
- `npm run check` and `npm run build:web`: server/Angular checks pass. Initial bundle remains over its warning budget: approximately **1.21 MB**, **207 kB above 1 MB**.
- `node tests/top-ten-browser.mjs`: long-question access, reachable controls/readback, navigation/focus/back/reload, typed onboarding, seven-day activity text, catalog exposure, favorites/order/resume, archive/restore and target-plan stale-response checks.
- `node tests/report-retry-browser.mjs`: original → saved coached revision → assessment → comparison after reload, exact quotes/no numeric delta, transcript-correction invalidation and late-navigation protection.
- `node tests/huru-browser.mjs`, `npm run test:cr`, `npm run test:frontend`, `npm run test:preview`, `npm run test:ux` and `npm run test:speech`: relevant existing local fixture regressions. Speech/UX checks use separate loopback ports when another fixture already occupies the default.
- Independent source review identified catalog novelty, task provenance, stale comparison refresh and late navigation issues; those were fixed with focused unit/browser coverage. `git diff --check` passes.

Browser artifacts are local QA output. Fixtures use in-memory stores, synthetic media and fake evaluators, with no paid inference or new cloud services. This checkpoint establishes local implementation behavior only. Physical audio quality, recognition/follow-up quality, domain review, trained-human grading, candidate usefulness, screen-reader/hardware validation and current hosted end-to-end acceptance remain separate open gates. Oracle remains on its non-upgraded Free Tier; no cloud, billing or provider settings were changed.
