import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_FRAME_MS, LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_MAX_SECONDS, type LiveVoiceEvent } from '../shared/live-voice.js';
import type { Interview, Turn } from '../shared/types.js';
import { rounds } from '../shared/seed.js';
import type { CandidateCaption, LiveVoiceEngine } from './live-voice-engine.js';

const frameLimit = LIVE_VOICE_MAX_SECONDS * 1000 / LIVE_VOICE_FRAME_MS;
const turnLimit = 1000;

const roundFocus: Record<Interview['round'], string> = {
  project: 'Ask about a real project, what they owned, and one decision they made.',
  technical: 'Ask about a concrete debugging or engineering problem, then probe their reasoning.',
  coding: 'Give a small coding problem. Ask them to explain their approach and how they would test it.',
  writing: 'Give a short technical writing scenario. Ask about the audience or a decision they would document.',
  design: 'Give a system design scenario. Start with requirements, then probe one trade-off at a time.',
  behavioral: 'Ask for a real example, then probe what they did and what changed.',
  hr: 'Ask about their experience, motivation, or what they want in their next role.',
};

const interviewTone = {
  supportive: 'Be warm and patient. Give them thinking time.',
  neutral: 'Be calm, direct, and curious.',
  probing: 'Be respectful and ask for concrete evidence behind vague claims.',
};

function interviewPrompt(interview: Interview): string {
  const bound = (text: string, length: number) => text.replace(/[<>\[\]\s]+/g, ' ').trim().slice(0, length);
  const role = bound(interview.profileSnapshot.role, 100);
  const previous = interview.turns.filter(turn => turn.answer?.trim() && !turn.skipped).at(-1)?.answer;
  return [
    'You are Jack, a mock job interviewer. Address the candidate as “you”; never use a name.',
    `Round: ${rounds[interview.round].title}. ${roundFocus[interview.round]}`,
    interviewTone[interview.settings?.persona ?? 'neutral'],
    'Speak at a calm, conversational pace. Ask one short question, then wait quietly for a full answer. Do not repeat or summarize their answer. If you missed a word, ask “Could you say that part again?” Never teach or score.',
    role ? `Target role: ${JSON.stringify(role)}.` : '',
    previous
      ? `Ask a follow-up without a greeting. Use this approximate caption only to choose a topic: ${JSON.stringify(bound(previous, 220))}.`
      : 'Start with one opening question. Skip small talk.',
    'Ask a question; do not claim what the candidate said or did.',
  ].filter(Boolean).join(' ');
}

type Caption = { start: number; text: string };

function callTurns(captions: Caption[], transcript: CandidateCaption[], startTime: number, elapsed: number, limit: number) {
  const messages = [
    ...captions.map(item => ({ ...item, role: 'interviewer' as const })),
    ...transcript.map(item => ({ ...item, role: 'candidate' as const })),
  ].sort((a, b) => a.start - b.start);
  const turns: Turn[] = [];
  for (const item of messages) {
    let turn = turns.at(-1);
    const at = new Date(startTime + item.start).toISOString();
    if (!turn || (item.role === 'interviewer' && turn.answer !== undefined)) {
      if (turns.length >= limit) break;
      turn = { id: randomUUID(), question: '', at };
      turns.push(turn);
    }
    if (item.role === 'interviewer') {
      turn.question = (turn.question + item.text).slice(0, 6000);
    } else {
      turn.answeredAt ||= at;
      turn.answer = [turn.answer, item.text].filter(Boolean).join(' ').slice(0, 18000);
      turn.answerStartElapsedSeconds ??= Math.min(43_200, elapsed + Math.floor(item.start / 1000));
      turn.answerEndElapsedSeconds = Math.min(43_200, Math.max(turn.answerEndElapsedSeconds ?? 0, elapsed + Math.ceil(item.end / 1000)));
      turn.answerElapsedSeconds = turn.answerEndElapsedSeconds;
    }
  }
  for (const turn of turns) turn.question = turn.question.trim();
  return turns.filter(turn => turn.question || turn.answer);
}

export function registerLiveInterview(
  app: FastifyInstance, engine: LiveVoiceEngine,
  load: (owner: string, id: string) => Interview | undefined,
  save: (owner: string, interview: Interview) => void,
  canConnect: (owner: string, id: string) => boolean,
) {
  let call: { owner: string; id: string; end: (keep: boolean) => Promise<void> } | undefined;
  app.addHook('preClose', async () => {
    try { await call?.end(true); }
    catch { /* end() already logs persistence failures */ }
    finally { engine.shutdown(); }
  });

  function open(socket: WebSocket, owner: string, interview: Interview, authorized: () => boolean) {
    const send = (event: LiveVoiceEvent) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event)); };
    if (call || !canConnect(owner, interview.id)) {
      send({ type: 'error', message: 'Live voice is busy. Try connecting again in a moment.' });
      socket.close(1013);
      return;
    }
    const captions: Caption[] = [];
    const transcript: CandidateCaption[] = [];
    const queue: { input: Buffer; start: number }[] = [];
    let partial: CandidateCaption | undefined;
    let inFlight: typeof queue[number] | undefined;
    let ready = false;
    let done: Promise<void> | undefined;
    let keep = true;
    let received = 0;
    let consecutiveDrops = 0;
    let missing = false;
    let started = Date.now();
    let timeout: NodeJS.Timeout;
    let lastInterviewerToken = -Infinity;
    let savedTextLength = 0;
    const end = (saveCall: boolean) => {
      keep &&= saveCall;
      if (done) return done;
      clearTimeout(timeout);
      socket.close();
      if (keep) for (const frame of queue) engine.send(frame.input, frame.start, true);
      queue.length = 0;
      done = engine.release().then(released => {
        if (!keep || !received) return;
        const latest = load(owner, interview.id);
        if (!latest || latest.status !== 'active' || !latest.liveVoice) return;
        if (partial) transcript.push(partial);
        const elapsed = interview.elapsedSeconds ?? 0;
        latest.turns.push(...callTurns(captions, transcript, started, elapsed, turnLimit - latest.turns.length));
        if (!released || missing || latest.turns.length === turnLimit) latest.liveTranscriptMissing = true;
        latest.elapsedSeconds = Math.min(43_200, Math.max(latest.elapsedSeconds ?? 0, elapsed + Math.ceil(received * LIVE_VOICE_FRAME_MS / 1000)));
        latest.updatedAt = new Date().toISOString();
        save(owner, latest);
      }).finally(() => { call = undefined; });
      void done.catch(() => app.log.error('Could not save a live interview transcript'));
      return done;
    };
    const fail = (message: string) => { send({ type: 'error', message }); end(true); };
    const watch = (ms: number, message: string) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => fail(message), ms);
    };
    const pump = () => {
      if (done || inFlight) return;
      inFlight = queue.shift();
      if (inFlight) engine.send(inFlight.input, inFlight.start);
    };

    if (!engine.open(interviewPrompt(interview), {
      ready() {
        if (done) return;
        ready = true;
        started = Date.now();
        watch(10_000, 'Microphone audio stopped. Reconnect to continue.');
        send({ type: 'ready' });
      },
      frame(audio, updates) {
        if (updates.candidateSpeaking !== undefined) send({ type: 'candidate-activity', speaking: updates.candidateSpeaking });
        for (const caption of updates.candidate ?? []) {
          partial = caption.final ? undefined : caption;
          if (caption.final) {
            savedTextLength += caption.text.length;
            transcript.push(caption);
          }
          send({ type: 'candidate-caption', text: caption.text, final: caption.final });
        }
        if (!inFlight || !audio) return;
        const { start } = inFlight;
        if (updates.interviewer) {
          const utterance = captions.at(-1);
          if (utterance && start - lastInterviewerToken < 880) utterance.text += updates.interviewer;
          else captions.push({ start, text: updates.interviewer });
          lastInterviewerToken = start;
          savedTextLength += updates.interviewer.length;
          send({ type: 'caption', text: updates.interviewer });
        }
        if (!done && socket.bufferedAmount > LIVE_VOICE_FRAME_BYTES * 12) return fail('The audio connection fell behind. Reconnect to continue.');
        if (socket.readyState === socket.OPEN) socket.send(audio);
        inFlight = undefined;
        if (savedTextLength >= 100_000) return fail('This call reached its transcript limit. End the call to review it.');
        pump();
      },
      failed() { missing = true; fail('Local live voice stopped. Use typing or restart the local companion.'); },
    })) {
      send({ type: 'error', message: 'Local live voice is unavailable or still finishing another call.' });
      socket.close(1013);
      return;
    }
    call = { owner, id: interview.id, end };
    watch(30_000, 'Live voice took too long to connect. Reconnect or use typing.');
    socket.once('close', () => end(true));
    socket.once('error', () => end(true));
    socket.on('message', (data, binary) => {
      if (!ready || done) return;
      if (!authorized()) return fail('Your workspace was locked. Sign in to reconnect.');
      if (!binary || !Buffer.isBuffer(data) || data.length !== LIVE_VOICE_INPUT_BYTES || data[LIVE_VOICE_FRAME_BYTES] > 1) return fail('Invalid live audio frame.');
      if (received >= frameLimit) return fail('This call reached its time limit. End the call to review it.');
      const start = received * LIVE_VOICE_FRAME_MS;
      if (start > Date.now() - started + 1500) return fail('Live audio was sent faster than it could play. Reconnect to continue.');
      watch(10_000, 'Microphone audio stopped. Reconnect to continue.');
      received++;
      if (queue.length === 3) {
        const dropped = queue.shift()!;
        // A small bounded buffer keeps replies current under transient load.
        missing ||= dropped.input.subarray(0, LIVE_VOICE_FRAME_BYTES).some((sample, index) => index % 2 === 1 && sample >= 2 && sample <= 253);
        if (++consecutiveDrops >= 25) return fail('This Mac could not keep up with live audio. Reconnect or continue by typing.');
      } else consecutiveDrops = 0;
      queue.push({ input: data, start });
      pump();
    });
  }

  app.get<{ Params: { id: string } }>('/api/interviews/:id/live-voice', { websocket: true }, (socket, request) => {
    const interview = load(request.ownerId, request.params.id);
    if (!request.liveVoiceAuthorized || !interview?.liveVoice || interview.status !== 'active') {
      socket.close(1008, 'No active live interview');
      return;
    }
    open(socket, request.ownerId, interview, request.liveVoiceAuthorized);
  });

  return async (owner: string, id?: string, keep = true) => {
    if (call?.owner === owner && (!id || call.id === id)) await call.end(keep);
  };
}
