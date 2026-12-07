import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import type { Interview } from '../shared/types.js';
import { LIVE_VOICE_MAX_SECONDS } from '../shared/live-voice.js';
import { CANDIDATE_ACTIVITY_FRAME_BYTES, type CandidateActivity } from './candidate-activity.js';

/** A guided interview may use the local neural VAD without loading a voice model. */
export function registerCandidateActivity(
  app: FastifyInstance,
  engine: CandidateActivity,
  load: (owner: string, id: string) => Interview | undefined,
) {
  let call: { owner: string; id: string; end(): void } | undefined;
  const stop = (owner: string, id?: string) => {
    if (call?.owner === owner && (!id || call.id === id)) call.end();
  };
  app.addHook('onClose', async () => { call?.end(); engine.shutdown(); });
  app.get<{ Params: { id: string } }>('/api/interviews/:id/candidate-activity', { websocket: true }, (socket, request) => {
    const owner = request.ownerId, id = request.params.id;
    const authorized = request.liveVoiceAuthorized;
    const eligible = () => {
      const current = load(owner, id);
      return authorized?.() && current?.status === 'active' && current.liveVoice === undefined;
    };
    if (!eligible()) { socket.close(1008, 'No active guided interview'); return; }
    const send = (value: object) => {
      if (socket.readyState !== socket.OPEN || socket.bufferedAmount > 16_384) return false;
      socket.send(JSON.stringify(value));
      return true;
    };
    if (call || !engine.available() || engine.status === 'stopping') {
      send({ type: 'error', error: 'Automatic speech interruption is unavailable. Use the interrupt control.' });
      socket.close(1013, 'Speech activity unavailable');
      return;
    }
    let ended = false, ready = false, ownsEngine = false;
    let authorizationTimer: ReturnType<typeof setInterval> | undefined;
    let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
    const current = { owner, id, end };
    function end() {
      if (ended) return;
      ended = true;
      if (authorizationTimer) clearInterval(authorizationTimer);
      if (lifetimeTimer) clearTimeout(lifetimeTimer);
      if (call === current) call = undefined;
      if (ownsEngine) { ownsEngine = false; engine.release(); }
      if (socket.readyState === socket.OPEN) socket.close(1000, 'Speech activity stopped');
    }
    const fail = (error: string) => {
      if (ended || call !== current) return;
      send({ type: 'error', error });
      end();
    };
    call = current;
    // Disconnect/error handlers precede asynchronous worker initialization.
    socket.on('close', end);
    socket.on('error', end);
    socket.on('message', (raw: Buffer, binary: boolean) => {
      if (ended || call !== current) return;
      if (!eligible()) { end(); return; }
      if (!ready) return;
      if (!binary || !Buffer.isBuffer(raw) || raw.length !== CANDIDATE_ACTIVITY_FRAME_BYTES) {
        fail('Speech activity received an invalid audio frame. Use the interrupt control.'); return;
      }
      if (!engine.send(raw)) fail('Automatic speech interruption stopped. Use the interrupt control.');
    });
    const accepted = engine.open({
      ready() {
        if (ended || call !== current) return;
        if (!eligible()) { end(); return; }
        ready = true;
        if (!send({ type: 'ready' })) end();
      },
      activity(speaking) {
        if (ended || call !== current || !ready) return;
        if (!eligible() || !send({ type: 'candidate-activity', speaking })) end();
      },
      failed() { fail('Automatic speech interruption stopped. Use the interrupt control.'); },
    });
    ownsEngine = accepted;
    if (ended && ownsEngine) { ownsEngine = false; engine.release(); }
    if (!accepted) { fail('Automatic speech interruption could not start. Use the interrupt control.'); return; }
    if (ended) return;
    authorizationTimer = setInterval(() => { if (!eligible()) end(); }, 1000);
    authorizationTimer.unref();
    lifetimeTimer = setTimeout(end, LIVE_VOICE_MAX_SECONDS * 1000);
    lifetimeTimer.unref();
  });
  return stop;
}
