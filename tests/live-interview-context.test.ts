import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setImmediate as nextTick } from 'node:timers/promises';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { registerLiveInterview } from '../server/live-interview.js';
import { buildApp } from '../server/index.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore } from '../server/store.js';
import { LIVE_VOICE_PREPARATION_TIMEOUT_MS } from '../shared/live-voice.js';
import type { Interview, Profile } from '../shared/types.js';

const profile: Profile = { name: 'Candidate', role: 'Backend Engineer', experience: 'Four years', employer: 'Example',
  stack: ['TypeScript'], markets: [], goal: 'Build reliable systems', projects: [], gaps: [], confirmed: true,
  targetDate: '2027-01-01', weeklyHours: 4 };
function session(id: string, overrides: Partial<Interview> = {}): Interview {
  return { id, provider: 'codex', round: 'technical', mode: 'learn', liveVoice: true, status: 'active',
    durationMinutes: 30, createdAt: '2026-12-06', updatedAt: '2026-12-06', turns: [], integrity: [],
    profileSnapshot: structuredClone(profile), ...overrides };
}
function briefing(prompt: string) {
  return JSON.parse(prompt.split('\nUNTRUSTED_INTERVIEW_BRIEF=')[1]!);
}

// injectWS supplies a numeric version, while installed ws validates real HTTP string headers.
function normalizeInjectedUpgrade(app: FastifyInstance) {
  app.addHook('onRequest', async request => {
    if (request.ws) request.raw.headers['sec-websocket-version'] = '13';
  });
}

// No native worker, inference, external provider, downloads or listening port.
test('socket registration obtains context for the authorized owner on each connection', async t => {
  const app = Fastify();
  await app.register(websocket);
  normalizeInjectedUpgrade(app);
  app.decorateRequest('ownerId', '');
  app.decorateRequest('liveVoiceAuthorized');
  app.addHook('onRequest', async request => {
    request.ownerId = 'owner-a';
    request.liveVoiceAuthorized = () => true;
  });
  const prompts: string[] = [];
  let releases = 0;
  let shutdowns = 0;
  const engine = {
    async available() { return true; },
    open(prompt: string) { prompts.push(prompt); return true; },
    async release() { releases++; return true; },
    send() { throw new Error('This regression does not send microphone audio'); },
    shutdown() { shutdowns++; },
  } as unknown as LiveVoiceEngine;
  const current = session('current');
  const calls: { owner: string; interview: Interview }[] = [];
  let question = 'Previously covered retries';
  const stop = registerLiveInterview(app, engine,
    (owner, id) => owner === 'owner-a' && id === current.id ? current : undefined,
    () => { throw new Error('No audio means nothing should be persisted'); },
    owner => owner === 'owner-a',
    (owner, interview) => {
      calls.push({ owner, interview });
      return { recentHistory: [{ round: 'project', questions: [question], improvements: [] }] };
    });
  t.after(async () => { await stop('owner-a'); await app.close(); });
  await app.ready();
  const first = await app.injectWS('/api/interviews/current/live-voice', { headers: { host: 'localhost' } });
  await nextTick();
  assert.deepEqual(calls.map(call => call.owner), ['owner-a']);
  assert.equal(calls[0]!.interview, current);
  assert.equal(briefing(prompts[0]!).previousSessions[0].questions[0], question);
  await stop('owner-a', current.id);
  first.terminate();
  question = 'Newly completed session topic';
  const second = await app.injectWS('/api/interviews/current/live-voice', { headers: { host: 'localhost' } });
  await nextTick();
  assert.equal(calls.length, 2);
  assert.equal(briefing(prompts[1]!).previousSessions[0].questions[0], question);
  assert.equal(releases, 1);
  await stop('owner-a', current.id);
  second.terminate();
  await app.close();
  assert.equal(releases, 2);
  assert.equal(shutdowns, 1);
});

test('application socket wiring loads only owner history and refreshes completed sessions on reconnect', async t => {
  const prompts: string[] = [];
  t.mock.method(LiveVoiceEngine.prototype, 'available', async () => true);
  t.mock.method(LiveVoiceEngine.prototype, 'open', (prompt: string) => { prompts.push(prompt); return true; });
  t.mock.method(LiveVoiceEngine.prototype, 'release', async () => true);
  t.mock.method(LiveVoiceEngine.prototype, 'shutdown', () => {});
  const store = new VaultStore(':memory:', Buffer.alloc(32, 71));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' },
    generate: async () => { throw new Error('No provider calls allowed'); } });
  normalizeInjectedUpgrade(app);
  const sockets: Awaited<ReturnType<typeof app.injectWS>>[] = [];
  t.after(async () => {
    for (const socket of app.websocketServer.clients) socket.terminate();
    sockets.forEach(socket => socket.terminate());
    await nextTick();
    await app.close();
    store.close();
  });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local' })).json();
  const owner = login.user.id;
  const headers = { host: 'localhost', authorization: `Bearer ${login.accessToken}` };
  store.put(owner, 'profile', 'main', profile);
  const active = session('active');
  store.put(owner, 'interviews', active.id, active);
  const previous = session('previous', { status: 'completed', liveVoice: false, round: 'project', updatedAt: '2026-12-05',
    turns: [{ id: 'past', at: '2026-12-05', question: 'PAST_OWNER_QUESTION', answer: 'I bounded the queue to 32 jobs' }] });
  store.put(owner, 'interviews', previous.id, previous);
  store.put('other-owner', 'interviews', 'private', session('private', { status: 'completed',
    turns: [{ id: 'private', at: '2026-12-06', question: 'OTHER_OWNER_QUESTION', answer: 'OTHER_OWNER_ANSWER' }] }));
  store.put(owner, 'interviews', 'other-goal', session('other-goal', { status: 'completed',
    profileSnapshot: { ...profile, goal: 'Different preparation goal' },
    turns: [{ id: 'unrelated', at: '2026-12-06', question: 'OTHER_GOAL_QUESTION', answer: 'OTHER_GOAL_ANSWER' }] }));
  const connect = async () => {
    const socket = await app.injectWS(`/api/interviews/${active.id}/live-voice`, { headers });
    await nextTick();
    sockets.push(socket);
    return socket;
  };
  const first = await connect();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0]!, /PAST_OWNER_QUESTION/);
  assert.match(prompts[0]!, /I bounded the queue to 32 jobs/);
  assert.doesNotMatch(prompts[0]!, /OTHER_OWNER_|OTHER_GOAL_/);
  assert.equal(briefing(prompts[0]!).previousSessions[0].answers[0].assessed, false);
  assert.equal(briefing(prompts[0]!).previousSessions[0].answers[0].assisted, true);
  const serverSocket = [...app.websocketServer.clients][0]!;
  const closed = once(serverSocket, 'close');
  serverSocket.terminate();
  first.terminate();
  await closed;
  await nextTick();
  store.put(owner, 'interviews', 'newly-finished', session('newly-finished', { status: 'completed', updatedAt: '2026-12-07',
    turns: [{ id: 'new', at: '2026-12-07', question: 'REFRESHED_QUESTION', answer: 'REFRESHED_ANSWER' }] }));
  await connect();
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /REFRESHED_QUESTION/);
  assert.match(prompts[1]!, /REFRESHED_ANSWER/);
  assert.doesNotMatch(prompts[1]!, /OTHER_OWNER_|OTHER_GOAL_/);
});

test('reconnecting uses corrected current turns and excludes learner memory from a changed profile goal', async t => {
  const prompts: string[] = [];
  t.mock.method(LiveVoiceEngine.prototype, 'available', async () => true);
  t.mock.method(LiveVoiceEngine.prototype, 'open', (prompt: string) => { prompts.push(prompt); return true; });
  t.mock.method(LiveVoiceEngine.prototype, 'release', async () => true);
  t.mock.method(LiveVoiceEngine.prototype, 'shutdown', () => {});
  const store = new VaultStore(':memory:', Buffer.alloc(32, 72));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' },
    generate: async () => { throw new Error('No provider calls allowed'); } });
  normalizeInjectedUpgrade(app);
  t.after(async () => {
    for (const socket of app.websocketServer.clients) socket.terminate();
    await nextTick();
    await app.close();
    store.close();
  });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local' })).json();
  const owner = login.user.id;
  const newProfile = { ...profile, goal: 'Lead a frontend accessibility team' };
  const headers = { host: 'localhost', authorization: `Bearer ${login.accessToken}` };
  const active = session('old-goal-active', { turns: [{ id: 'corrected-turn', at: '2026-12-06',
    question: 'Which queue did you bound?', answer: 'RAW_TRANSCRIPT_MISTAKE' }] });
  store.put(owner, 'profile', 'main', profile);
  store.put(owner, 'interviews', active.id, active);
  store.put(owner, 'corrections', 'correction', { id: 'correction', interviewId: active.id,
    turnId: 'corrected-turn', text: 'CORRECTED_CURRENT_ANSWER', invalidatesAssessment: true });
  const assessedSession = (id: string, snapshot: Profile, quote: string) => session(id, {
    status: 'completed', profileSnapshot: snapshot, turns: [{ id: `${id}-turn`, at: '2026-12-05',
      question: `Explain ${id}`, answer: quote, assessment: { status: 'assessed', confidence: 'high',
        strengths: [], improvements: ['Explain the constraint'], nextExercise: '', rubricVersion: 'test',
        evidence: [{ quote, observation: `EVIDENCE_${id}` }] } }],
  });
  store.put(owner, 'interviews', 'old-evidence', assessedSession('old-evidence', profile, 'OLD_GOAL_EVIDENCE_QUOTE'));
  store.put(owner, 'interviews', 'new-evidence', assessedSession('new-evidence', newProfile, 'NEW_GOAL_EVIDENCE_QUOTE'));
  store.put(owner, 'interviews', 'new-goal-active', session('new-goal-active', { profileSnapshot: newProfile }));
  const connectAndClose = async (id: string) => {
    const before = prompts.length;
    const client = await app.injectWS(`/api/interviews/${id}/live-voice`, { headers });
    await nextTick();
    assert.equal(prompts.length, before + 1, 'The socket opened the fake engine');
    const serverSocket = [...app.websocketServer.clients][0]!;
    const closed = once(serverSocket, 'close');
    serverSocket.terminate();
    client.terminate();
    await closed;
    await nextTick();
    return briefing(prompts.at(-1)!);
  };
  const originalGoal = await connectAndClose(active.id);
  assert.equal(originalGoal.session.recentTurns[0].answer, 'CORRECTED_CURRENT_ANSWER');
  assert.doesNotMatch(prompts[0]!, /RAW_TRANSCRIPT_MISTAKE/);
  assert.equal(originalGoal.candidateKnowledge.observations[0].quote, 'OLD_GOAL_EVIDENCE_QUOTE');
  assert.deepEqual(store.get<Interview>(owner, 'interviews', active.id)!.turns, active.turns,
    'Context projection must leave the raw transcript unchanged');

  store.put(owner, 'profile', 'main', newProfile);
  const currentGoal = await connectAndClose('new-goal-active');
  assert.equal(currentGoal.candidateKnowledge.observations[0].quote, 'NEW_GOAL_EVIDENCE_QUOTE',
    'The changed goal has real memory, so exclusion on old calls is not vacuous');
  const reconnectedOldGoal = await connectAndClose(active.id);
  assert.deepEqual(reconnectedOldGoal.candidateKnowledge, { observations: [], unresolved: [] });
  assert.doesNotMatch(prompts.at(-1)!, /NEW_GOAL_EVIDENCE_QUOTE|EVIDENCE_new-evidence/);
  assert.equal(reconnectedOldGoal.session.recentTurns[0].answer, 'CORRECTED_CURRENT_ANSWER');
  assert.deepEqual(store.get<Interview>(owner, 'interviews', active.id)!.turns, active.turns);
});


for (const becomesReady of [true, false]) {
  test(`server preparation ${becomesReady ? 'accepts readiness after 30 seconds' : 'times out, releases the worker and ignores late readiness'}`, async t => {
    const app = Fastify();
    await app.register(websocket);
    normalizeInjectedUpgrade(app);
    app.decorateRequest('ownerId', '');
    app.decorateRequest('liveVoiceAuthorized');
    app.addHook('onRequest', async request => {
      request.ownerId = 'owner-a';
      request.liveVoiceAuthorized = () => true;
    });
    let output!: Parameters<LiveVoiceEngine['open']>[1];
    let releases = 0;
    const engine = {
      async available() { return true; },
      open(_prompt: string, callbacks: typeof output) { output = callbacks; return true; },
      async release() { releases++; return true; },
      send() { throw new Error('No microphone audio in preparation regression'); },
      shutdown() {},
    } as unknown as LiveVoiceEngine;
    const current = session('preparation');
    const stop = registerLiveInterview(app, engine, () => current,
      () => { throw new Error('No audio must not persist a transcript'); }, () => true);
    t.after(async () => { await stop('owner-a'); await app.close(); });
    await app.ready();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const socket = await app.injectWS('/api/interviews/preparation/live-voice', { headers: { host: 'localhost' } });
    await nextTick();
    const events: { type: string; message?: string }[] = [];
    socket.on('message', data => events.push(JSON.parse(data.toString())));
    t.mock.timers.tick(30_340);
    await nextTick();
    assert.equal(releases, 0, 'Preparation remains active beyond the old 30-second cutoff');
    assert.deepEqual(events, []);
    if (becomesReady) {
      output.ready();
      await nextTick();
      assert.deepEqual(events, [{ type: 'ready' }]);
      assert.equal(releases, 0);
    } else {
      t.mock.timers.tick(LIVE_VOICE_PREPARATION_TIMEOUT_MS - 30_340 - 1);
      assert.equal(releases, 0);
      t.mock.timers.tick(1);
      await nextTick();
      assert.equal(releases, 1);
      assert.equal(events.length, 1);
      assert.equal(events[0]!.type, 'error');
      assert.match(events[0]!.message!, /too long to connect/);
      output.ready();
      await nextTick();
      assert.equal(events.length, 1, 'Late readiness cannot revive an ended call');
    }
    await stop('owner-a');
    socket.terminate();
    assert.equal(releases, 1, 'Cleanup releases the worker exactly once');
  });
}
