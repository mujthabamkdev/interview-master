import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { initialPostCallReview } from '../server/post-call-review.js';
import type { GenerateTurnInput } from '../server/providers.js';
import type { Assessment, Interview, ModelResult } from '../shared/types.js';

const reason = 'PRIVATE evaluator reason: use an atomic outbox and reconcile the remote effect.';
const exercise = 'PRIVATE evaluator exercise: persist the idempotency key before dispatch.';
const exemplar = 'PRIVATE exemplar: transactionally insert the order and outbox record.';
const unassessed = (): Assessment => ({ status: 'not_assessed', reason, nextExercise: exercise, strengths: [], improvements: [], evidence: [], rubricVersion: 'interview-v1' });
const assessed = (answer: string): Assessment => ({ status: 'assessed', score: 77, confidence: 'medium', strengths: ['PRIVATE supported strength'], improvements: ['PRIVATE supported correction'], evidence: [{ quote: answer, observation: 'PRIVATE evaluator observation' }], nextExercise: exercise, rubricVersion: 'interview-v1' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(evaluate: (input: GenerateTurnInput) => Promise<Assessment> = async () => unassessed()) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 61));
  let calls = 0;
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async input => {
    calls++;
    if (!input.turns.length) return { question: 'Explain your own retry boundary.', done: false, interviewerAction: 'ask', assessment: { ...unassessed(), nextExercise: '' } };
    return { question: 'Which failure would you test next?', done: false, interviewerAction: 'ask', assessment: await evaluate(input), coachingExample: exemplar } satisfies ModelResult;
  } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const owner = login.user.id as string;
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const get = async (url: string) => {
    const response = await app.inject({ url, headers });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers, payload });
  const saved = await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...await get('/api/profile'), name: 'Privacy fixture', role: 'Backend Engineer', experience: '3 years', targetDate: '2027-06-01', weeklyHours: 5, confirmed: true } });
  assert.equal(saved.statusCode, 200, saved.body);
  const start = async (mode: 'exam' | 'learn' = 'exam', extra: object = {}) => {
    const response = await post('/api/interviews', { provider: 'codex', round: 'technical', mode, durationMinutes: 10, liveVoice: false, ...extra });
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as Interview;
  };
  return { app, store, owner, headers, get, post, start, calls: () => calls, close: async () => { await app.close(); store.close(); } };
}

function assertPrivate(session: Interview) {
  assert.equal(session.mode, 'exam');
  assert.equal(session.status, 'active');
  assert.equal(session.assessment, undefined);
  assert.equal(session.recap, undefined);
  for (const turn of session.turns) {
    assert.equal(turn.assessment, undefined, 'Unassessed feedback is private too');
    assert.equal(turn.originalAssessment, undefined);
    assert.equal(turn.coachingExample, undefined);
    assert.equal(turn.assessmentEvaluator, undefined);
    assert.equal(turn.assessmentTarget, undefined);
  }
  for (const secret of [reason, exercise, exemplar, 'PRIVATE supported strength', 'PRIVATE supported correction', 'PRIVATE evaluator observation']) assert.ok(!JSON.stringify(session).includes(secret), secret);
}

async function assertReadsPrivate(f: Awaited<ReturnType<typeof fixture>>, id: string) {
  assertPrivate(await f.get(`/api/interviews/${id}`));
  const sessions = await f.get('/api/interviews') as Interview[];
  assertPrivate(sessions.find(session => session.id === id)!);
}

test('active exam withholds unassessed reason/exercise on turn, reads and duplicate retry, then reveals saved feedback on completion', async () => {
  const f = await fixture();
  try {
    const session = await f.start();
    const body = { turnId: session.turns[0]!.id, answer: 'I first inspect the existing operation record.' };
    const response = await f.post(`/api/interviews/${session.id}/turn`, body);
    assert.equal(response.statusCode, 200, response.body);
    const result = response.json();
    assert.equal(result.recoverableError, undefined);
    assertPrivate(result.interview);
    assert.equal(result.interview.turns[0].answer, body.answer);
    assert.equal(result.interview.turns[1].question, 'Which failure would you test next?');
    await assertReadsPrivate(f, session.id);
    const count = f.calls();
    const duplicate = await f.post(`/api/interviews/${session.id}/turn`, body);
    assert.equal(duplicate.statusCode, 200, duplicate.body);
    assertPrivate(duplicate.json().interview);
    assert.equal(f.calls(), count, 'Duplicate old-turn submission does not evaluate again');
    assert.equal(f.store.get<Interview>(f.owner, 'interviews', session.id)!.turns[0]!.assessment!.reason, reason, 'Projection must not erase the private saved result');
    const completed = await f.post(`/api/interviews/${session.id}/complete`);
    assert.equal(completed.statusCode, 200, completed.body);
    assert.equal(completed.json().turns[0].assessment.reason, reason);
    assert.equal(completed.json().turns[0].assessment.nextExercise, exercise);
    assert.equal((await f.get(`/api/interviews/${session.id}`)).turns[0].assessment.reason, reason);
  } finally { await f.close(); }
});

test('active exam withholds assessed feedback and evaluator metadata while completion preserves supported evidence', async () => {
  const f = await fixture(async input => assessed(input.turns.at(-1)!.answer!));
  try {
    const session = await f.start();
    const answer = 'I inspect the durable operation record before retrying.';
    const response = await f.post(`/api/interviews/${session.id}/turn`, { turnId: session.turns[0]!.id, answer });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().recoverableError, undefined);
    assertPrivate(response.json().interview);
    await assertReadsPrivate(f, session.id);
    const completed = await f.post(`/api/interviews/${session.id}/complete`);
    assert.equal(completed.statusCode, 200, completed.body);
    assert.equal(completed.json().turns[0].assessment.score, 77);
    assert.equal(completed.json().turns[0].assessment.evidence[0].quote, answer);
  } finally { await f.close(); }
});

test('pending evaluation and recoverable retry expose server-owned recovery messages without assessment payloads', { timeout: 5000 }, async () => {
  const entered = deferred<void>(), release = deferred<Assessment>();
  let fail = true;
  const f = await fixture(async () => {
    if (fail) { entered.resolve(); return release.promise; }
    return unassessed();
  });
  try {
    const session = await f.start();
    const body = { turnId: session.turns[0]!.id, answer: 'I look up the previous request outcome.' };
    const pending = f.post(`/api/interviews/${session.id}/turn`, body).then(response => response);
    await entered.promise;
    await assertReadsPrivate(f, session.id);
    assert.equal((await f.get(`/api/interviews/${session.id}`)).turns[0].answer, body.answer);
    release.resolve({ ...unassessed(), score: 200 } as Assessment);
    const failed = await pending;
    assert.equal(failed.statusCode, 200, failed.body);
    assertPrivate(failed.json().interview);
    assert.match(failed.json().recoverableError, /answer is saved.*retry/i);
    assert.ok(!failed.body.includes(reason));
    assert.ok(!failed.body.includes(exercise));
    await assertReadsPrivate(f, session.id);
    fail = false;
    const retried = await f.post(`/api/interviews/${session.id}/turn`, body);
    assert.equal(retried.statusCode, 200, retried.body);
    assert.equal(retried.json().recoverableError, undefined);
    assertPrivate(retried.json().interview);
    assert.equal(retried.json().interview.turns[0].answer, body.answer);
  } finally { release.resolve(unassessed()); await f.close(); }
});

test('legacy or imported active exam metadata is projected privately without mutating vault history', async () => {
  const f = await fixture();
  try {
    const session = await f.start();
    session.turns[0]!.answer = 'My saved candidate answer.';
    session.turns[0]!.assessment = unassessed();
    session.turns[0]!.originalAssessment = assessed(session.turns[0]!.answer!);
    session.turns[0]!.coachingExample = exemplar;
    session.turns[0]!.assessmentEvaluator = { evaluator: 'PRIVATE evaluator identity', modelVersion: 'PRIVATE model version' };
    session.turns[0]!.assessmentTarget = { competencyId: 'backend.idempotency.v1', itemId: 'private-item', difficultyId: 'private-difficulty', assistance: 'none', exposure: 'novel' };
    session.assessment = unassessed();
    session.recap = { turnId: session.turns[0]!.id, quote: session.turns[0]!.answer!, strength: 'PRIVATE recap strength', gap: 'PRIVATE recap gap', example: exemplar, sourceHash: 'a'.repeat(64) };
    f.store.put(f.owner, 'interviews', session.id, session);
    const original = structuredClone(f.store.get<Interview>(f.owner, 'interviews', session.id));
    await assertReadsPrivate(f, session.id);
    assert.deepEqual(f.store.get(f.owner, 'interviews', session.id), original);
    // The embargo depends on both mode and active status; provenance remains
    // available for learning and completed reports, including legacy records.
    for (const patch of [{ mode: 'learn' as const }, { status: 'completed' as const }]) {
      const report = { ...session, ...patch };
      f.store.put(f.owner, 'interviews', session.id, report);
      const visible = await f.get(`/api/interviews/${session.id}`) as Interview;
      assert.deepEqual(visible.turns[0]!.assessment, session.turns[0]!.assessment);
      assert.deepEqual(visible.turns[0]!.originalAssessment, session.turns[0]!.originalAssessment);
      assert.deepEqual(visible.turns[0]!.assessmentEvaluator, session.turns[0]!.assessmentEvaluator);
      assert.deepEqual(visible.turns[0]!.assessmentTarget, session.turns[0]!.assessmentTarget);
      assert.equal(visible.turns[0]!.coachingExample, exemplar);
      assert.deepEqual(f.store.get(f.owner, 'interviews', session.id), report);
    }
  } finally { await f.close(); }
});

test('learn mode retains unassessed guidance and completed strict drills reveal their private exemplars', async () => {
  const f = await fixture();
  try {
    const learn = await f.start('learn');
    const response = await f.post(`/api/interviews/${learn.id}/turn`, { answer: 'I inspect the existing request.' });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().recoverableError, undefined);
    assert.equal(response.json().interview.turns[0].assessment.reason, reason);
    assert.equal(response.json().interview.turns[0].assessment.nextExercise, exercise);
    assert.equal((await f.get(`/api/interviews/${learn.id}`)).turns[0].assessment.reason, reason);
    const exam = await f.start('exam', { textDrill: { questionCount: 1 } });
    const answered = await f.post(`/api/interviews/${exam.id}/turn`, { answer: 'I retain the request identity.' });
    assert.equal(answered.statusCode, 200, answered.body);
    assert.equal(answered.json().recoverableError, undefined);
    assertPrivate(answered.json().interview);
    assert.equal(f.store.get<Interview>(f.owner, 'interviews', exam.id)!.turns[0]!.coachingExample, exemplar);
    const completed = await f.post(`/api/interviews/${exam.id}/complete`);
    assert.equal(completed.statusCode, 200, completed.body);
    assert.equal(completed.json().turns[0].coachingExample, exemplar);
    assert.equal(completed.json().turns[0].assessment.reason, reason);
  } finally { await f.close(); }
});

test('legacy active post-call reviews stay private and review reads or cancellation cannot erase saved feedback', async () => {
  const f = await fixture();
  try {
    const session = await f.start();
    session.turns[0]!.answer = 'I tested the durable retry boundary.';
    session.turns[0]!.assessment = unassessed();
    session.turns[0]!.originalAssessment = assessed(session.turns[0]!.answer!);
    session.turns[0]!.coachingExample = exemplar;
    session.assessment = unassessed();
    session.postCallReview = { ...initialPostCallReview(session), status: 'pending', error: 'PRIVATE post-call review error' };
    session.postCallReview.groups[0]!.reason = 'PRIVATE post-call group advice';
    f.store.put(f.owner, 'interviews', session.id, session);
    const original = structuredClone(session);
    // Probe the review lifecycle before reading its ordinary display DTO so
    // a persistence regression is visible independently of feedback hiding.
    for (const method of ['GET', 'POST'] as const) {
      const response = await f.app.inject({ method, url: `/api/interviews/${session.id}/review${method === 'POST' ? '/cancel' : ''}`, headers: f.headers, ...(method === 'POST' ? { payload: {} } : {}) });
      assert.deepEqual(f.store.get(f.owner, 'interviews', session.id), original, `${method} review must preserve the raw private record`);
      assert.equal(response.statusCode, 409, response.body);
      assert.ok(!response.body.includes('PRIVATE'));
    }
    await assertReadsPrivate(f, session.id);
    const single = await f.get(`/api/interviews/${session.id}`) as Interview;
    assert.equal(single.postCallReview, undefined, 'Active exams cannot expose imported review feedback');
    const listed = (await f.get('/api/interviews') as Interview[]).find(item => item.id === session.id)!;
    assert.equal(listed.postCallReview, undefined);
    assert.deepEqual(f.store.get(f.owner, 'interviews', session.id), original);
  } finally { await f.close(); }
});

test('completed review restart recovery retains private assessment and supported review metadata', async () => {
  const f = await fixture();
  try {
    const session = await f.start();
    session.status = 'completed';
    session.turns[0]!.answer = 'I checked the saved request identity.';
    session.turns[0]!.assessment = unassessed();
    session.turns[0]!.originalAssessment = assessed(session.turns[0]!.answer!);
    session.turns[0]!.coachingExample = exemplar;
    session.assessment = unassessed();
    session.postCallReview = { ...initialPostCallReview(session), status: 'pending' };
    session.postCallReview.groups[0]!.reason = 'PRIVATE retained review context';
    f.store.put(f.owner, 'interviews', session.id, session);
    const recovered = await f.get(`/api/interviews/${session.id}/review`) as Interview;
    assert.equal(recovered.postCallReview!.status, 'failed');
    assert.match(recovered.postCallReview!.error!, /restart.*retry/i);
    assert.equal(recovered.postCallReview!.groups[0]!.reason, 'PRIVATE retained review context');
    assert.deepEqual(recovered.turns, session.turns);
    assert.deepEqual(recovered.assessment, session.assessment);
    const saved = f.store.get<Interview>(f.owner, 'interviews', session.id)!;
    assert.deepEqual(saved.turns, session.turns);
    assert.deepEqual(saved.assessment, session.assessment);
    assert.equal(saved.postCallReview!.status, 'failed');
  } finally { await f.close(); }
});
