# Native captions follow rendered audio frames

Checked December 8, 2026, following `9cb8657` on `codex/remaining-media-controls`. This closes the concrete native caption buffering gap under MC-03/MC-09. All 20 MC and five CR acceptance items remain open for their documented evidence gates.

## Behavior and boundaries

Previously the browser displayed native captions when the socket delivered them, while the audio worklet waited for its playback cushion. Captions could therefore reveal words before their audio played. Every playable output frame now has an identified descriptor immediately followed by its PCM, including frames without caption text. Output frame sequence survives reconnect independently of input acknowledgements and event sequence.

The client accepts one descriptor/PCM pair at a time. The worklet retains the existing four-frame cushion and 24-frame queue limit, and releases a caption only when it consumes that frame's first sample. Both the full current interviewer question and trailing caption update from that callback. Captionless frames preserve ordering; buffering and underrun do not reveal queued text.

Hold, interruption, confirmed candidate speech, reconnect and stop clear queued audio/captions and advance a local playback epoch. Late callbacks from an earlier epoch are ignored. Already rendered text remains readable during same-call recovery. The server replays at most one complete detached pair, with a fresh event identity after recovery events; it retains the pair's output frame sequence. Generated interviewer transcript snapshots are excluded from synchronized caption recovery because their audio may never have played. Candidate snapshots and persisted call transcripts remain available.

Independent review found and reproduced a recovery regression: retaining a finished call ID could make explicit reconnect loop against a server tombstone. Call-ending errors now carry an explicit terminal marker. The next candidate-initiated start uses a fresh ID if all input was acknowledged. Pending unsent audio instead stays protected, with the existing Type instead/explicit-discard path required before a new segment. Transient outages retain the same call, rendered captions and pending controls.

The timestamps describe the source audio frame. This establishes association with audio-thread rendering; it does not establish word alignment, physical speaker/display latency, recognition accuracy, conversational quality or a synchronized recording. A partial final cushion can remain buffered until enough audio arrives, as before. Physical measurements and the existing real-device, semantic, hosted-release and human acceptance gates remain necessary.

The native frontend, server and cache-versioned worklet require a coordinated release of this internal wire contract. An older peer rejects unfamiliar/missing descriptors rather than associating text with unrelated PCM. No deployment was performed.

## Local verification

The tests use injected transports, a worklet VM and synthetic Chromium media. No model/provider call, physical microphone/camera, cloud change or charge is involved.

- Focused client/worklet suites: **26 passed**; transport suite: **14 passed**. They cover first-sample caption release, silence/captionless frames, initial buffering and underrun, stale callback invalidation, bounded overflow, malformed/duplicate descriptors, hold between descriptor/PCM, same-call recovery, one detached replay, fresh event identity, terminal reset and pending-audio protection.
- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: **661 total; 650 passed, zero failed, 11 skipped** for existing platform/opt-in/sandbox restrictions.
- `INTERVIEW_API_BASE_URL= npm run build`: frontend and server compilation passed. The **1.30 MB** initial bundle exceeds the existing 1 MB warning budget by **298.72 kB**.
- `node tests/top-ten-browser.mjs`: passed on the final build. The synthetic audio context loads and executes the actual worklet source: four queued PCM frames do not reveal the question until a render quantum consumes its first sample. Full-question readback, keyboard hold/resume, Type instead cleanup and 320/390px enlarged-text controls also pass. External requests are blocked; no physical audio is acquired.
- `npm run test:e2e`: passed, covering strict interview/private debrief, encrypted save, learning, progress, mobile and lock.
- Independent final source review found no unresolved defects after the terminal-call fix. `git diff --check` passed. A fresh count of the original unchecked requirement headings remains **20 MC / five CR**; none was marked complete on synthetic evidence alone.
