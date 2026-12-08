import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { registerLiveInterview } from '../server/live-interview.js';
import type { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { LIVE_VOICE_CONNECT_TIMEOUT_MS, LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_PENDING_FRAMES, LIVE_VOICE_WIRE_BYTES } from '../shared/live-voice.js';
import type { Interview } from '../shared/types.js';
import { defaultProfile } from '../shared/seed.js';

type Output = Parameters<LiveVoiceEngine['open']>[1];
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const audio = Buffer.alloc(LIVE_VOICE_FRAME_BYTES, 2);
function frame(sequence: number) {
  const value = Buffer.alloc(LIVE_VOICE_WIRE_BYTES);
  value.writeUInt32LE(sequence);
  return value;
}
async function fixture() {
  const app = Fastify();
  await app.register(websocket, { options: { maxPayload: LIVE_VOICE_WIRE_BYTES } });
  // injectWS uses independent duplex streams; terminate both ends at teardown.
  const serverSockets: WebSocket[] = [];
  app.websocketServer.on('connection', socket => serverSockets.push(socket));
  app.addHook('preValidation', async request => {
    // injectWS supplies numeric 13; current ws correctly expects an HTTP string.
    request.raw.headers['sec-websocket-version'] = String(request.raw.headers['sec-websocket-version']);
    request.ownerId = request.headers['x-owner'] as string || 'candidate';
    request.liveVoiceAuthorized = () => true;
  });
  const at = new Date().toISOString();
  let stored: Interview = { id: 'round', provider: 'codex', round: 'technical', mode: 'learn', liveVoice: true,
    status: 'active', durationMinutes: 30, createdAt: at, updatedAt: at, profileSnapshot: structuredClone(defaultProfile), integrity: [], turns: [] };
  let output!: Output;
  let opens = 0, releases = 0;
  const selectedPauses: (number | undefined)[] = [];
  const selectedVoices: (string | undefined)[] = [];
  let saveFailures = 0, saveAttempts = 0;
  const sent: { start: number; captionsOnly: boolean }[] = [];
  const controls: string[] = [];
  const engine = {
    resolveVoice(id: unknown) { return id === 'NATF1' || id === 'NATM1' ? id : undefined; },
    open(_prompt: string, callbacks: Output, _opening?: string, voiceId?: string, pause?: number) { selectedPauses.push(pause); output = callbacks; opens++; selectedVoices.push(voiceId); return true; },
    send(_input: Buffer, start: number, captionsOnly = false) { sent.push({ start, captionsOnly }); },
    control(action: string) { controls.push(action); return true; },
    async release() { releases++; return true; }, shutdown() {},
  } as unknown as LiveVoiceEngine;
  const end = registerLiveInterview(app, engine, (owner, id) => owner === 'candidate' && id === 'round' ? structuredClone(stored) : undefined,
    (_owner, interview) => {
      saveAttempts++;
      if (saveFailures > 0) { saveFailures--; throw new Error('Injected local storage failure'); }
      stored = structuredClone(interview);
    }, () => true);
  await app.ready();
  const sockets: WebSocket[] = [];
  const connect = async (callId: string, voiceId?: string) => {
    const events: any[] = [], pcm: Buffer[] = [], delivery: string[] = [];
    const socket = await app.injectWS(`/api/interviews/round/live-voice?callId=${callId}${voiceId === undefined ? '' : `&voiceId=${encodeURIComponent(voiceId)}`}`, { headers: { host: 'localhost' } }, {
      onInit(socket) {
        socket.on('message', (data, binary) => {
          if (binary) { pcm.push(Buffer.from(data as Buffer)); delivery.push('pcm'); }
          else {
            const event = JSON.parse(data.toString());
            events.push(event);
            delivery.push(event.type === 'candidate-activity' ? `candidate-activity:${event.speaking}` : event.type);
          }
        });
      },
    });
    sockets.push(socket);
    return { socket, events, pcm, delivery };
  };
  return { app, connect, sent, controls, end, selectedVoices, selectedPauses,
    get output() { return output; }, get stored() { return stored; }, set stored(value: Interview) { stored = value; },
    get opens() { return opens; }, get releases() { return releases; },
    get saveAttempts() { return saveAttempts; }, failNextSave() { saveFailures++; },
    async close() {
      serverSockets.forEach(socket => socket.terminate());
      sockets.forEach(socket => socket.terminate());
      await tick();
      await end('candidate');
      await app.close();
    },
  };
}

test('native socket rejects unsupported frozen language before opening a worker or saving', async () => {
  for (const language of ['fr', 'en,ms']) {
    const f = await fixture();
    try {
      f.stored.profileSnapshot.language = language;
      const before = structuredClone(f.stored);
      const connection = await f.connect(randomUUID());
      await tick();
      assert.equal(f.opens, 0, 'Unsupported legacy/imported rounds cannot open an English worker');
      assert.notEqual(connection.socket.readyState, connection.socket.OPEN);
      assert.equal(f.saveAttempts, 0);
      assert.deepEqual(f.stored, before);
    } finally { await f.close(); }
  }
});

test('native socket uses frozen English coverage over later snapshot defaults', async () => {
  const f = await fixture();
  try {
    f.stored.profileSnapshot.language = 'fr';
    f.stored.practiceLanguage = {locale:'en-GB',coverageVersion:'english-practice-v1'};
    await f.connect(randomUUID());
    assert.equal(f.opens, 1);
  } finally { await f.close(); }
});

test('native socket checkpoints stable turns and deduplicates accepted frames across reconnect', async () => {
  const f = await fixture();
  try {
    const callId = randomUUID();
    const first = await f.connect(callId);
    f.output.ready(); await tick();
    first.socket.send(frame(0)); await tick();
    f.output.frame(audio, { interviewer: 'What did you change?', phase: 'speaking' }); await tick();
    first.socket.send(frame(1)); await tick();
    f.output.frame(undefined, { candidateSpeaking: true });
    f.output.frame(audio, { candidate: [{ text: 'I checked request IDs.', start: 80, end: 160, final: true }], phase: 'listening' }); await tick();
    assert.equal(f.stored.turns.length, 1);
    const stableId = f.stored.turns[0]!.id;
    assert.equal(f.stored.turns[0]!.answer, 'I checked request IDs.');
    const closed = once(first.socket, 'close'); first.socket.close(); await closed; await tick();
    const next = await f.connect(callId); await tick();
    assert.equal(f.opens, 1, 'Reconnect retains the actual model context');
    assert.equal(next.events.find(event => event.type === 'ready').nextFrameSequence, 2);
    next.socket.send(frame(1)); next.socket.send(frame(2)); await tick();
    assert.equal(f.sent.filter(item => !item.captionsOnly).length, 3, 'Replayed accepted frame cannot reach inference twice');
    f.output.frame(audio, { interviewer: 'How did those IDs help?', phase: 'speaking' }); await tick();
    next.socket.send(frame(3)); await tick();
    f.output.frame(undefined, { candidateSpeaking: true });
    f.output.frame(audio, { candidate: [{ text: 'They correlated the failed retries.', start: 240, end: 320, final: true }], phase: 'thinking' });
    await f.end('candidate');
    assert.equal(f.stored.turns.length, 2);
    assert.equal(f.stored.turns[0]!.id, stableId);
    assert.equal(f.stored.turns[1]!.question, 'How did those IDs help?');
    assert.equal(f.stored.turns[1]!.answer, 'They correlated the failed retries.');
    assert.ok(next.events.filter(event => event.eventId).every(event => event.callId === callId && event.turnId && event.speakerId));
    const finished = await f.connect(callId); await tick();
    assert.equal(f.opens, 1, 'A completed call ID cannot create duplicate transcript segments');
    assert.equal(finished.events.find(event => event.type === 'error')?.terminal, true);
    assert.equal(f.releases, 1);
    finished.socket.terminate();
  } finally { await f.close(); }
});

test('native interruption suppresses old in-flight output until the worker acknowledges cancellation', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    connection.socket.send(frame(0)); await tick();
    connection.socket.send(JSON.stringify({ type: 'control', action: 'interrupt' })); await tick();
    assert.deepEqual(f.controls, ['interrupt']);
    const before = connection.pcm.length;
    f.output.frame(audio, { interviewer: 'stale reply', phase: 'speaking' }); await tick();
    assert.equal(connection.pcm.length, before, 'Cancelled in-flight audio is not sent');
    assert.ok(!connection.events.some(event => event.type === 'playback-frame'));
    assert.ok(!connection.events.some(event => event.type === 'state' && event.phase === 'speaking'));
    f.output.frame(undefined, { phase: 'listening', interrupted: true }); await tick();
    assert.equal(connection.events.at(-1).phase, 'listening');
    connection.socket.send(frame(1)); await tick();
    f.output.frame(audio, { phase: 'listening' }); await tick();
    assert.equal(connection.pcm.length, before + 1);
  } finally { await f.close(); }
});

test('invalid sequence ends explicitly and finalization is idempotent', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    connection.socket.send(frame(2)); await tick();
    assert.match(connection.events.find(event => event.type === 'error')?.message, /missing frame/);
    await f.end('candidate'); await f.end('candidate');
    assert.equal(f.releases, 1);
    assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test('disconnect freezes queued inference and replays the one detached PCM frame after ready', async () => {
  const f = await fixture();
  try {
    const callId = randomUUID();
    const first = await f.connect(callId);
    f.output.ready(); await tick();
    first.socket.send(frame(0)); first.socket.send(frame(1)); await tick();
    assert.equal(f.sent.length, 1);
    f.output.frame(undefined, { candidateSpeaking: true }); await tick();
    assert.equal(first.events.at(-1).speaking, true);
    const serverSocket = [...f.app.websocketServer.clients][0]!;
    const closed = once(serverSocket, 'close');
    serverSocket.terminate(); first.socket.terminate(); await closed; await tick();
    f.output.frame(audio, { interviewer: 'The outstanding response', phase: 'speaking', candidateSpeaking: false }); await tick();
    assert.equal(f.sent.length, 1, 'Queued microphone input stays frozen while detached');
    const next = await f.connect(callId); await tick();
    assert.deepEqual(next.events[0], { type: 'ready', callId, nextFrameSequence: 2, resumed: true });
    const recoveredActivity = next.events.find(event => event.type === 'candidate-activity');
    assert.equal(recoveredActivity?.speaking, false, 'Recovered speech activity opens the playback gate');
    assert.ok(next.delivery.indexOf('candidate-activity:false') > next.delivery.indexOf('ready'));
    assert.ok(next.delivery.indexOf('candidate-activity:false') < next.delivery.indexOf('pcm'),
      'Recovered activity must arrive before the outstanding audio');
    assert.deepEqual(next.pcm, [audio], 'The outstanding PCM is replayed exactly once');
    const recoveredFrame = next.events.find(event => event.type === 'playback-frame');
    assert.equal(recoveredFrame.frameSequence, 0);
    assert.equal(recoveredFrame.callId, callId);
    assert.ok(recoveredFrame.sequence > recoveredActivity.sequence, 'Replay identity follows recovery events while preserving its frame sequence');
    assert.deepEqual(recoveredFrame.caption, { text: 'The outstanding response', utteranceStartMs: 0, sourceStartMs: 0, sourceEndMs: 80 });
    assert.deepEqual(next.delivery.slice(-2), ['playback-frame', 'pcm']);
    assert.equal(next.events.some(event => event.type === 'caption'), false);
    assert.equal(f.opens, 1);
    assert.equal(f.sent.length, 2, 'Queued inference resumes after reattachment');
    next.socket.send(frame(1)); await tick();
    assert.equal(f.sent.length, 2, 'Acknowledged queued input is not inferred again');
    f.output.frame(audio, { phase: 'speaking' }); await tick();
    assert.equal(next.pcm.length, 2, 'The next queued response is delivered normally');
    assert.deepEqual(next.events.filter(event => event.type === 'playback-frame').map(event => event.frameSequence), [0, 1]);
    const nextServer = [...f.app.websocketServer.clients][0]!;
    const detached = once(nextServer, 'close');
    nextServer.terminate(); next.socket.terminate(); await detached; await tick();
    const third = await f.connect(callId); await tick();
    assert.equal(third.pcm.length, 0, 'Reattachment consumes the detached pair exactly once');
    assert.equal(third.events.some(event => event.type === 'caption' || event.type === 'playback-frame'), false);
  } finally { await f.close(); }
});

test('prefill reconnect retains the original 120-second startup deadline', async t => {
  const f = await fixture();
  try {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const callId = randomUUID();
    const first = await f.connect(callId);
    t.mock.timers.tick(45_000);
    const serverSocket = [...f.app.websocketServer.clients][0]!;
    const closed = once(serverSocket, 'close');
    serverSocket.terminate(); first.socket.terminate(); await closed; await tick();
    const next = await f.connect(callId); await tick();
    t.mock.timers.tick(LIVE_VOICE_CONNECT_TIMEOUT_MS - 45_000 - 1); await tick();
    assert.equal(f.opens, 1, 'Reconnect retains the prefill already in progress');
    assert.equal(f.releases, 0, 'Prefill reconnect does not use the short microphone timeout');
    assert.equal(next.socket.readyState, next.socket.OPEN);
    assert.deepEqual(next.events, []);
    t.mock.timers.tick(1); await tick();
    assert.equal(f.releases, 1, 'Reconnect cannot extend the original startup deadline');
    assert.match(next.events.find(event => event.type === 'error')?.message, /took too long to connect/);
  } finally { await f.close(); t.mock.timers.reset(); }
});

test('subsequent transcript checkpoints retain metadata on unchanged saved turns', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    connection.socket.send(frame(0)); await tick();
    f.output.frame(audio, { interviewer: 'What changed?', phase: 'speaking' });
    f.output.frame(undefined, { candidateSpeaking: true,
      candidate: [{ text: 'I bounded the queue.', start: 80, end: 160, final: true }] });
    const saved = f.stored;
    saved.turns[0]!.correctionId = 'reviewed-correction';
    saved.turns[0]!.originalAnswer = 'Original transcript';
    f.stored = saved;
    connection.socket.send(frame(1)); await tick();
    f.output.frame(audio, { interviewer: 'Why that bound?', phase: 'speaking' });
    f.output.frame(undefined, { candidate: [{ text: 'To cap memory.', start: 160, end: 240, final: true }] });
    assert.equal(f.stored.turns.length, 2);
    assert.equal(f.stored.turns[0]!.correctionId, 'reviewed-correction');
    assert.equal(f.stored.turns[0]!.originalAnswer, 'Original transcript');
    assert.equal(f.stored.turns[1]!.answer, 'To cap memory.');
  } finally { await f.close(); }
});

test('queue overload ends explicitly and marks the persisted transcript incomplete', async t => {
  const f = await fixture();
  try {
    t.mock.timers.enable({ apis: ['Date'] });
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    // Advance the pacing clock without starting inference or using real audio.
    t.mock.timers.setTime(Date.now() + 3000);
    for (let sequence = 0; sequence <= LIVE_VOICE_PENDING_FRAMES + 1; sequence++) connection.socket.send(frame(sequence));
    await tick(); await f.end('candidate'); await tick();
    assert.match(connection.events.find(event => event.type === 'error')?.message, /could not keep up/);
    assert.equal(f.stored.liveTranscriptMissing, true);
    assert.equal(f.releases, 1);
    assert.equal(f.sent.filter(item => item.captionsOnly).length, LIVE_VOICE_PENDING_FRAMES,
      'Accepted queued audio is handed to transcript finalization');
  } finally { await f.close(); t.mock.timers.reset(); }
});

test('a failed final-caption checkpoint reports a storage error and retries during finalization', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    connection.socket.send(frame(0)); await tick();
    f.output.frame(audio, { interviewer: 'What changed?', phase: 'speaking' });
    f.failNextSave();
    assert.doesNotThrow(() => f.output.frame(undefined, {
      candidate: [{ text: 'I bounded the queue.', start: 80, end: 160, final: true }],
    }));
    await tick(); await f.end('candidate'); await tick();
    assert.match(connection.events.find(event => event.type === 'error')?.message, /Could not save.*transcript.*local storage/);
    assert.equal(f.releases, 1);
    assert.equal(f.saveAttempts, 2, 'Finalization retries the failed checkpoint once');
    assert.equal(f.stored.liveTranscriptMissing, true);
    assert.equal(f.stored.turns[0]!.answer, 'I bounded the queue.');
  } finally { await f.close(); }
});

test('a failed disconnect checkpoint stays contained and releases the engine once', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    connection.socket.send(frame(0)); await tick();
    f.output.frame(audio, { interviewer: 'What changed?', phase: 'speaking' });
    f.failNextSave();
    const serverSocket = [...f.app.websocketServer.clients][0]!;
    const closed = once(serverSocket, 'close');
    serverSocket.terminate(); connection.socket.terminate();
    await closed; await tick(); await f.end('candidate');
    assert.equal(f.releases, 1);
    assert.equal(f.saveAttempts, 2, 'Finalization retries after the disconnect checkpoint failure');
    assert.equal(f.stored.liveTranscriptMissing, true);
    assert.equal(f.stored.turns[0]!.question, 'What changed?');
  } finally { await f.close(); }
});

test('native selection is forwarded once, rejects invalid voices, and remains fixed across reconnect', async () => {
  const f = await fixture();
  try {
    for (const invalid of ['ROBOT', '../NATM1', 'NATF0', '']) {
      const rejected = await f.connect(randomUUID(), invalid); await tick();
      assert.equal(f.opens, 0);
      rejected.socket.terminate();
    }
    const callId = randomUUID();
    const first = await f.connect(callId, 'NATM1');
    f.output.ready(); await tick();
    assert.deepEqual(f.selectedVoices, ['NATM1']);
    const closed = once(first.socket, 'close'); first.socket.close(); await closed; await tick();
    for (const changed of ['NATF1', undefined]) {
      const rejected = await f.connect(callId, changed); await tick();
      assert.equal(rejected.events.some(event => event.type === 'ready'), false);
      rejected.socket.terminate();
    }
    const resumed = await f.connect(callId, 'NATM1'); await tick();
    assert.equal(resumed.events.find(event => event.type === 'ready')?.resumed, true);
    assert.equal(f.opens, 1);
    assert.deepEqual(f.selectedVoices, ['NATM1']);
  } finally { await f.close(); }
});


test('playback descriptors pair captions and captionless PCM after hold and control gates', async () => {
  const f = await fixture();
  try {
    const callId = randomUUID();
    const connection = await f.connect(callId);
    f.output.ready(); await tick();
    connection.socket.send(frame(0)); await tick();
    f.output.frame(audio, { interviewer: 'Hello', phase: 'speaking' }); await tick();
    connection.socket.send(frame(1)); await tick();
    f.output.frame(audio, {}); await tick();
    let descriptors = connection.events.filter(event => event.type === 'playback-frame');
    assert.deepEqual(descriptors.map(event => event.frameSequence), [0, 1]);
    assert.deepEqual(descriptors[0].caption, { text: 'Hello', utteranceStartMs: 0, sourceStartMs: 0, sourceEndMs: 80 });
    assert.equal(descriptors[1].caption, undefined);
    assert.ok(descriptors.every(event => event.callId === callId && event.turnId === `${callId}:0` && event.eventId && event.speakerId === 'interviewer'));
    assert.ok(descriptors[1].sequence > descriptors[0].sequence);
    assert.equal(connection.events.some(event => event.type === 'caption'), false);
    for (let i = 0; i < connection.delivery.length; i++) {
      if (connection.delivery[i] === 'pcm') assert.equal(connection.delivery[i - 1], 'playback-frame');
      if (connection.delivery[i] === 'playback-frame') assert.equal(connection.delivery[i + 1], 'pcm');
    }
    connection.socket.send(frame(2)); await tick();
    connection.socket.send(JSON.stringify({ type: 'control', action: 'hold' })); await tick();
    f.output.frame(audio, { interviewer: 'cancelled', phase: 'speaking' }); await tick();
    f.output.frame(undefined, { phase: 'holding' });
    connection.socket.send(frame(3)); await tick();
    f.output.frame(audio, { interviewer: 'held', phase: 'holding' }); await tick();
    assert.equal(connection.events.filter(event => event.type === 'playback-frame').length, 2);
    connection.socket.send(JSON.stringify({ type: 'control', action: 'resume' })); await tick();
    f.output.frame(undefined, { phase: 'listening' });
    connection.socket.send(frame(4)); await tick();
    f.output.frame(audio, { interviewer: 'Resumed', phase: 'speaking' }); await tick();
    descriptors = connection.events.filter(event => event.type === 'playback-frame');
    assert.deepEqual(descriptors.map(event => event.frameSequence), [0, 1, 2]);
    await f.end('candidate');
    assert.match(f.stored.turns[0]!.question, /Hello/);
  } finally { await f.close(); }
});


test('worker failure marks the call terminal so reconnect can start a new segment', async () => {
  const f = await fixture();
  try {
    const connection = await f.connect(randomUUID());
    f.output.ready(); await tick();
    f.output.failed(); await tick();
    const error = connection.events.find(event => event.type === 'error');
    assert.equal(error?.terminal, true);
    assert.match(error.message, /Local live voice stopped/);
    assert.equal(f.releases, 1);
  } finally { await f.close(); }
});

test('native pause comes from saved round and remains in the worker across reconnect', async () => {
  for (const pause of [undefined, 1440, 3000, 6000] as const) {
    const f = await fixture();
    try {
      f.stored.nativeCandidatePauseMs = pause;
      const callId = randomUUID();
      const first = await f.connect(callId + '&nativeCandidatePauseMs=6000');
      f.output.ready(); await tick();
      assert.deepEqual(f.selectedPauses, [pause ?? 1440]);
      const closed = once(first.socket, 'close'); first.socket.close(); await closed; await tick();
      const resumed = await f.connect(callId + '&nativeCandidatePauseMs=3000'); await tick();
      assert.equal(resumed.events.find(event => event.type === 'ready')?.resumed, true);
      assert.deepEqual(f.selectedPauses, [pause ?? 1440]);
    } finally { await f.close(); }
  }
});
