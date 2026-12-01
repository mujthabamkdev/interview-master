import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { rolePacks } from '../shared/role-packs.js';
import type { GenerateTurnInput } from '../server/providers.js';
import type { ModelResult } from '../shared/types.js';
import type { RecallCheck } from '../server/diagnostics.js';

const backend = rolePacks.find(pack => pack.id === 'backend')!;
const competency = backend.competencies[0]!;
const supported = (answer: string, score = 80): ModelResult => ({ question: '', done: true, assessment: { status: 'assessed', score, confidence: 'medium', strengths: ['Names a concrete boundary.'], improvements: ['Verify the recovery path.'], evidence: [{ quote: answer, observation: 'Exact candidate evidence in this deterministic fixture.' }], nextExercise: 'Test the unknown outcome.', rubricVersion: 'diagnostic-v1' } });
async function fixture(generate: AppOptions['generate'] = async input => supported(input.turns[0]!.answer!)) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 34));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const owner = login.json().user.id as string;
  const call = (method: 'GET'|'POST'|'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const current = (await call('GET', '/api/profile')).json();
  const profile = { ...current, name: 'Diagnostic QA Candidate', role: 'Backend engineer', goal: 'Explain durable retry boundaries', weeklyHours: 5, targetDate: '2027-06-01', confirmed: true };
  assert.equal((await call('PUT', '/api/profile', profile)).statusCode, 200);
  const start = async (requestId = 'diagnostic-one') => { const response = await call('POST', '/api/diagnostics', { requestId }); assert.equal(response.statusCode, 200, response.body); return response.json(); };
  const recall = async (requestId = 'retrieval-one', competencyId = competency.id) => { const response = await call('POST', '/api/retrieval', { requestId, competencyId }); assert.equal(response.statusCode, 200, response.body); return response.json() as RecallCheck; };
  const answer = (id: string, text = 'I persist one stable key and reconcile unknown outcomes.', patch: Record<string, unknown> = {}) => call('POST', `/api/retrieval/${id}/answer`, { provider: 'codex', model: 'deterministic-fixture', answer: text, assistance: 'none', transcriptionQuality: 'clear', ...patch });
  return { app, store, owner, call, start, recall, answer, profile, close: async () => { await app.close(); store.close(); } };
}

test('diagnostics require confirmation, use role prompts, and reuse the same request without new exposure', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.app.inject({ url: '/api/diagnostics' })).statusCode, 401);
    await f.call('PUT', '/api/profile', { ...f.profile, confirmed: false });
    assert.equal((await f.call('POST', '/api/diagnostics', { requestId: 'blocked' })).statusCode, 409);
    await f.call('PUT', '/api/profile', f.profile);
    const session = await f.start();
    assert.equal(session.checks.length, 1);
    assert.ok(backend.competencies.some(item => item.questionPrompts.includes(session.checks[0].question)));
    assert.equal(session.checks[0].exposure, 'unseen-bank-item');
    assert.equal(session.checks[0].lessonAvailable, false);
    assert.deepEqual((await f.start()), session);
    assert.equal((await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).statusCode, 409);
    assert.equal((await f.call('GET', '/api/diagnostics')).json().checks.length, 1);
  } finally { await f.close(); }
});

test('recall requires an answer before revealing a grounded role-pack lesson', async () => {
  const f = await fixture();
  try {
    const check = await f.recall();
    assert.equal((await f.call('POST', `/api/retrieval/${check.id}/reveal`, {})).statusCode, 409);
    const answered = await f.answer(check.id);
    assert.equal(answered.statusCode, 200, answered.body);
    assert.equal(answered.json().assistance, 'none');
    const revealed = await f.call('POST', `/api/retrieval/${check.id}/reveal`, {});
    assert.equal(revealed.statusCode, 200, revealed.body);
    assert.deepEqual(revealed.json().lesson, competency.lesson);
    assert.match(revealed.json().scaffolding, /worked example is optional/);
    assert.ok(revealed.json().check.revealedAt);
  } finally { await f.close(); }
});

test('unsupported evaluator quotes retain candidate work without promoting an assessed score', async () => {
  const f = await fixture(async () => supported('This was never in the candidate answer.'));
  try {
    const check = await f.recall();
    const response = await f.answer(check.id);
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(response.json().recoverableError);
    assert.equal(response.json().status, 'not_assessed');
    assert.equal(response.json().assessment.score, undefined);
    assert.equal(response.json().answer, 'I persist one stable key and reconcile unknown outcomes.');
    assert.equal(response.json().nextReviewAt, undefined);
  } finally { await f.close(); }
});

test('failed evaluation preserves a retryable answer and successful duplicate retries do not evaluate twice', async () => {
  let calls = 0;
  const f = await fixture(async input => { if (++calls === 1) throw new Error('Deterministic unavailable evaluator'); return supported(input.turns[0]!.answer!); });
  try {
    const check = await f.recall();
    const failed = await f.answer(check.id);
    assert.ok(failed.json().recoverableError);
    assert.equal(failed.json().answer, 'I persist one stable key and reconcile unknown outcomes.');
    assert.equal((await f.answer(check.id, 'A different answer needs correction first.')).statusCode, 409);
    const retried = await f.answer(check.id);
    assert.equal(retried.statusCode, 200, retried.body);
    assert.equal(retried.json().status, 'assessed');
    assert.equal(retried.json().evaluator, 'codex:deterministic-fixture');
    assert.deepEqual((await f.answer(check.id)).json(), retried.json());
    assert.equal(calls, 2);
    assert.equal(f.store.list(f.owner, 'recall-checks').length, 1);
  } finally { await f.close(); }
});

test('uncertain transcripts are not evaluated and corrections invalidate the prior evaluation', async () => {
  const calls: GenerateTurnInput[] = [];
  const f = await fixture(async input => { calls.push(input); return supported(input.turns[0]!.answer!); });
  try {
    const check = await f.recall();
    const uncertain = await f.answer(check.id, 'The transcript may be wrong.', { transcriptionQuality: 'uncertain' });
    assert.equal(uncertain.json().status, 'not_assessed');
    assert.match(uncertain.json().assessment.reason, /Transcription is uncertain/);
    assert.equal(calls.length, 0);
    const correctedText = 'I persist the request key before dispatch.';
    const corrected = await f.call('PUT', `/api/retrieval/${check.id}/correction`, { answer: correctedText });
    assert.equal(corrected.json().assessment, undefined);
    assert.equal(corrected.json().transcriptionQuality, 'corrected');
    const evaluated = await f.answer(check.id, correctedText, { transcriptionQuality: 'corrected', assistance: 'hint' });
    assert.equal(evaluated.json().status, 'assessed');
    assert.equal(evaluated.json().assistance, 'hint');
    assert.ok(evaluated.json().nextReviewAt, 'Assisted success still receives a review date.');
    const invalidated = await f.call('PUT', `/api/retrieval/${check.id}/correction`, { answer: 'I corrected the saved transcript again.' });
    assert.equal(invalidated.json().assessment, undefined);
    assert.equal(invalidated.json().status, 'not_assessed');
    assert.equal(invalidated.json().nextReviewAt, undefined);
  } finally { await f.close(); }
});

test('delayed checks enforce due dates and distinguish unseen and repeated item exposure', async () => {
  const f = await fixture();
  try {
    const first = await f.recall('first');
    await f.answer(first.id);
    const prior = f.store.get<RecallCheck>(f.owner, 'recall-checks', first.id)!;
    const future = new Date(Date.now() + 86400000).toISOString();
    f.store.put(f.owner, 'recall-checks', first.id, { ...prior, attemptedAt: '2026-11-01T00:00:00.000Z', nextReviewAt: future });
    const second = await f.recall('second');
    assert.equal(second.previousCheckId, first.id);
    assert.equal(second.delay, 'delayed');
    assert.equal(second.notBeforeAt, future);
    assert.equal(second.exposure, 'unseen-bank-item');
    assert.notEqual(second.itemId, first.itemId);
    assert.equal((await f.answer(second.id)).statusCode, 409);
    f.store.put(f.owner, 'recall-checks', second.id, { ...f.store.get<RecallCheck>(f.owner, 'recall-checks', second.id)!, notBeforeAt: new Date(Date.now() - 1000).toISOString() });
    const due = await f.answer(second.id);
    assert.equal(due.json().status, 'assessed');
    const third = await f.recall('third');
    assert.equal(third.exposure, 'repeated-item');
    assert.ok([first.itemId, second.itemId].includes(third.itemId));
    assert.equal((await f.call('POST', '/api/retrieval', { requestId: 'second', competencyId: backend.competencies[1]!.id })).statusCode, 409);
  } finally { await f.close(); }
});

test('goal changes reject stale check answers and in-flight evaluation without losing candidate work', async () => {
  let entered!: () => void, finish!: (value: ModelResult) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const completion = new Promise<ModelResult>(resolve => { finish = resolve; });
  const f = await fixture(async () => { entered(); return completion; });
  try {
    const session = await f.start();
    const check = session.checks[0];
    const answer = 'I save a durable request key before retrying.';
    const pending = f.answer(check.id, answer).then(response => response);
    await started;
    await f.call('PUT', '/api/profile', { ...f.profile, goal: 'A newly confirmed platform target' });
    finish(supported(answer));
    const response = await pending;
    assert.equal(response.statusCode, 409, response.body);
    const saved = f.store.get<RecallCheck>(f.owner, 'recall-checks', check.id)!;
    assert.equal(saved.answer, answer);
    assert.equal(saved.assessment, undefined);
    assert.equal((await f.answer(check.id, answer)).statusCode, 409);
    assert.equal((await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).statusCode, 409);
    assert.equal((await f.call('GET', '/api/diagnostics')).json().sessions[0].status, 'invalidated');
  } finally { finish(supported('Unused cleanup evidence')); await f.close(); }
});

test('diagnostic probes stop after three supported observations and encrypted backups retain checks', async () => {
  const source = await fixture(), target = await fixture();
  try {
    let session = await source.start();
    for (let index = 0; index < 3; index++) {
      const check = session.checks.at(-1);
      const response = await source.answer(check.id, `Candidate evidence for probe ${index + 1}.`);
      assert.equal(response.json().status, 'assessed');
      const next = await source.call('POST', `/api/diagnostics/${session.id}/next`, {});
      assert.equal(next.statusCode, 200, next.body);
      session = next.json();
    }
    assert.equal(session.status, 'completed');
    assert.equal(session.checks.length, 3);
    assert.match(session.stopReason, /provisional/);
    const passphrase = 'diagnostic backup recovery phrase';
    const exported = await source.call('POST', '/api/export', { passphrase });
    const restored = await target.call('POST', '/api/import', { passphrase, backup: exported.json() });
    assert.equal(restored.statusCode, 200, restored.body);
    const before = (await source.call('GET', '/api/diagnostics')).json(), after = (await target.call('GET', '/api/diagnostics')).json();
    assert.deepEqual(after.checks, before.checks);
    assert.deepEqual(after.sessions, before.sessions);
    assert.deepEqual(after.due, before.due);
  } finally { await source.close(); await target.close(); }
});

test('a later completed retrieval check clears stale due reminders for the same competency', async () => {
  const f = await fixture();
  try {
    const first = await f.recall('old-due-check');
    assert.equal((await f.answer(first.id)).json().status, 'assessed');
    const saved = f.store.get<RecallCheck>(f.owner, 'recall-checks', first.id)!;
    f.store.put(f.owner, 'recall-checks', first.id, { ...saved, nextReviewAt: '2026-11-01T00:00:00.000Z' });
    assert.ok((await f.call('GET', '/api/diagnostics')).json().due.some((item: {checkId:string}) => item.checkId === first.id));
    const later = await f.recall('later-completed-check');
    assert.equal((await f.answer(later.id)).json().status, 'assessed');
    const view = (await f.call('GET', '/api/diagnostics')).json();
    assert.ok(!view.due.some((item: {checkId:string}) => item.checkId === first.id), 'A completed newer attempt must not leave the old reminder active.');
    assert.ok(view.checks.some((item: {id:string}) => item.id === first.id), 'Older attempts remain reviewable provenance.');
    assert.ok(view.checks.some((item: {id:string}) => item.id === later.id));
  } finally { await f.close(); }
});
