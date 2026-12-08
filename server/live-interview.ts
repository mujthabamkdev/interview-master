import type { FastifyInstance } from 'fastify';
import { practiceLanguagePreflight } from '../shared/practice-language.js';
import type { WebSocket } from 'ws';
import { DEFAULT_NATIVE_CANDIDATE_PAUSE_MS, LIVE_VOICE_CONNECT_TIMEOUT_MS, LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_FRAME_MS, LIVE_VOICE_MAX_SECONDS, LIVE_VOICE_PENDING_FRAMES, LIVE_VOICE_RECONNECT_MS, LIVE_VOICE_WIRE_BYTES, type LiveVoiceEvent, type LiveVoiceIdentity, type LiveVoicePhase, type LiveVoicePlaybackFrame } from '../shared/live-voice.js';
import type { Interview, Turn } from '../shared/types.js';
import type { CandidateCaption, LiveVoiceEngine } from './live-voice-engine.js';
import { liveInterviewOpening, liveInterviewPrompt, type LiveInterviewContext } from './live-interview-prompt.js';

const frameLimit = LIVE_VOICE_MAX_SECONDS * 1000 / LIVE_VOICE_FRAME_MS;
const turnLimit = 1000;

type Caption = { start: number; text: string; turnId: string };
type Candidate = CandidateCaption & { turnId: string };
type VoiceEventBody<T> = T extends LiveVoiceIdentity ? Omit<T, keyof LiveVoiceIdentity> : never;
type IdentifiedEvent = VoiceEventBody<LiveVoiceEvent>;

function callTurns(captions: Caption[], transcript: Candidate[], startTime: number, elapsed: number) {
  const turns = new Map<string, Turn>();
  const messages = [
    ...captions.map(item => ({ ...item, role: 'interviewer' as const })),
    ...transcript.map(item => ({ ...item, role: 'candidate' as const })),
  ].sort((a, b) => a.start - b.start);
  for (const item of messages) {
    const at = new Date(startTime + item.start).toISOString();
    let turn = turns.get(item.turnId);
    if (!turn) {
      turn = { id: item.turnId, question: '', questionSource: {kind: 'adaptive'}, at };
      turns.set(item.turnId, turn);
    }
    if (item.role === 'interviewer') turn.question = (turn.question + item.text).slice(0, 6000);
    else {
      turn.answeredAt ||= at;
      turn.answer = [turn.answer, item.text].filter(Boolean).join(' ').slice(0, 18000);
      turn.answerStartElapsedSeconds ??= Math.min(43_200, elapsed + Math.floor(item.start / 1000));
      turn.answerEndElapsedSeconds = Math.min(43_200, Math.max(turn.answerEndElapsedSeconds ?? 0, elapsed + Math.ceil(item.end / 1000)));
      turn.answerElapsedSeconds = turn.answerEndElapsedSeconds;
    }
  }
  return [...turns.values()].map(turn => ({ ...turn, question: turn.question.trim() })).filter(turn => turn.question || turn.answer);
}

export function registerLiveInterview(
  app: FastifyInstance, engine: LiveVoiceEngine,
  load: (owner: string, id: string) => Interview | undefined,
  save: (owner: string, interview: Interview) => void,
  canConnect: (owner: string, id: string) => boolean,
  contextFor: (owner: string, interview: Interview) => LiveInterviewContext = () => ({}),
) {
  let call: { owner: string; id: string; callId: string; voiceId?: string; attach(socket: WebSocket, authorized: () => boolean): boolean; end: (keep: boolean) => Promise<void> } | undefined;
  // Finished IDs cannot be replayed as a fresh segment. Bounded, process-local tombstones.
  const finishedCalls = new Set<string>();
  app.addHook('preClose', async () => {
    try { await call?.end(true); }
    catch { /* end() already logs persistence failures */ }
    finally { engine.shutdown(); }
  });

  function open(socket: WebSocket, owner: string, interview: Interview, authorized: () => boolean, callId: string, voiceId?: string) {
    const send = (event: LiveVoiceEvent) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event)); };
    if (call || !canConnect(owner, interview.id)) {
      send({ type: 'error', message: 'Live voice is busy. Try connecting again in a moment.' });
      socket.close(1013);
      return;
    }
    const captions: Caption[] = [];
    const transcript: Candidate[] = [];
    const queue: { input: Buffer; start: number }[] = [];
    let partial: Candidate | undefined;
    let inFlight: typeof queue[number] | undefined;
    let ready = false;
    let done: Promise<void> | undefined;
    let keep = true;
    let received = 0;
    let missing = false;
    let started = Date.now();
    const prefillDeadline = started + LIVE_VOICE_CONNECT_TIMEOUT_MS;
    let timeout: NodeJS.Timeout;
    let lastInterviewerToken = -Infinity;
    let savedTextLength = 0;
    let sequence = 0;
    let turnIndex = 0;
    let turnId = `${callId}:0`;
    let candidateSinceQuestion = false;
    let candidateSpeaking = false;
    let phase: LiveVoicePhase = 'listening';
    let attached = true;
    let authorize = authorized;
    let awaitingControlPhase: LiveVoicePhase | undefined;
    let playbackSequence = 0;
    let detachedPlayback: { descriptor: LiveVoicePlaybackFrame; audio: Buffer } | undefined;
    const elapsed = interview.elapsedSeconds ?? 0;
    const existingIds = new Set(interview.turns.map(turn => turn.id));
    const identified = (event: IdentifiedEvent, speakerId: LiveVoiceIdentity['speakerId'], eventTurnId = turnId) => {
      send({ ...event, callId, eventId: `${callId}:event:${++sequence}`, sequence, turnId: eventTurnId, speakerId } as LiveVoiceEvent);
    };
    const setPhase = (value: LiveVoicePhase) => {
      if (phase === value) return;
      phase = value;
      identified({ type: 'state', phase }, phase === 'listening' || phase === 'holding' ? 'candidate' : 'interviewer');
    };
    const persist = () => {
      if (!keep || !received) return;
      const latest = load(owner, interview.id);
      if (!latest || latest.status !== 'active' || !latest.liveVoice) return;
      // Replace this call's stable IDs, retaining earlier calls and unrelated edits.
      const turns = callTurns(captions, [...transcript, ...(partial ? [partial] : [])], started, elapsed);
      const prior = latest.turns.filter(turn => existingIds.has(turn.id) || !turn.id.startsWith(`${callId}:`));
      const merged = turns.map(turn => {
        const saved = latest.turns.find(item => item.id === turn.id);
        return saved && saved.question === turn.question && saved.answer === turn.answer ? { ...saved, ...turn } : turn;
      });
      latest.turns = [...prior, ...merged].slice(0, turnLimit);
      if (missing || prior.length + turns.length >= turnLimit) latest.liveTranscriptMissing = true;
      latest.elapsedSeconds = Math.min(43_200, Math.max(latest.elapsedSeconds ?? 0, elapsed + Math.ceil(received * LIVE_VOICE_FRAME_MS / 1000)));
      latest.updatedAt = new Date().toISOString();
      save(owner, latest);
    };
    const end = (saveCall: boolean) => {
      keep &&= saveCall;
      if (done) return done;
      clearTimeout(timeout);
      socket.close();
      if (keep) for (const frame of queue) engine.send(frame.input, frame.start, true);
      queue.length = 0;
      done = engine.release().then(released => {
        missing ||= !released;
        persist();
      }).finally(() => {
        finishedCalls.add(`${owner}:${callId}`);
        if (finishedCalls.size > 1000) finishedCalls.delete(finishedCalls.values().next().value!);
        call = undefined;
      });
      void done.catch(() => app.log.error('Could not save a live interview transcript'));
      return done;
    };
    const fail = (message: string) => { send({ type: 'error', message, terminal: true }); end(true); };
    const checkpoint = () => {
      try { persist(); return true; }
      catch {
        missing = true;
        fail('Could not save the live interview transcript. Check local storage and reconnect.');
        return false;
      }
    };
    const watch = (ms: number, message: string) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => fail(message), ms);
    };
    const pump = () => {
      if (done || inFlight || !attached || socket.readyState !== socket.OPEN) return;
      inFlight = queue.shift();
      if (inFlight) engine.send(inFlight.input, inFlight.start);
    };

    if (!engine.open(liveInterviewPrompt(interview, contextFor(owner, interview)), {
      ready() {
        if (done) return;
        ready = true;
        started = Date.now();
        watch(10_000, 'Microphone audio stopped. Reconnect to continue.');
        send({ type: 'ready', callId, nextFrameSequence: received, resumed: false });
        identified({ type: 'state', phase }, 'candidate');
        identified({ type: 'candidate-activity', speaking: candidateSpeaking }, 'candidate');
      },
      frame(audio, updates) {
        if (updates.candidateSpeaking !== undefined) {
          candidateSpeaking = updates.candidateSpeaking;
          if (updates.candidateSpeaking) candidateSinceQuestion = true;
          identified({ type: 'candidate-activity', speaking: updates.candidateSpeaking }, 'candidate');
        }
        if (updates.interrupted) identified({ type: 'interrupted' }, 'interviewer');
        const controlAcknowledged = awaitingControlPhase !== undefined && updates.phase === awaitingControlPhase;
        if (controlAcknowledged) {
          awaitingControlPhase = undefined;
          if (phase === updates.phase) identified({ type: 'state', phase }, phase === 'listening' || phase === 'holding' ? 'candidate' : 'interviewer');
        }
        if (updates.phase && !awaitingControlPhase) setPhase(updates.phase);
        for (const caption of updates.candidate ?? []) {
          const captionTurnId = [...captions].reverse().find(item => item.start <= caption.start)?.turnId ?? turnId;
          const candidate = { ...caption, turnId: captionTurnId };
          partial = caption.final ? undefined : candidate;
          if (caption.final) {
            const previous = transcript.findIndex(item => item.start === caption.start);
            if (previous >= 0) transcript[previous] = candidate;
            else { savedTextLength += caption.text.length; transcript.push(candidate); }
            if (!checkpoint()) return;
          }
          identified({ type: 'candidate-caption', text: caption.text, final: caption.final, startMs: caption.start, endMs: caption.end }, 'candidate', captionTurnId);
        }
        if (!inFlight || !audio) return;
        const { start } = inFlight;
        if (updates.interviewer && !awaitingControlPhase) {
          const utterance = captions.at(-1);
          if (utterance && start - lastInterviewerToken < 880 && !candidateSinceQuestion) utterance.text += updates.interviewer;
          else {
            if (candidateSinceQuestion && captions.length) turnId = `${callId}:${++turnIndex}`;
            candidateSinceQuestion = false;
            captions.push({ start, text: updates.interviewer, turnId });
          }
          lastInterviewerToken = start;
          savedTextLength += updates.interviewer.length;
        }
        if (!done && socket.bufferedAmount > LIVE_VOICE_FRAME_BYTES * 12) return fail('The audio connection fell behind. Reconnect to continue.');
        if (!done && !awaitingControlPhase && phase !== 'holding') {
          const descriptor: LiveVoicePlaybackFrame = {
            type: 'playback-frame', callId, eventId: `${callId}:event:${++sequence}`, sequence,
            turnId, speakerId: 'interviewer', frameSequence: playbackSequence++,
            ...(updates.interviewer ? { caption: { text: updates.interviewer,
              utteranceStartMs: captions.at(-1)!.start, sourceStartMs: start, sourceEndMs: start + LIVE_VOICE_FRAME_MS } } : {}),
          };
          if (attached && socket.readyState === socket.OPEN) {
            send(descriptor);
            socket.send(audio);
          } else detachedPlayback = { descriptor, audio: Buffer.from(audio) }; // One complete in-flight pair.
        }
        inFlight = undefined;
        if (savedTextLength >= 100_000) return fail('This call reached its transcript limit. End the call to review it.');
        pump();
      },
      failed() { missing = true; fail('Local live voice stopped. Use typing or restart the local companion.'); },
    }, interview.turns.length ? undefined : liveInterviewOpening(interview.round), voiceId, interview.nativeCandidatePauseMs ?? DEFAULT_NATIVE_CANDIDATE_PAUSE_MS)) {
      send({ type: 'error', message: 'Local live voice is unavailable or still finishing another call.' });
      socket.close(1013);
      return;
    }
    const listen = (connection: WebSocket) => {
      connection.once('close', () => {
        if (socket !== connection || done) return;
        attached = false;
        // Keep model, frame acknowledgements and transcript identities for retry.
        watch(LIVE_VOICE_RECONNECT_MS, 'The call could not reconnect. Join again to start a new segment and review the saved transcript.');
        checkpoint();
      });
      connection.once('error', () => connection.close());
      connection.on('message', (data, binary) => {
        if (socket !== connection || !ready || done) return;
        if (!authorize()) return fail('Your workspace was locked. Sign in to reconnect.');
        if (!binary) {
          let control: unknown;
          try { control = JSON.parse(data.toString()); } catch { return fail('Invalid live call control.'); }
          if (!control || typeof control !== 'object' || (control as {type?: string}).type !== 'control'
            || !['hold', 'resume', 'interrupt'].includes((control as {action: string}).action)) return fail('Invalid live call control.');
          const action = (control as {action: 'hold' | 'resume' | 'interrupt'}).action;
          engine.control(action);
          awaitingControlPhase = action === 'hold' ? 'holding' : 'listening';
          identified({ type: 'interrupted' }, 'interviewer');
          // The worker's control response acknowledges cancellation. An
          // optimistic state here would make old in-flight PCM playable again.
          return;
        }
        if (!Buffer.isBuffer(data) || data.length !== LIVE_VOICE_WIRE_BYTES || data[LIVE_VOICE_WIRE_BYTES - 1] > 1) return fail('Invalid live audio frame.');
        const frameSequence = data.readUInt32LE(0);
        if (frameSequence < received) { send({ type: 'ack', nextFrameSequence: received }); return; }
        if (frameSequence !== received) return fail('Live audio has a missing frame. Reconnect to continue and review the saved transcript for gaps.');
        if (received >= frameLimit) return fail('This call reached its time limit. End the call to review it.');
        const start = received * LIVE_VOICE_FRAME_MS;
        if (start > Date.now() - started + 1500) return fail('Live audio was sent faster than it could play. Reconnect to continue.');
        if (queue.length >= LIVE_VOICE_PENDING_FRAMES) {
          missing = true;
          return fail('This Mac could not keep up with live audio. Continue by typing and review the saved transcript for gaps.');
        }
        watch(10_000, 'Microphone audio stopped. Reconnect to continue.');
        received++;
        queue.push({ input: data.subarray(4), start });
        send({ type: 'ack', nextFrameSequence: received });
        pump();
      });
    };
    call = {
      owner, id: interview.id, callId, voiceId, end,
      attach(next, nextAuthorized) {
        if (done || (attached && socket.readyState === socket.OPEN)) return false;
        socket = next;
        authorize = nextAuthorized;
        attached = true;
        listen(next);
        watch(ready ? 10_000 : Math.max(1, prefillDeadline - Date.now()), ready
          ? 'Microphone audio stopped. Reconnect to continue.'
          : 'Live voice took too long to connect. Reconnect or use typing.');
        if (ready) {
          send({ type: 'ready', callId, nextFrameSequence: received, resumed: true });
          identified({ type: 'state', phase }, phase === 'listening' || phase === 'holding' ? 'candidate' : 'interviewer');
          identified({ type: 'candidate-activity', speaking: candidateSpeaking }, 'candidate');
          const latest = transcript.at(-1);
          if (latest) identified({ type: 'candidate-caption', text: latest.text, final: true, startMs: latest.start, endMs: latest.end }, 'candidate', latest.turnId);
          if (partial) identified({ type: 'candidate-caption', text: partial.text, final: false, startMs: partial.start, endMs: partial.end }, 'candidate', partial.turnId);
          if (detachedPlayback) {
            send({ ...detachedPlayback.descriptor, eventId: `${callId}:event:${++sequence}`, sequence });
            socket.send(detachedPlayback.audio);
            detachedPlayback = undefined;
          }
          pump();
        }
        return true;
      },
    };
    // A full candidate brief is prefilled locally before microphone streaming.
    watch(LIVE_VOICE_CONNECT_TIMEOUT_MS, 'Live voice took too long to connect. Reconnect or use typing.');
    listen(socket);
  }

  app.get<{ Params: { id: string } }>('/api/interviews/:id/live-voice', { websocket: true }, (socket, request) => {
    const interview = load(request.ownerId, request.params.id);
    if (!request.liveVoiceAuthorized || !interview?.liveVoice || interview.status !== 'active') {
      socket.close(1008, 'No active live interview');
      return;
    }
    const language = practiceLanguagePreflight(interview.practiceLanguage?.locale ?? interview.profileSnapshot.language);
    if (!language.supported) {
      socket.close(1008, 'Unsupported practice language; review this round before using voice');
      return;
    }
    const { callId, voiceId } = request.query as {callId?: string; voiceId?: string};
    if (voiceId !== undefined && !engine.resolveVoice(voiceId)) {
      socket.close(1008, 'Selected voice is invalid or not installed');
      return;
    }
    if (typeof callId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(callId)) {
      socket.close(1008, 'A valid live call identity is required');
      return;
    }
    if (call?.owner === request.ownerId && call.id === interview.id && call.callId === callId) {
      if (call.voiceId !== voiceId) { socket.close(1008, 'Reconnect with the original voice'); return; }
      if (!call.attach(socket, request.liveVoiceAuthorized)) socket.close(1013, 'This call is already connected or finishing');
      return;
    }
    if (finishedCalls.has(`${request.ownerId}:${callId}`)) {
      socket.send(JSON.stringify({ type: 'error', terminal: true, message: 'The previous call ended. Join again to start a new segment and review the saved transcript.' }));
      socket.close(1008);
      return;
    }
    open(socket, request.ownerId, interview, request.liveVoiceAuthorized, callId, voiceId);
  });

  return async (owner: string, id?: string, keep = true) => {
    if (call?.owner === owner && (!id || call.id === id)) await call.end(keep);
  };
}
