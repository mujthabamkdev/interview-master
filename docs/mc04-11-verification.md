# MC-04 / MC-11 verification — December 7, 2026

The current combined implementation and acceptance status are recorded in [four-area verification](four-area-verification.md). This note keeps the interviewer-specific decision concise.

## Implemented locally

- The original illustrated interviewer is disclosed and rendered from project-authored canvas art. It requests no camera access and does not represent a real person. Its motion follows measured rendered-output amplitude; it is not phoneme- or word-accurate lip synchronization.
- Audio-only use, reduced motion, visible recovery states, bounded interruption/retry behavior, native audio-context and microphone-track interruption handling, and cleanup paths are implemented.
- Voice/model attribution and notices are documented in [interviewer assets](interviewer-assets.md) and [license notices](licenses/).
- Local browser fixtures exercise canvas/video rendering, synthetic media transport, recovery, responsive layout, and lifecycle cleanup. They do not call a speech provider.

## Acceptance remains open

No successful, answer-grounded physical-device conversation has been demonstrated. Recognition accuracy, real acoustic synchronization and interruption timing, device switching/loss recovery, and selected optional voice provenance still need direct verification. The local tests and earlier unsuccessful physical runs do not pass that gate.

The exact hosted frontend/API revision has not passed OAuth, persistence, account isolation/deletion, or recovery acceptance. No hosted release or provider workload was performed for this change. Synthetic callback and storage tests provide local regression coverage only.

A merge must not be represented as proof of physical conversation quality or hosted acceptance. Keep MC-04 and MC-11 open until their direct evidence is recorded.
