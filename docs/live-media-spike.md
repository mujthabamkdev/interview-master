# Live-media capability spike

Status: **MC-02 architecture proof, no provider selected**  
Measured locally: **2026-12-01** on the declared Node 22 development setup  
Command: `node scripts/live-media-spike.mjs`

This spike proves the narrow event contract that a live transport must satisfy. It uses a deterministic in-process fixture, so it needs no provider key, network, microphone, hosted media account, or Oracle resource. It measures local event dispatch and state cleanup only. The output intentionally reports provider capabilities as **unverified**; a text-generation readiness check is not live-audio readiness.

Run the fixture with a small capacity sample:

```sh
MEDIA_SPIKE_SESSIONS=32 node scripts/live-media-spike.mjs
node --import tsx --test tests/live-media-spike.test.ts
```

The fixture completed 32 logical sessions × 8 events (256 transitions) locally. On the reference run, state dispatch was below the timer resolution and the full run completed in under 1 ms. This is a state-machine measurement, not an end-to-end speech latency claim. Provider acceptance must separately measure end-of-turn → first audio, interruption stop time, false turn endings, caption correction, reconnect recovery, and audio/video sync on named devices and networks.

## Contract and failure policy

The shared contract requires explicit transport, input/output streaming, transcript streaming, semantic turn detection, barge-in, cancellation, reconnect, language/voice coverage, session and concurrency limits, and audio/transcript destinations. `http-batch` cannot claim streaming. Barge-in requires streaming output plus cancellation. A session records a stable turn ID; stale transcript events are ignored. Cancellation returns the session to idle and discards post-cancel audio. Closing is idempotent.

At the time of the December 1 spike, the application had a narrow batch path: browser `MediaRecorder` sent a stopped clip to the companion or hosted API for Whisper transcription, and browser speech synthesis read the interviewer question. That path does not provide continuous audio, semantic turn detection, provider audio output, or a live interviewer video participant. The destination is local companion storage/transcription in local mode and the authenticated hosted API in remote mode; any recording retention must remain an explicit product choice.

December 7 update: a separate local native path now streams audio and captions with interruption, thinking-time controls and transient reconnect. See [MC-03 implementation and native reference measurements](mc03-continuous-voice.md). Physical-device and semantic-quality acceptance remain open; the deterministic MC-02 results below remain historical dispatch measurements.

## Comparison and recommendation

| Option | Transport/turn features to verify | Voices/languages and limits | Data destination | Result |
| --- | --- | --- | --- | --- |
| Existing narrow Fastify + Angular adapter | Batch path measured December 1; later native streaming update linked above | Declared by selected provider; local Whisper batch path is English-only | Companion in local mode; hosted API in remote mode | Lowest integration cost; use as the typed seam |
| LiveKit Agents pattern | WebRTC transport, VAD/semantic turn detection, interruption handling, reconnect and participant events | Must verify selected STT/TTS/LLM voices, language list, session and concurrency quotas | Depends on selected deployment/provider; must be measured and disclosed | Strong candidate for a transport spike; no local acceptance run yet |
| Pipecat pattern | Provider-independent frame pipeline, transport adapters, turn/interrupt events and cancellation | Must verify each STT/TTS service and the self-hosted resource envelope | Depends on transport and provider; framework does not make hosting free | Useful comparison; introduces a separate runtime and should earn that complexity |

Recommendation: keep the existing Fastify/Angular application as the preparation and post-call system, and implement one provider-neutral live session adapter behind this contract before selecting LiveKit or Pipecat. Do not advertise spoken interviewing until one provider passes the capability checks and a real-device run. Keep preparation, the low-latency conversation path, and post-call evaluation separate so expensive rubric evaluation cannot block turn-taking. No Oracle change or billing upgrade is needed for this proof; a capacity shortfall means defer the live provider test.

References: [LiveKit turn detection and interruptions](https://docs.livekit.io/agents/logic/turns/) and [Pipecat introduction](https://docs.pipecat.ai/overview/introduction). These are engineering references, not measured results for this application.

