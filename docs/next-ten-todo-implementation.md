# Next ten TODO implementation steps — December 7, 2026

This batch completes ten previously unchecked implementation steps, closing HURU-U07, U08 and U11 locally and completing the inventory step of HURU-F05. F05 remains open for reviewed content depth. Higher-priority physical-device, human/calibration and hosted acceptance work needs separate evidence and remains open.

## Completed steps

1. **F05, inventory:** Derive actual pack, competency, prompt, stage and review counts from existing content. The target editor exposes coverage and review limits. See [question coverage inventory](question-coverage-inventory.md): eight packs, 17 competencies, 34 prompts, zero domain-reviewed prompts. No prompt bank, source verification or expert approval is invented.
2. **U07, combined filters:** Search saved interview metadata and combine role, frozen target, round, UTC date range, participation and assessment state. Clear filters, loading, failed refresh, empty history and no results have distinct states.
3. **U07, navigation:** Preserve filters in stable list/report URLs; focused report and answer selection survive reload. Back to results and browser Back restore list filters, scroll and row focus. Malformed or missing report references recover to the list.
4. **U07, frozen metadata:** Search saved profile/target snapshots rather than the mutable current profile. Preserve unknown participation, unassessed versus assessed zero, partial coverage and pending/failed/cancelled/superseded review states. Conversation controls do not lower assessment coverage.
5. **U08, concrete action:** Show the named resumable round, due check, exact grounded correction, queued practice or diagnostic fallback before activity. Include saved context and the recommendation reason.
6. **U08, existing workflows:** Resolve one read-only recommendation and reuse resume, retrieval, correction, task and Start interview actions. Rendering creates no tasks, assessments or plans. A correction opens the exact displayed assessment evidence even when a different saved recap exists.
7. **U08, stale recovery:** Revalidate saved source identity, correction quote and correction text before opening it. Missing, changed and foreign references offer refresh while preserving unfinished work; due-check identity changes cannot start a different check. Strict mode withholds learning support. Pending or invalidated post-call reviews cannot supply stale corrections.
8. **U11, export:** Before guest exit/restart, offer Copy answers and a local plain-text download. Export original questions, exact answers, explicit unanswered states and the current unsaved draft; retain the no-AI-assessment disclosure.
9. **U11, failures/cleanup:** Clipboard denial exposes selectable export text. Failed copy/download keeps work visible. Temporary object URLs are revoked on replacement, failure and teardown; late clipboard completion cannot restore cleared work. Export performs no network/provider request.
10. **U11, lifecycle:** Exit/restart requires an explicit clear decision when work exists. Confirmed exit/restart and component teardown clear in-memory guest data without silent account creation or background retention.

## Verification

- `npm test`: **576 passed, 9 skipped, 0 failed** (585 total). Skips retain existing platform, optional MLX/speech and native-lab requirements.
- `npm run check`: server typechecking and Angular build pass. The initial bundle is **1.23 MB**, approximately **232 kB above the 1 MB warning budget**.
- `node scripts/write-runtime-config.mjs`: local loopback/proxy runtime configuration generated for browser checks.
- `node tests/next-ten-browser.mjs`: combined history filters, focused report/answer deep links, reload/back/focus/scroll, malformed/no-results/loading/error recovery, responsive text layout and Today priority/source recovery fixtures.
- `node tests/guest-export-browser.mjs`: exact export bytes, copy success/denial, download failure, repeat/teardown URL cleanup, keyboard focus, late clipboard settlement and no export network/media/provider calls.
- `node tests/top-ten-browser.mjs`, `INTERVIEWER_HOME_PORT=4370 node tests/interviewer-home-browser.mjs`, `npm run test:frontend` and `npm run test:preview`: existing local fixture regressions and offline/static preview.
- The home fixture explicitly selects text mode when Guided voice is unavailable and emits the existing anchored text-drill rubric contract. It continues to verify exact transcripts, separate drafts, sign-out isolation and mobile layout.
- Independent review confirmed fixes for conversation-control assessment coverage, the Today recap override and invalidated post-call evidence. Focused review tests pass.
- `npm audit --audit-level=high` passes its threshold; one existing low-severity minimatch advisory remains. No dependency changes are included.

Browser fixtures use in-memory data and injected evaluators. They do not establish physical audio quality, recognition/follow-up quality, expert review, calibrated levels, candidate learning benefit or human assistive-technology acceptance. No live inference, cloud resources, account upgrades, billing settings or paid services are used. Published deployment state does not close hosted frontend/API end-to-end acceptance.
