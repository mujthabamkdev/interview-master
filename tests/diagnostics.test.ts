import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { rolePacks } from '../shared/role-packs.js';
import type { GenerateTurnInput } from '../server/providers.js';
import type { LearningTask, ModelResult } from '../shared/types.js';
import type { RecallCheck } from '../server/diagnostics.js';

const backend = rolePacks.find(pack => pack.id === 'backend')!;
const competency = backend.competencies[0]!;
const supported = (answer: string, score = 80, rawRubric?: unknown): ModelResult => {
  const rubric=rawRubric as {dimensions:{id:string}[]}|undefined,level=score>=75?3:1;
  const evidence=[{quote:answer,observation:'Exact candidate evidence in this deterministic fixture.'}];
  return {question:'',done:true,evaluator:{evaluator:'codex:deterministic-fixture',modelVersion:'deterministic-fixture'},assessment:{status:'assessed',score,confidence:'medium',strengths:['Names a concrete boundary.'],improvements:['Verify the recovery path.'],evidence,dimensionScores:rubric?.dimensions.map(dimension=>({dimensionId:dimension.id,level,evidence})),nextExercise:'Test the unknown outcome.',rubricVersion:'diagnostic-v1'}};
};
async function fixture(generate: AppOptions['generate'] = async input => supported(input.turns[0]!.answer!,80,input.assessmentContext?.rubric)) {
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

test('diagnostic targets follow the current goal and opening difficulty follows stated experience', async () => {
  const retry = await fixture(), transaction = await fixture(), junior = await fixture(), senior = await fixture();
  try {
    const first = await retry.start();
    await transaction.call('PUT', '/api/profile', { ...transaction.profile, goal: 'Design database transactions and reconciliation' });
    const second = await transaction.start();
    assert.equal(first.checks[0].competencyId, backend.competencies[0]!.id);
    assert.equal(second.checks[0].competencyId, backend.competencies[1]!.id);

    await junior.call('PUT', '/api/profile', { ...junior.profile, experience: 'Junior engineer' });
    await senior.call('PUT', '/api/profile', { ...senior.profile, experience: 'Senior engineer' });
    const juniorStart = await junior.start(), seniorStart = await senior.start();
    assert.notEqual(juniorStart.checks[0].question, seniorStart.checks[0].question);
  } finally { await retry.close(); await transaction.close(); await junior.close(); await senior.close(); }
});

test('experienced candidates may stop after fewer distinct supported competencies', async () => {
  const f = await fixture();
  try {
    await f.call('PUT', '/api/profile', { ...f.profile, experience: 'Senior engineer' });
    let session = await f.start();
    for (let index = 0; index < 2; index++) {
      const check = session.checks.at(-1);
      assert.equal((await f.answer(check.id, `Supported senior observation ${index + 1}.`)).json().status, 'assessed');
      session = (await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).json();
    }
    assert.equal(session.status, 'completed');
    assert.match(session.stopReason, /2 supported competencies/);
  } finally { await f.close(); }
});

test('an uncertain diagnostic answer gets another prompt in the same competency before advancing', async () => {
  const f = await fixture();
  try {
    let session = await f.start();
    const initial = session.checks[0];
    const uncertain = await f.answer(initial.id, 'I may have misheard that.', { transcriptionQuality: 'uncertain' });
    assert.equal(uncertain.json().status, 'not_assessed');
    session = (await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).json();
    const probe = session.checks.at(-1);
    assert.equal(probe.competencyId, initial.competencyId);
    assert.notEqual(probe.itemId, initial.itemId);

    const answer = 'I persist a stable key and reconcile unknown outcomes.';
    assert.equal((await f.call('PUT', `/api/retrieval/${initial.id}/correction`, { answer })).statusCode, 200);
    assert.equal((await f.answer(initial.id, answer, { transcriptionQuality: 'corrected' })).json().status, 'assessed');
    assert.equal((await f.answer(probe.id, answer)).json().status, 'assessed');
    session = (await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).json();
    assert.equal(session.checks.at(-1).competencyId, session.competencyIds[1]);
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
    assert.ok(revealed.json().lesson.sourceUrl && revealed.json().lesson.sourceVersion);
    assert.match(revealed.json().scaffolding, /worked example is optional/);
    assert.ok(revealed.json().check.revealedAt);
    f.store.put(f.owner, 'interviews', 'active-exam', { mode: 'exam', status: 'active' });
    assert.equal((await f.call('POST', `/api/retrieval/${check.id}/reveal`, {})).statusCode, 409);
  } finally { await f.close(); }
});

test('unsupported evaluator quotes retain candidate work without promoting an assessed score', async () => {
  const f = await fixture(async input => supported('This was never in the candidate answer.',80,input.assessmentContext?.rubric));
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

for (const malformed of ['missing', 'incomplete', 'duplicate', 'unknown', 'unsupported-quote', 'fractional-level'] as const) {
  test(`${malformed} dimension results preserve the answer without assessment or gap tasks`, async () => {
    const f = await fixture(async input => {
      const result = supported(input.turns[0]!.answer!, 80, input.assessmentContext?.rubric);
      const dimensions = result.assessment.dimensionScores!;
      if (malformed === 'missing') delete result.assessment.dimensionScores;
      if (malformed === 'incomplete') dimensions.pop();
      if (malformed === 'duplicate') dimensions[1] = structuredClone(dimensions[0]!);
      if (malformed === 'unknown') dimensions[0]!.dimensionId = 'not-in-the-rubric';
      if (malformed === 'unsupported-quote') dimensions[0]!.evidence = [{ quote: 'An invented recovery step.', observation: 'This quote is not in the answer.' }];
      if (malformed === 'fractional-level') Object.assign(dimensions[0]!, { level: 1.5 });
      return result;
    });
    try {
      const check = await f.recall();
      const response = await f.answer(check.id);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().status, 'not_assessed');
      assert.equal(response.json().assessment.score, undefined);
      assert.equal(response.json().answer, 'I persist one stable key and reconcile unknown outcomes.');
      assert.ok(response.json().recoverableError);
      assert.equal(response.json().nextReviewAt, undefined);
      assert.equal(f.store.list(f.owner, 'tasks').length, 0);
    } finally { await f.close(); }
  });
}

test('diagnostic scores and feedback come from authored anchors rather than evaluator percentages or labels', async () => {
  const f = await fixture(async input => {
    const result = supported(input.turns[0]!.answer!, 99, input.assessmentContext?.rubric);
    for (const dimension of result.assessment.dimensionScores!) {
      dimension.level = 1;
      dimension.label = 'Evaluator-invented label';
    }
    return result;
  });
  try {
    const check = await f.recall();
    const response = await f.answer(check.id);
    assert.equal(response.statusCode, 200, response.body);
    const assessment = response.json().assessment;
    assert.equal(assessment.status, 'assessed');
    assert.equal(assessment.score, 33);
    assert.equal(assessment.rubricVersion, competency.rubric.version);
    assert.deepEqual(assessment.dimensionScores.map((item: { label: string }) => item.label), competency.rubric.dimensions.map(item => item.label));
    assert.deepEqual(assessment.strengths, []);
    assert.deepEqual(assessment.improvements, competency.rubric.dimensions.map(item => `${item.label}: ${item.anchors.find(anchor => anchor.level === 2)!.description}`));
  } finally { await f.close(); }
});

test('failed evaluation preserves a retryable answer and successful duplicate retries do not evaluate twice', async () => {
  let calls = 0;
  const f = await fixture(async input => { if (++calls === 1) throw new Error('Deterministic unavailable evaluator'); return supported(input.turns[0]!.answer!,80,input.assessmentContext?.rubric); });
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
  const f = await fixture(async input => { calls.push(input); return supported(input.turns[0]!.answer!,80,input.assessmentContext?.rubric); });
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
    assert.equal(due.json().delay, 'delayed');
    const third = await f.recall('third');
    assert.equal(third.exposure, 'unseen-bank-item');
    assert.ok(![first.itemId, second.itemId].includes(third.itemId));
    f.store.put(f.owner, 'recall-checks', third.id, { ...f.store.get<RecallCheck>(f.owner, 'recall-checks', third.id)!, notBeforeAt: new Date(Date.now() - 1000).toISOString() });
    assert.equal((await f.answer(third.id)).json().status, 'assessed');
    const fourth = await f.recall('fourth');
    assert.equal(fourth.exposure, 'repeated-item');
    assert.ok([first.itemId, second.itemId, third.itemId].includes(fourth.itemId));
    assert.equal((await f.call('POST', '/api/retrieval', { requestId: 'second', competencyId: backend.competencies[1]!.id })).statusCode, 409);
  } finally { await f.close(); }
});

test('retrieval delay reflects elapsed time rather than merely a future review date', async () => {
  const f = await fixture();
  try {
    const first = await f.recall('same-day-first');
    await f.answer(first.id);
    const next = await f.recall('same-day-second');
    assert.ok(Date.parse(next.notBeforeAt) > Date.now(), 'The review schedule is in the future.');
    assert.equal(next.delay, 'immediate', 'The candidate has not actually waited for the scheduled interval.');
  } finally { await f.close(); }
});

test('goal changes reject stale check answers and in-flight evaluation without losing candidate work', async () => {
  let entered!: () => void, finish!: (value: ModelResult) => void, rubric: unknown;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const completion = new Promise<ModelResult>(resolve => { finish = resolve; });
  const f = await fixture(async input => { rubric=input.assessmentContext?.rubric; entered(); return completion; });
  try {
    const session = await f.start();
    const check = session.checks[0];
    const answer = 'I save a durable request key before retrying.';
    const pending = f.answer(check.id, answer).then(response => response);
    await started;
    await f.call('PUT', '/api/profile', { ...f.profile, goal: 'A newly confirmed platform target' });
    finish(supported(answer,80,rubric));
    const response = await pending;
    assert.equal(response.statusCode, 409, response.body);
    const saved = f.store.get<RecallCheck>(f.owner, 'recall-checks', check.id)!;
    assert.equal(saved.answer, answer);
    assert.equal(saved.assessment, undefined);
    assert.equal((await f.answer(check.id, answer)).statusCode, 409);
    assert.equal((await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).statusCode, 409);
    assert.equal((await f.call('PUT', `/api/retrieval/${check.id}/correction`, { answer: 'Stale correction.' })).statusCode, 409);
    assert.equal((await f.call('POST', `/api/retrieval/${check.id}/reveal`, {})).statusCode, 409);
    assert.equal((await f.call('GET', '/api/diagnostics')).json().sessions[0].status, 'invalidated');
  } finally { finish(supported('Unused cleanup evidence',80,rubric)); await f.close(); }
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

test('correcting a diagnostic answer reopens its session so the diagnosis can be refreshed', async () => {
  const f = await fixture();
  try {
    let session = await f.start();
    for (let index = 0; index < 3; index++) {
      const check = session.checks.at(-1);
      assert.equal((await f.answer(check.id, `Supported observation ${index + 1}.`)).json().status, 'assessed');
      session = (await f.call('POST', `/api/diagnostics/${session.id}/next`, {})).json();
    }
    assert.equal(session.status, 'completed');
    const revisedAnswer = 'I persist one stable key, reject payload reuse, and reconcile unknown outcomes.';
    assert.equal((await f.call('PUT', `/api/retrieval/${session.checkIds[0]}/correction`, { answer: revisedAnswer })).statusCode, 200);
    assert.equal((await f.call('GET', '/api/diagnostics')).json().sessions[0].status, 'active');
    assert.equal((await f.answer(session.checkIds[0], revisedAnswer, { transcriptionQuality: 'corrected' })).json().status, 'assessed');
    const refreshed = await f.call('POST', `/api/diagnostics/${session.id}/next`, {});
    assert.equal(refreshed.json().status, 'completed');
    assert.equal(refreshed.json().checks[0].answer, revisedAnswer);
    const observations = f.store.list<any>(f.owner, 'learner-observations').filter(item => item.sourceIds.includes(session.checkIds[0]));
    assert.ok(observations.length >= 3, 'Initial, corrected-unassessed and reassessed evidence remain in the encrypted vault.');
    const current = observations.find(item => item.id === refreshed.json().checks[0].learnerObservationId);
    assert.ok(current.supersedesObservationIds.length >= 1, 'The corrected assessment supersedes old wording while preserving its record.');
    assert.ok(observations.some(item => item.id === current.supersedesObservationIds[0]));
  } finally { await f.close(); }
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

test('candidate-selected workbench findings keep their exact retest target and reject stale or foreign evidence', async () => {
  const f = await fixture(async input => supported(input.turns[0]!.answer!,45,input.assessmentContext?.rubric));
  const other = await fixture();
  try {
    const session = await f.start();
    const initial = (await f.answer(session.checks[0].id)).json() as RecallCheck;
    const task = f.store.list<LearningTask>(f.owner, 'tasks').find(item => item.targetObservationId === initial.learnerObservationId)!;
    const reviewRevision = async (text: string, requestId: string) => {
      const saved = await f.call('POST', '/api/practice/artifacts', { taskId: task.id, kind: 'text', content: { text } });
      assert.equal(saved.statusCode, 200, saved.body);
      const review = await f.call('POST', `/api/practice/artifacts/${saved.json().id}/review`, { requestId, competencyId: initial.competencyId, assistance: 'none' });
      assert.equal(review.statusCode, 200, review.body);
      const assessed = await f.answer(review.json().id, text);
      assert.equal(assessed.statusCode, 200, assessed.body);
      return assessed.json() as RecallCheck;
    };
    const practice = await reviewRevision('My saved revision still needs a clear recovery boundary.', 'selected-workbench');
    const payload = { requestId: 'chosen-finding', competencyId: practice.competencyId, targetObservationId: practice.learnerObservationId };
    const response = await f.call('POST', '/api/retrieval', payload);
    assert.equal(response.statusCode, 200, response.body);
    const check = response.json() as RecallCheck;
    assert.equal(check.targetObservationId, practice.learnerObservationId, 'Use the reviewed source instead of an older automatic target.');
    assert.equal(check.retestOfAttemptId, practice.learnerAttemptId);
    assert.equal(check.requiresIndependent, true);
    assert.equal(check.exposure, 'unseen-bank-item');
    assert.equal((await f.call('POST', '/api/retrieval', payload)).json().id, check.id);
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, targetObservationId: initial.learnerObservationId })).statusCode, 409);
    const count = f.store.list(f.owner, 'recall-checks').length;
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, requestId: 'missing-target', targetObservationId: 'not-owned' })).statusCode, 409);
    assert.equal((await other.call('POST', '/api/retrieval', payload)).statusCode, 409, 'Another owner cannot select this finding.');
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, requestId: 'wrong-competency', competencyId: backend.competencies[1]!.id })).statusCode, 409);
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, requestId: 'another-target', targetObservationId: initial.learnerObservationId })).statusCode, 409, 'Keep the existing pending check rather than silently switching its target.');
    assert.equal(f.store.list(f.owner, 'recall-checks').length, count);
    assert.equal((await f.answer(check.id, 'I would inspect the durable recovery record.', { assistance: 'hint' })).statusCode, 409);
    assert.equal((await f.call('POST', `/api/retrieval/${check.id}/reveal`, {})).statusCode, 409);

    await reviewRevision('A later saved revision changes the recovery evidence.', 'newer-workbench');
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, requestId: 'stale-revision' })).statusCode, 409, 'An older artifact revision cannot remain the chosen current gap.');
    await f.call('PUT', '/api/profile', { ...f.profile, goal: 'Explain database transaction isolation' });
    assert.equal((await f.call('POST', '/api/retrieval', { ...payload, requestId: 'old-goal', targetObservationId: initial.learnerObservationId })).statusCode, 409);
  } finally { await f.close(); await other.close(); }
});

for (const correctedScore of [45, 85]) {
  test(`reassessing a corrected diagnostic at ${correctedScore} preserves its practice task and independent retest chain`, async () => {
    let evaluations = 0;
    const f = await fixture(async input => supported(input.turns[0]!.answer!,++evaluations===1?40:correctedScore,input.assessmentContext?.rubric));
    const restored = await fixture();
    try {
      const session = await f.start();
      const first = (await f.answer(session.checks[0].id, 'I retry every request without checking the previous outcome.')).json() as RecallCheck;
      const originalTask = f.store.list<LearningTask>(f.owner, 'tasks').find(task => task.targetObservationId === first.learnerObservationId)!;
      assert.ok(originalTask);
      const savedTask = { ...originalTask, answer: 'My saved remediation notes.', durationMinutes: 15 };
      f.store.put(f.owner, 'tasks', savedTask.id, savedTask);
      const completedTask = { ...originalTask, id: 'completed-practice', completed: true, answer: 'Previously saved completed work.' };
      f.store.put(f.owner, 'tasks', completedTask.id, completedTask);

      const answer = 'I use a stable idempotency key and reconcile an unknown outcome before retrying.';
      const correction = await f.call('PUT', `/api/retrieval/${first.id}/correction`, { answer });
      assert.equal(correction.statusCode, 200, correction.body);
      assert.equal(correction.json().status, 'not_assessed', 'A wording correction alone earns no assessment.');
      assert.equal(f.store.get<LearningTask>(f.owner, 'tasks', savedTask.id)?.targetObservationId, first.learnerObservationId);
      const reassessed = await f.answer(first.id, answer, { transcriptionQuality: 'corrected' });
      assert.equal(reassessed.statusCode, 200, reassessed.body);
      const updated = reassessed.json() as RecallCheck;
      assert.equal(updated.status, 'assessed');
      assert.notEqual(updated.learnerObservationId, first.learnerObservationId);
      const tasks = f.store.list<LearningTask>(f.owner, 'tasks');
      assert.equal(tasks.length, 2, 'Reassessment updates the open objective rather than duplicating it.');
      const task = tasks.find(item => item.id === savedTask.id)!;
      assert.equal(task.targetObservationId, updated.learnerObservationId);
      assert.equal(task.targetAttemptId, updated.learnerAttemptId);
      assert.equal(task.answer, savedTask.answer);
      assert.equal(task.durationMinutes, savedTask.durationMinutes);
      assert.equal(task.completed, false, 'A corrected or reassessed answer does not complete practice.');
      assert.match(task.planReason!, /independent retest remains open/i);
      assert.deepEqual(tasks.find(item => item.id === completedTask.id), completedTask, 'Completed candidate work is preserved.');
      assert.deepEqual(updated.revisions?.[0]?.answer, first.answer);

      const evidenceCount = f.store.list(f.owner, 'learner-attempts').length;
      assert.equal((await f.answer(first.id, answer, { transcriptionQuality: 'corrected' })).json().learnerAttemptId, updated.learnerAttemptId);
      assert.equal(f.store.list(f.owner, 'learner-attempts').length, evidenceCount, 'Retrying does not duplicate progress.');
      const retest = await f.recall('after-correction', updated.competencyId);
      assert.equal(retest.targetObservationId, updated.learnerObservationId);
      assert.equal(retest.retestOfAttemptId, updated.learnerAttemptId);
      assert.equal(retest.requiresIndependent, true);
      assert.notEqual(retest.itemId, updated.itemId);
      assert.equal((await f.call('POST', `/api/retrieval/${retest.id}/reveal`, {})).statusCode, 409);
      assert.equal((await f.answer(retest.id, answer, { assistance: 'hint' })).statusCode, 409);

      const passphrase = 'corrected objective recovery phrase';
      const backup = await f.call('POST', '/api/export', { passphrase });
      assert.equal(backup.statusCode, 200, backup.body);
      const imported = await restored.call('POST', '/api/import', { passphrase, backup: backup.json() });
      assert.equal(imported.statusCode, 200, imported.body);
      assert.deepEqual(restored.store.get(restored.owner, 'tasks', task.id), task);
      assert.deepEqual(restored.store.get(restored.owner, 'recall-checks', first.id), f.store.get(f.owner, 'recall-checks', first.id));
      assert.equal(restored.store.get<RecallCheck>(restored.owner, 'recall-checks', retest.id)?.retestOfAttemptId, updated.learnerAttemptId);
      const evidence = (await restored.call('GET', '/api/learner-evidence')).json();
      const current = evidence.backup.observations.find((item: { id: string }) => item.id === updated.learnerObservationId);
      assert.ok(current.supersedesObservationIds.includes(first.learnerObservationId));
      assert.ok(evidence.backup.observations.some((item: { id: string }) => item.id === first.learnerObservationId));
      assert.ok(evidence.state.competencies.length > 0);
      assert.ok(evidence.state.competencies.every((item: { mastery: string }) => item.mastery === 'not-established'));
    } finally { await f.close(); await restored.close(); }
  });
}

test('a supported diagnostic gap launches an unseen linked retrieval and persists its provenance in backup', async () => {
  let calls = 0;
  const f = await fixture(async input => supported(input.turns[0]!.answer!,++calls===1?45:85,input.assessmentContext?.rubric));
  const target = await fixture();
  try {
    const session = await f.start('targeted-gap');
    const weak = await f.answer(session.checks[0].id, 'I would identify the retry boundary and persist a stable key.');
    assert.equal(weak.json().status, 'assessed');
    assert.ok(weak.json().learnerObservationId);
    const weakObservation = f.store.get<any>(f.owner, 'learner-observations', weak.json().learnerObservationId);
    assert.equal(weakObservation.evaluation.outcome, 'not-demonstrated');
    const targetedTasks = f.store.list<any>(f.owner, 'tasks').filter(task => task.targetObservationId === weak.json().learnerObservationId);
    assert.equal(targetedTasks.length, 1, 'A weak assessed answer creates one targeted practice task.');
    assert.equal(targetedTasks[0].completed, false, 'The task starts incomplete and cannot itself award mastery.');

    const check = await f.recall('targeted-retest', weak.json().competencyId);
    assert.notEqual(check.itemId, weak.json().itemId, 'The follow-up uses a different bank item.');
    assert.equal(check.exposure, 'unseen-bank-item');
    assert.equal(check.requiresIndependent, true, 'A retest after an assessed gap is explicitly marked as a no-help transfer check.');
    assert.equal(check.targetObservationId, weak.json().learnerObservationId);
    assert.equal(check.retestOfAttemptId, weak.json().learnerAttemptId);
    assert.ok(Date.parse(check.notBeforeAt) <= Date.now(), 'A supported gap can launch immediate targeted practice.');
    const helped = await f.answer(check.id, 'I persist a unique idempotency key and reconcile an unknown outcome.', { assistance: 'hint' });
    assert.equal(helped.statusCode, 409, 'Assisted answers cannot be saved or evaluated for this transfer check.');
    assert.equal(calls, 1, 'A rejected assisted answer never reaches the evaluator.');
    assert.equal(f.store.get<RecallCheck>(f.owner, 'recall-checks', check.id)?.answer, undefined);
    assert.equal(f.store.list(f.owner, 'learner-attempts').length, 1, 'A rejected assisted answer creates no attempt evidence.');
    assert.equal((await f.call('POST', `/api/retrieval/${check.id}/reveal`, {})).statusCode, 409, 'The transfer item cannot reveal its solution.');
    // Defense in depth for an older/restored record that already has a reveal marker.
    const storedCheck = f.store.get<RecallCheck>(f.owner, 'recall-checks', check.id)!;
    f.store.put(f.owner, 'recall-checks', check.id, { ...storedCheck, revealedAt: new Date().toISOString() });
    const revealed = await f.answer(check.id, 'I persist a unique idempotency key and reconcile an unknown outcome.');
    assert.equal(revealed.statusCode, 409, 'A revealed solution invalidates the no-help attempt even if the request claims no assistance.');
    const afterReveal = f.store.get<RecallCheck>(f.owner, 'recall-checks', check.id)!;
    f.store.put(f.owner, 'recall-checks', check.id, { ...afterReveal, revealedAt: undefined });
    const response = await f.answer(check.id, 'I persist a unique idempotency key and reconcile an unknown outcome.');
    assert.equal(response.json().status, 'assessed');
    assert.equal(response.json().assistance, 'none');
    assert.equal(response.json().targetObservationId, weak.json().learnerObservationId);
    assert.ok(response.json().retestOfAttemptId);
    const retest = f.store.get<any>(f.owner, 'learner-attempts', response.json().learnerAttemptId);
    assert.equal(retest.targetObservationId, weak.json().learnerObservationId);
    assert.equal(retest.retestOfAttemptId, weak.json().learnerAttemptId);
    assert.equal(retest.identity.itemId, check.itemId);

    const passphrase = 'durable evidence backup phrase';
    const exported = await f.call('POST', '/api/export', { passphrase });
    assert.equal(exported.statusCode, 200, exported.body);
    assert.equal(exported.json().version, 1, 'The API returns the encrypted backup envelope.');
    assert.equal((await target.call('POST', '/api/import', { passphrase, backup: exported.json() })).statusCode, 200);
    const sourceEvidence = (await f.call('GET', '/api/learner-evidence')).json();
    const restoredEvidence = (await target.call('GET', '/api/learner-evidence')).json();
    assert.deepEqual(restoredEvidence.backup, sourceEvidence.backup);
    assert.deepEqual(restoredEvidence.state.competencies, sourceEvidence.state.competencies);
  } finally { await f.close(); await target.close(); }
});

test('assessed saved correction updates its original objective and the next novel check across restore', async () => {
  let calls=0;
  const f=await fixture(async input=>supported(input.turns[0]!.answer!,++calls===1?40:85,input.assessmentContext?.rubric)), restored=await fixture();
  try {
    const diagnostic=await f.start();
    const baseline=(await f.answer(diagnostic.checks[0].id)).json() as RecallCheck;
    const original=f.store.list<LearningTask>(f.owner,'tasks').find(task=>task.targetObservationId===baseline.learnerObservationId)!;
    const text='I now persist one stable key and reconcile the durable outcome before retrying.';
    const artifact=(await f.call('POST','/api/practice/artifacts',{taskId:original.id,kind:'text',content:{text}})).json();
    const review=await f.call('POST',`/api/practice/artifacts/${artifact.id}/review`,{requestId:'assessed-correction',competencyId:baseline.competencyId,assistance:'hint'});
    assert.equal(review.statusCode,200,review.body);
    const assessed=await f.answer(review.json().id,text,{assistance:'hint'});
    assert.equal(assessed.json().status,'assessed',assessed.body);
    const corrected=assessed.json() as RecallCheck;
    const task=f.store.get<LearningTask>(f.owner,'tasks',original.id)!;
    assert.equal(task.targetObservationId,baseline.learnerObservationId,'Preserve the original gap.');
    assert.equal(task.targetAttemptId,corrected.learnerAttemptId,'The latest assessed correction is the next retest source.');
    assert.equal(task.completed,false,'Assessment does not complete candidate work.');
    assert.equal(f.store.list(f.owner,'tasks').length,1,'Do not spawn another objective for a revision of the same work.');
    assert.ok((await f.call('GET','/api/learner-evidence')).json().state.competencies.every((item:any)=>item.mastery==='not-established'));
    // User-marked completion is independent of the pending demonstration of competence.
    f.store.put(f.owner,'tasks',task.id,{...task,completed:true});
    const check=await f.call('POST','/api/retrieval',{requestId:'after-assessed-correction',competencyId:baseline.competencyId,targetObservationId:baseline.learnerObservationId});
    assert.equal(check.statusCode,200,check.body);
    assert.equal(check.json().targetObservationId,baseline.learnerObservationId);
    assert.equal(check.json().retestOfAttemptId,corrected.learnerAttemptId);
    assert.equal(check.json().requiresIndependent,true);
    assert.equal(check.json().exposure,'unseen-bank-item');
    const passphrase='assessed correction chain fixture';
    const backup=(await f.call('POST','/api/export',{passphrase})).json();
    const imported=await restored.call('POST','/api/import',{passphrase,backup});
    assert.equal(imported.statusCode,200,imported.body);
    assert.equal(restored.store.get<LearningTask>(restored.owner,'tasks',task.id)?.targetAttemptId,corrected.learnerAttemptId);
    assert.equal(restored.store.get<RecallCheck>(restored.owner,'recall-checks',check.json().id)?.retestOfAttemptId,corrected.learnerAttemptId);
  } finally {await f.close();await restored.close();}
});

test('exhausted or previously interviewed prompts cannot be issued as novel transfer checks', async () => {
  for(const exposure of ['recall','interview'] as const){
    const f=await fixture(async input=>supported(input.turns[0]!.answer!,40,input.assessmentContext?.rubric));
    try {
      const diagnostic=await f.start();
      const baseline=(await f.answer(diagnostic.checks[0].id)).json() as RecallCheck;
      if(exposure==='recall')for(const [index,question]of competency.questionPrompts.entries())f.store.put(f.owner,'recall-checks',`exposed-${index}`,{...baseline,id:`exposed-${index}`,itemId:`legacy-${index}`,question});
      else f.store.put(f.owner,'interviews','earlier-exposure',{id:'earlier-exposure',provider:'codex',round:'technical',mode:'learn',durationMinutes:10,createdAt:'2026-01-01',updatedAt:'2026-01-01',status:'completed',integrity:[],profileSnapshot:f.profile,turns:competency.questionPrompts.map((question,index)=>({id:`exposure-${index}`,question:question.toUpperCase().replaceAll(' ','  '),at:'2026-01-01'}))});
      const before=f.store.list(f.owner,'recall-checks').length;
      const result=await f.call('POST','/api/retrieval',{requestId:`exhausted-${exposure}`,competencyId:baseline.competencyId});
      assert.equal(result.statusCode,409,result.body);
      assert.match(result.json().error,/no unseen question remains/i);
      assert.equal(f.store.list(f.owner,'recall-checks').length,before,'No repeated transfer item is saved.');
      const legacy={...baseline,id:'legacy-transfer',purpose:'retrieval' as const,status:'awaiting_answer' as const,answer:undefined,assessment:undefined,requiresIndependent:true,exposure:'repeated-item' as const};
      f.store.put(f.owner,'recall-checks',legacy.id,legacy);
      assert.equal((await f.answer(legacy.id)).statusCode,409,'Older restored repeated checks cannot bypass novelty.');
    }finally{await f.close();}
  }
});

test('a completed targeted report opens an assessed correction and a fresh linked retest', async () => {
  const f=await fixture(async input=>input.turns.length?supported(input.turns.at(-1)!.answer!,40,input.assessmentContext?.rubric):{question:competency.questionPrompts[0]!,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'anchored-v1',reason:'No answer yet.'}});
  const restored=await fixture();
  try {
    const start=await f.call('POST','/api/interviews',{provider:'codex',model:'requested-alias',round:'technical',mode:'exam',durationMinutes:10,textDrill:{questionCount:1}});
    assert.equal(start.statusCode,200,start.body);
    const interview=start.json();
    const answered=await f.call('POST',`/api/interviews/${interview.id}/turn`,{turnId:interview.turns[0].id,answer:'I retry immediately without recording an idempotency boundary.'});
    assert.equal(answered.statusCode,200,answered.body);
    assert.equal(answered.json().interview.turns[0].assessment,undefined,'Exam feedback is withheld.');
    assert.equal(f.store.list(f.owner,'tasks').length,0,'No practice objective leaks during the exam.');
    const completed=await f.call('POST',`/api/interviews/${interview.id}/complete`,{});
    assert.equal(completed.statusCode,200,completed.body);
    const turn=completed.json().turns[0];
    assert.equal(turn.assessmentEvaluator.modelVersion,'deterministic-fixture','Keep resolved adapter identity rather than requested alias.');
    assert.equal(turn.assessmentTarget.exposure,'novel');
    const task=f.store.list<LearningTask>(f.owner,'tasks').find(item=>item.sessionId===interview.id)!;
    assert.ok(task.targetObservationId&&task.targetAttemptId&&task.competencyId);
    const memory=(await f.call('GET','/api/learning-plan')).json().memory;
    assert.ok(memory.observations.some((item:any)=>item.source.sessionId===interview.id&&item.source.observationId===task.targetObservationId));
    const text='I would persist a stable retry identity before dispatch.';
    const artifact=(await f.call('POST','/api/practice/artifacts',{taskId:task.id,kind:'text',content:{text}})).json();
    const review=await f.call('POST',`/api/practice/artifacts/${artifact.id}/review`,{requestId:'report-correction',competencyId:task.competencyId,assistance:'hint'});
    assert.equal(review.statusCode,200,review.body);
    const correction=await f.answer(review.json().id,text,{assistance:'hint'});
    assert.equal(correction.json().status,'assessed',correction.body);
    const current=f.store.get<LearningTask>(f.owner,'tasks',task.id)!;
    assert.equal(current.targetAttemptId,correction.json().learnerAttemptId);
    assert.equal(f.store.list(f.owner,'tasks').length,1);
    const retest=await f.call('POST','/api/retrieval',{requestId:'report-transfer',competencyId:task.competencyId,targetObservationId:task.targetObservationId});
    assert.equal(retest.statusCode,200,retest.body);
    assert.equal(retest.json().retestOfAttemptId,correction.json().learnerAttemptId);
    assert.notEqual(retest.json().question,turn.question);
    assert.equal((await f.call('POST',`/api/retrieval/${retest.json().id}/reveal`,{})).statusCode,409);
    const transferred=await f.answer(retest.json().id,'I persist the same idempotency boundary and reconcile the unknown outcome.');
    assert.equal(transferred.json().status,'assessed',transferred.body);
    const original=f.store.get<any>(f.owner,'learner-observations',task.targetObservationId!)!;
    const revised=f.store.get<any>(f.owner,'learner-attempts',correction.json().learnerAttemptId)!;
    const tested=f.store.get<any>(f.owner,'learner-attempts',transferred.json().learnerAttemptId)!;
    assert.equal(revised.identity.difficultyId,original.identity.difficultyId);
    assert.equal(tested.identity.difficultyId,original.identity.difficultyId);
    assert.equal(tested.retestOfAttemptId,revised.id);
    const passphrase='completed report correction fixture';
    const backup=(await f.call('POST','/api/export',{passphrase})).json();
    const imported=await restored.call('POST','/api/import',{passphrase,backup});
    assert.equal(imported.statusCode,200,imported.body);
    const saved=(await restored.call('GET',`/api/interviews/${interview.id}`)).json();
    assert.deepEqual(saved.turns[0].assessmentTarget,turn.assessmentTarget);
    assert.deepEqual(saved.turns[0].assessmentEvaluator,turn.assessmentEvaluator);
    assert.equal(restored.store.get<LearningTask>(restored.owner,'tasks',task.id)?.targetAttemptId,current.targetAttemptId);
  }finally{await f.close();await restored.close();}
});

test('a direct interview-gap retest preserves difficulty before any saved correction',async()=>{
  const f=await fixture(async input=>input.turns.length?supported(input.turns.at(-1)!.answer!,40,input.assessmentContext?.rubric):{question:competency.questionPrompts[0]!,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'anchored-v1',reason:'No answer yet.'}});
  try{
    const start=await f.call('POST','/api/interviews',{provider:'codex',round:'technical',mode:'exam',durationMinutes:10,textDrill:{questionCount:1}});
    const interview=start.json();
    assert.equal((await f.call('POST',`/api/interviews/${interview.id}/turn`,{answer:'I retry without persisting a stable identity.'})).statusCode,200);
    assert.equal((await f.call('POST',`/api/interviews/${interview.id}/complete`,{})).statusCode,200);
    const task=f.store.list<LearningTask>(f.owner,'tasks').find(item=>item.sessionId===interview.id)!;
    const baseline=f.store.get<any>(f.owner,'learner-attempts',task.targetAttemptId!)!;
    const check=await f.recall('direct-report-gap',task.competencyId!);
    assert.equal(check.difficultyId,baseline.identity.difficultyId);
    const answered=await f.answer(check.id);
    assert.equal(answered.json().status,'assessed',answered.body);
    const attempt=f.store.get<any>(f.owner,'learner-attempts',answered.json().learnerAttemptId)!;
    assert.equal(attempt.identity.difficultyId,baseline.identity.difficultyId);
    assert.equal(attempt.retestOfAttemptId,baseline.id);
  }finally{await f.close();}
});

test('legacy content snapshots restore without a rubric and cannot be silently regraded',async()=>{
  let calls=0;
  const source=await fixture(async()=>{calls++;return {question:competency.questionPrompts[0]!,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'anchored-v1',reason:'No answer yet.'}};}),restored=await fixture(async()=>{calls++;throw new Error('A missing historical rubric must stop before evaluation.');});
  try{
    const created=await source.call('POST','/api/interviews',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,textDrill:{questionCount:1}});
    assert.equal(created.statusCode,200,created.body);
    const legacy=created.json();
    for(const pack of legacy.contentSnapshot.packs)for(const item of pack.competencies)delete item.rubric;
    source.store.put(source.owner,'interviews',legacy.id,legacy);
    const passphrase='legacy rubric snapshot fixture';
    const exported=await source.call('POST','/api/export',{passphrase});
    assert.equal(exported.statusCode,200,exported.body);
    const imported=await restored.call('POST','/api/import',{passphrase,backup:exported.json()});
    assert.equal(imported.statusCode,200,imported.body);
    const response=await restored.call('POST',`/api/interviews/${legacy.id}/turn`,{answer:'Keep this older answer without changing its evaluation basis.'});
    assert.equal(response.statusCode,409,response.body);
    assert.match(response.json().error,/original competency rubric is unavailable/i);
    assert.equal(response.json().interview.turns[0].assessment.status,'not_assessed');
    assert.equal(response.json().interview.turns[0].answer,'Keep this older answer without changing its evaluation basis.');
    assert.equal(calls,1,'Do not evaluate an old answer against the current catalog.');
  }finally{await source.close();await restored.close();}
});

test('successful novel linked retest resolves only its original gap and stops selecting that task',async()=>{
 let calls=0;
 const f=await fixture(async input=>{const result=supported(input.turns[0]!.answer!,++calls===1?35:100,input.assessmentContext?.rubric);result.assessment.confidence='high';return result;});
 try{
  const diagnostic=await f.start(),baseline=(await f.answer(diagnostic.checks[0].id)).json() as RecallCheck;
  const task=f.store.list<LearningTask>(f.owner,'tasks').find(item=>item.targetObservationId===baseline.learnerObservationId)!;
  const text='I reconcile the persisted operation before another retry.';
  const artifact=(await f.call('POST','/api/practice/artifacts',{taskId:task.id,kind:'text',content:{text}})).json();
  const review=(await f.call('POST',`/api/practice/artifacts/${artifact.id}/review`,{requestId:'resolve-correction',competencyId:baseline.competencyId,assistance:'hint'})).json();
  const correction=(await f.answer(review.id,text,{assistance:'hint'})).json();
  const check=await f.call('POST','/api/retrieval',{requestId:'resolve-transfer',competencyId:baseline.competencyId,targetObservationId:baseline.learnerObservationId});
  assert.equal(check.statusCode,200,check.body);
  const successful=await f.answer(check.json().id);assert.equal(successful.statusCode,200,successful.body);
  const evidence=(await f.call('GET','/api/learner-evidence')).json().backup;
  const {linkedRetestState}=await import('../server/learning.js');
  assert.deepEqual(linkedRetestState(evidence,baseline.learnerObservationId!),{status:'resolved',correctionAttemptId:correction.learnerAttemptId,retestAttemptId:successful.json().learnerAttemptId});
  const next=await f.call('POST','/api/retrieval',{requestId:'after-resolution',competencyId:baseline.competencyId});
  assert.equal(next.statusCode,200,next.body);assert.equal(next.json().targetObservationId,undefined);assert.equal(next.json().requiresIndependent,undefined);
  const preserved=f.store.get<LearningTask>(f.owner,'tasks',task.id)!;assert.equal(preserved.completed,false);assert.equal(preserved.targetObservationId,baseline.learnerObservationId);
 }finally{await f.close();}
});

test('latest assessed correction follows saved chronology across artifact kinds',async()=>{
 const f=await fixture(async input=>supported(input.turns[0]!.answer!,40,input.assessmentContext?.rubric));
 try{
  const diagnostic=await f.start(),baseline=(await f.answer(diagnostic.checks[0].id)).json() as RecallCheck;
  const task=f.store.list<LearningTask>(f.owner,'tasks').find(item=>item.targetObservationId===baseline.learnerObservationId)!;
  let last:any;
  for(const [index,kind]of ['code','code','text'].entries()){
   const content=kind==='code'?{code:`const boundary = ${index};`}:{text:'I reconcile the saved outcome before retrying.'};
   const artifact=(await f.call('POST','/api/practice/artifacts',{taskId:task.id,kind,content})).json();
   f.store.put(f.owner,'artifacts',artifact.id,{...artifact,createdAt:`2026-01-0${index+1}`});
   const review=await f.call('POST',`/api/practice/artifacts/${artifact.id}/review`,{requestId:`cross-kind-${index}`,competencyId:baseline.competencyId,assistance:'hint'});assert.equal(review.statusCode,200,review.body);
   last=(await f.answer(review.json().id,kind==='code'?content.code!:content.text!,{assistance:'hint'})).json();
  }
  assert.equal(f.store.get<LearningTask>(f.owner,'tasks',task.id)?.targetAttemptId,last.learnerAttemptId);
 }finally{await f.close();}
});
