# MC-04 / MC-11 verification — December 7, 2026

## Scope and release decision

MC-04 is partially implemented and MC-11 remains open. Local deterministic checks establish the rendered participant and recovery behavior; they do not establish a physical-device or hosted release pass. Do not check off either acceptance item from these fixtures.

The implementation is isolated from the concurrently edited workspace on `codex/mc04-11-visible-interviewer`, based on `13c8f355e455e99b3ab232241fb06fc2a3085ff9`. It adds an original disclosed canvas/video avatar, actual rendered-output RMS motion, audio-only choice, reduced-motion and lifecycle cleanup. Guided device voice retains a static portrait with actual playback status. See `interviewer-assets.md` for asset/voice provenance and storage boundaries.

## Automated evidence

The isolated checkout has its own dependencies installed from the existing npm cache. Checks use loopback fixtures, in-memory data and synthetic media unless explicitly stated otherwise; no `.env`, provider inference, cloud provisioning or model download is used.

- `npm test`: 410 total, 403 passed, 7 skipped, 0 failed. Skips cover three unavailable installed speech/model assets in the isolated checkout, optional container/native integrations and Windows-only cleanup on macOS. Optional native integrations are not established by these skips.
- `npm run check` and `npm run build`: server TypeScript and production Angular build passed. Initial bundle is approximately 1.05 MB, above the existing 1 MB warning and below the 2 MB error threshold.
- A supplemental run of `tests/live-voice-worker.test.ts` against the already installed local asset paths passed **6/6 with no skips**. Only the asset-path references were redirected in a temporary copy; the isolated worker source was unchanged. This covers the real installed VAD, MLX rolling cache and SentencePiece checks skipped by the asset-free suite, without loading the multi-GB voice model. It does not prove a conversation.
- Focused live-call/worklet regressions passed: rendered levels, invalid/stale output, quiet/interrupt/disconnect reset and microphone/queued-audio exclusion.
- `node tests/interviewer-visual-browser.mjs` passed with real canvas-captured video and decoded-pixel checks. Audio, microphone, WebSocket and API behavior are fixtures. It checks preparation/failure/retry, output amplitude, selected audio-only behavior, reduced motion, pagehide/pageshow, reconnect, end/report/sign-out cleanup and 320/390 px viewports.

- Full browser validation passed **24/24 suites**, with no failures or timeouts. This includes the dedicated visual test, media faults/recovery, authentication/loading, adaptive/report/practice, controls, layouts, and startup/loading checks.
- The nine initial browser failures also reproduced on clean base `13c8f35`. Their obsolete setup, disclosure/copy and screenshot synchronization expectations were repaired; existing assertions were retained or updated for the same behavior. Independent source review found no remaining issues.

Final local gate logs and individual browser results are retained in the isolated checkout. Local detailed logs are in `output/qa/mc04-11/`; dedicated screenshots and JSON are in `output/mc04-11/interviewer-visual/`. They are QA artifacts, not a retained candidate recording.

## Physical-device run

The selected setup is this Mac on macOS 27.2.1 with Google Chrome 158.0.8127.108, using existing locally installed PersonaPlex MLX assets and the NATF1 voice. A temporary loopback companion uses an in-memory workspace, disables external text/model providers, and reuses installed assets without copying credentials. A user-visible Chrome workspace was opened, but native automation repeatedly returned `noWindowsAvailable` before a microphone/speaker call could be demonstrated. The user requested autonomous testing. A fresh Chrome window, hard reload, network-panel inspection and window switching were attempted. Chrome showed stale or black document content while the inspected local scripts/configuration/health requests succeeded; no acoustic result has been recorded. Local speech status reports native `liveVoice: ready`; this is an availability check only.

**Result: not verified.** No physical microphone capture, acoustic speaker output, recognition score, answer-dependent follow-up recording, latency or audio/video sync measurement is claimed. Browser-generated test signals do not substitute for these observations. No Android device was connected; no iOS/mobile run was established.

The actual-device gate requires a consented local demonstration with a real spoken answer and answer-dependent follow-up; normal thinking pauses; deliberate interruption; reconnect without duplicate turns; and stop/sign-out track cleanup. Record first-audio and interruption milliseconds from observable audio, audible/visible sync, recognition mistakes against the spoken reference, exact OS/browser/model/voice and any echo issue. Use synthetic candidate information. Do not save a candidate recording without an explicit retention choice.

## Hosted audit

A read-only Vercel audit found the production alias `personalinterviewer.vercel.app` on deployment `dpl_FKAfanpeg3VuRGArVvYZ3z8h1Y6y`, a December 2 CLI deployment. Its metadata does not bind it to the MC-04/11 Git revision. An older ready shell is not evidence that this implementation is released.

The connected project was reported on Hobby, but current billing state, remaining usage and applicable free quotas were not established. Billing lookup returned `costs_not_found`; it did not prove zero spend. An authenticated direct API attempt returned 403. No deploy, provider workload, OAuth login, capacity/billing change or paid fallback was attempted.

**Result: not verified.** Hosted OAuth, media/provider access, identity consistency, report → targeted practice → independent retest, returning-user persistence/relock, owner isolation, deletion and failure recovery must still pass against the same identified frontend/API revision. Verify account plan, billing state and remaining free capacity before any hosted build/workload. Oracle must remain non-upgraded Free Tier, and no provider charges are authorized.

The review branch explicitly disables its own Vercel Git deployment via `git.deploymentEnabled` in `vercel.json`; other branch behavior is preserved. Pushing the review branch does not authorize a hosted release. No pull request is opened as part of this push.

## Browser support limits

The new avatar is tested in local Playwright Chromium with real canvas/video APIs and simulated media transport. It requires `canvas.captureStream`, manual `CanvasCaptureMediaStreamTrack.requestFrame`, inline muted video and the existing native-call AudioWorklet requirements. Failure leaves an explicit unavailable/static portrait and allows audio to continue. Reduced motion is static by design.

Physical Chrome audio remains unverified. Safari/WebKit, Firefox and actual mobile devices have not been validated for this feature and are not claimed as supported live-media release targets. A narrow viewport screenshot proves layout only, not a mobile device. Existing text/audio-only accommodations remain available subject to their own browser and provider capabilities.
