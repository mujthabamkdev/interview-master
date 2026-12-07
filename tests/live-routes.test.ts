import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';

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

    // Completing the interview closes the attached live session.
    assert.equal((await app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/complete`, headers, payload: { elapsedSeconds: 20 } })).statusCode, 200);
    assert.equal((await app.inject({ method: 'GET', url: `/api/live-sessions/${sessionId}`, headers })).statusCode, 404);
  } finally {
    await app.close();
    store.close();
  }
});
