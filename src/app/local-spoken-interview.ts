import { LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_SAMPLE_RATE } from '../../shared/live-voice.js';
import type { CandidateActivityHandle, CandidateActivitySource } from './candidate-activity.js';
import { selectInterviewerVoice } from './interviewer-voice.js';

/** Device capture + local-companion clip transcription. This is not a streaming STT provider. */
export type SpokenPhase = 'off' | 'preparing' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'error';
export interface SpokenSnapshot {
  active: boolean;
  phase: SpokenPhase;
  detail: string;
  caption: string;
  speaker: 'interviewer' | 'candidate';
  wordStart: number;
  wordLength: number;
  turnId: string;
  sequence: number;
  /** Actual candidate microphone RMS in [0, 1]. */
  audioLevel?: number;
  firstAudioMs?: number;
  cancelDispatchMs?: number;
  /** Actual local Audio playback RMS in [0, 1]; browser synthesis remains zero. */
  interviewerLevel?: number;
}
export interface SpokenReply { question: string; turnId: string; complete: boolean; readAloud?: boolean; }
export interface SpokenCaptureSpan { startedAt: number; endedAt: number; }
interface SpokenCallbacks {
  candidateActivity?(source: CandidateActivitySource): CandidateActivityHandle | undefined | Promise<CandidateActivityHandle | undefined>;
  preferredVoiceURI?(): string | undefined;
  retentionToken?(): number;
  clip?(clip: Blob, turnId: string, durationMs: number, token: number): void;
  synthesize?(text: string, signal: AbortSignal): Promise<Blob | undefined>;
  transcribe(clip: Blob, signal: AbortSignal): Promise<string>;
  submit(answer: string, turnId: string, signal: AbortSignal, span?: SpokenCaptureSpan): Promise<SpokenReply>;
  draft(text: string): void;
  change(state: SpokenSnapshot): void;
}
interface Capture {
  retentionToken: number;
  recorder: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
  segmentStartedAt: number;
  segments: Blob[];
  rotating: boolean;
  lastVoiceAt: number;
  lastPreviewAt: number;
  voicedMs: number;
  segmentVoicedMs: number;
  firstVoiceAt?: number;
  bytes: number;
  cancelled: boolean;
  ended: Promise<void>;
  resolve(): void;
}
export const initialSpokenSnapshot = (): SpokenSnapshot => ({ active: false, phase: 'off', detail: '', caption: '', speaker: 'interviewer', wordStart: 0, wordLength: 0, turnId: '', sequence: 0, audioLevel: 0, interviewerLevel: 0 });

export interface SpokenVoiceOption { name: string; lang: string; }

/** Read markdown prose without speaking its formatting or link destinations. */
export function formatSpeechForPlayback(text: string): string {
  return text.replace(/```[\s\S]*?```/g, ' a code snippet ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]+)`/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*+]\s+/gm, '')
    .replace(/(\*\*|__|\*|_)(.*?)\1/g, '$2').replace(/\s+/g, ' ').trim();
}

/** Uses the same natural-only eligibility as the current device voice selector. */
export function listLocalEnglishVoices(): SpokenVoiceOption[] {
  if (typeof window === 'undefined' || !window.speechSynthesis) return [];
  const seen = new Set<string>();
  return window.speechSynthesis.getVoices().filter(voice => {
    const name = voice.name?.trim();
    const key = `${voice.lang}:${name}`;
    if (!name || !voice.localService || !/^en(?:[-_]|$)/i.test(voice.lang) || seen.has(key)) return false;
    if (/compact|basic|robot|espeak|eloquence|novelty|whisper|trinoids|zarvox|bubbles|bells|bad news|good news|boing|hysterical|wobble|bahh|cellos|jester|organ/i.test(name)) return false;
    seen.add(key); return true;
  }).sort((a, b) => a.name.localeCompare(b.name) || a.lang.localeCompare(b.lang)).map(({ name, lang }) => ({ name, lang }));
}

/** Keep long tutor replies within the synthesis limit without changing the selected voice. */
export function splitSpeechText(text: string): string[] {
  const chunks: string[] = [];
  let remaining = text.trim();
  while (remaining.length > 3000) {
    const boundary = remaining.lastIndexOf(' ', 3000);
    const end = boundary > 1500 ? boundary : 3000;
    chunks.push(remaining.slice(0, end));
    remaining = remaining.slice(end).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

/** One bounded local loop. No browser recognition, remote fallback, retained recording or credentials. */
export class LocalSpokenInterview {
  #state = initialSpokenSnapshot();
  #generation = 0;
  #playback = 0;
  #captureTail?: { generation: number; playback: number };
  #stream?: MediaStream;
  #context?: AudioContext;
  #analyser?: AnalyserNode;
  #samples?: Float32Array<ArrayBuffer>;
  #monitor?: ReturnType<typeof setInterval>;
  #sessionLimit?: ReturnType<typeof setTimeout>;
  #sessionStartedAt = 0;
  #playbackLimit?: ReturnType<typeof setTimeout>;
  #playbackRequest?: AbortController;
  #cancelVoiceWait?: () => void;
  #cancelPlaybackMeter?: () => void;
  #activityRequest?: AbortController;
  #activity?: CandidateActivityHandle;
  #capture?: Capture;
  #operation?: AbortController;
  #preview?: { controller: AbortController; pending: Promise<void> };
  #pending: Promise<void> = Promise.resolve();
  #draft = '';
  #failedClips: Blob[] = [];
  #preRollClips = new WeakSet<Blob>();
  #failedHold = false;
  #question = '';
  #questionPending = false;
  #turnId = '';
  #hold = false;
  #playbackOnly = false;
  #silenceMs = 3000;
  #lastTick = 0;
  #noiseFloor = .004;
  #turnEndedAt?: number;
  #audioSpan?: SpokenCaptureSpan;

  constructor(private readonly callbacks: SpokenCallbacks) {}
  get state(): Readonly<SpokenSnapshot> { return this.#state; }

  async start(question: string, turnId: string, draft = '', silenceMs = 3000, grantedStream?: MediaStream): Promise<void> {
    this.stop();
    this.#playbackOnly = false;
    const generation = this.#generation;
    this.#question = question;
    this.#questionPending = true;
    this.#turnId = turnId;
    this.#draft = draft;
    this.#silenceMs = Math.max(1500, Math.min(8000, silenceMs));
    this.#set({ active: true, phase: 'preparing', detail: 'Requesting microphone access for the local spoken loop.', turnId });
    try {
      await this.#openMicrophone(generation, grantedStream);
      if (!this.#current(generation) || this.#hold) return;
      this.#sessionStartedAt = performance.now();
      this.#scheduleSessionLimit(generation);
      if (this.#questionPending) this.#speak(question, generation);
      else this.#listen(generation);
    } catch (error) {
      if (this.#current(generation)) this.#fail(this.#message(error, 'Microphone setup failed. Use typed answers or retry spoken mode.'));
    }
  }

  /** Device-only readback: never requests or reopens a microphone. */
  readAloud(text: string): void {
    this.stop();
    if (!text.trim()) return;
    this.#playbackOnly = true;
    this.#question = text;
    this.#questionPending = true;
    this.#set({ active: true, phase: 'preparing', detail: 'Preparing on-device readback.' });
    this.#speak(text, this.#generation);
  }

  /** Explicit barge-in: cancel local output before opening the candidate recorder. */
  interrupt(): void {
    if (!this.#state.active || !['speaking', 'preparing'].includes(this.#state.phase)) return;
    if (this.#playbackOnly) { this.stop(); return; }
    const at = performance.now();
    this.#questionPending = false;
    this.#activity?.clear();
    this.#cancelPlayback();
    this.#captureTail = { generation: this.#generation, playback: this.#playback };
    this.#set({ cancelDispatchMs: performance.now() - at, phase: 'preparing', detail: 'Interviewer interrupted. Opening your microphone after the playback tail.' });
    const generation = this.#generation;
    const playback = this.#playback;
    this.#pending = this.#delay(250).then(() => { if (this.#current(generation) && playback === this.#playback && this.#stream) this.#listen(generation); });
  }

  async takeThinkingTime(): Promise<void> {
    if (!this.#state.active) return;
    this.#stopCandidateActivity();
    if (this.#state.phase === 'thinking') {
      if (this.#failedClips.length || !this.#operation) {
        this.#hold = true;
        await this.#pending;
      }
      return;
    }
    this.#hold = true;
    this.#cancelPlayback();
    const generation = this.#generation;
    const capture = this.#capture;
    if (capture && capture.voicedMs >= 250) {
      this.#pending = this.#finishCapture(capture, generation, true);
      await this.#pending;
    } else {
      // Invalidate an outstanding microphone grant as well as playback callbacks.
      this.#generation++;
      this.#discardCapture();
      this.#releaseMicrophone();
      this.#set({ phase: 'paused', detail: 'Microphone paused. Your draft is kept. Turn it on again when you are ready.' });
    }
  }

  /** Replay the current prompt only after any candidate audio is safely held as a draft. */
  async repeatQuestion(): Promise<void> {
    if (!this.#state.active) return;
    const turnId = this.#turnId;
    const pausing = this.takeThinkingTime();
    // takeThinkingTime may synchronously invalidate a pending microphone grant.
    const generation = this.#generation;
    await pausing;
    await this.settle();
    if (!this.#current(generation) || turnId !== this.#turnId || this.#failedClips.length || !['paused', 'error'].includes(this.#state.phase)) return;
    this.#questionPending = true;
    await this.resume();
  }

  async resume(draft?: string): Promise<void> {
    if (!this.#state.active || !['paused', 'error'].includes(this.#state.phase)) return;
    if (draft !== undefined) this.#draft = draft;
    const generation = this.#generation;
    if (this.#playbackOnly) { this.#hold = false; this.#speak(this.#question, generation); return; }
    this.#sessionStartedAt = performance.now();
    this.#scheduleSessionLimit(generation);
    this.#hold = this.#failedClips.length > 0 && this.#failedHold;
    this.#set({ phase: 'preparing', detail: 'Restarting the local microphone.' });
    try {
      if (this.#failedClips.length) {
        await this.#processClips(this.#failedClips, generation, this.#failedHold, true);
      } else {
        await this.#openMicrophone(generation);
        if (this.#current(generation)) {
          if (this.#questionPending) this.#speak(this.#question, generation);
          else this.#listen(generation);
        }
      }
    } catch (error) {
      if (this.#current(generation)) this.#fail(this.#message(error, 'Microphone could not resume. Your draft is kept.'));
    }
  }

  stop(): void {
    this.#generation++;
    this.#hold = false;
    this.#cancelPlayback();
    this.#preview?.controller.abort();
    this.#operation?.abort();
    this.#operation = undefined;
    this.#discardCapture();
    this.#releaseMicrophone();
    if (this.#sessionLimit) clearTimeout(this.#sessionLimit);
    this.#sessionLimit = undefined;
    this.#sessionStartedAt = 0;
    this.#failedClips = [];
    this.#failedHold = false;
    this.#questionPending = false;
    this.#draft = '';
    this.#audioSpan = undefined;
    this.#turnEndedAt = undefined;
    this.#noiseFloor = .004;
    this.#state = { ...initialSpokenSnapshot(), sequence: this.#state.sequence + 1 };
    this.callbacks.change({ ...this.#state });
  }

  async settle(): Promise<void> {
    const pending = this.#pending, preview = this.#preview?.pending;
    await Promise.all([pending.catch(() => undefined), preview?.catch(() => undefined)]);
  }
  get hasUnsubmittedAudio(): boolean { return Boolean(this.#failedClips.length || this.#capture); }

  #scheduleSessionLimit(generation: number): void {
    if (this.#sessionLimit) clearTimeout(this.#sessionLimit);
    const remaining = Math.max(0, 2 * 60 * 60 * 1000 - (performance.now() - this.#sessionStartedAt));
    this.#sessionLimit = setTimeout(() => {
      if (this.#current(generation)) this.#fail('Spoken mode reached its two-hour device limit. Your saved round can be resumed.');
    }, remaining);
  }

  #current(generation: number): boolean { return generation === this.#generation && this.#state.active; }
  #set(patch: Partial<SpokenSnapshot>): void {
    this.#state = { ...this.#state, ...patch, ...(patch.phase && patch.phase !== 'speaking' ? { interviewerLevel: 0 } : {}), ...(patch.phase && patch.phase !== 'listening' ? { audioLevel: 0 } : {}), sequence: this.#state.sequence + 1 };
    this.callbacks.change({ ...this.#state });
  }
  #message(error: unknown, fallback: string): string { return error instanceof Error && error.message ? error.message : fallback; }
  #delay(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }

  async #openMicrophone(generation: number, grantedStream?: MediaStream): Promise<void> {
    if (this.#stream) return;
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || !Context) throw new Error('This browser cannot run local pause detection. Use local dictation or typed answers.');
    const stream = grantedStream ?? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    if (!this.#current(generation) || this.#hold) { stream.getTracks().forEach(track => track.stop()); return; }
    if (!stream.getAudioTracks().length) { stream.getTracks().forEach(track => track.stop()); throw new Error('No audio input track was available. Check your microphone.'); }
    this.#stream = stream;
    let context: AudioContext;
    try { context = this.callbacks.candidateActivity ? new Context({ sampleRate: LIVE_VOICE_SAMPLE_RATE, latencyHint: 'interactive' }) : new Context(); }
    catch { context = new Context(); }
    this.#context = context;
    if (context.state === 'suspended') await Promise.race([context.resume(), this.#delay(3000).then(() => { throw new Error('The browser paused audio processing. Retry with a user click or use typed answers.'); })]);
    if (!this.#current(generation) || this.#hold) {
      stream.getTracks().forEach(track => { try { track.stop(); } catch {} });
      if (context.state !== 'closed') void context.close().catch(() => undefined);
      return;
    }
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    this.#analyser = analyser;
    this.#samples = new Float32Array(analyser.fftSize);
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => { if (this.#current(generation) && this.#stream === stream) this.#fail('Microphone disconnected. Your transcript is kept. Reconnect the device and resume spoken mode.'); }, { once: true });
    this.#lastTick = performance.now();
    this.#monitor = setInterval(() => this.#tick(generation), 50);
    this.#startCandidateActivity(context, stream, generation);
  }

  #startCandidateActivity(context: AudioContext, stream: MediaStream, generation: number): void {
    if (!this.callbacks.candidateActivity) return;
    const request = new AbortController();
    this.#activityRequest = request;
    const active = () => this.#current(generation) && !request.signal.aborted && this.#context === context && this.#stream === stream;
    void Promise.resolve().then(() => {
      if (!active()) return undefined;
      return this.callbacks.candidateActivity!({ context, stream, signal: request.signal, retentionToken: () => this.callbacks.retentionToken?.() ?? -1, activity: (speaking, preRoll, retentionToken = -1) => {
        const tail = this.#captureTail;
        const acceptingSpeech = this.#questionPending || (tail?.generation === generation && tail.playback === this.#playback);
        if (!speaking || !preRoll || preRoll.type !== 'audio/wav' || preRoll.size <= 44 || preRoll.size > 44 + 8 * LIVE_VOICE_FRAME_BYTES || !active() || this.#hold || !acceptingSpeech || this.#capture || !['speaking', 'preparing'].includes(this.#state.phase)) return;
        const at = performance.now();
        this.#questionPending = false;
        this.#cancelPlayback(); // Abort/pause output synchronously before recorder.start().
        this.#set({ cancelDispatchMs: performance.now() - at, phase: 'preparing', detail: 'Your speech interrupted the interviewer. Listening with a brief microphone pre-roll.' });
        this.#listen(generation, preRoll, retentionToken);
      } });
    }).then(handle => {
      if (!active()) { handle?.close(); return; }
      this.#activity = handle;
    }).catch(() => { /* Optional VAD cannot disable explicit interruption or existing audio. */ });
  }

  #tick(generation: number): void {
    if (!this.#current(generation) || !this.#analyser || !this.#samples) return;
    const now = performance.now(), delta = Math.min(150, Math.max(0, now - this.#lastTick));
    this.#lastTick = now;
    const capture = this.#capture;
    if (!capture || this.#state.phase !== 'listening') return;
    if(this.#context?.state==='suspended'){this.#fail('The browser suspended microphone analysis. Your transcript is kept; resume with a user click.');return;}
    try{this.#analyser.getFloatTimeDomainData(this.#samples);}catch{this.#fail('Microphone analysis stopped. Reconnect your device and resume.');return;}
    const rms = Math.sqrt(this.#samples.reduce((sum, sample) => sum + sample * sample, 0) / this.#samples.length);
    const threshold = Math.max(.015, this.#noiseFloor * 3.2);
    const audioLevel = rms >= threshold ? Math.min(1, Number(((rms - threshold) / .14).toFixed(2))) : 0;
    if ((audioLevel === 0 && this.#state.audioLevel !== 0) || Math.abs(audioLevel - (this.#state.audioLevel ?? 0)) >= .08) this.#set({ audioLevel });
    if (rms >= threshold) { capture.firstVoiceAt ??= now; capture.voicedMs += delta; capture.segmentVoicedMs += delta; capture.lastVoiceAt = now; }
    else this.#noiseFloor = Math.max(.002, Math.min(.012, this.#noiseFloor * .98 + rms * .02));
    if (capture.voicedMs >= 250 && now - capture.lastVoiceAt >= this.#silenceMs) {
      this.#turnEndedAt = now;
      this.#pending = this.#finishCapture(capture, generation, this.#hold);
    } else if (now - capture.startedAt >= 10 * 60 * 1000) {
      this.#pending = this.#finishCapture(capture, generation, true);
    } else if (!capture.rotating && (now - capture.segmentStartedAt >= 55000 || capture.bytes > 4 * 1024 * 1024)) {
      this.#rotateCapture(capture, generation);
    } else if (capture.voicedMs >= 250 && now - capture.lastPreviewAt >= 5000) {
      this.#previewCapture(capture, generation, now);
    }
  }

  #listen(generation: number, preRoll?: Blob, preRollToken = -1): void {
    if (!this.#current(generation) || this.#hold || !this.#stream || this.#capture) return;
    this.#captureTail = undefined;
    try {
      let resolve!: () => void;
      const recorder = new MediaRecorder(this.#stream);
      const capture: Capture = { retentionToken: this.callbacks.retentionToken?.() ?? -1, recorder, chunks: [], startedAt: performance.now(), segmentStartedAt: performance.now(), segments: [], rotating: false, lastVoiceAt: performance.now(), lastPreviewAt: performance.now(), voicedMs: 0, segmentVoicedMs: 0, bytes: 0, cancelled: false, ended: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() };
      if (preRoll) {
        capture.segments.push(preRoll);
        this.#preRollClips.add(preRoll);
        capture.voicedMs = 250; // Neural speech, including a short opening, must survive the quiet-tail gate.
        capture.firstVoiceAt = performance.now() - (preRoll.size - 44) / (LIVE_VOICE_SAMPLE_RATE * 2 / 1000);
      }
      this.#capture = capture;
      this.#startRecorder(capture, generation);
      if (!this.#current(generation) || this.#capture !== capture || capture.cancelled) return;
      // Match recorder-segment delivery: the retention owner checks the captured
      // epoch (including -1/off), never a newly enabled retention preference.
      if (preRoll) this.callbacks.clip?.(preRoll, this.#turnId, (preRoll.size - 44) / (LIVE_VOICE_SAMPLE_RATE * 2 / 1000), preRollToken);
      this.#set({ phase: 'listening', detail: `Listening. A ${this.#silenceMs / 1000}-second quiet pause sends your answer. Use thinking time for a longer pause. Provisional local transcript snapshots update about every five seconds after transcription; this is not word streaming.`, caption: this.#draft, speaker: 'candidate', wordStart: 0, wordLength: 0 });
    } catch (error) { this.#fail(this.#message(error, 'Audio capture could not start. Use local dictation or typed answers.')); }
  }

  #startRecorder(capture: Capture, generation: number): void {
    const recorder = capture.recorder;
    recorder.ondataavailable = event => { if (!capture.cancelled && event.data.size) { capture.chunks.push(event.data); capture.bytes += event.data.size; } };
    recorder.onstop = () => capture.resolve();
    recorder.onerror = () => { capture.resolve(); if (this.#current(generation)) this.#fail('Audio capture failed. Your existing transcript is kept. Check the microphone and resume.'); };
    recorder.start(250);
  }

  #sealSegment(capture: Capture): void {
    const clip = new Blob(capture.chunks, { type: capture.recorder.mimeType || 'audio/webm' });
    if (clip.size && capture.segmentVoicedMs > 0) {
      capture.segments.push(clip);
      this.callbacks.clip?.(clip, this.#turnId, performance.now() - capture.segmentStartedAt, capture.retentionToken);
    }
    capture.chunks = [];
    capture.bytes = 0;
    capture.segmentVoicedMs = 0;
  }

  /** Keep the microphone stream open across bounded, independently decodable clips. */
  #rotateCapture(capture: Capture, generation: number): void {
    capture.rotating = true;
    this.#preview?.controller.abort();
    const rotating = (async () => {
      try {
        capture.recorder.stop();
        await Promise.race([capture.ended, this.#delay(2000).then(() => { throw new Error('The browser recorder did not finish.'); })]);
        if (!this.#current(generation) || capture.cancelled || this.#capture !== capture) return;
        this.#sealSegment(capture);
        let resolve!: () => void;
        capture.ended = new Promise<void>(done => { resolve = done; });
        capture.resolve = () => resolve();
        capture.recorder = new MediaRecorder(this.#stream!);
        capture.segmentStartedAt = performance.now();
        capture.lastPreviewAt = performance.now();
        this.#startRecorder(capture, generation);
      } catch (error) {
        if (this.#current(generation)) this.#fail(this.#message(error, 'Audio capture could not continue.'));
      } finally { capture.rotating = false; }
    })();
    this.#pending = rotating;
  }

  #previewCapture(capture: Capture, generation: number, at: number): void {
    if (this.#preview || capture.cancelled || !capture.bytes || capture.bytes > 4 * 1024 * 1024) return;
    capture.lastPreviewAt = at;
    const clip = new Blob(capture.chunks, { type: capture.recorder.mimeType || 'audio/webm' });
    if (!clip.size || clip.size > 4 * 1024 * 1024) return;
    const controller = new AbortController();
    const active = () => this.#current(generation) && this.#capture === capture && !capture.cancelled && !controller.signal.aborted && this.#state.phase === 'listening';
    const preview = { controller, pending: Promise.resolve() };
    this.#preview = preview;
    // Cumulative container snapshots include the recording header. They are display-only:
    // final transcription alone may update the answer draft, retained clip or submission.
    preview.pending = Promise.resolve().then(async () => {
      if (!active()) return;
      try {
        const text = (await this.callbacks.transcribe(clip, controller.signal)).trim().slice(0, 18000);
        if (active() && text) this.#set({ caption: text, speaker: 'candidate', wordStart: 0, wordLength: 0, detail: capture.segments.length ? 'Provisional transcript of the current clip. Earlier clips are kept and will be joined after you finish speaking.' : 'Provisional local transcript snapshot. Updates are delayed by clip transcription, not streamed word by word. Keep speaking; the final transcript may change.' });
      } catch {
        if (active()) this.#set({ detail: 'Provisional local transcript unavailable for this snapshot. Keep speaking; the stopped clip will receive final local transcription.' });
      }
    }).finally(() => { if (this.#preview === preview) this.#preview = undefined; });
  }

  async #finishCapture(capture: Capture, generation: number, hold: boolean): Promise<void> {
    if (this.#capture !== capture || !this.#current(generation)) return;
    if (capture.rotating) await this.#pending;
    if (this.#capture !== capture || !this.#current(generation)) return;
    this.#capture = undefined;
    this.#stopCandidateActivity();
    this.#audioSpan = { startedAt: this.#audioSpan?.startedAt ?? capture.firstVoiceAt ?? capture.startedAt, endedAt: capture.lastVoiceAt };
    this.#set({ phase: 'thinking', detail: 'Finalizing the local clip transcript. Provisional snapshots may differ from this final transcription.' });
    try {
      if (capture.recorder.state !== 'inactive') capture.recorder.stop();
      await Promise.race([capture.ended, this.#delay(2000).then(() => { throw new Error('The browser recorder did not finish. The current clip was discarded.'); })]);
      if (!this.#current(generation) || capture.cancelled) return;
      this.#releaseMicrophone();
      this.#sealSegment(capture);
      if (!capture.segments.length) throw new Error('No audio was captured. Check the microphone and resume spoken mode.');
      await this.#preview?.pending;
      if (!this.#current(generation) || capture.cancelled) return;
      await this.#processClips(capture.segments, generation, hold);
    } catch (error) {
      if (this.#current(generation)) {
        if (capture.segments.length && !this.#failedClips.length) { this.#failedClips = [...capture.segments]; this.#failedHold = true; }
        this.#fail(this.#message(error, 'The audio clip could not be completed. Your existing transcript is kept.'));
      }
    }
  }

  async #processClips(clips: Blob[], generation: number, hold: boolean, retry = false): Promise<void> {
    await this.#preview?.pending;
    if (!this.#current(generation)) return;
    const operation = new AbortController();
    this.#operation = operation;
    this.#failedClips = [...clips];
    this.#failedHold = hold || this.#hold;
    this.#set({ phase: 'thinking', detail: 'Finalizing the local clip transcript. Provisional snapshots may differ from this final transcription.' });
    if (this.#failedClips.length > 1 && this.#preRollClips.has(this.#failedClips[0]!)) {
      try {
        const joined = await this.#joinPreRoll(this.#failedClips[0]!, this.#failedClips[1]!, operation.signal);
        if (!this.#current(generation) || operation.signal.aborted) return;
        // Retry the complete utterance, never the tiny opening fragment alone.
        this.#failedClips.splice(0, 2, joined);
      } catch {
        if (this.#current(generation)) {
          this.#failedHold = true;
          this.#fail('The interrupted answer could not be decoded as one utterance. Its original clips are held for retry. Resume to retry decoding, or stop spoken mode and use a typed answer.');
        }
        return;
      }
    }
    let text = '';
    while (this.#failedClips.length) {
      const clip = this.#failedClips[0]!;
      try { text = (await this.callbacks.transcribe(clip, operation.signal)).trim(); }
      catch (error) {
        if (this.#current(generation)) {
          this.#failedHold ||= this.#hold;
          this.#fail(`Local transcription failed. The clips are held in this tab for retry until you stop spoken mode. ${this.#message(error, '')}`);
        }
        return;
      }
      if (!this.#current(generation)) return;
      // An unclear segment must never silently disappear from a longer answer.
      if (!text && (retry || hold || this.#hold || clips.length > 1)) {
        this.#failedHold ||= this.#hold;
        this.#releaseMicrophone();
        this.#set({ phase: 'paused', detail: 'No clear speech was recognized. Your draft is kept and the remaining clips are held in this tab for retry.' });
        return;
      }
      this.#failedClips.shift();
      if (clips.length === 1 && !hold && !this.#hold && /^(?:(?:could|can|would)\s+you\s+(?:please\s+)?)?(?:repeat(?:\s+(?:the|that))?(?:\s+question)?|say\s+that\s+again)(?:\s+please)?[.!?\s]*$/i.test(text)) {
        if (this.#operation === operation) this.#operation = undefined;
        await this.repeatQuestion();
        return;
      }
      if (/^(?:(?:please[, ]+)?(?:let me think|give me (?:a|one) (?:moment|minute)|i need (?:a|some) (?:moment|time)(?: to think)?|thinking time))[.!?\s]*$/i.test(text)) {
        hold = true;
        this.#failedHold = true;
      } else if (text) {
        this.#draft = [this.#draft, text].filter(Boolean).join(' ');
        this.callbacks.draft(this.#draft);
        if (this.#draft.length > 18000) {
          this.#failedHold = true;
          this.#fail('Your transcript exceeds the 18,000-character answer limit. It remains in the text box. Stop spoken mode and shorten it before sending.');
          return;
        }
      }
    }
    if (this.#operation === operation) this.#operation = undefined;
    this.#set({ caption: this.#draft, speaker: 'candidate', wordStart: 0, wordLength: 0 });
    if (hold || this.#hold) {
      this.#releaseMicrophone();
      this.#set({ phase: 'paused', detail: hold && !this.#hold ? 'Microphone paused at the ten-minute recording limit. Your draft is kept. Turn it on again when ready.' : 'Microphone paused. Your draft is kept. Turn it on again when ready.' });
      return;
    }
    if (!text) {
      this.#set({ detail: 'No clear speech was recognized. No answer was submitted.' });
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#listen(generation);
      return;
    }
    if (this.#likelyClauseContinuation(text)) {
      this.#set({ phase: 'preparing', detail: 'This clip may end mid-thought. Continuing to listen; use Take thinking time when you are ready to pause.' });
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#listen(generation);
      return;
    }
    await this.#submit(generation);
  }

  /** Decode the recorder container first; concatenating WAV and WebM bytes is not audio. */
  async #joinPreRoll(prefix: Blob, recorded: Blob, signal: AbortSignal): Promise<Blob> {
    signal.throwIfAborted();
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context || recorded.size > 5 * 1024 * 1024) throw new Error('Audio decoding is unavailable.');
    const decoder = new Context({ sampleRate: LIVE_VOICE_SAMPLE_RATE });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: () => void = () => {};
    try {
      const work = async () => {
        const opening = await prefix.arrayBuffer();
        const head = new DataView(opening);
        if (opening.byteLength <= 44 || opening.byteLength > 44 + 8 * LIVE_VOICE_FRAME_BYTES || head.getUint16(20, true) !== 1 || head.getUint16(22, true) !== 1 || head.getUint32(24, true) !== LIVE_VOICE_SAMPLE_RATE || head.getUint16(34, true) !== 16 || head.getUint32(40, true) !== opening.byteLength - 44) throw new Error('Invalid microphone pre-roll.');
        const decoded = await decoder.decodeAudioData(await recorded.arrayBuffer());
        signal.throwIfAborted();
        if (!Number.isFinite(decoded.sampleRate) || decoded.sampleRate <= 0 || decoded.length <= 0 || decoded.length / decoded.sampleRate > 60 || decoded.numberOfChannels < 1 || decoded.numberOfChannels > 8) throw new Error('The recorder segment exceeds the decode bound.');
        const count = Math.round(decoded.length * LIVE_VOICE_SAMPLE_RATE / decoded.sampleRate);
        const first = (opening.byteLength - 44) / 2;
        const output = new ArrayBuffer(44 + (first + count) * 2), view = new DataView(output);
        new Uint8Array(output, 0, opening.byteLength).set(new Uint8Array(opening));
        view.setUint32(4, output.byteLength - 8, true); view.setUint32(40, output.byteLength - 44, true);
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
        for (let index = 0; index < count; index++) {
          const position = index * decoded.sampleRate / LIVE_VOICE_SAMPLE_RATE;
          const low = Math.min(decoded.length - 1, Math.floor(position)), high = Math.min(decoded.length - 1, low + 1), fraction = position - low;
          let sample = 0;
          for (const channel of channels) sample += channel[low]! * (1 - fraction) + channel[high]! * fraction;
          sample = Math.max(-1, Math.min(1, sample / channels.length));
          view.setInt16(44 + (first + index) * 2, Number.isFinite(sample) ? Math.round(sample * (sample < 0 ? 32768 : 32767)) : 0, true);
        }
        return new Blob([output], { type: 'audio/wav' });
      };
      return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason ?? new Error('Audio preparation cancelled.'));
        signal.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => reject(new Error('Audio decoding timed out.')), 5000);
      })]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (decoder.state !== 'closed') void decoder.close().catch(() => undefined);
    }
  }

  /** Conservative English connector check; this is not semantic end-of-turn detection. */
  #likelyClauseContinuation(text: string): boolean {
    const value = text.trim();
    if (!value) return false;
    if (/[,;:…—-]$/u.test(value)) return true;
    const withoutSentencePunctuation = value.replace(/[.!?]+$/u, '').trim();
    return /\b(?:and|but|because|if|when|while|unless|although|which|that|who|whose|where|so|or|to|for|with|as|um|uh)$/iu.test(withoutSentencePunctuation);
  }

  async #submit(generation: number): Promise<void> {
    if (!this.#draft.trim() || !this.#current(generation)) return;
    this.#releaseMicrophone();
    const operation = new AbortController();
    this.#operation = operation;
    this.#set({ phase: 'thinking', detail: 'Answer saved for submission. Waiting for the interview follow-up.' });
    try {
      const reply = await this.callbacks.submit(this.#draft, this.#turnId, operation.signal, this.#audioSpan);
      if (!this.#current(generation)) return;
      this.#draft = '';
      this.#audioSpan = undefined;
      this.#turnId = reply.turnId;
      this.#question = reply.question;
      this.#questionPending = true;
      this.#set({ turnId: reply.turnId });
      if (reply.complete) { if (reply.readAloud) this.readAloud(reply.question); else this.stop(); return; }
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#speak(reply.question, generation);
    } catch (error) {
      if (this.#current(generation)) this.#fail(`The saved answer could not get a follow-up. Stop spoken mode and use Retry saved answer with the same turn. ${this.#message(error, '')}`);
    }
  }

  #speak(text: string, generation: number): void {
    if (!this.#current(generation) || this.#hold) return;
    this.#discardCapture();
    this.#activity?.clear();
    this.#cancelPlayback();
    this.#questionPending = true;
    const spokenText = formatSpeechForPlayback(text) || text;
    this.#set({ phase: 'preparing', caption: spokenText, speaker: 'interviewer', wordStart: 0, wordLength: 0, detail: 'Preparing the interviewer’s voice.' });
    void this.#playQuestion(spokenText, generation, this.#playback);
  }

  async #playQuestion(text: string, generation: number, playback: number): Promise<void> {
    const active = () => this.#current(generation) && playback === this.#playback && !this.#hold;
    if (this.callbacks.synthesize && !this.callbacks.preferredVoiceURI?.()) {
      const controller = new AbortController();
      this.#playbackRequest = controller;
      let started = false;
      try {
        let generated = false;
        for (const chunk of splitSpeechText(text)) {
          const audio = await this.callbacks.synthesize(chunk, controller.signal);
          if (!active()) return;
          if (!audio) {
            if (generated) throw new Error('The selected voice stopped generating audio.');
            break;
          }
          generated = true;
          this.#clearPlaybackLimit();
          this.#watchPlayback(chunk, active);
          await this.#playAudio(audio, controller.signal, () => {
            if (!active() || started) return;
            started = true;
            this.#playbackStarted('the configured local voice');
          });
          if (!active()) return;
        }
        if (generated) {
          if (active()) this.#playbackEnded(generation, active);
          return;
        }
      } catch(error) {
        if (!active()) return;
        this.#clearPlaybackLimit();
        this.#fail(started ? 'The selected voice stopped. Resume to replay the question or use typed answers.' : 'The selected natural voice is unavailable. ' + (error instanceof Error ? error.message : 'Retry or choose another voice in Settings → AI & voice.'));
        return;
      } finally {
        if (this.#playbackRequest === controller) this.#playbackRequest = undefined;
      }
    }
    if (active()) this.#playBrowserVoice(text, generation, active);
  }

  async #playAudio(wav: Blob, signal: AbortSignal, started: () => void): Promise<void> {
    signal.throwIfAborted();
    const audio = new Audio();
    const source = URL.createObjectURL(wav);
    let cancel: () => void = () => {};
    let meter: { start(): void; quiet(): void; dispose(): void } | undefined;
    try {
      meter = this.#createPlaybackMeter(audio, signal);
      await new Promise<void>((resolve, reject) => {
        cancel = () => { audio.pause(); reject(signal.reason); };
        signal.addEventListener('abort', cancel, { once: true });
        audio.onplaying = () => { if (!signal.aborted) { started(); meter?.start(); } };
        audio.onpause = audio.onwaiting = audio.onstalled = () => meter?.quiet();
        audio.onvolumechange = () => { if (audio.muted || audio.volume === 0) meter?.quiet(); else if (!audio.paused) meter?.start(); };
        audio.onended = () => { meter?.quiet(); resolve(); };
        audio.onerror = () => { meter?.quiet(); reject(new Error('The browser could not play local speech.')); };
        audio.src = source;
        audio.play().catch(reject);
      });
    } finally {
      signal.removeEventListener('abort', cancel);
      meter?.dispose();
      audio.onpause = audio.onwaiting = audio.onstalled = audio.onvolumechange = null;
      audio.onplaying = audio.onended = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      URL.revokeObjectURL(source);
    }
  }

  /** One output graph per Audio element; unsupported/suspended analysis stays static. */
  #createPlaybackMeter(audio: HTMLAudioElement, signal: AbortSignal): { start(): void; quiet(): void; dispose(): void } | undefined {
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return undefined;
    let context: AudioContext | undefined;
    let ownsContext = false;
    let analyser: AnalyserNode | undefined;
    let source: MediaElementAudioSourceNode | undefined;
    const closeOwned = () => { if (ownsContext && context && context.state !== 'closed') void context.close().catch(() => undefined); };
    const disconnect = (node?: AudioNode) => { try { node?.disconnect(); } catch {} };
    try {
      context = this.#context;
      if (!context) { context = new Context(); ownsContext = true; }
      if (context.state !== 'running' || typeof context.createMediaElementSource !== 'function') { closeOwned(); return undefined; }
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0;
      source = context.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(context.destination);
    } catch {
      // A source-bound element must retain a single audible route even if analysis fails.
      disconnect(source);
      disconnect(analyser);
      if (source && context) {
        try { source.connect(context.destination); } catch (error) { closeOwned(); throw error; }
        return { start() {}, quiet() {}, dispose: () => { disconnect(source); closeOwned(); } };
      }
      closeOwned();
      return undefined;
    }
    const samples = new Float32Array(analyser.fftSize);
    const outputContext = context, outputAnalyser = analyser, outputSource = source;
    let timer: ReturnType<typeof setInterval> | undefined;
    let disposed = false;
    const publish = (level: number) => {
      if (!disposed && this.#cancelPlaybackMeter === dispose && (this.#state.interviewerLevel ?? 0) !== level) this.#set({ interviewerLevel: level });
    };
    const quiet = () => { if (timer !== undefined) clearInterval(timer); timer = undefined; publish(0); };
    const sample = () => {
      if (signal.aborted || this.#state.phase !== 'speaking' || audio.paused || audio.ended || audio.muted || audio.volume === 0 || outputContext.state !== 'running') { quiet(); return; }
      try {
        outputAnalyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        publish(Number.isFinite(rms) ? Math.round(Math.max(0, Math.min(1, rms)) * 10000) / 10000 : 0);
      } catch { quiet(); }
    };
    const dispose = () => {
      if (disposed) return;
      quiet();
      disposed = true;
      disconnect(outputSource);
      disconnect(outputAnalyser);
      closeOwned();
      if (this.#cancelPlaybackMeter === dispose) this.#cancelPlaybackMeter = undefined;
    };
    this.#cancelPlaybackMeter = dispose;
    return { quiet, dispose, start: () => { if (disposed || signal.aborted || timer !== undefined) return; timer = setInterval(sample, 40); sample(); } };
  }

  #playBrowserVoice(text: string, generation: number, active: () => boolean): void {
    const synthesis = window.speechSynthesis;
    if (!synthesis || typeof SpeechSynthesisUtterance === 'undefined') { this.#fail('No natural English voice is available. Choose a voice in Settings → AI & voice or use typed answers.'); return; }
    const ready = (): boolean => {
      if (!active()) return false;
      const voices = synthesis.getVoices().filter(item => item.localService && item.lang.toLowerCase().startsWith('en'));
      const voice = selectInterviewerVoice(voices, this.callbacks.preferredVoiceURI?.());
      if (!voice) return false;
      this.#cancelVoiceWait?.();
      this.#cancelVoiceWait = undefined;
      this.#playUtterance(text, voice, generation, active);
      return true;
    };
    if (ready()) return;
    this.#set({ detail: 'Waiting for the selected natural English voice.' });
    const timeout = setTimeout(() => {
      if (active()) this.#fail('No natural English voice is available. Choose a voice in Settings → AI & voice or use typed answers.');
    }, 2000);
    this.#cancelVoiceWait = () => { clearTimeout(timeout); synthesis.removeEventListener?.('voiceschanged', ready); };
    synthesis.addEventListener?.('voiceschanged', ready);
    ready();
  }

  #playUtterance(text: string, voice: SpeechSynthesisVoice, generation: number, active: () => boolean): void {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = .9;
    utterance.pitch = 1;
    this.#watchPlayback(text, active);
    utterance.onstart = () => { if (active()) this.#playbackStarted('the browser’s on-device voice'); };
    utterance.onboundary = event => {
      if (!active() || event.name !== 'word') return;
      const length = event.charLength || (text.slice(event.charIndex).match(/^\S+/)?.[0].length ?? 0);
      this.#set({ wordStart: event.charIndex, wordLength: length });
    };
    utterance.onend = () => { if (active()) this.#playbackEnded(generation, active); };
    utterance.onerror = event => { if (active()) this.#fail(`On-device voice failed (${event.error}). Your transcript is kept. Resume or use typed answers.`); };
    try { window.speechSynthesis.speak(utterance); }
    catch (error) { if (active()) this.#fail(this.#message(error, 'On-device voice could not start. Resume to replay the question.')); }
  }

  #watchPlayback(text: string, active: () => boolean): void {
    this.#playbackLimit = setTimeout(() => { if (active()) this.#fail('Voice playback did not complete. Resume spoken mode or use typed answers.'); }, Math.min(180000, Math.max(15000, text.length * 160)));
  }

  #clearPlaybackLimit(): void {
    if (this.#playbackLimit) clearTimeout(this.#playbackLimit);
    this.#playbackLimit = undefined;
  }

  #playbackStarted(voice: string): void {
    const captureWarning = this.callbacks.candidateActivity && !this.#playbackOnly ? 'Microphone audio may be analyzed locally for speech interruption, with up to 640 ms held briefly in memory. Answer recording starts after playback stops.' : 'Microphone audio is not recorded during playback.';
    this.#set({ phase: 'speaking', detail: `AI interviewer speaking through ${voice}. ${captureWarning}`, ...(this.#turnEndedAt === undefined ? {} : { firstAudioMs: performance.now() - this.#turnEndedAt }) });
  }

  #playbackEnded(generation: number, active: () => boolean): void {
    if (!this.#questionPending) return;
    this.#clearPlaybackLimit();
    this.#questionPending = false;
    if (this.#playbackOnly) { this.stop(); return; }
    this.#captureTail = { generation, playback: this.#playback };
    this.#set({ phase: 'preparing', wordStart: 0, wordLength: 0, detail: 'Question finished. Opening your microphone after the playback tail.' });
    this.#pending = this.#delay(250).then(() => { if (active()) this.#listen(generation); });
  }

  #cancelPlayback(): void {
    this.#playback++;
    this.#captureTail = undefined;
    this.#cancelPlaybackMeter?.();
    this.#cancelPlaybackMeter = undefined;
    this.#cancelVoiceWait?.();
    this.#cancelVoiceWait = undefined;
    this.#playbackRequest?.abort();
    this.#playbackRequest = undefined;
    this.#clearPlaybackLimit();
    if (this.#state.active) window.speechSynthesis?.cancel();
  }
  #discardCapture(): void {
    const capture = this.#capture;
    this.#capture = undefined;
    if (!capture) return;
    this.#preview?.controller.abort();
    capture.cancelled = true;
    capture.chunks = [];
    if (capture.recorder.state !== 'inactive') { try { capture.recorder.stop(); } catch { capture.resolve(); } }
  }
  #stopCandidateActivity(): void {
    this.#activityRequest?.abort();
    this.#activityRequest = undefined;
    this.#activity?.close();
    this.#activity = undefined;
  }
  #releaseMicrophone(): void {
    this.#stopCandidateActivity();
    if (this.#monitor) clearInterval(this.#monitor);
    this.#monitor = undefined;
    const stream = this.#stream;
    this.#stream = undefined;
    stream?.getTracks().forEach(track => { try { track.stop(); } catch {} });
    const context = this.#context;
    this.#context = undefined;
    this.#analyser = undefined;
    this.#samples = undefined;
    if (context && context.state !== 'closed') void context.close().catch(() => undefined);
  }
  #fail(detail: string): void {
    if (this.#capture?.segments.length) {
      this.#failedClips = [...this.#capture.segments];
      this.#failedHold = true;
      detail += ' Earlier completed clips are held in this tab for retry; the unfinished clip may be incomplete.';
    }
    this.#generation++;
    this.#cancelPlayback();
    this.#preview?.controller.abort();
    this.#operation?.abort();
    this.#operation = undefined;
    this.#discardCapture();
    this.#releaseMicrophone();
    if (this.#sessionLimit) clearTimeout(this.#sessionLimit);
    this.#sessionLimit = undefined;
    this.#set({ phase: 'error', detail });
  }
}
