# Conversation controls and correction recovery

This December 8 follow-up addresses concrete gaps within MC-09/10/20 and CR-02/06/07. It preserves the broader **20 MC / 5 CR** acceptance count.

## Conversation and question identity

The packet selector previously replaced a valid `clarify`, `repeat`, `wait` or `candidate_question` response with the next packet question and changed its action to `ask`. This consumed a question without a substantive candidate answer. Fixed-count drills also counted those exchanges toward their quota.

Conversation exchanges now remain unassessed, keep their action, do not advance packet selection or the fresh-question quota, and do not store a coaching exemplar. Explicit skips still consume a question. The existing explicit timebox still ends a non-drill round at its saved duration boundary after a valid response, preserving the conversation classification without learner evidence. Returning to a skipped question, asking for clarification and skipping again leaves it available for another return; only a substantive returned answer closes it. The client uses the same distinctions for progress and coaching cards.

Candidate-authored and returned questions retain their exact canonical question and source identity. A separate optional `interviewerMessage` records the displayed response with its own immutable action; the turn's mutable outgoing action is not used as prompt provenance. Learn mode can present the provider's response. Strict mode uses fixed neutral acknowledgements for these continuations and sanitizes active-round messages again on projection, including imported records. Reports keep the original question and label the interviewer response separately. Existing archives without this optional field remain valid.

The displayed message reaches transcript rendering and guided readback while the original question remains the assessment/item identity. Model context carries both as separate untrusted fields. This local contract does not establish the usefulness or neutrality of arbitrary model-generated conversation; existing semantic-model acceptance gates remain open.

New or resumed text responses scroll into the room's scrollable content area after Angular renders them. Identical progress refreshes preserve a reader's history position, and stale callbacks cannot move a different or closed room. Page position and keyboard focus stay unchanged.

## Correction and microphone state

After a successful transcript-correction save, the client immediately clears the old delivery observations, learner-evidence cache and recap error before refreshing dependent data. A failed refresh can no longer leave those observations displayed against a superseded transcript. A rejected save preserves the prior observations.

The visible thinking-time label now says the **interviewer** is paused. Native thinking time pauses interviewer playback while microphone capture can continue, so the former “microphone paused” label was inaccurate.

## Verification limits

Focused API tests use injected evaluators and in-memory encrypted storage; client tests execute the actual component methods with synthetic state. Browser checks use local fixtures and block external services and physical devices. These checks do not establish physical audio quality, accessibility conformance, calibrated grading, independent domain review, candidate learning benefit or hosted-release acceptance. No provider inference, participant outreach or cloud change is part of this follow-up.

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **674 total, 663 passed, 11 skipped, zero failures**. Skips cover opt-in installed-runtime/device/container and platform integration paths.
- `INTERVIEW_API_BASE_URL= npm run build`: frontend build and server compilation passed. The initial bundle remains approximately 1.30 MB, **300.11 kB** over the 1 MB warning budget.
- `node tests/text-drill-browser.mjs`: local Chromium passed at 320px, including keyboard setup, saved-target identity, draft/failure recovery, clarification exposed through all clipping ancestors and the browser viewport after reload, unchanged quotas/coaching, repeated skip/return, candidate packets in learn/strict modes, saved reports and text correction. The fixture makes zero media calls and blocks external services.
- Independent diff review found no unresolved actionable defect; `git diff --check` passed.
