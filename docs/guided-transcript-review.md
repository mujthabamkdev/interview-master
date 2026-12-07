# Guided speech: review before sending

Checked December 8, 2026. Follow-up to commit `78369cd` on `codex/remaining-media-controls`, addressing an explicit timing/control gap under MC-09 and CR-07. All 20 MC and five CR acceptance items remain open.

## Behavior

Guided voice now offers **Send after a quiet pause** (the existing default) or **Review transcript before sending**. The choice appears before starting and in guided interview details, and stays locked during the active loop. The quiet-pause duration remains separately adjustable. This is an explicit local choice; free-text profile accommodations do not silently change capture behavior.

In review mode, silence finalizes transcription, releases microphone tracks and leaves an editable answer. The candidate can correct the transcript, keep speaking to append to the same draft, or send the reviewed answer explicitly. No answer request is made merely because the pause elapsed. Sending uses the loop's existing turn identity and capture span, including after continuation, rather than the generic typed-answer path.

Confirmation rejects empty/oversized text, unresolved or failed audio, pending transcription, active capture, unheard prompts, stopped sessions and repeated/in-flight attempts. Stop/sign-out generations invalidate late results. Existing retry handling, clip limits, retention consent and automatic submission behavior are preserved.

Native continuous calls have their existing thinking-time and Type controls; this setting is available only for guided voice. It does not add manual transcript submission to native transport or establish recognition accuracy, acoustic timing, browser/device accessibility or candidate usefulness.

The remaining native caption-sync implementation needs a shared caption/PCM timeline and a rendered-audio playhead. Currently native captions display on receipt while the worklet buffers PCM. Synchronization must clear future/stale captions on interruption and reconnect, with synthetic delayed-audio tests and later physical measurements. This overlaps the separate active MC-04/11 integration and remains explicit follow-up work after that integration.

## Local verification

All checks use synthetic media, in-memory storage and local fixtures in `/private/tmp/interview-master-media-release`; no physical microphone/camera, model inference, provider API or cloud change is used.

- `node --import tsx --test tests/local-spoken-interview.test.ts`: **41/41 passed**, including six new review-mode regressions for release/no automatic send, corrected confirmation, continuation, timing/turn identity, unresolved audio, repeated attempts, late callbacks and default-mode reset.
- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **652 total; 641 passed, zero failed, 11 skipped** for existing platform/opt-in/sandbox restrictions.
- `INTERVIEW_API_BASE_URL= npm run build`: frontend and server compilation passed. The **1.30 MB** initial bundle exceeds the existing 1 MB warning budget by **296.53 kB**.
- `npm run test:e2e`: passed, covering strict interview/private debrief, encrypted save, learning, progress, mobile and lock.
- Independent source review found no actionable defect in submission lifecycle, failed-clip guards, mode defaults, edited continuation, turn/timing identity or native-mode gating. `git diff --check` passed.

- `node tests/guided-transcript-review-browser.mjs`: passed in Chromium with synthetic media and no external requests. It covers the automatic default, guided-only setting, active-mode lock and restart selection, silence without a turn request, microphone release, edited continuation, keyboard confirmation once with original turn/audio timing, and controls fitting a 320px viewport. The fixture uses the actual visible interviewer state; early runs were corrected to use the wrapping select label and visible participant instead of a hidden audio-only orb.

Local fixture results do not replace the remaining real-device, semantic, hosted-release or human acceptance gates.
