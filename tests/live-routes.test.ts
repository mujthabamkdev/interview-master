import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { FastifyInstance } from 'fastify';
import { registerLiveMediaRoutes } from '../server/live-routes.js';

const testProfile = {
  name: 'Voice Candidate',
  role: 'Backend engineer',
  experience: '4 years',
  employer: 'Acme',
  stack: ['TypeScript', 'Node.js'],
  markets: ['Remote'],
  goal: 'Pass backend interviews',
  targetDate: '2027-04-01',
  weeklyHours: 5,
  gaps: [],
  projects: ['Distributed API'],
  confirmed: true,
};

async function authHeaders(app: Awaited<ReturnType<typeof buildApp>>) {
  const res = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  assert.equal(res.statusCode, 200);
  const { accessToken } = res.json() as { accessToken: string };
  return { authorization: `Bearer ${accessToken}` };
}

test('live-media session routes enforce ownership, track turns, interrupt, reconnect, and close', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 7));
  let releaseTurn!: () => void;
  let turnStarted!: () => void;
  const turnGate = new Promise<void>(resolve => { releaseTurn = resolve; });
  const turnSeen = new Promise<void>(resolve => { turnStarted = resolve; });
  const app = await buildApp({
    store,
    env: { NODE_ENV: 'test' },
    staticRoot: false,
    generate: async input => {
      if (!input.turns.length) {
        return {
          question: 'Explain your backpressure design.',
          done: false,
          assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Opening' },
        };
      }
      turnStarted();
      await turnGate;
      const answer = input.turns.at(-1)?.answer ?? '';
      return {
        question: 'How would you test overload?',
        done: false,
        assessment: {
          status: 'assessed',
          score: 85,
          confidence: 'medium',
          strengths: ['Clear queue bound'],
          improvements: ['Add overload test'],
          evidence: [{ quote: answer.slice(0, 24), observation: 'Grounded response' }],
          nextExercise: 'Add queue overload test',
          rubricVersion: 'interview-v1',
        },
      };
    },
  });

  try {
    const headers = await authHeaders(app);
    assert.equal((await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: testProfile })).statusCode, 200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/interviews',
      headers,
      payload: { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 },
    });
    assert.equal(created.statusCode, 200);
    const interview = created.json() as { id: string; turns: { id: string }[] };
    const openingTurnId = interview.turns[0]!.id;

    // Unauthenticated access is denied.
    assert.equal((await app.inject({ method: 'POST', url: '/api/live-sessions', payload: { interviewId: interview.id } })).statusCode, 401);

    // Open live session bound to interview.
    const live = await app.inject({
      method: 'POST',
      url: '/api/live-sessions',
      headers,
      payload: { interviewId: interview.id, turnId: openingTurnId, phase: 'speaking' },
    });
    assert.equal(live.statusCode, 200);
    const { sessionId, state } = live.json() as { sessionId: string; state: { phase: string; turnId: string } };
    assert.equal(state.phase, 'speaking');
    assert.equal(state.turnId, openingTurnId);

    // Interrupt while speaking transitions to listening.
    const interrupted = await app.inject({ method: 'POST', url: `/api/live-sessions/${sessionId}/interrupt`, headers, payload: { turnId: openingTurnId, reason: 'barge-in' } });
    assert.equal(interrupted.statusCode, 200);
    assert.equal(interrupted.json().interrupted, true);
    assert.equal(interrupted.json().state.phase, 'listening');

    // Submitting a turn emits thinking -> speaking with the new turn ID.
    const turnReq = app.inject({
      method: 'POST',
      url: `/api/interviews/${interview.id}/turn`,
      headers,
      payload: { answer: 'I bound the queue at 64 requests and shed load with 429.', turnId: openingTurnId, elapsedSeconds: 12 },
    });
    await turnSeen;
    const duringThinking = await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers });
    assert.equal(duringThinking.json().state.phase, 'thinking');
    releaseTurn();
    const turnRes = await turnReq;
    assert.equal(turnRes.statusCode, 200);
    const nextTurnId = turnRes.json().interview.turns.at(-1).id as string;

    const afterTurn = await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers });
    assert.equal(afterTurn.json().state.phase, 'speaking');
    assert.equal(afterTurn.json().state.turnId, nextTurnId);

    // Reconnect increments connectionGeneration and stays bound to the active turn.
    const reconnected = await app.inject({ method: 'POST', url: `/api/live-sessions/${sessionId}/reconnect`, headers });
    assert.equal(reconnected.statusCode, 200);
    assert.equal(reconnected.json().state.connectionGeneration, 1);
    assert.equal(reconnected.json().state.phase, 'listening');

    // Cancel clears the active turn.
    const cancelled = await app.inject({ method: 'POST', url: `/api/live-sessions/${sessionId}/cancel`, headers, payload: { turnId: nextTurnId, reason: 'candidate paused' } });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.json().cancelled, true);
    assert.equal(cancelled.json().state.phase, 'idle');

    // Another interview owned by the same candidate must remain connected.
    const otherInterview = await app.inject({ method: 'POST', url: '/api/interviews', headers, payload: { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 } });
    assert.equal(otherInterview.statusCode, 200);
    const otherId = otherInterview.json().id as string;
    const otherLive = await app.inject({ method: 'POST', url: '/api/live-sessions', headers, payload: { interviewId: otherId } });
    assert.equal(otherLive.statusCode, 200);
    const otherSessionId = otherLive.json().sessionId as string;

    // Completing the interview closes only its attached live session.
    assert.equal((await app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/complete`, headers, payload: { elapsedSeconds: 20 } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers })).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: `/api/live-sessions/${otherSessionId}`, headers })).statusCode, 200);
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/interviews/${interview.id}`, headers })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/live-sessions/${otherSessionId}`, headers })).statusCode, 200);
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/interviews/${otherId}`, headers })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/live-sessions/${otherSessionId}`, headers })).statusCode, 404);
  } finally {
    await app.close();
    store.close();
  }
});


test('cancelling an in-flight assessment keeps its live session idle after generation settles', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 8));
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const seen = new Promise<void>(resolve => { started = resolve; });
  const app = await buildApp({
    store, env: { NODE_ENV: 'test' }, staticRoot: false,
    generate: async input => {
      if (input.turns.length) { started(); await gate; }
      return { question: 'Explain your queue bound.', done: false, assessment: {
        status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Fixture',
      } };
    },
  });
  try {
    const headers = await authHeaders(app);
    await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: testProfile });
    const created = await app.inject({ method: 'POST', url: '/api/interviews', headers, payload: { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 } });
    assert.equal(created.statusCode, 200);
    const interview = created.json();
    const turnId = interview.turns[0].id;
    const live = await app.inject({ method: 'POST', url: '/api/live-sessions', headers, payload: { interviewId: interview.id } });
    assert.equal(live.statusCode, 200);
    const sessionId = live.json().sessionId;
    const pending = app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers, payload: { answer: 'I bound the queue to 64 requests.', turnId } });
    await seen;
    const cancelled = await app.inject({ method: 'POST', url: `/api/live-sessions/${sessionId}/cancel`, headers, payload: { turnId } });
    assert.equal(cancelled.statusCode, 200);
    assert.equal(cancelled.json().cancelled, true);
    assert.equal(cancelled.json().state.phase, 'idle');
    release();
    const response = await pending;
    assert.equal(response.statusCode, 200);
    assert.match(response.json().recoverableError, /Assessment cancelled/);
    const after = await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers });
    assert.equal(after.json().state.phase, 'idle');
    assert.equal(after.json().state.turnId, undefined);
    assert.equal(after.json().recentEvents.at(-1).type, 'turn-cancelled');
    // Explicitly retrying the saved answer can start the turn again.
    const retried = await app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers, payload: { answer: 'I bound the queue to 64 requests.', turnId } });
    assert.equal(retried.statusCode, 200);
    assert.equal(retried.json().recoverableError, undefined);
    const resumed = await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers });
    assert.equal(resumed.json().state.phase, 'speaking');
    assert.notEqual(resumed.json().state.turnId, turnId);
  } finally { release(); await app.close(); store.close(); }
});

test('overlapping opens cannot orphan a live session outside interview cleanup', async () => {
  // Invoke captured handlers together to force both requests across the async
  // provider-open boundary; HTTP injection can otherwise serialize this race.
  type Handler = (request: any, reply: any) => Promise<any>;
  const handlers = new Map<string, Handler>();
  const app = {
    post(path: string, handler: Handler) { handlers.set(`POST ${path}`, handler); },
    get(path: string, handler: Handler) { handlers.set(`GET ${path}`, handler); },
    delete(path: string, handler: Handler) { handlers.set(`DELETE ${path}`, handler); },
    addHook() {},
  } as unknown as FastifyInstance;
  const store = new VaultStore(':memory:', Buffer.alloc(32, 9));
  store.put('owner', 'interviews', 'interview', { status: 'active', turns: [{ id: 'turn-1' }] });
  const bridge = registerLiveMediaRoutes(app, store);
  const reply = () => ({ statusCode: 200, code(value: number) { this.statusCode = value; return this; }, send(body: unknown) { return body; } });
  try {
    const open = handlers.get('POST /api/live-sessions')!;
    const replies = [reply(), reply()];
    const sessions = await Promise.all(replies.map(response => open({ ownerId: 'owner', body: { interviewId: 'interview' } }, response)));
    assert.deepEqual(replies.map(response => response.statusCode).sort(), [200, 409]);
    await bridge.closeInterviewSession('owner', 'interview');
    for (const session of sessions.filter(session => session.sessionId)) {
      const response = reply();
      await handlers.get('GET /api/live-sessions/:id')!({ ownerId: 'owner', params: { id: session.sessionId } }, response);
      assert.equal(response.statusCode, 404);
    }
    // The pending-open guard must be released after creation, allowing reuse.
    const reopened = reply();
    await open({ ownerId: 'owner', body: { interviewId: 'interview' } }, reopened);
    assert.equal(reopened.statusCode, 200);
  } finally { await bridge.closeAll(); store.close(); }
});


for (const scope of ['interview', 'owner', 'shutdown'] as const) {
  test(`${scope} teardown invalidates pending opens before they can publish sessions`, async () => {
    type Handler = (request: any, reply: any) => Promise<any>;
    const handlers = new Map<string, Handler>();
    const app = {
      post(path: string, handler: Handler) { handlers.set(`POST ${path}`, handler); },
      get(path: string, handler: Handler) { handlers.set(`GET ${path}`, handler); },
      delete(path: string, handler: Handler) { handlers.set(`DELETE ${path}`, handler); },
      addHook() {},
    } as unknown as FastifyInstance;
    const store = new VaultStore(':memory:', Buffer.alloc(32, 10));
    const requests = [
      { ownerId: 'owner', body: { interviewId: 'interview' } },
      { ownerId: 'owner', body: { interviewId: 'another-interview' } },
      { ownerId: 'other-owner', body: { interviewId: 'interview' } },
    ];
    for (const request of requests) store.put(request.ownerId, 'interviews', request.body.interviewId, { status: 'active', turns: [{ id: 'turn-1' }] });
    const bridge = registerLiveMediaRoutes(app, store);
    const reply = () => ({ statusCode: 200, code(value: number) { this.statusCode = value; return this; }, send(body: unknown) { return body; } });
    try {
      const open = handlers.get('POST /api/live-sessions')!;
      const replies = requests.map(() => reply());
      // Calling the handlers starts provider.open, which yields before records
      // are registered. Teardown runs inside that deterministic overlap.
      const pending = requests.map((request, index) => open(request, replies[index]));
      const closed = scope === 'interview' ? bridge.closeInterviewSession('owner', 'interview')
        : scope === 'owner' ? bridge.closeOwnerSessions('owner') : bridge.closeAll();
      const sessions = await Promise.all(pending);
      await closed;
      const expected = scope === 'interview' ? [409, 200, 200] : scope === 'owner' ? [409, 409, 200] : [409, 409, 409];
      assert.deepEqual(replies.map(response => response.statusCode), expected);
      for (let index = 0; index < sessions.length; index++) {
        if (expected[index] === 409) assert.equal(sessions[index].sessionId, undefined, 'Teardown must not return a usable late session');
        else {
          const response = reply();
          await handlers.get('GET /api/live-sessions/:id')!({ ownerId: requests[index]!.ownerId, params: { id: sessions[index].sessionId } }, response);
          assert.equal(response.statusCode, 200, 'Unrelated owners/interviews remain connected');
        }
      }
      const reopened = reply();
      await open(requests[0], reopened);
      assert.equal(reopened.statusCode, scope === 'shutdown' ? 409 : 200, 'Only shutdown permanently stops future opens');
    } finally { await bridge.closeAll(); store.close(); }
  });
}
