# MC-04 / MC-11 verification — December 7, 2026

## Scope and release decision

MC-04 is partially implemented and MC-11 remains open. Local deterministic checks establish the rendered participant and recovery behavior; they do not establish a physical-device or hosted release pass. Do not check off either acceptance item from these fixtures.

The implementation is isolated from the concurrently edited workspace on `codex/mc04-11-visible-interviewer`, based on `13c8f355e455e99b3ab232241fb06fc2a3085ff9`. It adds an original disclosed canvas/video avatar, actual rendered-output RMS motion, audio-only choice, reduced-motion and lifecycle cleanup. Guided device voice retains a static portrait with actual playback status. See `interviewer-assets.md` for asset/voice provenance and storage boundaries.

## Automated evidence

The isolated checkout has its own dependencies installed from the existing npm cache. Checks use loopback fixtures, in-memory data and synthetic media unless explicitly stated otherwise; no `.env`, provider inference, cloud provisioning or model download is used.

- `npm test`: 414 total, 407 passed, 7 skipped, 0 failed. Skips cover three unavailable installed speech/model assets in the isolated checkout, optional container/native integrations and Windows-only cleanup on macOS. Optional native integrations are not established by these skips.
- `npm run check` and `npm run build`: server TypeScript and production Angular build passed. Initial bundle is approximately 1.05 MB, above the existing 1 MB warning and below the 2 MB error threshold.
- A supplemental run of `tests/live-voice-worker.test.ts` against the already installed local asset paths passed **6/6 with no skips**. Only the asset-path references were redirected in a temporary copy; the isolated worker source was unchanged. This covers the real installed VAD, MLX rolling cache and SentencePiece checks skipped by the asset-free suite, without loading the multi-GB voice model. It does not prove a conversation.
- Focused live-call/worklet regressions passed: rendered levels, invalid/stale output, quiet/interrupt/disconnect reset and microphone/queued-audio exclusion.
- `node tests/interviewer-visual-browser.mjs` passed with real canvas-captured video and decoded-pixel checks. Audio, microphone, WebSocket and API behavior are fixtures. It checks preparation/failure/retry, output amplitude, selected audio-only behavior, reduced motion, pagehide/pageshow, reconnect, end/report/sign-out cleanup and 320/390 px viewports.

- Full browser validation passed **24/24 suites**, with no failures or timeouts. This includes the dedicated visual test, media faults/recovery, authentication/loading, adaptive/report/practice, controls, layouts, and startup/loading checks.
- The nine initial browser failures also reproduced on clean base `13c8f35`. Their obsolete setup, disclosure/copy and screenshot synchronization expectations were repaired; existing assertions were retained or updated for the same behavior. Independent source review found no remaining issues.

Final local gate logs and individual browser results are retained in the isolated checkout. Local detailed logs are in `output/qa/mc04-11/`; dedicated screenshots and JSON are in `output/mc04-11/interviewer-visual/`. They are QA artifacts, not a retained candidate recording.

## Physical-device run

The selected setup is this Mac on macOS 27.2.1 with Google Chrome 158.0.8127.108, using existing locally installed PersonaPlex MLX assets and the NATF1 voice. A temporary loopback companion uses an in-memory workspace, disables external text/model providers, and reuses installed assets without copying credentials. No model download or external inference is used.

Opening a fresh native Chrome window and retrying resolved the earlier `noWindowsAvailable`, hidden-document and stale-window observations. The current incognito window unlocks and navigates the local workspace correctly. Chrome's “Allow this time” prompt selected the physical MacBook Pro Microphone. The native call showed the recording indicator and an original rendered portrait. Read-only video diagnostics showed a visible document, `paused: false`, `readyState: 4`, 640 × 340 dimensions, a live unmuted video track and advancing playback time. A separate Playwright-owned Chrome profile had returned `NotAllowedError: Permission denied by system`; that result is specific to that profile/process and is not the current native-window blocker.

A three-second real microphone diagnostic used a running 24 kHz AudioContext with echo cancellation enabled. Its 150 RMS samples had minimum 0, mean 0.002460255850136305 and maximum 0.012092847180116974. Cleanup ended the track, closed the context and removed Chrome's recording indicator. No audio file was recorded.

A separate speaker-to-microphone diagnostic played the synthetic reference “I would profile the slow query, inspect its execution plan, then test a targeted index” using the installed on-device Daniel voice (`localService: true`). Device labels identified the default MacBook Pro Speakers and physical built-in microphone. With capture processing disabled for this diagnostic only, baseline RMS mean was 0.0022703839272129574 (60 samples); during speech it was 0.025428177688795687 (313 samples), with maximum 0.059017104880701936. This rise supports a physical acoustic path. Speech-start event delay was 2.4 ms and utterance event duration 6260.6 ms; these are browser TTS event timings, not acoustic first-audio latency or Maya synchronization measurements. Tracks ended, the context closed and the speech queue was empty afterward. No recording was retained.

The first actual Maya call exposed a separate preparation timeout. Two authenticated loopback WebSocket probes timed out at 30.005 and 30.006 seconds before receiving ready. Samples of the existing worker at eight and twenty seconds showed active MLX GPU evaluation. A bounded diagnostic extending only the server preparation timer allowed the same loaded worker and unchanged synthetic interview to reach ready in **30.340 seconds**. It sent zero PCM frames, restored the original timer, closed the inspector and revoked its own token; the interview retained zero turns and zero elapsed seconds. This establishes a deadline mismatch for this setup, not a successful conversation.

The bounded fix shares a 60-second preparation deadline between server and client, with a further five-second client transport margin. Four mock-clock regressions prove readiness after 30.340 seconds, cancellation of the watchdog, exact deadline failure and cleanup/late-ready rejection. A fresh build and restarted test companion then connected the actual native Chrome call successfully.

The live call captured the installed Daniel voice acoustically through the physical microphone using the normal app audio path. The reference was “I would profile the slow query, inspect its execution plan, then test a targeted index.” The saved candidate caption was “i would pro farer slow query inspect its execution plan then tester targeted ex”. Lowercased punctuation-free word edit distance is 5/15 (33.3% WER) for this single synthetic acoustic sample; it is not a human recognition benchmark. The first matching partial candidate caption appeared about 1.801 seconds after test dispatch; this is a DOM observation, not end-to-end latency. During a 35-second observation, 350 avatar samples ranged from 0 to 1, with 124 nonzero mouth levels, while the native model generated output.

The conversation gate **failed**: Maya initially said “Hello, thank you for calling UNTRUSTEDINTERVIEWBRIFF” and later read instructions such as “The first question should be a clear question that asks for a mechanism” rather than producing a proper answer-dependent follow-up. The synthetic interview record confirms both the generated utterances and candidate caption. Mute showed “Microphone muted”; Pause showed “Call paused” and “Maya is quiet”, reset mouth level to zero, stopped elapsed time at 97 seconds and removed Chrome’s recording indicator. The static avatar video track remained live while paused; the local reference speech queue was empty. No audio/video recording was retained.

**Result: physical transport and partial recovery observed; conversational acceptance failed and remains open.** Actual native model output, acoustic candidate capture, caption errors and output-driven avatar motion were observed without fake media or visibility overrides. A correct question/follow-up, intelligibility, measured acoustic synchronization and interruption timing still need validation. No Android device was connected; no iOS/mobile run was established. Structured observations are in `output/mc04-11/physical-device/evidence.json`; detailed local diagnostics remain under ignored `output/qa/mc04-11/`.

The actual-device gate requires a consented local demonstration with a real spoken answer and answer-dependent follow-up; normal thinking pauses; deliberate interruption; reconnect without duplicate turns; and stop/sign-out track cleanup. Record first-audio and interruption milliseconds from observable audio, audible/visible sync, recognition mistakes against the spoken reference, exact OS/browser/model/voice and any echo issue. Use synthetic candidate information. Do not save a candidate recording without an explicit retention choice.

## Hosted audit

A read-only Vercel audit found the production alias `personalinterviewer.vercel.app` on deployment `dpl_FKAfanpeg3VuRGArVvYZ3z8h1Y6y`, a December 2 CLI deployment. Its metadata does not bind it to the MC-04/11 Git revision. An older ready shell is not evidence that this implementation is released.

The connected project was reported on Hobby, but current billing state, remaining usage and applicable free quotas were not established. Billing lookup returned `costs_not_found`; it did not prove zero spend. An authenticated direct API attempt returned 403. No deploy, provider workload, OAuth login, capacity/billing change or paid fallback was attempted.

**Result: not verified.** Hosted OAuth, media/provider access, identity consistency, report → targeted practice → independent retest, returning-user persistence/relock, owner isolation, deletion and failure recovery must still pass against the same identified frontend/API revision. Verify account plan, billing state and remaining free capacity before any hosted build/workload. Oracle must remain non-upgraded Free Tier, and no provider charges are authorized.

The review branch explicitly disables its own Vercel Git deployment via `git.deploymentEnabled` in `vercel.json`; other branch behavior is preserved. Pushing the review branch does not authorize a hosted release. No pull request is opened as part of this push.

## Browser support limits

The new avatar is tested in local Playwright Chromium with real canvas/video APIs and simulated media transport. It requires `canvas.captureStream`, manual `CanvasCaptureMediaStreamTrack.requestFrame`, inline muted video and the existing native-call AudioWorklet requirements. Failure leaves an explicit unavailable/static portrait and allows audio to continue. Reduced motion is static by design.

Physical Chrome microphone capture, native model output, acoustic candidate transcription, output-driven avatar motion and mute/pause recovery were observed. The native conversation failed its question/follow-up gate; acoustic synchronization remains unverified. Safari/WebKit, Firefox and actual mobile devices have not been validated for this feature and are not claimed as supported live-media release targets. A narrow viewport screenshot proves layout only, not a mobile device. Existing text/audio-only accommodations remain available subject to their own browser and provider capabilities.
