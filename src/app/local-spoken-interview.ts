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
  audioLevel: number;
  firstAudioMs?: number;
  cancelDispatchMs?: number;
}
export interface SpokenVoiceOption { name: string; lang: string; }
export interface SpokenReply { question: string; turnId: string; complete: boolean; }
export interface SpokenCaptureSpan { startedAt: number; endedAt: number; }
interface SpokenCallbacks {
  retentionToken?(): number;
  clip?(clip: Blob, turnId: string, durationMs: number, token: number): void;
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
  lastVoiceAt: number;
  lastPreviewAt: number;
  voicedMs: number;
  firstVoiceAt?: number;
  bytes: number;
  cancelled: boolean;
  ended: Promise<void>;
  resolve(): void;
}
export const initialSpokenSnapshot = (): SpokenSnapshot => ({ active: false, phase: 'off', detail: '', caption: '', speaker: 'interviewer', wordStart: 0, wordLength: 0, turnId: '', sequence: 0, audioLevel: 0 });

const EXCLUDED_NOVELTY_VOICES = /^(?:albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox)$/i;

export function formatSpeechForPlayback(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' a code snippet ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/(\*\*|__|\*|_)(.*?)\1/g, '$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function localEnglishVoiceList(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !window.speechSynthesis) return [];
  const seen = new Set<string>();
  return window.speechSynthesis.getVoices()
    .filter(item => {
      const name = item.name?.trim();
      if (!name || !item.localService || !item.lang?.toLowerCase().startsWith('en')) return false;
      if (EXCLUDED_NOVELTY_VOICES.test(name)) return false;
      if (seen.has(name)) return false;
      seen.add(name);
      return true;
    })
    .sort((a, b) => voicePreference(b.name, b.lang) - voicePreference(a.name, a.lang));
}

export function selectLocalEnglishVoice(voiceName?: string): SpeechSynthesisVoice | undefined {
  const voices = localEnglishVoiceList();
  if (voiceName) {
    const preferred = voices.find(item => item.name === voiceName);
    if (preferred) return preferred;
  }
  return voices[0];
}

export function listLocalEnglishVoices(): SpokenVoiceOption[] {
  return localEnglishVoiceList().map(item => ({ name: item.name, lang: item.lang }));
}

function voicePreference(name: string, lang: string): number {
  const voice = name.toLowerCase();
  let score = lang.toLowerCase().startsWith('en-us') ? 2 : lang.toLowerCase().startsWith('en-gb') ? 1 : 0;
  if (/natural|enhanced|premium|neural|siri/.test(voice)) score += 8;
  if (/aria|jenny|samantha|ava|daniel|serena|moira|tessa|karen|zoe/.test(voice)) score += 6;
  if (/compact|basic|robot|espeak|eloquence/.test(voice)) score -= 5;
  return score;
}

/** One bounded local loop. No browser recognition, remote fallback, retained recording or credentials. */
export class LocalSpokenInterview {
  #state = initialSpokenSnapshot();
  #generation = 0;
  #playback = 0;
  #stream?: MediaStream;
  #context?: AudioContext;
  #analyser?: AnalyserNode;
  #samples?: Float32Array<ArrayBuffer>;
  #monitor?: ReturnType<typeof setInterval>;
  #sessionLimit?: ReturnType<typeof setTimeout>;
  #sessionStartedAt = 0;
  #playbackLimit?: ReturnType<typeof setTimeout>;
  #capture?: Capture;
  #operation?: AbortController;
  #preview?: { controller: AbortController; pending: Promise<void> };
  #pending: Promise<void> = Promise.resolve();
  #draft = '';
  #failedClip?: Blob;
  #question = '';
  #turnId = '';
  #hold = false;
  #silenceMs = 3000;
  #voiceName = '';
  #speechRate = .9;
  #role: 'interviewer' | 'coach' = 'interviewer';
  #lastTick = 0;
  #noiseFloor = .004;
  #turnEndedAt?: number;
  #audioSpan?: SpokenCaptureSpan;

  constructor(private readonly callbacks: SpokenCallbacks) {}
  get state(): Readonly<SpokenSnapshot> { return this.#state; }

  async start(question: string, turnId: string, draft = '', silenceMs = 3000, grantedStream?: MediaStream, options?: { voiceName?: string; speechRate?: number; role?: 'interviewer' | 'coach' }): Promise<void> {
    this.stop();
    const generation = this.#generation;
    this.#question = question;
    this.#turnId = turnId;
    this.#draft = draft;
    this.#silenceMs = Math.max(1500, Math.min(8000, silenceMs));
    this.#voiceName = options?.voiceName ?? '';
    this.#speechRate = Math.max(.75, Math.min(1.25, options?.speechRate ?? .9));
    this.#role = options?.role ?? 'interviewer';
    this.#set({ active: true, phase: 'preparing', detail: 'Requesting microphone access for the local spoken loop.', turnId, audioLevel: 0 });
    try {
      await this.#openMicrophone(generation, grantedStream);
      if (!this.#current(generation)) return;
      this.#sessionStartedAt = performance.now();
      this.#scheduleSessionLimit(generation);
      this.#speak(question, generation);
    } catch (error) {
      if (this.#current(generation)) this.#fail(this.#message(error, 'Microphone setup failed. Use typed answers or retry spoken mode.'));
    }
  }

  /** Explicit barge-in: cancel local output before opening the candidate recorder. */
  interrupt(): void {
    if (!this.#state.active || !['speaking', 'preparing'].includes(this.#state.phase)) return;
    const at = performance.now();
    this.#cancelPlayback();
    this.#set({ cancelDispatchMs: performance.now() - at, phase: 'preparing', detail: 'Interviewer interrupted. Opening your microphone after the playback tail.' });
    const generation = this.#generation;
    this.#pending = this.#delay(250).then(() => { if (this.#current(generation) && this.#stream) this.#listen(generation); });
  }

  async repeatQuestion(): Promise<void> {
    if (!this.#state.active || !this.#question) return;
    const generation = this.#generation;
    this.#hold = false;
    this.#cancelPlayback();
    this.#discardCapture();
    try {
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#speak(this.#question, generation);
    } catch (error) {
      if (this.#current(generation)) this.#fail(this.#message(error, 'Microphone could not resume to repeat the question. Your draft is kept.'));
    }
  }

  async takeThinkingTime(): Promise<void> {
    if (!this.#state.active) return;
    if (this.#state.phase === 'thinking') {
      if (this.#failedClip) {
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
      this.#discardCapture();
      this.#releaseMicrophone();
      this.#set({ phase: 'paused', detail: 'Microphone paused. Your draft is kept. Turn it on again when you are ready.' });
    }
  }

  async resume(): Promise<void> {
    if (!this.#state.active || !['paused', 'error'].includes(this.#state.phase)) return;
    const generation = this.#generation;
    this.#sessionStartedAt = performance.now();
    this.#scheduleSessionLimit(generation);
    this.#hold = false;
    this.#set({ phase: 'preparing', detail: 'Restarting the local microphone.' });
    try {
      if (this.#failedClip) {
        const clip = this.#failedClip;
        this.#failedClip = undefined;
        await this.#processClip(clip, generation, false);
      } else {
        await this.#openMicrophone(generation);
        if (this.#current(generation)) this.#listen(generation);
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
    this.#failedClip = undefined;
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
  get hasUnsubmittedAudio(): boolean { return Boolean(this.#failedClip || this.#capture); }

  #scheduleSessionLimit(generation: number): void {
    if (this.#sessionLimit) clearTimeout(this.#sessionLimit);
    const remaining = Math.max(0, 2 * 60 * 60 * 1000 - (performance.now() - this.#sessionStartedAt));
    this.#sessionLimit = setTimeout(() => {
      if (this.#current(generation)) this.#fail('Spoken mode reached its two-hour device limit. Your saved round can be resumed.');
    }, remaining);
  }

  #current(generation: number): boolean { return generation === this.#generation && this.#state.active; }
  #set(patch: Partial<SpokenSnapshot>): void {
    this.#state = { ...this.#state, ...patch, sequence: this.#state.sequence + 1 };
    this.callbacks.change({ ...this.#state });
  }
  #message(error: unknown, fallback: string): string { return error instanceof Error && error.message ? error.message : fallback; }
  #delay(ms: number): Promise<void> { return new Promise(resolve => setTimeout(resolve, ms)); }

  async #openMicrophone(generation: number, grantedStream?: MediaStream): Promise<void> {
    if (this.#stream) return;
    const Context = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || !Context) throw new Error('This browser cannot run local pause detection. Use local dictation or typed answers.');
    const stream = grantedStream ?? await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    if (!this.#current(generation)) { stream.getTracks().forEach(track => track.stop()); return; }
    if (!stream.getAudioTracks().length) { stream.getTracks().forEach(track => track.stop()); throw new Error('No audio input track was available. Check your microphone.'); }
    this.#stream = stream;
    const context = new Context();
    this.#context = context;
    if (context.state === 'suspended') await Promise.race([context.resume(), this.#delay(3000).then(() => { throw new Error('The browser paused audio processing. Retry with a user click or use typed answers.'); })]);
    if (!this.#current(generation)) {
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
    const level = rms >= threshold ? Math.min(1, Number(((rms - threshold) / .14).toFixed(2))) : 0;
    if ((level === 0 && this.#state.audioLevel !== 0) || Math.abs(level - this.#state.audioLevel) >= .08) {
      this.#set({ audioLevel: level });
    }
    if (rms >= threshold) { capture.firstVoiceAt ??= now; capture.voicedMs += delta; capture.lastVoiceAt = now; }
    else this.#noiseFloor = Math.max(.002, Math.min(.012, this.#noiseFloor * .98 + rms * .02));
    if (capture.voicedMs >= 250 && now - capture.lastVoiceAt >= this.#silenceMs) {
      this.#turnEndedAt = now;
      this.#pending = this.#finishCapture(capture, generation, this.#hold);
    } else if (now - capture.startedAt >= 55000 || capture.bytes > 4 * 1024 * 1024) {
      if (capture.voicedMs >= 250) this.#pending = this.#finishCapture(capture, generation, true);
      else { this.#discardCapture(); this.#listen(generation); }
    } else if (capture.voicedMs >= 250 && now - capture.lastPreviewAt >= 5000) {
      this.#previewCapture(capture, generation, now);
    }
  }

  #listen(generation: number): void {
    if (!this.#current(generation) || !this.#stream || this.#capture) return;
    try {
      let resolve!: () => void;
      const recorder = new MediaRecorder(this.#stream);
      const capture: Capture = { retentionToken: this.callbacks.retentionToken?.() ?? -1, recorder, chunks: [], startedAt: performance.now(), lastVoiceAt: performance.now(), lastPreviewAt: performance.now(), voicedMs: 0, bytes: 0, cancelled: false, ended: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() };
      this.#capture = capture;
      recorder.ondataavailable = event => { if (!capture.cancelled && event.data.size) { capture.chunks.push(event.data); capture.bytes += event.data.size; } };
      recorder.onstop = () => capture.resolve();
      recorder.onerror = () => { capture.resolve(); if (this.#current(generation)) this.#fail('Audio capture failed. Your existing transcript is kept. Check the microphone and resume.'); };
      recorder.start(250);
      this.#set({ phase: 'listening', detail: `Listening. A ${this.#silenceMs / 1000}-second quiet pause sends your answer. Use thinking time for a longer pause. Provisional local transcript snapshots update about every five seconds after transcription; this is not word streaming.`, caption: this.#draft, speaker: 'candidate', wordStart: 0, wordLength: 0 });
    } catch (error) { this.#fail(this.#message(error, 'Audio capture could not start. Use local dictation or typed answers.')); }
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
        if (active() && text) this.#set({ caption: text, speaker: 'candidate', wordStart: 0, wordLength: 0, detail: 'Provisional local transcript snapshot. Updates are delayed by clip transcription, not streamed word by word. Keep speaking; the final transcript may change.' });
      } catch {
        if (active()) this.#set({ detail: 'Provisional local transcript unavailable for this snapshot. Keep speaking; the stopped clip will receive final local transcription.' });
      }
    }).finally(() => { if (this.#preview === preview) this.#preview = undefined; });
  }

  async #finishCapture(capture: Capture, generation: number, hold: boolean): Promise<void> {
    if (this.#capture !== capture || !this.#current(generation)) return;
    this.#capture = undefined;
    this.#audioSpan = { startedAt: this.#audioSpan?.startedAt ?? capture.firstVoiceAt ?? capture.startedAt, endedAt: capture.lastVoiceAt };
    this.#set({ phase: 'thinking', audioLevel: 0, detail: 'Finalizing the local clip transcript. Provisional snapshots may differ from this final transcription.' });
    try {
      if (capture.recorder.state !== 'inactive') capture.recorder.stop();
      await Promise.race([capture.ended, this.#delay(2000).then(() => { throw new Error('The browser recorder did not finish. The current clip was discarded.'); })]);
      if (!this.#current(generation) || capture.cancelled) return;
      this.#releaseMicrophone();
      const clip = new Blob(capture.chunks, { type: capture.recorder.mimeType || 'audio/webm' });
      capture.chunks = [];
      if (!clip.size) throw new Error('No audio was captured. Check the microphone and resume spoken mode.');
      this.callbacks.clip?.(clip, this.#turnId, performance.now() - capture.startedAt, capture.retentionToken);
      await this.#preview?.pending;
      if (!this.#current(generation) || capture.cancelled) return;
      await this.#processClip(clip, generation, hold);
    } catch (error) { if (this.#current(generation)) this.#fail(this.#message(error, 'The audio clip could not be completed. Your existing transcript is kept.')); }
  }

  async #processClip(clip: Blob, generation: number, hold: boolean): Promise<void> {
    await this.#preview?.pending;
    if (!this.#current(generation)) return;
    const operation = new AbortController();
    this.#operation = operation;
    this.#failedClip = clip;
    this.#set({ phase: 'thinking', detail: 'Finalizing the local clip transcript. Provisional snapshots may differ from this final transcription.' });
    let text: string;
    try { text = (await this.callbacks.transcribe(clip, operation.signal)).trim(); }
    catch (error) {
      if (this.#current(generation)) {
        this.#fail(`Local transcription failed. The clip is held in this tab for retry until you stop spoken mode. ${this.#message(error, '')}`);
      }
      return;
    }
    if (!this.#current(generation)) return;
    if (this.#operation === operation) this.#operation = undefined;
    this.#failedClip = undefined;
    if (!text) {
      if (hold || this.#hold) {
        this.#failedClip = clip;
        this.#releaseMicrophone();
        this.#set({ phase: 'paused', detail: 'No clear speech was recognized. The microphone is paused; your draft is kept and the clip is held in this tab for retry.' });
        return;
      }
      this.#set({ detail: 'No clear speech was recognized. No answer was submitted.' });
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#listen(generation);
      return;
    }
    if (this.#role === 'interviewer' && /^(?:(?:could|can|would)\s+you\s+(?:please\s+)?)?(?:repeat(?:\s+(?:the|that))?(?:\s+question)?|say\s+that\s+again)(?:\s+please)?[.!?\s]*$/i.test(text)) {
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#speak(this.#question, generation);
      return;
    }
    if (/^(?:(?:please[, ]+)?(?:let me think|give me (?:a|one) (?:moment|minute)|i need (?:a|some) (?:moment|time)(?: to think)?|thinking time))[.!?\s]*$/i.test(text)) hold = true;
    else {
      this.#draft = [this.#draft, text].filter(Boolean).join(' ');
      this.callbacks.draft(this.#draft);
      if(this.#draft.length>18000){this.#fail('Your transcript exceeds the 18,000-character answer limit. It remains in the text box. Stop spoken mode and shorten it before sending.');return;}
    }
    this.#set({ caption: text, speaker: 'candidate', wordStart: 0, wordLength: 0 });
    if (hold || this.#hold) {
      this.#releaseMicrophone();
      this.#set({ phase: 'paused', detail: 'Microphone paused after the clip limit. Your draft is kept. Turn it on again when ready.' });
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

  /** Conservative English connector and hesitation check; this is not semantic end-of-turn detection. */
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
    this.#set({ phase: 'thinking', detail: this.#role === 'coach' ? 'Message sent. Waiting for the coach reply.' : 'Answer saved for submission. Waiting for the interview follow-up.' });
    try {
      const reply = await this.callbacks.submit(this.#draft, this.#turnId, operation.signal, this.#audioSpan);
      if (!this.#current(generation)) return;
      this.#draft = '';
      this.#audioSpan = undefined;
      this.#turnId = reply.turnId;
      this.#question = reply.question;
      this.#set({ turnId: reply.turnId });
      if (reply.complete) { this.stop(); return; }
      await this.#openMicrophone(generation);
      if (this.#current(generation)) this.#speak(reply.question, generation);
    } catch (error) {
      if (this.#current(generation)) this.#fail(`The saved answer could not get a follow-up. Stop spoken mode and use Retry saved answer with the same turn. ${this.#message(error, '')}`);
    }
  }

  #speak(text: string, generation: number): void {
    if (!this.#current(generation)) return;
    this.#discardCapture();
    this.#cancelPlayback();
    const voice = selectLocalEnglishVoice(this.#voiceName);
    if (!voice || typeof SpeechSynthesisUtterance === 'undefined') { this.#fail('No on-device English voice is available. Use typed answers or local dictation; no remote voice was started.'); return; }
    const playback = this.#playback;
    const spokenText = formatSpeechForPlayback(text) || text;
    const utterance = new SpeechSynthesisUtterance(spokenText);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = this.#speechRate;
    utterance.pitch = 1.04;
    this.#set({ phase: 'preparing', caption: spokenText, speaker: 'interviewer', wordStart: 0, wordLength: 0, detail: this.#role === 'coach' ? 'Starting the on-device coach voice.' : 'Starting the on-device interviewer voice.' });
    const active = () => this.#current(generation) && playback === this.#playback;
    this.#playbackLimit = setTimeout(() => { if (active()) this.#fail('On-device voice playback did not complete. Resume spoken mode or use typed answers.'); }, Math.min(180000, Math.max(15000, spokenText.length * 160)));
    utterance.onstart = () => { if (active()) this.#set({ phase: 'speaking', detail: this.#role === 'coach' ? 'AI coach speaking through the on-device voice. Microphone audio is not recorded during playback.' : 'AI interviewer speaking through the on-device voice. Microphone audio is not recorded during playback.', ...(this.#turnEndedAt === undefined ? {} : { firstAudioMs: performance.now() - this.#turnEndedAt }) }); };
    utterance.onboundary = event => {
      if (!active() || event.name !== 'word') return;
      const length = event.charLength || (spokenText.slice(event.charIndex).match(/^\S+/)?.[0].length ?? 0);
      this.#set({ wordStart: event.charIndex, wordLength: length });
    };
    utterance.onend = () => {
      if (!active()) return;
      if (this.#playbackLimit) clearTimeout(this.#playbackLimit);
      this.#playbackLimit = undefined;
      this.#set({ phase: 'preparing', wordStart: 0, wordLength: 0, detail: 'Question finished. Opening your microphone after the playback tail.' });
      this.#pending = this.#delay(250).then(() => { if (active()) this.#listen(generation); });
    };
    utterance.onerror = event => { if (active()) this.#fail(`On-device voice failed (${event.error}). Your transcript is kept. Resume or use typed answers.`); };
    window.speechSynthesis.speak(utterance);
  }

  #cancelPlayback(): void {
    this.#playback++;
    if (this.#playbackLimit) clearTimeout(this.#playbackLimit);
    this.#playbackLimit = undefined;
    window.speechSynthesis?.cancel();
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
  #releaseMicrophone(): void {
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
    this.#generation++;
    this.#cancelPlayback();
    this.#preview?.controller.abort();
    this.#operation?.abort();
    this.#operation = undefined;
    this.#discardCapture();
    this.#releaseMicrophone();
    if (this.#sessionLimit) clearTimeout(this.#sessionLimit);
    this.#sessionLimit = undefined;
    this.#set({ phase: 'error', audioLevel: 0, detail });
  }
}
