import { LIVE_VOICE_FRAME_BYTES as BYTES, LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_PROTOCOL, LIVE_VOICE_SAMPLE_RATE as RATE } from '../../shared/live-voice.js';
export interface CandidateActivityHandle { clear(): void; close(): void; }
export interface CandidateActivitySource {
  context: AudioContext; stream: MediaStream; signal: AbortSignal;
  retentionToken?(): number;
  activity(speaking: boolean, preRoll?: Blob, retentionToken?: number): void;
}
export interface CandidateActivityOptions extends CandidateActivitySource {
  url: string; token: string; ready?(): void; unavailable?(): void;
}
/** Optional neural VAD; never owns the caller's stream/context. Results are FIFO,
 * one per accepted frame. Epochs discard results in flight across clear(). */
export function createCandidateActivity(options: CandidateActivityOptions): CandidateActivityHandle {
  let closed = false, ready = false, speaking = false, epoch = 0;
  let socket: WebSocket | undefined, node: AudioWorkletNode | undefined, source: MediaStreamAudioSourceNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previousFrameToken: number | undefined;
  const ring: { pcm: ArrayBuffer; token: number }[] = [], pending: { epoch: number; at: number }[] = [];
  const clearRing = () => { for (const frame of ring) new Uint8Array(frame.pcm).fill(0); ring.length = 0; };
  const clear = () => { epoch++; speaking = false; previousFrameToken = undefined; clearRing(); };
  const close = () => {
    if (closed) return;
    closed = true; ready = false; clear(); pending.length = 0;
    if (timer !== undefined) clearTimeout(timer);
    options.signal.removeEventListener('abort', close);
    if (socket) { socket.onmessage = socket.onerror = socket.onclose = null; try { socket.close(); } catch {} }
    if (node) { node.onprocessorerror = null; node.port.onmessage = null; try { node.port.close(); } catch {} try { node.disconnect(); } catch {} }
    try { source?.disconnect(); } catch {}
  };
  const fail = () => { if (!closed) { close(); options.unavailable?.(); } };
  const watchResult = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = pending.length ? setTimeout(fail, Math.max(1, 2500 - (performance.now() - pending[0]!.at))) : undefined;
  };
  const initialize = async () => {
    if (options.signal.aborted) { close(); return; }
    options.signal.addEventListener('abort', close, { once: true });
    if (options.context.sampleRate !== RATE || !options.context.audioWorklet || typeof AudioWorkletNode === 'undefined') { fail(); return; }
    timer = setTimeout(fail, 12000);
    await options.context.audioWorklet.addModule(new URL('live-voice-worklet.js?v=avatar-output-1', document.baseURI));
    if (closed || options.signal.aborted) return;
    const address = new URL(options.url, document.baseURI);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(address.protocol)) { fail(); return; }
    address.protocol = address.protocol === 'https:' || address.protocol === 'wss:' ? 'wss:' : 'ws:';
    socket = new WebSocket(address, [LIVE_VOICE_PROTOCOL, `auth.${options.token}`]);
    socket.binaryType = 'arraybuffer'; socket.onerror = socket.onclose = fail;
    socket.onmessage = ({ data }) => {
      if (closed) return;
      if (typeof data !== 'string' || data.length > 1024) { fail(); return; }
      let event: { type?: unknown; speaking?: unknown };
      try { event = JSON.parse(data); } catch { fail(); return; }
      if (!event || typeof event !== 'object') { fail(); return; }
      if (event.type === 'error') { fail(); return; }
      if (event.type === 'ready') {
        if (ready) return;
        ready = true;
        if (timer !== undefined) clearTimeout(timer); timer = undefined;
        try {
          previousFrameToken = options.retentionToken?.() ?? -1;
          node = new AudioWorkletNode(options.context, 'interview-audio', { outputChannelCount: [1], channelCount: 1, processorOptions: { frameSamples: BYTES / 2 } });
          node.onprocessorerror = fail;
          node.port.onmessage = ({ data: frame }) => {
            if (closed || !ready || !(frame instanceof ArrayBuffer)) return;
            if (frame.byteLength !== LIVE_VOICE_INPUT_BYTES || socket!.readyState !== WebSocket.OPEN || socket!.bufferedAmount > BYTES * 4 || pending.length >= 4) { fail(); return; }
            const pcm = frame.slice(0, BYTES);
            const currentToken = options.retentionToken?.() ?? -1;
            // A frame spans the preceding boundary. Changes within that frame
            // make the whole frame ineligible for retention, including off/on.
            const token = currentToken === previousFrameToken ? currentToken : -1;
            previousFrameToken = currentToken;
            ring.push({ pcm: pcm.slice(0), token }); if (ring.length > 8) new Uint8Array(ring.shift()!.pcm).fill(0);
            pending.push({ epoch, at: performance.now() });
            try { socket!.send(pcm); } catch { fail(); return; }
            watchResult();
          };
          source = options.context.createMediaStreamSource(options.stream); source.connect(node);
          node.connect(options.context.destination); // Shared worklet renders silence without queued playback.
          options.ready?.();
        } catch { fail(); }
        return;
      }
      if (event.type !== 'candidate-activity' || typeof event.speaking !== 'boolean') { fail(); return; }
      if (!ready) return;
      const request = pending.shift(); if (!request) { fail(); return; }
      watchResult(); if (request.epoch !== epoch) return;
      const next = event.speaking; if (speaking === next) return;
      speaking = next;
      const preRoll = next && ring.length ? pcmWave(ring.map(frame => frame.pcm)) : undefined;
      const captureToken = ring.length && ring.every(frame => frame.token >= 0 && frame.token === ring[0]!.token) ? ring[0]!.token : -1;
      if (next) clearRing();
      options.activity(next, preRoll, captureToken);
    };
  };
  void initialize().catch(fail);
  return { clear, close };
}
/** Independently decodable PCM WAV, never more than 640 ms. */
function pcmWave(frames: ArrayBuffer[]): Blob {
  const size = frames.length * BYTES, header = new ArrayBuffer(44), view = new DataView(header);
  const ascii = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + size, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, 'data'); view.setUint32(40, size, true);
  return new Blob([header, ...frames], { type: 'audio/wav' });
}
