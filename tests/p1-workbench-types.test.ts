import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { createArtifactRevision, type ArtifactRevision } from '../server/practice.js';
import type { RecallCheck } from '../server/diagnostics.js';
import type { GenerateTurnInput } from '../server/providers.js';
import { curriculum } from '../shared/curriculum.js';
import { defaultProfile } from '../shared/seed.js';
import { rolePacks, selectRolePacks, type Competency } from '../shared/role-packs.js';
import { workbenchCompetencyIds } from '../shared/workbench.js';
import type { LearningTask, ModelResult } from '../shared/types.js';

const profile = { ...defaultProfile, name: 'Workbench QA Candidate', role: 'Platform Engineer', confirmed: true };
const platform = rolePacks.find(pack => pack.id === 'platform')!;
const behavioral = rolePacks.find(pack => pack.id === 'behavioral')!;
const backend = rolePacks.find(pack => pack.id === 'backend')!;
const selected = selectRolePacks(profile);
const sampleFor = (taskId: string) => {
  assert.ok(curriculum.some(item => item.id === taskId), 'The test uses an actual library task.');
  const sample = platform.workSamples.find(item => item.exerciseId === taskId);
  assert.ok(sample, 'The library task has an authored Platform work sample.');
  return sample;
};
const overload = sampleFor('backpressure');
const release = sampleFor('release');
const diagramContent = {
  nodes: [{ id: 11, label: 'Ingress budget', x: 24, y: 16 }, { id: 29, label: 'Bounded worker queue', x: 260, y: 96 }],
  edges: [{ from: 11, to: 29 }],
  note: 'Reject excess load at ingress; keep a bounded queue and observe rejected requests.',
};
const cases = [
  { taskId: overload.exerciseId!, kind: 'diagram' as const, content: diagramContent, competencyId: overload.competencyIds[0]!, wrongId: release.competencyIds[0]! },
  { taskId: release.exerciseId!, kind: 'text' as const, content: { text: 'Start with one canary cohort. Roll back if errors exceed the baseline; retain the compatible old reader.', note: 'Recovery rehearsed locally before release.' }, competencyId: release.competencyIds[0]!, wrongId: overload.competencyIds[0]! },
];
const serialized = (artifact: ArtifactRevision) => artifact.kind === 'diagram'
  ? JSON.stringify({ nodes: artifact.content.nodes, edges: artifact.content.edges ?? [], note: artifact.content.note ?? '' })
  : artifact.content.text!.trim();
const opening = (): ModelResult => ({ question: 'Explain the boundaries in this revision.', done: false, assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Opening question only.' } });

async function fixture() {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 57));
  const inputs: GenerateTurnInput[] = [];
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async input => {
    inputs.push(structuredClone({ ...input, signal: undefined }));
    if (input.assessmentContext?.purpose !== 'practice') return opening();
    const answer = input.turns[0]!.answer!, rubric = input.assessmentContext.rubric as Competency['rubric'];
    const evidence = [{ quote: answer, observation: 'Exact saved candidate revision in the local fixture.' }];
    return { question: '', done: true, assessment: { status: 'assessed', confidence: 'medium', strengths: [], improvements: [], evidence, dimensionScores: rubric.dimensions.map(dimension => ({ dimensionId: dimension.id, level: 3, evidence })), nextExercise: 'Verify recovery independently.', rubricVersion: rubric.version } };
  } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const owner = login.user.id as string, headers = { authorization: `Bearer ${login.accessToken}` };
  store.put(owner, 'profile', 'main', profile);
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const save = async (taskId: string, kind: ArtifactRevision['kind'], content: ArtifactRevision['content']) => {
    const response = await call('POST', '/api/practice/artifacts', { taskId, kind, content });
    assert.equal(response.statusCode, 200, response.body);
    return response.json() as ArtifactRevision;
  };
  const review = (artifact: ArtifactRevision, competencyId: string, requestId: string) => call('POST', `/api/practice/artifacts/${artifact.id}/review`, { requestId, competencyId, assistance: 'none' });
  const answer = (check: RecallCheck, text = check.answer!) => call('POST', `/api/retrieval/${check.id}/answer`, { provider: 'codex', model: 'in-memory-workbench-fixture', answer: text, assistance: 'none', transcriptionQuality: 'clear' });
  return { app, store, owner, inputs, call, save, review, answer, close: async () => { await app.close(); store.close(); } };
}

test('generated task identity overrides a colliding library identity and stays within selected role packs', () => {
  const ownId = behavioral.competencies[0]!.id;
  const task = { id: overload.exerciseId!, competencyId: ownId };
  assert.deepEqual(workbenchCompetencyIds(task.id, [task], selected), [ownId]);
  assert.deepEqual(workbenchCompetencyIds(task.id, [{ ...task, competencyId: backend.competencies[0]!.id }], selected), []);
  assert.deepEqual(workbenchCompetencyIds(task.id, [{ ...task, competencyId: 'unsupported.competency.v1' }], selected), []);
});

test('saved tasks without an explicit competency never inherit a colliding library identity', () => {
  assert.deepEqual(workbenchCompetencyIds(overload.exerciseId!, [{ id: overload.exerciseId! }], selected), []);
  assert.deepEqual(workbenchCompetencyIds('generated-unmapped', [{ id: 'generated-unmapped' }], selected), []);
});

test('library mappings use authored exercise IDs and filter by selected roles', () => {
  assert.deepEqual(workbenchCompetencyIds(overload.exerciseId!, [], selected), overload.competencyIds);
  assert.deepEqual(workbenchCompetencyIds(release.exerciseId!, [], selected), release.competencyIds);
  assert.deepEqual(workbenchCompetencyIds(overload.exerciseId!, [], [backend, behavioral]), []);
  assert.deepEqual(workbenchCompetencyIds('unknown-task', [], selected), []);
});

test('saved library drafts retain authored mappings while explicit task identities still take precedence', () => {
  const task = { id: overload.exerciseId!, source: 'library' };
  assert.deepEqual(workbenchCompetencyIds(task.id, [task], selected), overload.competencyIds);
  assert.deepEqual(workbenchCompetencyIds(task.id, [{ ...task, competencyId: release.competencyIds[0] }], selected), release.competencyIds);
  assert.deepEqual(workbenchCompetencyIds(task.id, [task], [backend, behavioral]), []);
});

test('ambiguous behavioral samples retain both authored competency choices', () => {
  const sample = behavioral.workSamples.find(item => item.competencyIds.length > 1 && item.exerciseId)!;
  assert.ok(sample);
  assert.equal(sample.competencyIds.length, 2);
  assert.deepEqual(workbenchCompetencyIds(sample.exerciseId!, [], selected), sample.competencyIds);
  assert.deepEqual(workbenchCompetencyIds(sample.exerciseId!, [], [platform]), []);
});

for (const example of cases) {
  test(`${example.kind} library revision is saved and reviewed against its exact serialized content`, async () => {
    const f = await fixture();
    try {
      const savedDraft = await f.call('PUT', `/api/tasks/${example.taskId}`, { answer: 'Saved library work envelope' });
      assert.equal(savedDraft.statusCode, 200, savedDraft.body);
      assert.equal(savedDraft.json().source, 'library');
      const taskList = (await f.call('GET', '/api/tasks')).json() as LearningTask[];
      assert.deepEqual(workbenchCompetencyIds(example.taskId, taskList, selected), [example.competencyId]);
      const artifact = await f.save(example.taskId, example.kind, example.content);
      assert.deepEqual(artifact.content, example.content);
      assert.equal(artifact.kind, example.kind);
      assert.equal(artifact.revision, 1);
      assert.deepEqual(artifact.checks, []);
      const wrong = await f.review(artifact, example.wrongId, 'wrong-selected-competency');
      assert.equal(wrong.statusCode, 409, wrong.body);
      assert.equal(f.store.list(f.owner, 'recall-checks').length, 0);
      const response = await f.review(artifact, example.competencyId, 'exact-typed-review');
      assert.equal(response.statusCode, 200, response.body);
      const check = response.json() as RecallCheck;
      assert.equal(check.artifactId, artifact.id);
      assert.equal(check.artifactKind, example.kind);
      assert.equal(check.artifactContentHash, artifact.contentHash);
      assert.equal(check.artifactTaskId, example.taskId);
      assert.equal(check.artifactRevision, artifact.revision);
      assert.equal(check.competencyId, example.competencyId);
      assert.equal(check.answer, serialized(artifact));
      assert.equal(check.status, 'awaiting_answer');
      assert.equal((await f.answer(check, `${check.answer} Changed after saving.`)).statusCode, 409);
      assert.equal(f.inputs.length, 0, 'Changed content never reaches the evaluator.');
      const evaluated = await f.answer(check);
      assert.equal(evaluated.statusCode, 200, evaluated.body);
      assert.equal(evaluated.json().status, 'assessed');
      assert.equal(f.inputs.at(-1)?.turns[0]?.answer, serialized(artifact));
      assert.equal(f.inputs.at(-1)?.assessmentContext?.competencyId, example.competencyId);
      const checks = await f.call('POST', `/api/practice/artifacts/${artifact.id}/checks`, { testVersion: 'not-an-executable-exercise', results: [{ name: 'candidate claimed execution', passed: true }] });
      assert.equal(checks.statusCode, 400, checks.body);
      assert.deepEqual((await f.call('GET', '/api/practice')).json().artifacts[0].checks, []);
    } finally { await f.close(); }
  });

  test(`${example.kind} work samples share through the existing API and retain exact content in answer snapshots`, async () => {
    const f = await fixture();
    try {
      const artifact = await f.save(example.taskId, example.kind, example.content);
      const started = await f.call('POST', '/api/interviews', { provider: 'codex', round: example.kind === 'diagram' ? 'design' : 'writing', mode: 'learn', durationMinutes: 30, settings: { stage: 'work_sample', persona: 'neutral', pressure: 'standard' } });
      assert.equal(started.statusCode, 200, started.body);
      const session = started.json();
      const shared = await f.call('POST', `/api/interviews/${session.id}/work-sample`, { artifactId: artifact.id });
      assert.equal(shared.statusCode, 200, shared.body);
      assert.deepEqual(shared.json().interview.workSample, artifact);
      const response = await f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'I will explain the saved revision and its recovery boundary.' });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(f.inputs.at(-1)?.workSample, artifact);
      assert.deepEqual(response.json().interview.turns[0].workSample, artifact);
      assert.deepEqual((await f.call('GET', `/api/interviews/${session.id}`)).json().workSample.content, example.content);
    } finally { await f.close(); }
  });
}

test('typed reviews and sharing reject artifact revisions belonging to another owner', async () => {
  const f = await fixture();
  try {
    const started = await f.call('POST', '/api/interviews', { provider: 'codex', round: 'design', mode: 'learn', durationMinutes: 30, settings: { stage: 'work_sample', persona: 'neutral', pressure: 'standard' } });
    assert.equal(started.statusCode, 200, started.body);
    for (const example of cases) {
      const foreign = createArtifactRevision(f.store, 'another-owner', { taskId: example.taskId, kind: example.kind, content: example.content });
      assert.equal((await f.review(foreign, example.competencyId, `foreign-${example.kind}`)).statusCode, 404);
      assert.equal((await f.call('POST', `/api/interviews/${started.json().id}/work-sample`, { artifactId: foreign.id })).statusCode, 404);
    }
    assert.deepEqual((await f.call('GET', '/api/practice')).json().artifacts, []);
    assert.equal(f.store.list(f.owner, 'recall-checks').length, 0);
  } finally { await f.close(); }
});

test('a changed diagram gets a new pending review and cannot inherit earlier review or execution evidence', async () => {
  const f = await fixture();
  try {
    const first = await f.save(overload.exerciseId!, 'diagram', diagramContent);
    const response = await f.review(first, overload.competencyIds[0]!, 'first-diagram-review');
    assert.equal(response.statusCode, 200, response.body);
    const firstCheck = response.json() as RecallCheck;
    const evaluated = await f.answer(firstCheck);
    assert.equal(evaluated.json().status, 'assessed', evaluated.body);
    const changed = await f.save(first.taskId, 'diagram', { ...diagramContent, nodes: [...diagramContent.nodes, { id: 42, label: 'Rejected request metric', x: 440, y: 16 }], edges: [...diagramContent.edges, { from: 11, to: 42 }], note: 'Reject at ingress and count rejections separately from successful work.' });
    assert.notEqual(changed.id, first.id);
    assert.notEqual(changed.contentHash, first.contentHash);
    assert.equal(changed.revision, first.revision + 1);
    assert.deepEqual(changed.checks, []);
    assert.equal((await f.review(changed, overload.competencyIds[0]!, 'first-diagram-review')).statusCode, 409, 'A request key cannot be reused for different content.');
    const next = await f.review(changed, overload.competencyIds[0]!, 'changed-diagram-review');
    assert.equal(next.statusCode, 200, next.body);
    const check = next.json() as RecallCheck;
    assert.notEqual(check.id, firstCheck.id);
    assert.equal(check.status, 'awaiting_answer');
    assert.equal(check.assessment, undefined);
    assert.equal(check.learnerObservationId, undefined);
    assert.equal(check.artifactContentHash, changed.contentHash);
    assert.equal(check.answer, serialized(changed));
    const prior = f.store.get<RecallCheck>(f.owner, 'recall-checks', firstCheck.id)!;
    assert.equal(prior.status, 'assessed');
    assert.equal(prior.artifactContentHash, first.contentHash);
    assert.equal(prior.answer, serialized(first));
    assert.equal(f.inputs.length, 1, 'Saving and opening a new review does not evaluate it.');
  } finally { await f.close(); }
});

test('saved explicit task ownership rejects another selected competency while unmapped tasks retain explicit choice', async () => {
  const f = await fixture();
  try {
    const task: LearningTask = { id: 'generated-release-answer', title: 'A candidate generated answer', instruction: 'Describe the observed recovery boundary.', skill: 'Reliability', durationMinutes: 15, completed: false, dueAt: '2026-12-05', source: 'coach', competencyId: overload.competencyIds[0]! };
    f.store.put(f.owner, 'tasks', task.id, task);
    const artifact = await f.save(task.id, 'text', { text: 'I keep the queue bounded and count rejected work.' });
    assert.equal((await f.review(artifact, release.competencyIds[0]!, 'wrong-generated-owner')).statusCode, 409);
    assert.equal((await f.review(artifact, overload.competencyIds[0]!, 'right-generated-owner')).statusCode, 200);
    const unmapped = { ...task, id: overload.exerciseId!, competencyId: undefined };
    f.store.put(f.owner, 'tasks', unmapped.id, unmapped);
    const saved = await f.save(unmapped.id, 'text', { text: 'I selected the rollout rubric explicitly for this generated task.' });
    const review = await f.review(saved, release.competencyIds[0]!, 'unmapped-explicit-choice');
    assert.equal(review.statusCode, 200, review.body);
    assert.equal(review.json().competencyId, release.competencyIds[0]!);
  } finally { await f.close(); }
});
