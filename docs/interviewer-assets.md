# Local illustrated interviewer and speech loop

## What is implemented

The interview room offers an explicitly disclosed fictional illustrated AI interviewer and an audio-only/text choice. The portrait is an inline original SVG in `src/app/app.component.html`; it never opens a video connection or impersonates a human. Its speaking treatment starts only on the device utterance's `start` event and stops on completion, failure, interruption, close, pause, pagehide or sign-out. Reduced-motion settings remove mouth animation. This is speech-state synchronization, not phoneme/viseme lip synchronization.

The local spoken mode in `src/app/local-spoken-interview.ts` uses a browser microphone, sound-level pause detection, bounded MediaRecorder clips, the authenticated local companion's existing Whisper transcription route and the interview turn API. The candidate can answer successive questions without manually stopping a recorder or pressing Send. Quiet-pause timing is selectable (1.5, 3 or 6 seconds); thinking time keeps recognized draft text and stops the microphone. A conservative English transcript check continues listening after some likely unfinished clause endings (for example, “because”); this lexical guard is only a pause-handling aid, not semantic end-of-turn detection. An explicit Interrupt interviewer button cancels local playback before candidate recording starts. Automatic voice-over interruption is deliberately unavailable because the application cannot safely distinguish candidate speech from loudspeaker echo.

Spoken mode requires speech status `ready: true` and `destination: companion`, and rejects hosted deployment/speech destinations. It uses only a browser-reported on-device English TTS voice (`localService: true`). There is no browser speech-recognition fallback. Local speech readiness does not prove a configured text/model provider is free or available; repository billing guardrails still govern any actual model use. Automated verification uses an in-memory fixture and never invokes a model service.

This is **pause-segment batch transcription**, not a streaming STT/TTS provider or semantic end-of-turn system. The microphone stream supplies short chunks to the recorder, but audio is sent to Whisper only after that recorder stops. A 55-second or roughly 4 MB clip limit pauses for transcript review; it does not silently discard the end of a long answer. Device/browser/local-model performance remains unmeasured in this change.

## Assets, voice and likeness

| Element | Origin and rights boundary |
| --- | --- |
| Interviewer portrait | Project-authored geometric SVG created for this feature. No reference photograph, imported avatar asset, named individual or cloned likeness was used. Its source is part of the project; no third-party avatar redistribution license is required by this implementation. |
| Speaking treatment | Project-authored CSS mouth animation, active only during actual device playback. No animation/media library or stock video loop. |
| Voice | User's installed device English voice, selected only when the browser marks it on-device. No voice/model/audio asset is bundled, copied or redistributed. The voice name and applicable device/voice license must be documented for any published real-device demonstration; the repository does not establish those rights for every installed voice. |
| Fonts and palette | Existing workspace font inheritance and green palette. This feature downloads no font, image, avatar or other external asset. |

The portrait is a fictional representation, not evidence that an AI interviewer video feed is connected. Do not market state-driven mouth motion as word-accurate lip sync or a human interviewer.

## Captions and evidence

Question text stays available throughout. A word is highlighted only when the local speech engine supplies a word-boundary event; without one the complete question remains visible. Candidate text is explicitly provisional and appears after each stopped clip, with existing report correction controls. It is not a live streaming caption feed.

Each submitted answer includes the existing server question's stable turn ID. Retries preserve the same turn ID and answer so the server can replay the result without requesting another model turn. Generation/token/session guards discard late capture, transcription and playback events. The report can show answer-received time and approximate first/last detected-speech offsets on the interview clock. Those offsets are sound-detector metadata, not exact words or replayable media timestamps.

No audio/video recording is saved to the vault, backup or disk by this frontend feature. Candidate clips exist temporarily in browser memory and at the existing companion transcription endpoint. A failed transcription clip can remain in that tab for an explicit retry; Stop spoken mode, Finish, Pause, pagehide and sign-out discard it. Recognized drafts remain editable/savable text. Consent-based retained recording, media replay, encrypted media backup and media deletion are not implemented or implied.

## Deterministic local proof

After rebuilding frontend assets:

```sh
npm run build:web
node tests/p0-media-browser.mjs
npm run test:speech
npm run test:frontend
```

The dedicated browser fixture runs solely against loopback with in-memory interviews, stubbed device audio, stubbed local transcription and stubbed on-device speech events. It exercises automatic answers and continuation after an unfinished-clause pause, interruption, normal short-pause tolerance, deliberate thinking time with draft preservation, playback-driven portrait/captions, audio-only mode, clicked camera preflight, denied microphone, device loss, stale transcription rejection, pagehide and sign-out cleanup. It blocks unexpected external page requests. Existing speech/frontend suites cover the explicit dictation accommodation and delayed camera cleanup.

Passing fixtures do not close MC-03/MC-04 acceptance. Still required are a named entirely local device/model/voice reference setup; actual microphone/recognition and pause tests with candidates; semantic end-of-turn support if claimed; automatic voice barge-in if claimed; audible interruption and end-of-turn-to-first-audio measurements; Safari/WebKit/mobile support validation or limits; and a recorded real-device demonstration of an actual follow-up with asset/voice rights recorded. No cloud resource, paid provider, account upgrade or billing fallback is authorized by this document.
