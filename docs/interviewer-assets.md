# Visible interviewer, voice and media boundaries

## Rendered participant

The interview room displays Maya, a disclosed fictional illustrated AI participant, from `src/app/interviewer-visual.component.ts`. The source draws the portrait on a local canvas and presents its manually captured frames through a muted, inline video element. It uses no camera, external image, stock video, reference photograph, cloned likeness, or remote avatar service. Capture is a browser rendering stream, not a saved recording or a remote human video call.

For native live calls, mouth opening follows RMS amplitude measured from the PCM actually rendered by `public/live-voice-worklet.js`. Playback-level updates are bounded to 25 Hz and reset when playback is silent, interrupted, disconnected, or stopped. Queued model audio, captions and microphone noise do not animate the mouth. This is amplitude synchronization, not phoneme/viseme or word-accurate lip synchronization. The room continues to use the existing actual playback activity signal for speaking/listening state.

The guided device-voice path has no decoded audio samples available to this component. Its portrait stays static while its accessible speaking status follows the existing playback/utterance events. Do not describe that path as synchronized mouth animation.

The component shows preparation, quiet, speaking, recovery and unavailable states. Capture/play failure offers Retry avatar while audio can continue. Use audio only is an explicit choice and immediately destroys the video stream without ending microphone capture. Reduced motion uses a static portrait. Hidden tabs and pagehide stop capture; returning pages attempt a fresh stream. Destruction releases tracks, video sources, animation frames and listeners. There is no synthetic idle movement.

## Asset and voice record

- **Portrait and motion:** project-authored geometric canvas drawing, included as source. It is fictional and was drawn without a reference person or imported avatar asset. No third-party portrait or animation is bundled.
- **Native reference voice:** existing local PersonaPlex 7B v1 MLX assets, voice prompt `NATF1.npz`. `scripts/setup-live-voice.mjs` pins the model revision and SHA-256 hashes. The installed voice prompt hash is `b94e9ba4b754f1d2ef8fd9a417b3e136fcd80819bd02eb6c43ec3c0bcc75d4bb`.
- **Model notices:** copies of the installed NVIDIA Open Model License and NOTICE are retained in `docs/licenses/personaplex-NVIDIA-Open-Model-License.txt` and `docs/licenses/personaplex-NOTICE.txt`. NOTICE identifies PersonaPlex, its MLX repacking/voice conversion, and its Moshi (Moshiko weights) attribution under CC-BY-4.0. The model, voice prompt and generated demonstration audio are not redistributed in this change.
- **Other speech paths:** the app also supports installed on-device English browser voices and locally configured speech tools. Their specific selected voices and applicable notices must be recorded separately for a published demonstration; this native reference does not establish the provenance of every optional voice.
- **Fonts and assets:** existing project typography and CSS; no additional font, image, avatar or generation service is downloaded by this feature.

The visible disclosure reads “AI-generated voice · original rendered avatar.” No human participant, facial analysis, emotion inference, or realistic likeness is represented.

## Capture, captions and storage

The avatar component requests no microphone/camera permission and uploads or records nothing. Its muted video stream is synthesized in the same browser tab. Existing audio paths govern candidate capture, model inference and temporary transcription retention. Camera self-preview remains separate and unrecorded.

Native live captions remain the model's transcript events; they are not guaranteed word-timed captions. Guided questions stay visible and use word highlighting only when the device speech engine supplies boundary events. Pause-segment companion transcription is batch transcription, not streaming speech recognition or semantic end-of-turn detection.

This feature does not add retained audio/video recording, encrypted media backup, media replay or media deletion. Candidate text and report persistence continue through existing owner-scoped storage. A browser test recording, if produced by QA, is synthetic evidence and must be labeled separately from a consented physical-device demonstration.

## Local proof and remaining gates

```sh
npm run build
node --import tsx --test tests/live-voice-worklet.test.ts tests/live-interview-call.test.ts
node tests/interviewer-visual-browser.mjs
npm test
npm run check
```

The dedicated browser fixture uses real Angular rendering, canvas capture, decoded video frames and track cleanup with synthetic microphone/audio/WebSocket events and an in-memory API. It verifies amplitude changes, silent/queued audio, audio-only mode, reduced motion, failure/retry, reconnect, hidden-page cleanup, end-call/report/sign-out cleanup and narrow viewports. It blocks external requests and does not run a provider.

Passing fixtures do not complete MC-04 or MC-11. A recorded actual-device conversation must still show a question and answer-dependent follow-up, measure acoustic sync/recognition/interruption/first-audio performance, and identify the device, browser, model and voice. Hosted OAuth/provider/media must be exercised on the exact released frontend/API revision with verified free capacity. See `docs/mc04-11-verification.md` for the current evidence and explicit browser limits.
