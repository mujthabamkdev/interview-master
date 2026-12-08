# Correction, delivery and selected review follow-up

Checked December 8, 2026 on `codex/remaining-media-controls`. This follow-up closes three concrete local implementation gaps that overlap CR-06, CR-07 and CR-09. It does not close their broader acceptance items: all 20 MC items and five CR items remain open until their recorded evidence exists.

## Transcript correction invalidates dependent evidence

After a transcript correction is accepted by the API, the report immediately displays the corrected answer while marking its earlier turn and round assessment unassessed. It clears the dependent recap and stale learner, diagnostic, delivery, practice and report evidence. Old saved practice is not shown as if it still assessed the revised answer. The report, practice and learning views refresh independently; if refresh fails, the saved correction and invalidated assessment state remain visible, with an actionable error instead of resurrecting stale evidence. Owner changes prevent delayed refresh results from repopulating the prior account's view.

The regression tests cover save failure, partial and total refresh failure, success, and owner switching. A local Chromium flow checks that corrected text survives a refresh outage, prior recap and score remain invalidated, and the failure message is visible outside the collapsed delivery controls.

## Delivery feedback is opt-in and bound to the reviewed source

The delivery review endpoint now returns the current corrected-transcript source and its hash without saving a review. Saving requires an explicit consent flag, an adequate-recognition confirmation and that exact source hash. A stale hash is rejected. Saving a transcript correction invalidates previously saved delivery records for the interview. The UI starts with delivery feedback off, previews the current transcript, requires a separate keyboard-accessible confirmation, and clears confirmation if the selected source changes. Delivery cues remain separate from competency scoring.

The local browser regression checks the default-off state, disabled submission before confirmation, stale-source rejection, fresh corrected-source acceptance, hide behavior and correction persistence during a simulated refresh outage. The fixture uses in-memory storage, synthetic session data and blocked external requests; it calls no provider and acquires no hardware.

## Reviewer packets select one exact saved artifact revision

The report workspace can now select either one completed interview answer or one saved work-sample revision. The saved-work path previews its kind, revision, content hash and exact content before consent. It excludes test results, checks, task details, other revisions, profile data and recordings. Changing the packet scope or revision resets consent; later edits do not change an already-created packet. The authenticated recipient sees the selected revision identity and hash. Existing recipient authentication, expiry, access audit, revocation and packet-clear behavior apply to this path.

The fixture builds two real synthetic revisions with private check data and verifies the selected preview, consent reset, immutable packet snapshot, recipient disclosure, stranger denial, no check/profile leakage and revocation. The official local end-to-end browser check passes these paths with three disposable accounts and blocked external requests. Code review and unit coverage do not replace candidate/reviewer consent-comprehension tests or authorized real-user evaluation.

## Local verification

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **691 tests total; 680 passed, 0 failed and 11 skipped**. Skips are platform/runtime or opt-in integrations.
- `INTERVIEW_API_BASE_URL= npm run build`: frontend and server typechecking pass. The 1.31 MB initial bundle is **306.39 kB over** the configured 1 MB warning budget.
- `npm run test:frontend` and `npm run test:preview`: pass on the current build.
- `tests/delivery-review-browser.mjs`: passes the local, synthetic delivery-review journey at a 320px viewport; outbound requests and hardware access are blocked.
- `node tests/p2-reviewer-browser.mjs`: passes answer and exact-artifact packet selection, scope/revision consent reset, snapshot stability, recipient isolation and revocation.
- `git diff --check`: clean at the time of this checkpoint.

Physical microphone/speaker/browser/accessibility acceptance, real speech-recognition adequacy, expert content review, candidate and reviewer usability, human grading calibration, consented outcome evidence and authenticated hosted release checks remain open. No deployment, provider call, participant outreach, cloud provisioning or billing change was performed.
