# MC-03 continuous spoken interviewing — December 7, 2026

The native local call now uses its existing PersonaPlex model and streaming sherpa recognizer throughout the conversation. It requires the installed Apple Silicon voice assets; it does not use a hosted model or a paid fallback. Existing guided work-sample/panel speech remains a separate path.

## Implemented behavior

- Continuous 24 kHz mono PCM in 80 ms frames, streaming candidate and interviewer captions, speaker IDs, stable call/turn IDs and monotonic event IDs/sequences. Candidate partials replace the displayed partial; final captions checkpoint the transcript in the encrypted owner-scoped vault. Closing flushes accepted queued speech before saving.
- The client numbers audio frames and retains up to 25 unacknowledged frames (two seconds). The server acknowledges accepted frames, ignores duplicate replay and rejects gaps. Temporary disconnects retain the same model context for ten seconds. Reconnection uses the same call ID, restores captions/states and resends unacknowledged input; queued inference pauses while detached and the one frame already in inference is retained for reattachment. Calls that have finished cannot be recreated with the same identity within the bounded in-process tombstone cache.
- Queued audio and ASR overflow fail explicitly. A reconnect beyond the grace window starts a new segment after an explicit recovery action. Process restart does not recover raw unacknowledged audio or the native model cache; saved transcript checkpoints remain. This is bounded transient reconnect support, not durable media delivery across a companion crash.
- The room exposes listening/thinking/speaking states, **Take thinking time / Keep going**, and **Interrupt interviewer**. Hold/interruption clear pending playback without muting the microphone. Old in-flight audio remains blocked until the worker acknowledges the control. Model, codec and ASR context remain intact.
- Turn timing combines a local **Smart Turn v3.2** acoustic/semantic model with bounded English caption context. The model processes up to eight seconds of trailing audio after 640 ms of detected quiet; its published 0.5 decision threshold is unchanged. An unfinished model decision, missing/finalizing captions or a recognized incomplete clause extends the minimum pause from 1440 ms to 3520 ms. A positive model decision cannot override the caption guard or explicit thinking hold. Further speech invalidates the previous decision. The extended pause is a bounded fallback, not a guarantee that a thought has finished.
- Direct spoken requests such as “Let me think”, “give me a moment” and “I need a moment” hold until speech resumes or the candidate chooses Keep going. Quoted, negated and reported mentions do not deliberately activate a hold; revised ASR hypotheses can retract a provisional request. Explicit controls retire prior caption context and take precedence.

The [Smart Turn model](https://huggingface.co/pipecat-ai/smart-turn-v3) is pinned to revision `f766f81d3cfdf7737ac64aad813d91bbfd56bf93`; setup verifies the 8,679,182-byte ONNX file's SHA-256 and installs the [BSD 2-Clause license](licenses/smart-turn-BSD-2-Clause.txt). Inference and feature extraction run locally, with no model download during a call. Rerun `npm run setup:live-voice` and restart the companion to upgrade an older installation. The engine requires the new installation marker and semantic asset before attempting to warm.

The transport tests exercise actual Fastify WebSocket framing with synthetic engine output, including startup deadlines and storage-write failures. A failed transcript checkpoint ends the call safely, marks its transcript incomplete and retries during finalization. Client tests exercise capture cleanup, retry budget, accepted-frame replay, stale-event rejection, control acknowledgements and worklet cancellation. These fixtures do not establish real-device usability.

Validation on December 7: `npm run check` and `npm run build` passed. After the final installation-readiness and delayed-caption regressions, the full local suite (`INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`) passed **455 tests**, with **4 opt-in/environment skips** and no failures. Independent review verified both delayed-caption arrival orders, current thinking requests, caption retention and explicit control holds. The local synthetic browser suite (`node tests/simple-experience-browser.mjs`) passed for guest/private flows and 320/390-pixel layouts; microphone hardware and external requests are disabled in that fixture. The build retains an initial-bundle budget warning (about 69 kB above the 1 MB warning threshold).

## Turn-boundary quality evidence

Two runnable evaluations retain failures rather than presenting synthetic execution as conversational accuracy:

- `node --import tsx scripts/evaluate-turn-boundaries.ts --output /private/tmp/caption-boundaries.json` extracts the actual worker caption policy. An independently authored 50-case English corpus contains 40 development and ten held-out examples. The development split matched **40/40** labels; held-out matched **4/10**, with six premature short-pause decisions. The held-out cases were not used to revise the rules. The [saved report](mc03-caption-boundary-reference.json) describes the current policy with no audio or learned-model inference. The command exits nonzero for the retained mismatches.
- `.data/live-voice/venv/bin/python -I scripts/evaluate-semantic-audio.py --output /private/tmp/semantic-audio.json` evaluates the actual ONNX model through the worker's `SemanticTurn` class. Twelve preselected sentences synthesized using macOS Samantha matched **6/12** author labels: five of six complete sentences and one of six unfinished clauses. Five unfinished clauses received positive completion decisions. Median feature-extraction-plus-inference time was **24.2 ms**, maximum **122.5 ms**, with no execution errors. The [saved report](mc03-semantic-audio-reference.json) retains every probability and mismatch. Synthetic final intonation, oracle speech segmentation, one voice and twelve author-labeled examples limit the result; it does not exercise ASR/VAD or validate human conversation.

These results justify retaining the caption guard and explicit thinking controls. They do not establish reliable semantic completion. The combined policy and real speech still require a broader, independently annotated evaluation; the small reports must not be read as a general accuracy benchmark.

## Native reference measurement

Command: `node --import tsx scripts/verify-native-call.ts --output /private/tmp/interview-native-call.json`. The [saved result](mc03-native-reference.json) contains synthetic transcripts, per-stage activity and the declared setup. No private candidate profile, vault, provider credential or cloud service was used. The inference and macOS speech synthesis subprocesses deny network access.

Reference: Apple M4 Pro, 12 cores, 24 GiB RAM, arm64, Darwin 27.2.0, Node 22.23.4, installed PersonaPlex 7B q4 model (5,233,143,505 bytes), NATF1 voice, local streaming recognizer and ffmpeg 9.0.2. Inputs came from macOS `say`; output was worker PCM, with nonquiet audio defined by RMS above 0.009. The test paced input at 80 ms per frame or slower when inference required it.

Observed on December 7, 2026 at 01:35 UTC:

- First nonquiet output: **327.4 ms from worker ready**, excluding model warm-up, prompt preparation, browser buffering and physical speaker latency.
- Interruption detection: **80.4 ms from the first frame of the second generated answer to candidate VAD activity**. This measures worker detection, excluding browser playback stop latency.
- 481 input frames / 38.48 seconds of source audio. Two candidate transcripts finalized; hold was acknowledged and no nonquiet audio leaked during the acknowledged hold.
- The model began a follow-up about the idempotency key before the second synthetic answer interrupted it. This is functional evidence of answer-related output, not human-reviewed interview quality. Captions contain recognition errors, including “iland”, “idemotency” and “lorck”; do not treat recognition as accurate or use this run as evidence of candidate competence.

## Browser and native-model integration

Command: `npm run build && node tests/native-call-browser.mjs --output /private/tmp/native-call-browser.json`. This opt-in harness uses the real Angular route, authenticated Fastify WebSocket, capture/playback AudioWorklet, Silero VAD, streaming ASR, Smart Turn and PersonaPlex. It uses an in-memory vault and blocks external browser requests. Generated `say` speech enters a real browser `MediaStreamDestination`; a passive analyser measures actual worklet output. Provider calls are disabled. No physical microphone or speaker is measured.

The [saved browser result](mc03-browser-reference.json), from December 7 at 02:09 UTC on the same M4 Pro with Chromium 151.0.7922.34, passed:

- First rendered nonquiet audio: **905 ms after ready**, excluding warm-up and call prefill.
- Candidate barge-in activity: **231 ms from generated answer input**. Sustained quiet browser output began **37 ms after that activity**.
- Thinking time acknowledged and silent; Keep going, mute/unmute and explicit interruption worked. Two distinct candidate answers saved under stable turn IDs without Stop/Send.
- One forced disconnect resumed the same call UUID and existing audio worklet. Both answers retained their identity/text; ending released the worker, stopped tracks, closed audio contexts and saved the complete transcript.
- One model open/release and 562 accepted frames; no page errors or external requests.

The follow-up referred to the notification/concurrency decision but introduced “auth” and “concurrency checking” wording absent from the answer. ASR rendered “idempotency”, “lock” and “tradeoff” incorrectly. The relevance assertion only checks related terms; it does not validate factual grounding, recognition accuracy or interview quality. This run preceded the final delayed-caption hold correction, which has separate lifecycle regression coverage matching production caption/speech ordering.

### Latest controlled browser rerun

On December 7, a follow-up run attempted to wait for the model to finish its first follow-up before sending the next generated answer. The initial fixture launch was blocked because macOS denied the sandboxed process permission to bind its loopback test port. After running the local fixture with loopback access, Chromium reached the real local model and browser worklet, but the model emitted: “This Mac could not keep up with live audio.” The run ended before the follow-up completed. First rendered nonquiet audio was 863 ms after ready, but this failed run is not acceptance evidence for answer-following or a complete multi-turn interaction. It used synthetic `say` input, blocked external browser requests, and involved no physical microphone or speakers. This exposes a local real-time capacity failure under the test workload; physical-device and semantic acceptance remain open.

## Remaining acceptance

MC-03 stays unchecked until a person completes a multi-turn call using the declared physical microphone/browser/speakers, including normal pauses, interruption, thinking time and reconnect. Record end-to-end first-audio/playback-stop latency and review follow-up relevance and caption accuracy. Semantic-quality acceptance remains open given the observed premature-completion errors. These local measurements do not close the real-device or hosted release gates.
