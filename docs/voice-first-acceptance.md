# Voice-first acceptance checkpoint — December 6, 2026

The full outcome is not marked complete. The goal runtime was previously paused; its tools are unavailable in the latest continuation, so no runtime-state change is claimed. Local implementation and deterministic checks establish the behaviors below; real candidate speech and hosted operation still require direct evidence. Existing uncommitted work was preserved. No deployment, paid inference, cloud-resource or billing change was performed in the latest continuation.

## Current behavior

- The interview starts by speaking a question, then records the candidate answer and sends it after a quiet pause. The primary room has no typing composer. An ordinary microphone pause keeps it a voice interview.
- A voice error exposes typing; **Voice isn’t working** explicitly settles capture before allowing typing. Failed untranscribed audio must be retried or explicitly discarded. Restoring voice hides the composer and preserves the draft. Answer submission, retries and skip continue to the appropriate spoken question.
- Spoken onboarding supports explicit English dates and whole hours (for example “March fifteenth twenty twenty seven” and “five hours a week”). Profile confirmation remains explicit.
- Device voice discovery waits for asynchronously loaded local English voices. Playback failure or pausing before a question finishes keeps that question pending for replay. Explicit interruption starts listening. Repeat replays without creating an answer or score. Pause/save and repeat controls cannot race a new microphone start.
- Hosted transcription uses the existing authenticated companion only after explicit audio-transfer consent. Consent alone does not start capture. Withdrawal stops interview, introduction, tutor and legacy manual capture and aborts pending transcription. No browser-vendor recognition service starts automatically. Consent resets on round close/new setup/sign-out and is not persisted.
- Whisper non-speech marker-only lines are removed. A marker-only result becomes empty; ordinary bracketed prose is retained.
- History, Progress and reports distinguish valid answer feedback from a comparable round score. Unrelated answer scores are not averaged into an unsupported round score.
- Panel stage discard clears its active binding atomically. Completed linked stages cannot be individually deleted into broken references. Handoffs retain only exact supported rubric dimensions for the applicable role and competency.
- Each supported competency has at least two original scenario prompts. Repeated-bank exposure remains explicit; this small bank does not demonstrate generalization. The assignment’s general interview shortcut is labeled as general practice; it does not claim to target the clicked task.

## Local proof

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: 318 tests, **315 passed, 3 skipped, 0 failed**. Skips are optional integration/platform gates, not passes.
- `npm run build`: Angular build, server TypeScript compilation, runtime configuration generation passed. `git diff --check` passed.
- Browser suites exercised: voice-first, P0 media, P1 media, browser smoke, frontend regressions, static preview, speech, adaptive, auth loading, interviewer home, UI/UX, timing, workbench, P2 toolkit, panels, recipient review, custom controls. Each uses isolated fixture accounts/vaults and injected AI outputs. All suites passed individually after adapting assertions to the current voice-first behavior.
- Voice-first browser coverage includes a fully spoken introduction, automatic interview turns, no composer during healthy voice, explicit fallback, permission denial and recovery, retained drafts, repeat, hosted consent and withdrawal, tutor consent, pause-save races, skip, reduced motion, and desktop/320px/390px/short-landscape geometry.
- Engine regression tests cover late voice discovery, playback failure, unheard-question replay, late microphone grants, interrupted output, failed clips, repeated interruption and repeat without submission.
- `INTERVIEW_NATIVE_SPEECH_INTEGRATION=1 node --import tsx --test tests/speech.test.ts`: **7/7 passed**, including real sandboxed silence transcription, private-file access denial and temporary-file cleanup.
- Independent review passed 39 focused tests and a separate held-Repeat/Pause browser race check, with no remaining actionable findings in the reviewed consent/lifecycle scope.
- Native local speech probe: generated an English sentence with macOS `say`, submitted the actual audio to the authenticated sandboxed transcription API using an in-memory vault, and received the sentence from installed Whisper/ffmpeg. No model provider was invoked. This proves the local parser execution path for generated audio, not real microphone recognition accuracy.

## Resumed continuation — December 6, 2026

The three reproduced defects left at the last interruption are fixed:

- Long answers continue across 55-second recorder segments on the same microphone stream. Final transcription joins the clips in order, and only silence submits the answer. A ten-minute continuous-capture safety bound pauses with the draft retained. Initial silent segments are discarded. Restart failure retains completed clips and discloses that the unfinished clip may be incomplete.
- Transcription retry retains a requested pause and retries only remaining clips without duplicating successful text. An empty retry retains its audio. Pause/stop during asynchronous recorder rotation or finalization cannot trigger an unintended submission or recorder restart.
- Model-classified repeat, wait, clarification and candidate-question turns remain in conversation history, without consuming the 20 substantive-answer limit or generating learner evidence. Keyed retries, strict-mode evidence, timebox completion and backup validation have regression coverage.

Current verification for the resumed changes:

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **332 tests, 328 passed, 4 skipped, 0 failed**. The additional skip is the explicit native browser-recorder integration gate.
- `npm run build` and `git diff --check` passed.
- **23 spoken-engine regressions** passed, including a synthetic answer over 110 seconds, empty retries, initial silence, recorder restart failure and asynchronous stop/pause races. **28 API tests** passed.
- `INTERVIEW_NATIVE_SPEECH_INTEGRATION=1 node --import tsx --test tests/speech-recorder.test.ts`: **1/1 passed**. Generated speech was played into Chromium WebAudio and captured by two actual MediaRecorder instances using the same stream. Both independently encoded clips transcribed to the expected sentence through the authenticated in-memory companion and sandboxed local Whisper. No live model provider or cloud service was used. This proves browser audio-container compatibility; it does not prove a real candidate microphone or acoustic conditions.
- The voice-first browser fixture passed against the final build. The earlier 17-suite pass above remains historical evidence, not a claim that every suite was rerun in this continuation.

## Voice-first home, tutor and practice continuation — December 6, 2026

- Today is an interview launch surface. Confirmed candidates see voice round and tutor actions, without a home chat composer. Missing-profile discovery stays with the tutor and requires explicit review/save before it changes the profile.
- The tutor speaks its reply, listens, transcribes after a quiet pause, sends the answer and speaks again. Captions and history are secondary. Typing appears only when voice is unavailable or explicitly reported broken. Starting with a drafted practice prompt sends that prompt before speaking the tutor response.
- Recall and diagnostic practice speak the question and read the captured transcript back. Capturing or reading speech does not assess it. The candidate must confirm the transcript or explicitly save it as uncertain. A failed clear-transcript submission followed by uncertain submission preserves the latter uncertainty and assistance metadata. Corrections remain explicit.
- Finishing a voice round reads a bounded debrief drawn from grounded saved feedback. Playback-only debrief/readback never opens the microphone. Unsupported round averages, control exchanges, skipped answers and low-confidence feedback cannot become spoken score claims.
- Navigation, browser Back, sign-out and consent withdrawal stop owned capture/playback and abort pending requests. Late microphone grants are disposed; held task/plan refreshes cannot keep a cancelled startup stream alive. Legacy dictation and continuous tutor capture cannot overlap. Transcript correction stops stale report speech and invalidates its previous assessment.
- Shared substantive-answer counting excludes conversational repeat, wait, clarification and candidate-question exchanges consistently in server progression, scoring and client counters.

Final local verification for this continuation:

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **346 tests, 342 passed, 4 skipped, 0 failed**. Optional native/platform integration skips remain explicit.
- `npm run build` passed Angular compilation, runtime configuration generation and server TypeScript compilation. The final production build completed at **2026-12-06T03:23:17.797Z**. Subsequent changes were documentation and regression-test adaptations. `git diff --check` passed.
- **All 19 browser suites passed individually against that production build:** voice-first, spoken tutor, spoken practice/debrief, browser smoke, frontend regressions, static preview, speech, adaptive, auth loading, interviewer home, UI/UX, P0 media, P1 media, timing, workbench, toolkit, panels, recipient review and custom controls. Tests use isolated fixture accounts, synthetic speech devices and injected AI outputs; they do not prove live provider behavior.
- **26 spoken-engine regressions** passed. New coverage includes playback-only readback, complete answer/readback progression and preventing an inactive voice loop from cancelling another loop's speech.
- Spoken tutor/practice browser coverage includes automatic turn cycles, explicit fallback, denial/recovery, retained clips, correction, transcript confirmation, uncertain saves, readback without auto-assessment, automatic debrief, stale speech cancellation, pending-start cleanup, dictation exclusion, navigation/sign-out/consent cleanup, late permissions and 320px/390px layouts.
- The real local Whisper and actual Chromium MediaRecorder integration results above remain separate native evidence from the earlier continuation. They were not reclassified as real candidate microphone or live AI evidence.

## Requirements still awaiting direct evidence

- A real candidate must complete an interview aloud on the intended browser/device, confirming permission, speaker audibility, caption accuracy, silence timing, interruption, background noise and recovery. Synthetic streams and generated audio do not prove those qualities.
- Live AI needs human review for relevance, follow-up realism, respectful persona, factual correctness, grounded feedback and useful debriefs across the intended role. Readiness checks do not prove generation or zero cost. Under project rules, make no provider request until the current plan, free eligibility and remaining limits are verified; use a local/free alternative if uncertain.
- Hosted operation needs its existing plan/quotas verified before external changes or paid-risk tests. Then verify authenticated saved-record persistence after relock, allowlist behavior, real transcription and backup/volume recovery on the actual deployment. Local fixtures do not establish hosted behavior. Oracle must remain non-upgraded Free Tier; no paid fallback or capacity change.
- Accessibility requires real keyboard/assistive-technology evaluation in addition to existing automated focus, labels, geometry and reduced-motion checks.

No completion claim is made for the full goal until these acceptance requirements have current evidence.

## Reported live startup failure — December 6, 2026

The earlier browser-suite passes used injected AI responses. A subsequent real local test exposed an authentication failure; they did not establish a working live model connection.

- The interview companion used the explicitly configured Codex/Xingchi loopback proxy without credentials. The proxy process had no upstream credential of its own. The companion now has the existing endpoint-specific API key and supplemental actor authorization configured in ignored private `.env`, restricted to owner access. No secret values are logged or included in command arguments or browser responses.
- The adapter supports `INTERVIEW_CODEX_ACTOR_AUTHORIZATION` through a dedicated child environment variable. Configuration validation and isolation tests cover this header. User CLI configuration remains isolated.
- Actual installed Codex CLI requests were captured by an isolated local HTTP fixture: both headers matched the intended credentials. Live requests to the configured service nevertheless returned HTTP 401 `INVALID_API_KEY`. No opening question or follow-up passed. A valid provider credential is required to continue that verification.
- Startup now shows an accessible spinner, elapsed waiting time, guidance after 15/45 seconds, Cancel startup, and a direct connection-recovery action. Readiness is labelled as configuration, with a live connection checked when starting. Client cancellation preserves setup and prevents stale results from activating a room; an already-created server session remains available in Interviews.
- A structured Codex 401/invalid-key transport error stops the child promptly instead of waiting through five retries. Assistant answer text and ordinary transient network errors do not trigger that behavior. The installed CLI against a local 401 fixture made exactly one request and failed in 66 ms; this is local transport evidence, not live model success.
- Final build passed at 2026-12-06T04:05:24.387Z. Final unit/API run: **349 tests, 345 passed, 4 skipped, 0 failed**. Provider tests: **42 passed, 1 platform skip**. Startup browser regression passed delayed guidance, cancellation, stale responses, failure/retry, connection recovery, mobile and reduced motion. `git diff --check` passed.
- The built local companion was restarted on `127.0.0.1:4317`. Oracle, cloud resources and billing settings were not changed. The user authorized testing with their existing unlimited Xingchi access; the observed authentication rejection remains unresolved.


## Xingchi credential mismatch resolved — December 6, 2026

The failed 401 checkpoint above is superseded. The working Codex provider configuration contains an `experimental_bearer_token` that differs from the key in its saved login file. The earlier companion setup used the saved login key; that was the wrong effective credential for this provider. Only the working provider token was copied into the ignored, owner-only `.env` endpoint credential. Normal Codex configuration and the shared proxy were not changed.

- Both `https://api.xingchiapi.com/v1/models` and `http://127.0.0.1:8789/v1/models` returned **200** with the effective provider credential and listed `gpt-6.1-sol`.
- The companion uses `http://127.0.0.1:8789/v1`, model `gpt-6.1-sol`, and the matching `/models` catalog. New `INTERVIEW_CODEX_MODEL_CATALOG_URL` support passes the explicit setting to the isolated Codex CLI, with validation requiring the same origin as the inference endpoint. Credentials remain in the child environment, outside arguments and browser responses.
- **`npm run test:ai -- codex` passed with real Xingchi inference:** generated opening, contextual follow-up, grounded answer assessment, completed report, tutor response, and persisted practice tasks. It used a synthetic candidate and an in-memory vault; the user's saved workspace was not modified. The verification fixture now supplies a valid weekly study-hours value explicitly.
- The user confirmed existing unlimited Xingchi access and authorized these requests. No credits were purchased, billing enabled, account tiers changed, cloud resources changed, or Oracle actions taken.

- **`npm run test:voice:live` passed after the final fix:** a real Xingchi opening and contextual follow-up ran through the production browser UI, native Chromium MediaRecorder, actual local Whisper transcription, automatic quiet-pause submission, hidden typing, and microphone cleanup. The microphone input was generated speech; speech-synthesis playback was simulated. Physical microphone recognition and speaker audibility remain unverified.
- The native run reproduced Whisper emitting repeated `[no audio]` marker-only lines. Transcript cleanup now removes those lines while preserving candidate prose that mentions the marker. A focused regression reproduced the failure before the patch; the final browser run submitted the spoken answer without these artifacts.
- Final verification: **351 tests, 347 passed, 4 optional native/platform skips, 0 failed**; production build completed at **2026-12-06T07:23:02.017Z**; `git diff --check` passed. Previous 19 mocked browser-suite results remain historical; they were not all rerun here.

## Live Antigravity Hydrogen — December 6, 2026

- The installed Antigravity CLI listed Gemini 4 Hydrogen and confirmed remaining baseline quota for the signed-in account. The companion now links the macOS login Keychain into its temporary home, uses the signed-in model service when no Gemini API key is configured, and starts headless stream mode without `--print`. AI credit overages are disabled. The private companion configuration pins `gemini-4-hydrogen-low` for Antigravity.
- Live AI verification with a synthetic candidate passed: opening question, follow-up tied to the answer, quoted assessment evidence, completed report, tutor response, and saved practice task. The verification used an in-memory vault.
- Live browser verification selected Antigravity through the normal interview setup. The opening and follow-up came from Hydrogen; Chromium recorded generated speech, local Whisper transcribed it, a quiet pause submitted one answer, typing stayed hidden, and pausing stopped the microphone tracks. Playback was simulated; physical microphone and speaker checks remain open.
- Production build passed at **2026-12-06T07:33:03.467Z**. Unit/API run: **352 tests, 348 passed, 4 optional native/platform skips, 0 failed**. The updated companion was restarted on `127.0.0.1:4317`; frontend and API health returned HTTP 200. No billing changes were made.

## Native startup recovery and current-tree audit — December 6, 2026

The current tree already contained the long-answer, retained-pause retry and conversational-answer counting fixes. A fresh 60-test focused run verified those paths instead of reapplying the historical patches.

- Reproduced missing recovery before a room existed: unavailable local live voice rejected startup, but there was no explicit way to begin typing. The setup now reveals **Voice isn’t working · use typing** only after a startup error. It requires a ready AI provider, retains the chosen round and mode, creates an explicitly typed session, and never requests a microphone. Ordinary startup still attempts voice and never silently substitutes typing. Returning to the same voice call remains available through existing call controls.
- API regression failed before the patch because `liveVoice: false` was rejected. Explicit typing startup now preserves that flag, obtains a fixture-generated opening, accepts answers, and leaves existing guided startup unchanged.
- Native call lifecycle tests exercise the actual client class with synthetic audio/socket objects: late permission after cancellation disposes the stream without opening a socket; repeated ready events create only one capture worklet; mute disables microphone tracks; stopped callbacks cannot restart capture.
- Reproduced malformed live events throwing on `null` and leaving the microphone active. Event-shape validation now shuts down capture and playback and presents a reconnect error for malformed messages, including invalid caption/activity payloads.
- Removed duplicate AI-settings actions after startup errors.

Current local proof:

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **378 tests, 374 passed, 4 skipped, 0 failed**.
- `npm run build`: production frontend and server compilation passed.
- `INTERVIEW_NATIVE_SPEECH_INTEGRATION=1 node --import tsx --test tests/speech-recorder.test.ts tests/speech.test.ts`: **9/9 passed**, including actual Chromium recording, sandboxed local Whisper, private-file denial and temporary-file cleanup. Audio is generated, not a physical candidate microphone.
- `node tests/simple-experience-browser.mjs`: passed guest boundaries, private setup, failure-only typing recovery, provider gating, zero microphone requests during recovery, answer progression, pause/reload, persisted reports, keyboard disclosures and responsive layouts.
- `node tests/voice-first-browser.mjs`: passed the explicitly selected **guided work-sample** voice flow and hosted-consent fixture. This suite no longer claims to test the native duplex call; that path uses the focused native-client tests above. The earlier suites assumed the old default transcript flow and failed against the new native default before their setup assertions were corrected.

No provider inference, native-model installation, cloud change, production restart or billing change was performed. Earlier live-provider successes are historical evidence, not fresh quota checks or fresh inference results. Physical microphone/speaker usability, live interview-quality review and hosted acceptance remain unverified; the full goal is not complete.
