# P1 implementation — December 4, 2026

This continuation implements the local gaps confirmed by the prior audit, preserving the existing anchored assessment and workbench work. Pending P1 items remain unchecked where their acceptance requires live media, intended candidates, a controlled study, or authenticated hosted verification.

## Implemented behavior

- Discovery chooses the next missing profile detail using saved facts. The explicit diagnostic action requires profile confirmation, starts the real diagnostic, and refreshes the existing budgeted plan after answers/corrections. Draft tutor text survives refresh.
- Latest tutor/profile responses authoritatively clear obsolete suggestions and citations, including empty results.
- Tutor generation snapshots profile, task, interview/check, artifact/check and story state. Changes reject the result before any conversation, task, profile proposal or replay entry is persisted; candidate work remains saved.
- Tutor prerequisites consistently identify existing saved tasks. Replacing pristine tasks cannot leave a proposed dependency pointing at a deleted task.
- Memory prioritizes evidenced prerequisite gaps and stays within 32,000 serialized UTF-8 bytes. Character counts are measured, not model-token counts. A source-hash cache was benchmarked and rejected; see [measurement](p1-memory-measurement.md).
- Newly posted referenced outcome metadata must match one current owner assessment. Unknown/foreign, stale, corrected and conflicting references fail. Events remain labeled candidate-reported; elapsed time, usefulness, novelty/delay and unlinked/imported events do not become verified learning measurements.
- The workbench lets candidates edit, save and assess exact code revisions, then explicitly attach a selected owner-scoped snapshot and its checks to an interview. Drafts and audio are cleared on sign-out; the workbench does not broadcast the candidate's desktop.
- Interview candidates can wait or repeat the current question without creating an assessment or exercise payload. Consent-based answer audio playback is browser-session-only and is cleared on withdrawal, close, sign-out or page exit.
- The outcome panel loads source-backed measurement rows only while research consent is enabled. A local foreground-time estimate counts focused-tab time during an active interview or open exercise/check, pauses otherwise, and is sent only when the candidate saves a report. Rows exclude answer text and state `studyEvidence=false`.

## Deterministic scenario matrix v1

These local fixtures test contracts and state transitions. They do not establish that a real model chooses a good teaching action or that candidates learn faster.

- Planner/tutor: `tests/p1-learning.test.ts` covers zero-task explanations, queue preservation, request replay, untrusted replacement requests, prerequisite scheduling, source relevance and bounded memory.
- Tutor/evidence: `tests/p1-actions.test.ts` covers stale artifacts, new checks, changed stories, canonical prerequisite IDs and replacement rejection without partial mutation.
- Interviewer: `tests/p1-actions.test.ts` covers wait/repeat without assessment or teaching-exercise payloads; `tests/api.test.ts` covers configured interviewer behavior and stale profiles/evidence.
- Workbench and audio lifecycle: `tests/p1-workbench.test.ts` and `tests/p1-media-browser.mjs` cover editable revision save/share, answer controls, opt-in playback and cleanup.
- Evaluator: `tests/diagnostics.test.ts` and `tests/scoring.test.ts` reject missing, unknown, duplicate or unsupported anchored dimensions and retain candidate-quote requirements.
- Outcome capture: `tests/practice.test.ts` covers owner references, matching one assessment, correction invalidation, stale goals and consent; `tests/p1-media-browser.mjs` covers the local timer, manual report override and consent-gated measurement panel.
- Client: `tests/frontend-regressions.mjs` covers discovery → profile confirmation → real diagnostic, suggestion clearing, corrections and plan refresh without draft loss.

## Verification

`INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: 201 passed, 2 platform/opt-in skips. `npm run check`, `npm run build:web`, frontend regressions, adaptive browser, all seven auth-loading scenarios, P0 and P1 media/workbench fixtures, speech browser, static preview, browser smoke and `git diff --check` pass. The P1 media fixture also verifies timer accrual/pause, manual minute override, read-only measurement refresh and consent deletion. Browser fixtures run on loopback with deterministic responses; no live provider inference, OAuth, real-device capture, deployment or production changes were performed.

## Remaining acceptance gates

MC-12/13/14 still need real spoken extraction, diagnostic usefulness and versioned model-behavior evaluation. MC-18 needs candidate evaluation and stronger isolated execution evidence; no desktop broadcast is implemented. MC-20 still needs semantic hint-leak and real conversational/timing evaluation. MC-22/23 need representative model-token measurement, memory usefulness, calibrated confidence and adversarial model evaluation. MC-24 needs real-device and intended-user validation of transcription accuracy, timing and cue usefulness. MC-25 requires actual participants, independent held-out and delayed assessments, blinded rubric review and sample/attrition analysis; no learning-advantage claim is supported. The hosted P1 requires verification of the current deployed revision, authenticated callback/allowlist and persistence within verified free provider limits. No new hosted release was made by this continuation.

The [versioned behavior replay tool](p1-behavior-evaluation.md) now exports 14 production prompts and evaluates recorded responses with separate contract and human-review results. Hashes bind captures to exact prompts, expectations and review criteria. It closes the missing offline evaluation mechanism; actual model captures and semantic review remain outstanding. No fixture result is represented as model-quality evidence.

## Typed workbench follow-up — December 4, 2026

Generated and general tasks now offer explicit written-answer, code and system-sketch editors. Switching editors retains draft content; the existing encrypted work envelope restores the selected editor and all saved drafts after reload. Existing browser and container exercises retain their execution controls; general code has no runnable test environment. Empty diagrams, including notes-only sketches, do not block saving a written/code revision; notes remain in the saved draft until components are added.

The UI and review API share authored competency resolution. Selected role-pack library work samples retain their mappings after saving creates a `source: library` task, after hydration, and after assessment refresh. Explicit generated task identities take precedence; missing or ambiguous mappings do not produce an arbitrary assessment button. The API rejects a different selected-role rubric for a mapped sample. Shared diagrams display their connections and architecture notes as candidate text, along with the saved revision hash.

`tests/p1-workbench-types.test.ts` adds 12 resolver/API cases, including the actual library task-save lifecycle, exact diagram/text assessment, foreign ownership, immutable revision checks and interview snapshots. `node tests/p1-workbench-browser.mjs` uses its own disposable loopback fixture to cover generated code/diagram/text authoring, draft switching, encrypted reload, changed revision hashes, notes-only draft handling, mapped library assessment after refresh, shared diagram connections/notes and sign-out. It uses deterministic evaluations and no external services.

Follow-up verification: `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test` **213 passed, 2 expected skips**; `INTERVIEW_API_BASE_URL= npm run check`, `INTERVIEW_API_BASE_URL= npm run build:web`, the new workbench browser fixture, existing frontend regressions, adaptive browser and P1 media browser all pass. Rendered workbench/interview screenshots were inspected. These are local implementation checks; the remaining candidate, model, isolation, real-device, study and hosted-release acceptance gates above remain open. No provider inference, cloud changes or deployment was performed.

## Offline evaluation verification — December 4, 2026

`INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **222 passed, 2 expected skips**. Nine replay-tool tests cover stale suite/prompt/response hashes, missing/duplicate/unknown cases and reviews, production contract rejection, queue changes, anchored score-band failures, fixture labeling, CLI export, malformed input and the 4 MiB bound. Strict TypeScript checking of all three new scripts and `git diff --check` pass. This verification performs no model inference and supplies no real model-quality results.


## Interview timeboxing follow-up — December 4, 2026

Interview generation now receives the selected duration and monotonic saved elapsed time at opening, submission and retry. Production prompts include seconds remaining, identify the clock as candidate-reported session time, and use it for pacing without treating speed as competence. Diagnostic and retrieval callers can still omit interview timing.

Explicit timeboxed pressure completes at the saved duration boundary after validating and saving the current answer's assessment, even when the model asks another question. It does not cut off, submit or discard an unfinished typed/spoken answer. Failed, cancelled or invalid assessments retain the answer and clock for the existing same-answer retry. Standard/relaxed pressure keeps advisory pacing. Resuming restores the saved duration, and legacy sessions default to standard pressure instead of inheriting a previous round's settings. Setup explains the boundary; the live round shows a countdown and the final-answer instruction.

Verification: `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test` **230 passed, 2 expected skips**. Eight `tests/p1-timing.test.ts` cases cover prompt bounds/optional timing, monotonic propagation, exact boundary, pressure isolation, keyed replay, provider/validation failure and cancellation recovery. `npm run check` passes. `node tests/p1-timing-browser.mjs` uses a disposable in-memory loopback fixture to verify the saved duration, visible countdown, retained final draft, completion and legacy-session settings. The existing P1 media browser regression also passes, and the timebox screenshot was inspected. `git diff --check` passes. No live inference, microphone capture, hosted change or provider charge is involved. These implementation checks leave the real conversational/timing evaluation gate open.
