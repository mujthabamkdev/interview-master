# Quick text drill — CR-02

Implemented locally on December 7, 2026. Choose **Quick text drill** in the existing interview setup, select and review the target context, and choose one to ten questions (five by default). Guided practice and strict mock use the same interview records, provider isolation, role-pack rubrics, quote validation, evidence, encrypted vault and reports as guided voice.

Each session saves the confirmed profile, resume/JD text, selected round and stage. Setup can reuse a frozen snapshot from an earlier text drill and previews the exact role, company, resume and JD before starting. Selecting one restores its round and stage, which remain adjustable. A server-derived SHA-256 target version identifies that context; the source session is preserved separately. Later profile edits or deletion of the source session do not rewrite or prevent continuation of the new drill. Saved targets are owner-scoped and use existing interview records, without a second profile store. The server selects an existing stage-compatible role-pack competency and its rubric when available, without inventing a prior observation. Behavioral drills use behavioral anchors; recruiter screens use the existing freeform assessment because no dedicated screen rubric is mapped. Current learner context is omitted if it no longer matches the saved profile, and unrelated edits cannot invalidate an assessment that did not use that context.

Answers and drafts save before assessment. A failed provider response leaves the answer unscored and retryable, including after reload. A durable `followUpResolved` marker distinguishes a valid unassessed response from a failed follow-up. Retries keep the turn identity. Exact normalized question duplicates from the current drill and five recent drills with the same target version are rejected with an explicit recovery message; this does not detect every paraphrase or prove difficulty equivalence.

Skipping preserves the original skip. After the planned questions, candidates may finish or return to a skipped question. A return appends an attempt linked to the original question and does not consume another fresh-question slot. Repeated request delivery is idempotent, while an explicit new return after another skip creates a new attempt. Returned questions are disclosed as repeats. They retain the same item identity and cannot establish independent mastery within one session.

Coaching exemplars are separate from candidate answers and assessed evidence. Guided practice can show them after an answer or explicit skip. For strict mock, the provider produces that coaching privately; all examples and scored feedback are withheld from the active-session API and UI until explicit completion. Previous examples are never included as candidate evidence in later question prompts. The question count controls the text drill's end; a timebox is pacing guidance. Candidates can finish earlier.

The text path starts and resumes without media capture or speech playback. Its completed report offers the existing supported correction as a typed tutor draft; opening it does not send the message. Saved drills appear in history, and encrypted export/import retains their target version, source-session identity, return links, examples and processing state.

## Local verification

- `node --import tsx --test tests/text-drill.test.ts tests/api.test.ts tests/providers.test.ts tests/learner-evidence.test.ts`: 97 passed, one existing skip, no failures. Includes 14 new drill/prompt regressions covering saved targets, stage-compatible scoring and concurrent profile edits.
- `INTERVIEW_API_BASE_URL= npm run build`: passed, including server compilation.
- `INTERVIEW_API_BASE_URL= npm run check`: passed; Angular reports an initial bundle warning at approximately 1.06 MB against its 1 MB warning budget.
- `node tests/text-drill-browser.mjs`: passed against a disposable in-memory vault and synthetic provider. Covers a two-question guided drill and default five-question strict drill, saved target selection after profile edits, keyboard controls, associated labels, named regions, polite atomic live announcements, 320px reflow, draft/reload/pause, failed-answer reload/retry, skip/return, exact quote evidence, exemplar withholding, saved history/report and a typed correction draft. No mic, camera, screen capture, browser recognition/synthesis, speech generation/transcription, live voice or external traffic occurred. Shared speech-readiness discovery is stubbed locally. Setup and report screenshots were inspected.
- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: 445 passed, four skips, no failures. This final full run used execution outside the outer sandbox so the voice tests could launch their own network-denied Python sandbox. Earlier voice failures and the corrected drill-test fixture failure are superseded by this passing run.
- `git diff --check`: passed.

No live provider request, deployment or cloud change was performed.

## Validation limits

Saved drill snapshots provide selectable target reuse for this feature. CR-01's broader packet editor and candidate-authored question library remain separate work. Human screen-reader testing, other real browsers/devices, and candidate evaluation of question comparability and usefulness remain unverified. Synthetic checks do not establish learning benefit or accessibility conformance.
