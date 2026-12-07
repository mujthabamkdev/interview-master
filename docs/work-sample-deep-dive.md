# Work sample deep dive (CR-04)

CR-04 lets a candidate discuss an explicitly selected saved code, written, or diagram artifact, inspect the shared revision, and deliberately share a replacement during an interview. The interviewer sees saved attachment content supplied in its request; it cannot see the candidate's desktop or unsaved editor changes.

## Start and inspect

1. Save a code, written, or diagram artifact in Learning.
2. In interview setup choose **Work sample discussion**, then choose the exact **Attach saved work sample** entry. Selecting the stage alone does not attach an artifact; **No saved work sample** remains an explicit option.
3. Inspect **Selected saved revision preview** before starting. The shared viewer shows the task, kind, revision number, full content hash, saved content and reported checks. Code and written content remain readable in full; diagrams include their saved structure and note.
4. During the interview, inspect **Attached work sample** to confirm the currently shared identity and content. The same viewer is used for saved previews and answer snapshots so revision identity remains visible across surfaces.

## Edit and share deliberately

**Edit shared work sample** opens a separate draft. Code and written samples use their respective text editors; a diagram uses content JSON with `nodes`, `edges` and `note`. Draft edits are not sent for evaluation or attached automatically. The currently shared revision remains the interview attachment while a draft is open.

**Save & share revision** saves the content and explicitly requests attachment of that saved artifact. Check the resulting status and shared viewer before answering about the replacement. A save can succeed even if the subsequent attachment request fails; the status must confirm sharing before treating the new revision as attached. **Cancel draft** discards the editor draft and leaves the shared attachment unchanged.

**Refresh saved revisions** reloads saved artifacts and current browser-suite metadata. It does not silently replace the interview attachment. Choose an entry in **Saved revision to share**, inspect its preview, then press **Share selected revision**. This explicit step also allows sharing updated checks for the same content. A replacement uses the previous attachment's content hash as an optimistic concurrency guard; a conflicting attachment change must be reconciled before retrying.

New content does not inherit old passing checks. Run supported checks separately against the saved revision, refresh the saved list, and explicitly share the intended saved snapshot. Neither editing nor attachment alone runs code.

## Questions, answers and persistence

Each newly generated question receives a server-stamped `questionWorkSampleReference` of type `WorkSampleReference`: artifact `id`, `taskId`, `kind`, `revision`, `contentHash`, and check `codeHash`, `testVersion` and `environment` metadata. It records the attachment supplied when that question was generated. A missing/`undefined` field means historical attribution is unknown for a legacy record; `null` means the question was generated without an attached sample.

Changing the attachment never rewrites an existing question's reference. The transcript calls out when the current revision or checks differ from the question's reference. `Turn.workSample` separately preserves the full saved content and checks frozen for that answer/assessment. Later edits, new checks and replacement attachments must not be attributed retroactively to earlier answers.

Saved interviews retain these references, answer snapshots and the current attachment through resume and encrypted backup/restore. Unsaved drafts are not saved artifact evidence and must not be treated as resumable shared revisions. Legacy records remain readable without inventing missing attribution.

## Check freshness and interviewer boundaries

Browser check integrity and freshness are separate. Valid historical checks retain their exact artifact hash, check identity and supported version syntax through load and restore even after a curriculum suite changes. New browser submissions must match the current suite. `GET /api/practice` supplies a dynamic `browserTestVersions` map; it is response metadata and is excluded from encrypted practice state. A missing current version is treated as stale. A matching version establishes suite currency only, not independently verified execution or correctness.

Restricted-container check records retain their reported environment; current runner currency is **unverified**. This implementation and its synthetic tests do not establish that a native runner actually executed. The interviewer must never claim it ran code or independently verified candidate results.

Model requests contain bounded excerpts: up to 5,000 code characters, 3,000 written characters, 1,000 note characters, 12 nodes, 30 edges and the last three matching checks, with up to 20 results per check. Excerpt markers identify omitted content/checks/results. The full saved viewer does not imply the model inspected every part of an artifact.

Artifact prompts require revision number/hash-prefix citations, distinguish candidate claims from visible evidence, and forbid claims about unseen edits or observed improvements without supplied evidence. The active strict coaching embargo remains in force: attachment, revision sharing and check refresh do not unlock teaching. Artifact interview questions must not provide solutions, hints, teaching examples or code fixes in either mode.

## Local verification and remaining gates

As of 2026-12-07, `INTERVIEW_API_BASE_URL= npm run check` passed with an initial-bundle warning (approximately 1.07 MB against a 1 MB warning budget). The focused workbench, text-drill, practice, provider and API suite passed: 112 passed, one skipped, zero failures. Independent code review found no confirmed defects.

`INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test` ran 458 tests: 452 passed, four skipped, and two unrelated installed local voice tests failed before execution because macOS denied their nested `sandbox-exec` setup (`sandbox_apply: Operation not permitted`). Automatic approval review timed out on both permitted attempts to run those tests outside the outer sandbox. The full suite therefore remains partially blocked by the execution environment; no sandbox protection was removed or test assertion weakened.

`tests/deep-dive-browser.mjs` passed local synthetic code/text/diagram flows at desktop and 320 px widths without media or external requests. The fixtures prove state transitions and displayed provenance. They do not establish hosted-release behavior, live-model quality, native-runner execution, or human assistive-technology usability. Those evaluations remain separate acceptance gates.

All verification for this slice used local synthetic data. The project's no-charge provider guardrails remain binding: no billing enablement, paid fallback, quota overrun, or Oracle account upgrade is authorized by these workflows.
