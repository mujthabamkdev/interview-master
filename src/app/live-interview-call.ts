import { LIVE_VOICE_CONNECT_TIMEOUT_MS, LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_PENDING_FRAMES, LIVE_VOICE_WIRE_BYTES, LIVE_VOICE_PROTOCOL, LIVE_VOICE_SAMPLE_RATE, type LiveVoiceEvent, type LiveVoicePlaybackFrame } from '../../shared/live-voice';

export interface LiveCallState {
  phase: 'off' | 'connecting' | 'connected' | 'error';
  reconnecting: boolean;
  conversationPhase: 'listening' | 'thinking' | 'speaking' | 'holding';
  muted: boolean;
  candidateSpeaking: boolean;
  interviewerSpeaking: boolean;
  interviewerLevel: number;
  candidateCaption: string;
  finalCandidateCaption: string;
  interviewerCaption: string;
  fullInterviewerCaption: string;
  interviewerTurnId: string;
  controlPending: boolean;
  error: string;
}

export const initialCallState = (): LiveCallState => ({
  phase: 'off', reconnecting: false, conversationPhase: 'listening', muted: false, candidateSpeaking: false, interviewerSpeaking: false,
  fullInterviewerCaption: '', interviewerTurnId: '', controlPending: false, interviewerLevel: 0, candidateCaption: '', finalCandidateCaption: '', interviewerCaption: '', error: '',
});

function isLiveVoiceEvent(value: unknown): value is LiveVoiceEvent | PlaybackFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  const id = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 160;
  const sequence = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!['ready', 'ack', 'error'].includes(String(event.type)) &&
      !(id(event.eventId) && id(event.callId) && id(event.turnId) && sequence(event.sequence) && ['candidate', 'interviewer'].includes(String(event.speakerId)))) return false;
  switch (event.type) {
    case 'playback-frame': {
      const caption = event.caption as PlaybackFrame['caption'];
      return event.speakerId === 'interviewer' && sequence(event.frameSequence) && (caption === undefined || Boolean(caption && typeof caption.text === 'string' && caption.text.length <= 32000 && sequence(caption.utteranceStartMs) && sequence(caption.sourceStartMs) && sequence(caption.sourceEndMs) && caption.sourceStartMs >= caption.utteranceStartMs && caption.sourceEndMs >= caption.sourceStartMs));
    }
    case 'ready': return id(event.callId) && sequence(event.nextFrameSequence) && typeof event.resumed === 'boolean';
    case 'ack': return sequence(event.nextFrameSequence);
    case 'state': return ['listening', 'thinking', 'speaking', 'holding'].includes(String(event.phase));
    case 'interrupted': return true;
    case 'candidate-activity': return typeof event.speaking === 'boolean';
    case 'caption': return (event.snapshot === undefined || typeof event.snapshot === 'boolean') && (event.utteranceStartMs === undefined || sequence(event.utteranceStartMs)) && typeof event.text === 'string' && sequence(event.startMs) && sequence(event.endMs) && (event.endMs as number) >= (event.startMs as number);
    case 'candidate-caption': return typeof event.text === 'string' && typeof event.final === 'boolean' && sequence(event.startMs) && sequence(event.endMs) && (event.endMs as number) >= (event.startMs as number);
    case 'error': return (event.terminal === undefined || event.terminal === true) && typeof event.message === 'string' && Boolean(event.message.trim());
    default: return false;
  }
}

type PlaybackFrame = LiveVoicePlaybackFrame;

export class LiveInterviewCall {
  private state = initialCallState();
  private retainedUrl = '';
  private retainedToken = '';
  get hasUnsentAudio(): boolean { return this.pending.size > 0; }
  private context?: AudioContext;
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private terminalCall = false;
  private callId = '';
  private nextFrameSequence = 0;
  private lastEventSequence = -1;
  private acknowledgedFrameSequence = 0;
  private controlPending?: 'listening' | 'holding';
  private pendingControlAction?: 'hold' | 'resume' | 'interrupt';
  private pending = new Map<number, Uint8Array<ArrayBuffer>>();
  private interviewerUtteranceStart?: number;
  private playbackEpoch = 0;
  private pendingPlayback?: PlaybackFrame;
  private discardPlaybackPair = false;
  private lastPlaybackSequence = -1;
  private lastRenderedSequence = -1;

  constructor(private readonly changed: (state: LiveCallState) => void) {}

  async start(url: string, token: string): Promise<void> {
    if (this.terminalCall && this.hasUnsentAudio) {
      this.update({ phase: 'error', error: 'This call ended with unsent audio. Choose Type instead and explicitly discard that audio before starting a new call.' });
      return;
    }
    const resumePending = !this.terminalCall && Boolean(this.callId) && this.retainedUrl === url && this.retainedToken === token;
    this.stop(resumePending);
    this.retainedUrl = url;
    this.retainedToken = token;
    const generation = this.generation;
    const active = () => generation === this.generation;
    const fail = (error: string) => {
      if (!active()) return;
      this.stop(true);
      this.update({ phase: 'error', error });
    };
    this.callId ||= crypto.randomUUID();
    this.update({ phase: 'connecting' });
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) throw new Error('This browser cannot start live audio.');
      const context = this.context = new AudioContext({ sampleRate: LIVE_VOICE_SAMPLE_RATE, latencyHint: 'interactive' });
      if (context.sampleRate !== LIVE_VOICE_SAMPLE_RATE || !context.audioWorklet) throw new Error('This browser does not support the live audio format.');
      const resume = context.resume();
      // Observe an audio error even if the device permission prompt is still open.
      void resume.catch(() => fail('Audio output is unavailable. Reconnect or continue by typing.'));
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }, video: false });
      if (!active()) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      const tracks = stream.getAudioTracks();
      if (!tracks.length) throw new Error('No microphone was found.');
      for (const track of tracks) track.addEventListener('ended', () => fail('The microphone disconnected. Reconnect or continue by typing.'), { once: true });
      this.timer = setTimeout(() => fail('The call took too long to connect. Reconnect or continue by typing.'), LIVE_VOICE_CONNECT_TIMEOUT_MS + 5_000);
      await Promise.all([resume, context.audioWorklet.addModule(new URL('live-voice-worklet.js?v=mc03-2', document.baseURI))]);
      if (!active()) return;

      const address = new URL(url, window.location.href);
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
      address.searchParams.set('callId', this.callId);
      let attempts = 0;
      const reconnect = () => {
        if (!active()) return;
        clearTimeout(this.timer);
        this.clearPlayback();
        this.discardPlaybackPair = false;
        this.update({ phase: 'connecting', reconnecting: true, interviewerSpeaking: false });
        if (attempts >= 3) return fail('The live call could not reconnect. Reconnect or continue by typing.');
        this.reconnectTimer = setTimeout(connect, [250, 750, 1500][attempts++]!);
      };
      const connect = () => {
        if (!active()) return;
        let socket: WebSocket;
        try { socket = this.socket = new WebSocket(address, [LIVE_VOICE_PROTOCOL, `auth.${token}`]); }
        catch { reconnect(); return; }
        socket.binaryType = 'arraybuffer';
        const current = () => active() && this.socket === socket;
        socket.onclose = () => { if (current()) reconnect(); };
        if (attempts) this.timer = setTimeout(() => { socket.onclose = null; socket.close(); reconnect(); }, 2000);
        socket.onmessage = ({ data }) => {
          if (!current()) return;
          if (data instanceof ArrayBuffer) {
            const descriptor = this.pendingPlayback;
            this.pendingPlayback = undefined;
            if (this.discardPlaybackPair) { this.discardPlaybackPair = false; return; }
            if (!descriptor || data.byteLength !== LIVE_VOICE_FRAME_BYTES) return fail('The live voice connection returned an invalid message. Reconnect to continue.');
            if (this.state.phase === 'connected' && !this.controlPending && this.state.conversationPhase !== 'holding') this.capture?.port.postMessage({ ...descriptor, epoch: this.playbackEpoch, pcm: data }, [data]);
            return;
          }
          if (this.pendingPlayback || this.discardPlaybackPair) return fail('The live voice connection returned an invalid message. Reconnect to continue.');
          let event: unknown;
          try { event = JSON.parse(data); }
          catch { fail('The live voice connection returned an invalid message. Reconnect to continue.'); return; }
          if (!isLiveVoiceEvent(event)) { fail('The live voice connection returned an invalid message. Reconnect to continue.'); return; }
          if (event.type === 'playback-frame') {
            if (event.callId !== this.callId || event.sequence <= this.lastEventSequence || event.frameSequence <= this.lastPlaybackSequence) return fail('The live voice connection returned an invalid message. Reconnect to continue.');
            this.lastEventSequence = event.sequence;
            this.lastPlaybackSequence = event.frameSequence;
            this.pendingPlayback = event;
            return;
          }
          if (event.type === 'error') {
            this.terminalCall = event.terminal === true;
            fail(event.message + (this.terminalCall && this.hasUnsentAudio ? ' This call ended with unsent audio. Choose Type instead and explicitly discard that audio before starting a new call.' : ''));
            return;
          }
          if (event.type === 'ready' || event.type === 'ack') {
            if (event.nextFrameSequence < this.acknowledgedFrameSequence || event.nextFrameSequence > this.nextFrameSequence || (event.type === 'ready' && event.callId !== this.callId)) return fail('The live voice connection returned an invalid message. Reconnect to continue.');
            this.acknowledgedFrameSequence = event.nextFrameSequence;
            for (const sequence of this.pending.keys()) if (sequence < event.nextFrameSequence) this.pending.delete(sequence);
            if (event.type === 'ack') return;
          } else {
            if (event.callId !== this.callId) return fail('The live voice connection returned an invalid message. Reconnect to continue.');
            if (event.sequence <= this.lastEventSequence) return;
            this.lastEventSequence = event.sequence;
          }
          if (event.type === 'state') {
            if (this.controlPending === event.phase) {
              this.controlPending = undefined;
              this.pendingControlAction = undefined;
            }
            if (!this.controlPending) this.update({ conversationPhase: event.phase });
          }
          if (event.type === 'interrupted') {
            this.clearPlayback();
            this.update({ interviewerSpeaking: false });
          }
          if (event.type === 'candidate-activity') {
            if (event.speaking) this.clearPlayback();
            this.capture?.port.postMessage({ type: 'candidate-activity', speaking: event.speaking });
          }
          if (event.type === 'candidate-caption') this.update({ candidateCaption: event.text, ...(event.final && { finalCandidateCaption: event.text }) });
          if (event.type !== 'ready' || this.state.phase !== 'connecting') return;
          clearTimeout(this.timer);
          attempts = 0;
          if (event.resumed) {
            // Restore an unacknowledged user control before accepting resumed audio.
            if (this.controlPending) socket.send(JSON.stringify({ type: 'control', action: this.pendingControlAction }));
          }
          try {
            // A worklet can render even before it is connected. Start it only when
            // the worker is ready so no stale frames get queued during priming.
            if (!this.capture) {
              const capture = this.capture = new AudioWorkletNode(context, 'interview-audio', {
                outputChannelCount: [1], channelCount: 1, processorOptions: { frameSamples: LIVE_VOICE_FRAME_BYTES / 2 },
              });
              capture.port.postMessage({ type: 'clear-playback', epoch: this.playbackEpoch });
              capture.onprocessorerror = () => fail('Audio could not continue. Reconnect or continue by typing.');
              capture.port.onmessage = ({ data }) => {
                if (!active()) return;
                if (data instanceof ArrayBuffer) {
                  if (data.byteLength !== LIVE_VOICE_INPUT_BYTES) return;
                  if (this.pending.size >= LIVE_VOICE_PENDING_FRAMES) return fail('The audio connection fell behind. Reconnect to continue.');
                  const sequence = this.nextFrameSequence++;
                  const frame = new Uint8Array(LIVE_VOICE_WIRE_BYTES);
                  new DataView(frame.buffer).setUint32(0, sequence, true);
                  frame.set(new Uint8Array(data), 4);
                  this.pending.set(sequence, frame);
                  if (this.state.phase === 'connected' && this.socket?.readyState === WebSocket.OPEN) {
                    try { this.socket.send(frame); } catch { this.socket.close(); }
                  }
                } else if (data.type === 'playback-caption') {
                  if (data.epoch !== this.playbackEpoch || !Number.isSafeInteger(data.frameSequence) || data.frameSequence <= this.lastRenderedSequence) return;
                  this.lastRenderedSequence = data.frameSequence;
                  if (!data.caption) return;
                  const sameUtterance = this.state.interviewerTurnId === data.turnId && this.interviewerUtteranceStart === data.caption.utteranceStartMs;
                  const fullInterviewerCaption = (sameUtterance ? this.state.fullInterviewerCaption : '') + data.caption.text;
                  this.interviewerUtteranceStart = data.caption.utteranceStartMs;
                  this.update({ fullInterviewerCaption, interviewerTurnId: data.turnId, interviewerCaption: fullInterviewerCaption.slice(-600) });
                } else if (data.type === 'activity') {
                  this.update({ candidateSpeaking: !this.state.muted && data.candidateSpeaking, interviewerSpeaking: !this.controlPending && this.state.conversationPhase !== 'holding' && data.interviewerSpeaking });
                } else if (data.type === 'playback-level') {
                  this.update({ interviewerLevel: typeof data.level === 'number' && Number.isFinite(data.level) ? Math.min(1, Math.max(0, data.level)) : 0 });
                } else if (data.type === 'playback-overflow') {
                  fail('The audio connection fell behind. Reconnect to continue.');
                }
              };
              context.createMediaStreamSource(stream).connect(capture).connect(context.destination);
            }
            for (const frame of this.pending.values()) socket.send(frame);
          } catch {
            fail('The microphone could not use the live audio format. Reconnect or continue by typing.');
            return;
          }
          this.update({ phase: 'connected', reconnecting: false });
        };
      };
      connect();
    } catch (error) {
      const message = error instanceof Error && error.name === 'NotAllowedError'
        ? 'Allow microphone access to join the call, or continue by typing.'
        : error instanceof Error ? error.message : 'The call could not use the microphone.';
      fail(message);
    }
  }

  toggleThinkingTime(): void {
    if (this.state.phase !== 'connected' || this.controlPending) return;
    const holding = this.state.conversationPhase !== 'holding';
    this.control(holding ? 'hold' : 'resume');
    this.update({ conversationPhase: holding ? 'holding' : 'listening', interviewerSpeaking: false });
  }

  interrupt(): void {
    if (this.state.phase !== 'connected') return;
    this.control('interrupt');
    this.update({ interviewerSpeaking: false });
  }

  private control(action: 'hold' | 'resume' | 'interrupt'): void {
    this.pendingControlAction = action;
    this.controlPending = action === 'hold' ? 'holding' : 'listening';
    if (action !== 'resume') this.clearPlayback();
    try { this.socket?.send(JSON.stringify({ type: 'control', action })); }
    catch { this.socket?.close(); }
  }

  toggleMute(): void {
    if (this.state.phase !== 'connected') return;
    const muted = !this.state.muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    this.capture?.port.postMessage({ type: 'mute', muted });
    this.update({ muted, ...(muted && { candidateSpeaking: false }) });
  }

  stop(preservePending = false): void {
    this.generation++;
    this.clearPlayback();
    this.discardPlaybackPair = false;
    clearTimeout(this.timer);
    clearTimeout(this.reconnectTimer);
    if (!preservePending) {
      this.terminalCall = false;
      this.pending.clear();
      this.callId = '';
      this.retainedUrl = '';
      this.retainedToken = '';
      this.nextFrameSequence = 0;
      this.lastEventSequence = -1;
      this.acknowledgedFrameSequence = 0;
      this.lastPlaybackSequence = this.lastRenderedSequence = -1;
    }
    if (!preservePending) { this.controlPending = undefined; this.pendingControlAction = undefined; }
    if (this.socket) {
      this.socket.onmessage = this.socket.onclose = null;
      this.socket.close();
    }
    this.capture?.port.close();
    this.capture?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    void this.context?.close().catch(() => {});
    this.socket = this.capture = this.stream = this.context = undefined;
    if (!preservePending) this.interviewerUtteranceStart = undefined;
    if (this.state.phase === 'off') return;
    this.state = { ...initialCallState(), ...(preservePending && { conversationPhase: this.state.conversationPhase, fullInterviewerCaption: this.state.fullInterviewerCaption, interviewerCaption: this.state.interviewerCaption, interviewerTurnId: this.state.interviewerTurnId }) };
    this.changed(this.state);
  }

  private clearPlayback(): void {
    this.playbackEpoch++;
    // A clear between descriptor and PCM must consume that PCM without pairing it again.
    this.discardPlaybackPair ||= Boolean(this.pendingPlayback);
    this.pendingPlayback = undefined;
    this.capture?.port.postMessage({ type: 'clear-playback', epoch: this.playbackEpoch });
  }

  private update(update: Partial<LiveCallState>): void {
    this.state = { ...this.state, ...update, controlPending: Boolean(this.controlPending) };
    if (this.state.phase !== 'connected' || this.controlPending || this.state.conversationPhase === 'holding' || !this.state.interviewerSpeaking) this.state.interviewerLevel = 0;
    this.changed(this.state);
  }
}
