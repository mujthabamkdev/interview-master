# Strict feedback, caption boundaries and evidence replay

Checked December 8, 2026. This continuation starts from the tested/pushed `a861990` batch on `codex/remaining-media-controls`. Another chat is integrating the separate MC-04/11 branch; its checkout and merge are left intact. This change addresses concrete MC-03/MC-09/MC-10/MC-20/MC-23 defects found by inspecting the remaining requirements. All 20 MC and five CR acceptance items remain open.

## Strict mock feedback

An active strict mock previously hid only `assessment.status=assessed`. A valid unassessed provider result could contain coaching in `reason` or `nextExercise`, which appeared in answer responses, history and reload. The server now clones the response projection and removes every assessment object, original assessment, exemplar, recap, post-call review and assessment target/evaluator metadata until the round completes. Saved private feedback and exact candidate answers remain in the vault. Learn mode and completed reports retain their existing behavior. Pending/failed work still returns the server's recoverable status and keeps the same answer retryable.

Seven in-memory API regressions cover hostile unassessed prose, supported scored feedback, pending evaluation, rejected response/retry, duplicate submission, GET/history, legacy metadata, immutable vault history, learn mode and explicit strict-drill completion. Review also reproduced data loss when pending-review recovery persisted an active exam's redacted display DTO. Review GET and cancellation now reject the raw active record before projection or mutation. Completed-round restart recovery still preserves assessments and metadata. The tests fail against the prior behavior and pass with these fixes.

This closes the assessment-metadata escape path. Arbitrary provider-authored interviewer question prose and native generated speech remain semantic-policy risks under MC-20/MC-23. A neutral prompt instruction or keyword filter cannot prove that a generated question contains no solution. The further enforceable boundary would render strict actions from approved frozen questions/neutral templates with validated references to the actual candidate answer. That broader behavior change and real-model semantic review remain open.

## Caption context and promised lists

Two independently authored probes exposed implementation defects without loading a voice model:

- Thinking intent used only the latest ASR endpoint: splitting reported speech could create an indefinite hold, while splitting a direct request could lose the hold. Detection now combines bounded contiguous finalized endpoints and requires a complete request at an endpoint boundary. It preserves reported/quoted/negated exclusions, revisions, resumed speech and separate explicit controls. Narrative suffixes such as "The button text is give me a second" do not become requests.
- A promised list treated words as list items. One verbose item could satisfy a promised three-item answer and release early. The guard now requires explicit item separators or populated ordinal clauses and retains its existing bounded fallback. Sentence and ASR boundaries do not alone erase a list promise.

Tests use new minimal pairs, not changes to the saved development/held-out labels or acoustic threshold. These remain bounded English heuristics. ASR punctuation, paraphrase, ambiguous list separators and semantic turn quality are still limited; actual acoustic inference, recognition and physical conversational timing were not retested. The historical 4/10 held-out-caption and 6/12 synthetic-acoustic reports remain recorded failures and are not relabelled as passes.

## Evidence to temporary candidate clips

Report evidence previously focused only the saved transcript. In an open completed-round debrief, selecting an answer now selects its first valid retained candidate clip, paused. Repeated selection resets to that answer; ordinary input refreshes preserve deliberate manual part navigation. Session identity and an existing turn are required, including when two sessions have the same turn ID. Missing, deleted, invalid or unrelated media clears the player and explains unavailability instead of selecting another answer.

The player opens its disclosure and states that the exact quote position is unavailable. It uses browser-decoded duration for manual seeking and invents no word offsets. Split parts retain capture order. Existing withdrawal, closing, expiry and sign-out deletion remain; saved history keeps transcript access and explains that temporary audio was cleared. This does not establish synchronized or durable recording, correction-to-audio alignment, transcription accuracy or MC-10 candidate acceptance.

## Verification

Final product code was checked in `/private/tmp/interview-master-media-release`, a separate checkout of the same branch. Dependencies were installed separately from the existing lockfile with offline cache only; ignored model/vault/configuration files were not copied. Every run uses local in-memory/synthetic/AST fixtures; no model load, inference, physical device, provider API, cloud change or external outreach is performed.

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **646 tests, 635 passed, zero failed, 11 skipped**. The skips retain opt-in integration, unavailable platform/runtime and nested-sandbox limits.
- Focused strict-feedback/post-call tests: **16/16 passed**; endpoint-boundary scenarios: **10/10 passed**; replay helpers: **6/6 passed**. All are included in the full suite.
- `INTERVIEW_API_BASE_URL= npm run build`: frontend and server compilation passed. The **1.29 MB** initial bundle exceeds the 1 MB warning budget by **293.17 kB**.
- `npm run test:e2e`: passed on the final checkout, covering strict interview/private debrief, encrypted save, learning, progress, mobile and lock.
- `node tests/remaining-todo-browser.mjs`: seven grouped synthetic Chromium journey checks passed in the isolated checkout. SHA-256 comparisons confirm that all replay UI, helper and journey files match the final checkout exactly. Coverage includes matching paused clip selection twice, deletion/unavailable recovery, transcript-only history and 320px pointer interaction. The final-checkout journey rerun could not start because loopback permission review timed out twice; this does not replace the recorded passing UI run or prove physical devices.
- Independent final source review found no unresolved defect in the inspected privacy, worker or replay diffs. `git diff --check` passed.

The new branch has its own `git.deploymentEnabled=false` entry in `vercel.json` before push. Existing branch rules remain intact; this push does not request a hosted deployment.
