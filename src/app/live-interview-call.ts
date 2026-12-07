import { LIVE_VOICE_PREPARATION_TIMEOUT_MS, LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_PROTOCOL, LIVE_VOICE_SAMPLE_RATE, type LiveVoiceEvent } from '../../shared/live-voice';

export interface LiveCallState {
  phase: 'off' | 'connecting' | 'connected' | 'error';
  muted: boolean;
  candidateSpeaking: boolean;
  interviewerSpeaking: boolean;
  interviewerLevel: number;
  candidateCaption: string;
  finalCandidateCaption: string;
  interviewerCaption: string;
  error: string;
}

export const initialCallState = (): LiveCallState => ({
  phase: 'off', muted: false, candidateSpeaking: false, interviewerSpeaking: false,
  interviewerLevel: 0, candidateCaption: '', finalCandidateCaption: '', interviewerCaption: '', error: '',
});

function isLiveVoiceEvent(value: unknown): value is LiveVoiceEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  switch (event.type) {
    case 'ready': return true;
    case 'candidate-activity': return typeof event.speaking === 'boolean';
    case 'caption': return typeof event.text === 'string';
    case 'candidate-caption': return typeof event.text === 'string' && typeof event.final === 'boolean';
    case 'error': return typeof event.message === 'string' && Boolean(event.message.trim());
    default: return false;
  }
}

export class LiveInterviewCall {
  private state = initialCallState();
  private context?: AudioContext;
  private stream?: MediaStream;
  private capture?: AudioWorkletNode;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private lastInterviewerCaption = 0;

  constructor(private readonly changed: (state: LiveCallState) => void) {}

  async start(url: string, token: string): Promise<void> {
    this.stop();
    const generation = this.generation;
    const active = () => generation === this.generation;
    const fail = (error: string) => {
      if (!active()) return;
      this.stop();
      this.update({ phase: 'error', error });
    };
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
      this.timer = setTimeout(() => fail('The call took too long to connect. Reconnect or continue by typing.'), LIVE_VOICE_PREPARATION_TIMEOUT_MS + 5_000);
      await Promise.all([resume, context.audioWorklet.addModule(new URL('live-voice-worklet.js?v=avatar-output-1', document.baseURI))]);
      if (!active()) return;

      const address = new URL(url, window.location.href);
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = this.socket = new WebSocket(address, [LIVE_VOICE_PROTOCOL, `auth.${token}`]);
      socket.binaryType = 'arraybuffer';
      socket.onclose = () => fail('The live call disconnected. Reconnect or continue by typing.');
      socket.onmessage = ({ data }) => {
        if (!active()) return;
        if (data instanceof ArrayBuffer) {
          if (data.byteLength === LIVE_VOICE_FRAME_BYTES) this.capture?.port.postMessage(data, [data]);
          return;
        }
        let event: unknown;
        try { event = JSON.parse(data); }
        catch { fail('The live voice connection returned an invalid message. Reconnect to continue.'); return; }
        if (!isLiveVoiceEvent(event)) { fail('The live voice connection returned an invalid message. Reconnect to continue.'); return; }
        if (event.type === 'error') { fail(event.message); return; }
        if (event.type === 'candidate-activity') this.capture?.port.postMessage({ type: 'candidate-activity', speaking: event.speaking });
        if (event.type === 'caption') {
          const now = performance.now();
          const previous = now - this.lastInterviewerCaption < 1100 ? this.state.interviewerCaption : '';
          this.lastInterviewerCaption = now;
          this.update({ interviewerCaption: (previous + event.text).slice(-600) });
        }
        if (event.type === 'candidate-caption') this.update({ candidateCaption: event.text, ...(event.final && { finalCandidateCaption: event.text }) });
        if (event.type !== 'ready' || this.state.phase !== 'connecting') return;
        clearTimeout(this.timer);
        try {
          // A worklet can render even before it is connected. Start it only when
          // the worker is ready so no stale frames get queued during priming.
          const capture = this.capture = new AudioWorkletNode(context, 'interview-audio', {
            outputChannelCount: [1], channelCount: 1, processorOptions: { frameSamples: LIVE_VOICE_FRAME_BYTES / 2 },
          });
          capture.onprocessorerror = () => fail('Audio could not continue. Reconnect or continue by typing.');
          capture.port.onmessage = ({ data }) => {
            if (!active()) return;
            if (data instanceof ArrayBuffer) {
              if (socket.readyState !== WebSocket.OPEN) return;
              if (socket.bufferedAmount > LIVE_VOICE_INPUT_BYTES * 8) return fail('The audio connection fell behind. Reconnect to continue.');
              socket.send(data);
            } else if (data.type === 'activity') {
              this.update({ candidateSpeaking: !this.state.muted && data.candidateSpeaking, interviewerSpeaking: data.interviewerSpeaking });
            } else if (data.type === 'playback-level') {
              this.update({ interviewerLevel: typeof data.level === 'number' && Number.isFinite(data.level) ? Math.min(1, Math.max(0, data.level)) : 0 });
            } else if (data.type === 'playback-overflow') {
              fail('The audio connection fell behind. Reconnect to continue.');
            }
          };
          context.createMediaStreamSource(stream).connect(capture).connect(context.destination);
        } catch {
          fail('The microphone could not use the live audio format. Reconnect or continue by typing.');
          return;
        }
        this.update({ phase: 'connected' });
      };
    } catch (error) {
      const message = error instanceof Error && error.name === 'NotAllowedError'
        ? 'Allow microphone access to join the call, or continue by typing.'
        : error instanceof Error ? error.message : 'The call could not use the microphone.';
      fail(message);
    }
  }

  toggleMute(): void {
    if (this.state.phase !== 'connected') return;
    const muted = !this.state.muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    this.capture?.port.postMessage({ type: 'mute', muted });
    this.update({ muted, ...(muted && { candidateSpeaking: false }) });
  }

  stop(): void {
    this.generation++;
    clearTimeout(this.timer);
    if (this.socket) {
      this.socket.onmessage = this.socket.onclose = null;
      this.socket.close();
    }
    this.capture?.port.close();
    this.capture?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    void this.context?.close().catch(() => {});
    this.socket = this.capture = this.stream = this.context = undefined;
    this.lastInterviewerCaption = 0;
    if (this.state.phase === 'off') return;
    this.state = initialCallState();
    this.changed(this.state);
  }

  private update(update: Partial<LiveCallState>): void {
    this.state = { ...this.state, ...update };
    if (this.state.phase !== 'connected' || !this.state.interviewerSpeaking) this.state.interviewerLevel = 0;
    this.changed(this.state);
  }
}
