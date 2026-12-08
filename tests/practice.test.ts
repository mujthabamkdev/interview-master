import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { practiceStateSchema } from '../server/practice.js';
import { defaultProfile } from '../shared/seed.js';
import { curriculum } from '../shared/curriculum.js';
import type { Interview } from '../shared/types.js';
import type { RecallCheck } from '../server/diagnostics.js';
import { goalFingerprint } from '../server/learner-identity.js';
import { appendLearnerObservation } from '../server/learner-evidence.js';

async function fixture(options: Partial<AppOptions> = {}) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 31));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, ...options });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const call = (method: 'GET'|'POST'|'PUT'|'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  return { app, store, headers, call, owner: login.json().user.id as string, close: async () => { await app.close(); store.close(); } };
}
async function deliveryRequest(f: Awaited<ReturnType<typeof fixture>>, interviewId: string) {
  const source = await f.call('GET', `/api/practice/delivery/${interviewId}/source`);
  if (source.statusCode !== 200) return source;
  return f.call('POST', '/api/practice/delivery', { interviewId, sourceHash: source.json().sourceHash, recognitionQuality: 'adequate', consent: true });
}
const artifactInput = { taskId: curriculum[0]!.id, kind: 'code', content: { code: 'return 1;' } };
const browserVersion = `browser-${createHash('sha256').update(curriculum.find(item=>item.id===artifactInput.taskId)!.tests!).digest('hex').slice(0,20)}`;
const story = { title: 'Recovery decision', situation: 'The service failed.', action: 'I isolated a dependency.', ownership: 'I owned diagnosis.', tradeoffs: 'Rollback delayed features.', competencies: ['behavioral.ownership.v1'], sourceQuote: 'The service failed. I isolated a dependency. I owned diagnosis. Rollback delayed features.', confirmed: false };
const outcome = { idempotencyKey: 'baseline-one', competencyId: 'backend.idempotency.v1', phase: 'baseline', activeMinutes: 12, assistance: 'none', itemId: 'unseen-one', score: 40 };
function interview(status: 'active'|'completed' = 'completed'): Interview {
  return { id: 'saved-interview', provider: 'codex', round: 'behavioral', mode: 'learn', durationMinutes: 30, createdAt: '2026-12-01', updatedAt: '2026-12-01', status, integrity: [], profileSnapshot: defaultProfile, turns: [{ id: 'saved-turn', question: 'What did you do?', answer: 'We restored the service.', at: '2026-12-01', assessment: { status: 'assessed', score: 70, strengths: [], improvements: [], evidence: [{ quote: 'We restored the service.', observation: 'Team outcome only.' }], nextExercise: '', rubricVersion: 'interview-v1' } }] };
}

test('practice routes require authentication and remote owners cannot read or attach to another owner', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 32));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test', INTERVIEW_REMOTE_MODE: '1', SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_practice_fixture', INTERVIEW_ALLOWED_ORIGINS: 'https://practice.example', INTERVIEW_API_HOSTS: 'api.example' }, verifySupabaseToken: async token => token === 'practice.identity.one' ? { id: 'one', provider: 'github', emailConfirmed: true } : token === 'practice.identity.two' ? { id: 'two', provider: 'github', emailConfirmed: true } : undefined });
  const headers = (owner: string) => ({ host: 'api.example', origin: 'https://practice.example', authorization: `Bearer practice.identity.${owner}` });
  try {
    for (const url of ['/api/practice', '/api/role-packs']) assert.equal((await app.inject({ url, headers: { host: 'api.example' } })).statusCode, 401);
    for (const [method, url, payload] of [
      ['POST', '/api/practice/artifacts', artifactInput], ['PUT', '/api/practice/stories', story],
      ['PUT', '/api/practice/consent', { enabled: true }], ['POST', '/api/practice/outcomes', outcome],
      ['POST', '/api/practice/delivery', { interviewId: 'unknown' }],
      ['PUT', '/api/practice/corrections', { interviewId: 'unknown', turnId: 'unknown', text: 'Candidate correction' }],
      ['DELETE', '/api/practice/outcomes', undefined],
    ] as const) assert.equal((await app.inject({ method, url, headers: { host: 'api.example' }, ...(payload ? { payload } : {}) })).statusCode, 401, `${method} ${url}`);
    const saved = await app.inject({ method: 'POST', url: '/api/practice/artifacts', headers: headers('one'), payload: artifactInput });
    assert.equal(saved.statusCode, 200, saved.body);
    const savedStory = await app.inject({ method: 'PUT', url: '/api/practice/stories', headers: headers('one'), payload: { ...story, confirmed: true } });
    assert.equal(savedStory.statusCode, 200, savedStory.body);
    assert.equal((await app.inject({ url: `/api/practice/stories/${savedStory.json().id}/prompts`, headers: headers('two') })).statusCode, 409);
    await app.inject({ method: 'PUT', url: '/api/practice/consent', headers: headers('one'), payload: { enabled: true } });
    assert.equal((await app.inject({ method: 'POST', url: '/api/practice/outcomes', headers: headers('two'), payload: outcome })).statusCode, 409, 'Consent cannot be inherited from another identity.');
    const privateState = await app.inject({ url: '/api/practice', headers: headers('two') });
    assert.equal(privateState.statusCode, 200, privateState.body);
    assert.deepEqual(privateState.json().artifacts, []);
    assert.deepEqual(privateState.json().stories, []);
    assert.deepEqual(privateState.json().outcomes, []);
    assert.equal(privateState.json().consent, undefined);
    const otherCheck = await app.inject({ method: 'POST', url: `/api/practice/artifacts/${saved.json().id}/checks`, headers: headers('two'), payload: { testVersion: 'v1', results: [] } });
    assert.equal(otherCheck.statusCode, 404);
  } finally { await app.close(); store.close(); }
});

test('artifact revisions are idempotent and checks remain linked to the exact content revision', async () => {
  const f = await fixture();
  try {
    const saved = await f.call('POST', '/api/practice/artifacts', artifactInput);
    assert.equal(saved.statusCode, 200, saved.body);
    const first = saved.json();
    const duplicate = await f.call('POST', '/api/practice/artifacts', { ...artifactInput, idempotencyKey: 'retry' });
    assert.deepEqual(duplicate.json(), first);
    const arbitrary = await f.call('POST', `/api/practice/artifacts/${first.id}/checks`, { testVersion: 'client-picked-suite', results: [{ name: 'returns one', passed: true }] });
    assert.equal(arbitrary.statusCode, 400, 'A client cannot attach an arbitrary test suite version.');
    const checked = await f.call('POST', `/api/practice/artifacts/${first.id}/checks`, { testVersion: browserVersion, results: [{ name: 'returns one', passed: true }] });
    assert.equal(checked.statusCode, 200, checked.body);
    const check = checked.json().checks[0];
    assert.equal(check.codeHash, first.contentHash);
    assert.equal(check.testVersion, browserVersion);
    assert.equal(check.environment, 'browser-reported');
    const repeated = await f.call('POST', `/api/practice/artifacts/${first.id}/checks`, { testVersion: browserVersion, results: [{ name: 'returns one', passed: true }] });
    assert.equal(repeated.json().checks.length, 1);
    const revised = await f.call('POST', '/api/practice/artifacts', { ...artifactInput, content: { code: 'return 2;' } });
    assert.equal(revised.json().revision, 2);
    assert.notEqual(revised.json().contentHash, first.contentHash);
    assert.deepEqual(revised.json().checks, [], 'Changed code must not inherit a prior passing check.');
    const state = (await f.call('GET', '/api/practice')).json();
    assert.equal(state.artifacts.find((entry: {id:string}) => entry.id === first.id).checks.length, 1);
    assert.equal((await f.call('POST', `/api/practice/artifacts/${first.id}/checks`, { testVersion: browserVersion, results: [], environment: 'restricted-container' })).statusCode, 400, 'A client cannot claim container execution.');
  } finally { await f.close(); }
});

test('artifact validation rejects unknown tasks, empty code, and inconsistent diagrams', async () => {
  const f = await fixture();
  try {
    for (const [payload, status] of [
      [{ ...artifactInput, taskId: 'unknown-task' }, 404],
      [{ ...artifactInput, content: { code: ' ' } }, 400],
      [{ ...artifactInput, content: { code: 'return 1;', nodes: [{ id: 1, label: 'API', x: 0, y: 0 }] } }, 400],
      [{ ...artifactInput, kind: 'diagram', content: { nodes: [], edges: [] } }, 400],
      [{ ...artifactInput, kind: 'diagram', content: { nodes: [{ id: 1, label: 'API', x: 0, y: 0 }], edges: [{ from: 1, to: 2 }] } }, 400],
      [{ ...artifactInput, kind: 'diagram', content: { nodes: [{ id: 1, label: 'A', x: 0, y: 0 }, { id: 1, label: 'B', x: 1, y: 1 }] } }, 400],
      [{ ...artifactInput, kind: 'diagram', content: { nodes: [{ id: 1, label: ' ', x: 0, y: 0 }] } }, 400],
    ] as const) assert.equal((await f.call('POST', '/api/practice/artifacts', payload)).statusCode, status);
    assert.deepEqual((await f.call('GET', '/api/practice')).json().artifacts, []);
  } finally { await f.close(); }
});

test('stories require grounded candidate facts and confirmation before rehearsal', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('PUT', '/api/practice/stories', { ...story, outcome: 'Revenue doubled.' })).statusCode, 400);
    assert.equal((await f.call('PUT', '/api/practice/stories', { ...story, competencies: ['invented.mastery.v1'] })).statusCode, 400, 'Story evidence cannot claim an unsupported competency.');
    assert.equal((await f.call('PUT', '/api/practice/stories', { ...story, competencies: ['behavioral.ownership.v1', 'behavioral.ownership.v1'] })).statusCode, 400, 'Competency mappings must be distinct.');
    const saved = await f.call('PUT', '/api/practice/stories', story);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().missing.length, 1);
    const importedState=(await f.call('GET','/api/practice')).json();
    importedState.stories[0].sourceQuote='Unrelated statement';
    assert.throws(()=>practiceStateSchema.parse(importedState),'Restored stories must retain grounded source statements.');
    assert.equal((await f.call('GET', `/api/practice/stories/${saved.json().id}/prompts`)).statusCode, 409);
    const confirmedOptOut = await f.call('PUT', '/api/practice/stories', { ...story, id: saved.json().id, confirmed: true });
    assert.equal(confirmedOptOut.statusCode, 200);
    assert.equal((await f.call('GET', `/api/practice/stories/${saved.json().id}/prompts`)).statusCode, 409, 'Confirmation alone does not authorize practice use.');
    const confirmed = await f.call('PUT', '/api/practice/stories', { ...story, id: saved.json().id, confirmed: true, useInPractice:true });
    assert.equal(confirmed.statusCode, 200);
    const prompts = await f.call('GET', `/api/practice/stories/${saved.json().id}/prompts`);
    assert.equal(prompts.statusCode, 200);
    assert.ok(prompts.json().followups.some((entry: string) => entry.includes('actually observe')));
    assert.doesNotMatch(JSON.stringify(prompts.json()), /Revenue doubled/);
    await f.call('DELETE', `/api/practice/stories/${saved.json().id}`);
    assert.deepEqual((await f.call('GET', '/api/practice')).json().stories, []);
  } finally { await f.close(); }
});

test('delivery coaching is optional and transcript corrections invalidate prior assessment', async () => {
  const f = await fixture();
  try {
    f.store.put(f.owner, 'interviews', 'saved-interview', interview('active'));
    assert.equal((await deliveryRequest(f, 'saved-interview')).statusCode, 409);
    assert.equal((await f.call('PUT', '/api/practice/corrections', { interviewId: 'saved-interview', turnId: 'saved-turn', text: 'I restored service.' })).statusCode, 409);
    f.store.put(f.owner, 'interviews', 'saved-interview', interview());
    appendLearnerObservation(f.store, f.owner, { idempotencyKey:'saved-interview-evidence', assessmentGroupId:'saved-interview', identity:{competencyId:'round:behavioral',itemId:'saved-turn-item',difficultyId:'behavioral:applied'}, sourceKind:'candidate-answer', sourceIds:['saved-interview','saved-turn'], candidateResponse:'We restored the service.', candidateQuote:'We restored the service.', assistance:'unknown', uncertainty:'none', evaluation:{status:'assessed',outcome:'demonstrated',evaluator:'codex:fixture',modelVersion:'fixture',rubricVersion:'interview-v1'}, at:'2026-12-01' });
    const delivery = await deliveryRequest(f, 'saved-interview');
    assert.equal(delivery.statusCode, 200, delivery.body);
    assert.match(delivery.json().note, /accent.*not inferred or graded/);
    assert.match(delivery.json().suggestions[0].observation, /own contribution/);
    const corrected = await f.call('PUT', '/api/practice/corrections', { interviewId: 'saved-interview', turnId: 'saved-turn', text: 'I isolated the failing dependency.' });
    assert.equal(corrected.statusCode, 200);
    assert.equal(corrected.json().invalidatesAssessment, true);
    const source = f.store.get<Interview>(f.owner, 'interviews', 'saved-interview')!;
    assert.equal(source.turns[0]!.answer, 'We restored the service.', 'Original transcript remains immutable source evidence.');
    assert.equal(source.turns[0]!.assessment?.score, 70, 'Original evaluation remains reviewable provenance.');
    const currentView = (await f.call('GET', '/api/interviews/saved-interview')).json();
    assert.equal(currentView.turns[0].answer, 'I isolated the failing dependency.');
    assert.notEqual(currentView.turns[0].assessment?.status, 'assessed', 'Current projection cannot remain assessed from the old transcript.');
    assert.equal(currentView.turns[0].assessment?.score, undefined, 'Current projection cannot display a score based on the old transcript.');
    assert.equal(currentView.turns[0].originalAnswer, source.turns[0]!.answer);
    assert.equal(currentView.turns[0].originalAssessment.score, 70);
    assert.equal(currentView.turns[0].correctionId, corrected.json().id);
    const planResponse = await f.call('GET', '/api/learning-plan');
    assert.equal(planResponse.statusCode, 200, planResponse.body);
    const plan = planResponse.json();
    assert.deepEqual(plan.signals, [], 'A corrected transcript cannot retain its prior score signal.');
    const learnerEvidence = (await f.call('GET', '/api/learner-evidence')).json();
    assert.equal(learnerEvidence.state.competencies[0]?.mastery, 'not-established', 'A transcript correction also invalidates durable learner support.');
    assert.ok(learnerEvidence.backup.observations.some((item: any) => item.supersedesObservationIds?.length), 'The correction retains immutable provenance while superseding the old observation.');
    const revised = await deliveryRequest(f, 'saved-interview');
    assert.equal(revised.json().suggestions[0].quote, 'I isolated the failing dependency.');
    const state = (await f.call('GET', '/api/practice')).json();
    assert.equal(state.corrections.length, 1);
  } finally { await f.close(); }
});

test('transcript correction replay is idempotent and revised wording supersedes the original evidence', async () => {
  const f=await fixture();
  try {
    const saved=interview();
    f.store.put(f.owner,'interviews',saved.id,saved);
    appendLearnerObservation(f.store,f.owner,{idempotencyKey:'correction-replay-source',assessmentGroupId:'original-session',identity:{competencyId:'round:behavioral',itemId:'saved-turn-item',difficultyId:'behavioral:applied'},sourceKind:'candidate-answer',sourceIds:[saved.id,'saved-turn'],candidateResponse:'We restored the service.',candidateQuote:'We restored the service.',assistance:'unknown',uncertainty:'none',evaluation:{status:'assessed',outcome:'demonstrated',evaluator:'codex:fixture',modelVersion:'fixture',rubricVersion:'interview-v1'},at:'2026-12-01'});
    const first=await f.call('PUT','/api/practice/corrections',{interviewId:saved.id,turnId:'saved-turn',text:'I isolated the failing dependency.'});
    assert.equal(first.statusCode,200,first.body);
    const afterFirst=f.store.list(f.owner,'learner-observations').length;
    const replay=await f.call('PUT','/api/practice/corrections',{interviewId:saved.id,turnId:'saved-turn',text:'I isolated the failing dependency.'});
    assert.equal(replay.statusCode,200,replay.body);
    assert.equal(f.store.list(f.owner,'learner-observations').length,afterFirst,'Repeating the same correction adds no duplicate source evidence.');
    const revised=await f.call('PUT','/api/practice/corrections',{interviewId:saved.id,turnId:'saved-turn',text:'I rolled back the change and verified recovery.'});
    assert.equal(revised.statusCode,200,revised.body);
    assert.equal(revised.json().text,'I rolled back the change and verified recovery.');
    assert.equal(f.store.list(f.owner,'learner-observations').length,afterFirst+1,'A corrected revision is appended without duplicating prior correction records.');
    const current=(await f.call('GET',`/api/interviews/${saved.id}`)).json();
    assert.equal(current.turns[0].answer,'I rolled back the change and verified recovery.');
    assert.equal((await f.call('GET','/api/learner-evidence')).json().state.competencies[0].mastery,'not-established');
  } finally { await f.close(); }
});

test('delivery cues stay local to each turn, detect first-person case-insensitively, and quote the trigger', async () => {
  const f = await fixture();
  try {
    const saved=interview();
    const trigger='we restored the service';
    saved.turns=[
      {...saved.turns[0]!,id:'late-team-action',answer:`${'context '.repeat(75)}${trigger} after a careful review.`},
      {...saved.turns[0]!,id:'ordinary-answer',answer:'The request timed out, so the caller reconciles the stable key before trying again.'},
      {...saved.turns[0]!,id:'lowercase-first-person',answer:'We deployed the fix and i owned the rollback decision.'},
    ];
    f.store.put(f.owner,'interviews',saved.id,saved);
    const response=await deliveryRequest(f, saved.id);
    assert.equal(response.statusCode,200,response.body);
    const suggestions=response.json().suggestions;
    assert.ok(suggestions.some((item:{turnId:string;observation:string})=>item.turnId==='ordinary-answer'&&/review whether the listener/.test(item.observation)), 'A previous turn cue must not suppress this turn’s neutral structure prompt.');
    assert.ok(suggestions.some((item:{turnId:string;quote:string;observation:string})=>item.turnId==='late-team-action'&&item.quote.includes(trigger)&&/team action/.test(item.observation)), 'The quote must include a team-action cue even when it appears late in the answer.');
    assert.ok(!suggestions.some((item:{turnId:string;observation:string})=>item.turnId==='lowercase-first-person'&&/team action/.test(item.observation)), 'A lowercase first-person statement counts as naming the candidate’s action.');
  } finally { await f.close(); }
});

test('outcomes require explicit consent and enforce idempotent event keys', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.call('POST', '/api/practice/outcomes', outcome)).statusCode, 409);
    assert.equal((await f.call('PUT', '/api/practice/consent', { enabled: true })).statusCode, 200);
    const saved = await f.call('POST', '/api/practice/outcomes', outcome);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().source, 'candidate-reported');
    assert.deepEqual((await f.call('POST', '/api/practice/outcomes', outcome)).json(), saved.json());
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...outcome, score: 99 })).statusCode, 409);
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...outcome, idempotencyKey: 'other', sessionId: 'other-owner-session' })).statusCode, 404);
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...outcome, idempotencyKey: 'empty-reference', sessionId: ' ' })).statusCode, 404, 'An explicitly supplied blank reference is not an unlinked event.');
    await f.call('PUT', '/api/practice/consent', { enabled: false });
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...outcome, idempotencyKey: 'later' })).statusCode, 409);
    assert.equal((await f.call('GET', '/api/practice')).json().outcomes.length, 1);
    assert.deepEqual((await f.call('GET', '/api/learning-plan')).json().signals, [], 'Candidate-reported research outcomes cannot create assessed competence.');
    await f.call('DELETE', '/api/practice/outcomes');
    const removed = (await f.call('GET', '/api/practice')).json();
    assert.deepEqual(removed.outcomes, []);
    assert.equal(removed.consent, undefined);
  } finally { await f.close(); }
});

test('referenced interview outcomes must match one current assessment without changing self-reported minutes or usefulness', async () => {
  const f = await fixture();
  try {
    const saved = interview();
    f.store.put(f.owner, 'profile', 'main', saved.profileSnapshot);
    f.store.put(f.owner, 'interviews', saved.id, saved);
    await f.call('PUT', '/api/practice/consent', { enabled: true });
    const itemId = `interview-item-${createHash('sha256').update(saved.turns[0]!.question).digest('hex').slice(0,32)}`;
    const linked = { ...outcome, sessionId: saved.id, competencyId: 'round:behavioral', itemId, assistance: 'unknown', score: 70, evaluator: 'codex:unresolved-default', rubricVersion: 'interview-v1', activeMinutes: 23, usefulness: 4 };
    for (const patch of [{ competencyId: 'backend.idempotency.v1' }, { itemId: 'different-item' }, { score: 99 }, { rubricVersion: 'invented-rubric' }, { evaluator: 'invented-evaluator' }, { assistance: 'none' }]) {
      const response = await f.call('POST', '/api/practice/outcomes', { ...linked, ...patch });
      assert.equal(response.statusCode, 409, JSON.stringify(patch));
    }
    assert.equal((await f.call('GET', '/api/practice')).json().outcomes.length, 0);
    const recorded = await f.call('POST', '/api/practice/outcomes', linked);
    assert.equal(recorded.statusCode, 200, recorded.body);
    assert.equal(recorded.json().activeMinutes, 23);
    assert.equal(recorded.json().usefulness, 4);
    assert.equal(recorded.json().source, 'candidate-reported');
    assert.deepEqual((await f.call('POST', '/api/practice/outcomes', linked)).json(), recorded.json());
    await f.call('PUT', '/api/practice/corrections', { interviewId: saved.id, turnId: 'saved-turn', text: 'I corrected my account of the event.' });
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'corrected-source' })).statusCode, 409);
    assert.equal((await f.call('POST', '/api/practice/outcomes', linked)).statusCode, 409, 'Replay cannot bypass an invalidated assessment reference.');
  } finally { await f.close(); }
});

test('recall outcome references preserve recorded assistance and reject corrected or stale assessments', async () => {
  const f = await fixture({ generate: async input => {
    const answer = input.turns[0]!.answer!;
    const dimensions = (input.assessmentContext!.rubric as { dimensions: { id: string }[] }).dimensions;
    const evidence = [{ quote: answer, observation: 'Candidate described a durable key.' }];
    return { question: '', done: true, assessment: { status: 'assessed', score: 99, confidence: 'medium', evidence, dimensionScores: dimensions.map(dimension => ({ dimensionId: dimension.id, level: 2, evidence })), strengths: [], improvements: [], nextExercise: 'Test recovery.', rubricVersion: 'anchored-v1' } };
  } });
  try {
    const profile = { ...defaultProfile, name: 'Outcome Candidate', role: 'Backend engineer', targetDate: '2027-06-01', weeklyHours: 5, confirmed: true };
    assert.equal((await f.call('PUT', '/api/profile', profile)).statusCode, 200);
    await f.call('PUT', '/api/practice/consent', { enabled: true });
    const created = await f.call('POST', '/api/retrieval', { requestId: 'outcome-reference', competencyId: outcome.competencyId });
    assert.equal(created.statusCode, 200, created.body);
    const answer = 'I persist the stable key before dispatch.';
    const assessed = await f.call('POST', `/api/retrieval/${created.json().id}/answer`, { provider: 'codex', model: 'local-fixture', answer, assistance: 'hint', transcriptionQuality: 'clear' });
    assert.equal(assessed.json().status, 'assessed', assessed.body);
    const check = assessed.json();
    const linked = { ...outcome, sessionId: check.id, itemId: check.itemId, assistance: 'hint', score: check.assessment.score, rubricVersion: check.assessment.rubricVersion, evaluator: check.evaluator };
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, assistance: 'none' })).statusCode, 409);
    const valid = await f.call('POST', '/api/practice/outcomes', linked);
    assert.equal(valid.statusCode, 200, valid.body);
    const { score, evaluator, rubricVersion, itemId, ...minimal } = linked;
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...minimal, idempotencyKey: 'optional-metadata' })).statusCode, 200, 'Optional metadata need not be invented to reference a valid check.');
    await f.call('PUT', `/api/retrieval/${check.id}/correction`, { answer: 'I corrected the retry boundary.' });
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'after-correction' })).statusCode, 409);
    const reassessed = await f.call('POST', `/api/retrieval/${check.id}/answer`, { provider: 'codex', model: 'local-fixture', answer: 'I corrected the retry boundary.', assistance: 'hint', transcriptionQuality: 'corrected' });
    assert.equal(reassessed.json().status, 'assessed');
    await f.call('PUT', '/api/profile', { ...profile, goal: 'A newly confirmed goal' });
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'stale-goal' })).statusCode, 409);
  } finally { await f.close(); }
});

test('source-derived measurements require consent and retain only current supported observed assessment evidence', async () => {
  const f = await fixture();
  try {
    const profile = { ...defaultProfile, name: 'Measurement Candidate', role: 'Backend engineer', goal: 'Explain durable retry boundaries', confirmed: true, targetDate: '2027-06-01', weeklyHours: 5 };
    f.store.put(f.owner, 'profile', 'main', profile);
    const interviewWithTiming = interview();
    interviewWithTiming.profileSnapshot = profile;
    interviewWithTiming.turns = [
      { ...interviewWithTiming.turns[0]!, answerElapsedSeconds: 30 },
      { id: 'second-turn', question: 'What changes after an unknown outcome?', answer: 'I reconcile the same request key.', at: '2026-12-02T00:00:00.000Z', answerElapsedSeconds: 150, assessment: { status: 'assessed', score: 82, strengths: [], improvements: [], evidence: [{ quote: 'I reconcile the same request key.', observation: 'A direct answer quote supports this row.' }], nextExercise: '', rubricVersion: 'interview-v1' } },
    ];
    f.store.put(f.owner, 'interviews', interviewWithTiming.id, interviewWithTiming);
    const assessment = { status: 'assessed' as const, score: 68, strengths: [], improvements: [], evidence: [{ quote: 'I persist one stable key.', observation: 'A direct answer quote supports this row.' }], nextExercise: '', rubricVersion: 'diagnostic-v1' };
    const makeCheck = (id: string, patch: Partial<RecallCheck> = {}): RecallCheck => ({
      id, requestId: id, goalFingerprint: goalFingerprint(profile), purpose: 'retrieval', competencyId: 'backend.idempotency.v1', itemId: `item-${id}`,
      question: 'How would you make a retry safe?', createdAt: '2026-12-01T00:00:00.000Z', notBeforeAt: '2026-12-01T00:00:00.000Z',
      assessmentGroupId: 'retrieval-day:2026-12-01', answer: 'I persist one stable key.', assistance: 'hint', transcriptionQuality: 'clear', status: 'assessed',
      assessment, evaluator: 'codex:local-fixture', attemptedAt: '2026-12-03T00:00:00.000Z', nextReviewAt: '2026-12-10T00:00:00.000Z',
      exposure: 'unseen-bank-item', delay: 'delayed', previousCheckId: 'previous-check', ...patch,
    });
    const previous = makeCheck('previous-check', { attemptedAt: '2026-12-01T00:00:00.000Z', status: 'not_assessed', assessment: undefined, learnerObservationId: undefined });
    const current = makeCheck('current-check', { learnerObservationId: 'current-observation' });
    f.store.put(f.owner, 'recall-checks', previous.id, previous);
    f.store.put(f.owner, 'recall-checks', current.id, current);
    f.store.put(f.owner, 'recall-checks', 'uncertain-check', makeCheck('uncertain-check', { transcriptionQuality: 'uncertain' }));
    f.store.put(f.owner, 'recall-checks', 'stale-check', makeCheck('stale-check', { goalFingerprint: 'stale-goal-fingerprint' }));
    f.store.put(f.owner, 'recall-checks', 'superseded-check', makeCheck('superseded-check', { learnerObservationId: 'superseded-observation' }));
    f.store.put(f.owner, 'learner-observations', 'correction-observation', { supersedesObservationIds: ['superseded-observation'] });
    f.store.put(f.owner, 'interviews', 'incomplete-exam', { ...interviewWithTiming, id: 'incomplete-exam', status: 'active', mode: 'exam' });

    assert.equal((await f.call('GET', '/api/practice/measurements')).statusCode, 409, 'Measurement read requires explicit opt-in.');
    await f.call('PUT', '/api/practice/consent', { enabled: false });
    assert.equal((await f.call('GET', '/api/practice/measurements')).statusCode, 409, 'Disabled consent blocks measurement reads.');
    await f.call('PUT', '/api/practice/consent', { enabled: true });
    const response = await f.call('GET', '/api/practice/measurements');
    assert.equal(response.statusCode, 200, response.body);
    const result = response.json();
    assert.equal(result.version, 'source-measurements-v1');
    assert.equal(result.studyEvidence, false);
    assert.match(result.note, /not validated learning outcomes or study evidence/);
    assert.equal(result.rows.length, 3, 'Only the two directly evidenced interview answers and current clear retrieval check remain.');
    const interviewRow = result.rows.find((row: { sourceKind: string; turnId?: string }) => row.sourceKind === 'interview' && row.turnId === 'second-turn');
    assert.equal(interviewRow.score, 82);
    assert.equal(interviewRow.exposure, 'unknown');
    assert.equal(interviewRow.assistance, 'unknown');
    assert.equal(interviewRow.actualDelaySeconds, 120);
    assert.equal(interviewRow.delay, 'immediate');
    const checkRow = result.rows.find((row: { sourceKind: string }) => row.sourceKind === 'recall-check');
    assert.equal(checkRow.sessionId, 'current-check');
    assert.equal(checkRow.assistance, 'hint', 'Assisted evidence stays identified as assisted.');
    assert.equal(checkRow.exposure, 'unseen-bank-item');
    assert.equal(checkRow.delay, 'delayed');
    assert.equal(checkRow.actualDelaySeconds, 172800);
    assert.ok(!('mastery' in checkRow) && !('independent' in checkRow), 'A score row does not make a mastery claim.');
    assert.equal((await f.call('GET', '/api/practice')).json().outcomes.length, 0, 'Read-only derived rows do not create candidate-reported outcomes.');
    f.store.put(f.owner, 'corrections', 'correction-source-row', { id: 'correction-source-row', interviewId: interviewWithTiming.id, turnId: 'saved-turn', text: 'I corrected this answer transcript.', updatedAt: '2026-12-04T00:00:00.000Z', invalidatesAssessment: true });
    const afterCorrection = await f.call('GET', '/api/practice/measurements');
    assert.ok(!afterCorrection.json().rows.some((row: { turnId?: string }) => row.turnId === 'saved-turn'), 'A corrected transcript removes the superseded score row.');
    assert.equal(afterCorrection.json().rows.length, 2);
    const changedGoal = await f.call('PUT', '/api/profile', { ...profile, goal: 'A different confirmed target' });
    assert.equal(changedGoal.statusCode, 200, changedGoal.body);
    assert.deepEqual((await f.call('GET', '/api/practice/measurements')).json().rows, [], 'A changed goal invalidates old interview and check rows.');
  } finally { await f.close(); }
});

test('outcome references cannot combine fields from separate turns or expose an unfinished exam', async () => {
  const f = await fixture();
  try {
    const saved = interview();
    f.store.put(f.owner, 'profile', 'main', saved.profileSnapshot);
    saved.mode = 'exam';
    saved.turns.push({ ...structuredClone(saved.turns[0]!), id: 'second-turn', question: 'A separate question', assessment: { ...saved.turns[0]!.assessment!, score: 90, rubricVersion: 'second-rubric' } });
    f.store.put(f.owner, 'interviews', saved.id, saved);
    await f.call('PUT', '/api/practice/consent', { enabled: true });
    const linked = { ...outcome, sessionId: saved.id, competencyId: 'round:behavioral', assistance: 'none', itemId: undefined, score: 70, rubricVersion: 'second-rubric' };
    assert.equal((await f.call('POST', '/api/practice/outcomes', linked)).statusCode, 409);
    saved.status = 'active';
    f.store.put(f.owner, 'interviews', saved.id, saved);
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, rubricVersion: 'interview-v1' })).statusCode, 409);
    f.store.put('foreign-owner', 'interviews', 'foreign-interview', interview());
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, sessionId: 'foreign-interview' })).statusCode, 404);
  } finally { await f.close(); }
});

test('completed interview outcome references reject a changed goal while preserving historical events', async () => {
  const f = await fixture();
  try {
    const profile = { ...defaultProfile, name: 'Outcome Candidate', role: 'Backend engineer', goal: 'Explain reliable recovery', targetDate: '2027-06-01', weeklyHours: 5, confirmed: true };
    assert.equal((await f.call('PUT', '/api/profile', profile)).statusCode, 200);
    const saved = { ...interview(), profileSnapshot: profile };
    f.store.put(f.owner, 'interviews', saved.id, saved);
    await f.call('PUT', '/api/practice/consent', { enabled: true });
    const linked = { ...outcome, sessionId: saved.id, competencyId: 'round:behavioral', itemId: undefined, assistance: 'unknown', score: 70 };
    const recorded = await f.call('POST', '/api/practice/outcomes', linked);
    assert.equal(recorded.statusCode, 200, recorded.body);
    assert.equal((await f.call('PUT', '/api/profile', { ...profile, name: 'Updated Candidate Name' })).statusCode, 200);
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'same-goal' })).statusCode, 200, 'Changing non-target profile data does not invalidate the assessment.');
    assert.equal((await f.call('PUT', '/api/profile', { ...profile, goal: 'Design database transaction isolation' })).statusCode, 200);
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'changed-goal' })).statusCode, 409);
    assert.equal((await f.call('POST', '/api/practice/outcomes', linked)).statusCode, 409, 'Replay cannot bypass a changed goal.');
    assert.equal((await f.call('GET', '/api/practice')).json().outcomes.length, 2, 'Previously recorded events remain historical provenance.');
    f.store.delete(f.owner, 'profile', 'main');
    assert.equal((await f.call('POST', '/api/practice/outcomes', { ...linked, idempotencyKey: 'missing-profile' })).statusCode, 409);
  } finally { await f.close(); }
});

test('encrypted backup retains practice provenance and requires fresh outcome consent after restore', async () => {
  const source = await fixture(), target = await fixture();
  try {
    source.store.put(source.owner, 'interviews', 'saved-interview', interview());
    for (const response of [
      await source.call('POST', '/api/practice/artifacts', artifactInput),
      await source.call('PUT', '/api/practice/stories', { ...story, confirmed: true }),
      await source.call('PUT', '/api/practice/consent', { enabled: true }),
      await source.call('POST', '/api/practice/outcomes', outcome),
      await source.call('PUT', '/api/practice/corrections', { interviewId: 'saved-interview', turnId: 'saved-turn', text: 'I isolated the failing dependency.' }),
      await deliveryRequest(source, 'saved-interview'),
    ]) assert.equal(response.statusCode, 200, response.body);
    const passphrase = 'practice backup recovery phrase';
    const exported = await source.call('POST', '/api/export', { passphrase });
    assert.equal(exported.statusCode, 200, exported.body);
    assert.equal(JSON.stringify(exported.json()).includes(story.situation), false);
    const restored = await target.call('POST', '/api/import', { passphrase, backup: exported.json() });
    assert.equal(restored.statusCode, 200, restored.body);
    const original = (await source.call('GET', '/api/practice')).json(), copy = (await target.call('GET', '/api/practice')).json();
    for (const field of ['artifacts', 'stories', 'outcomes', 'delivery', 'corrections']) assert.deepEqual(copy[field], original[field], field);
    assert.equal(copy.consent.enabled, false);
    const originalSource = target.store.get<Interview>(target.owner, 'interviews', 'saved-interview')!;
    assert.equal(originalSource.turns[0]!.answer, 'We restored the service.');
    assert.equal(originalSource.turns[0]!.assessment?.score, 70);
    const currentView = (await target.call('GET', '/api/interviews/saved-interview')).json();
    assert.equal(currentView.turns[0].answer, 'I isolated the failing dependency.');
    assert.notEqual(currentView.turns[0].assessment?.status, 'assessed');
    assert.equal(currentView.turns[0].assessment?.score, undefined);
    assert.equal((await target.call('POST', '/api/practice/outcomes', { ...outcome, idempotencyKey: 'after-restore' })).statusCode, 409);
    assert.equal((await target.call('DELETE', '/api/data')).statusCode, 200);
    const cleared = (await target.call('GET', '/api/practice')).json();
    for (const field of ['artifacts', 'stories', 'delivery', 'outcomes', 'corrections']) assert.deepEqual(cleared[field], [], field);
    assert.equal(cleared.consent, undefined);
  } finally { await source.close(); await target.close(); }
});

test('historical browser checks survive curriculum changes and restore while new submissions require the current suite', async () => {
  const { createArtifactRevision, recordArtifactCheck, exportPracticeState, importPracticeState, artifactCheckFreshness } = await import('../server/practice.js');
  const store = new VaultStore(':memory:', Buffer.alloc(32, 53));
  const task = curriculum.find(item=>item.tests)!;
  const original = task.tests!;
  try {
    const artifact = createArtifactRevision(store,'old',{taskId:task.id,kind:'code',content:{code:'return 1;'}});
    const oldVersion = `browser-${createHash('sha256').update(original).digest('hex').slice(0,20)}`;
    const checked=recordArtifactCheck(store,'old',artifact.id,{testVersion:oldVersion,environment:'browser-reported',results:[{name:'fixture check',passed:true}]});
    task.tests=original+'\n// synthetic suite revision';
    const saved=exportPracticeState(store,'old');
    assert.equal(artifactCheckFreshness(task.id,checked.checks[0]),'stale');
    importPracticeState(store,'restored',saved);
    assert.deepEqual(exportPracticeState(store,'restored').artifacts[0],checked);
    assert.throws(()=>recordArtifactCheck(store,'restored',artifact.id,{testVersion:oldVersion,environment:'browser-reported',results:[]}),/Test version/);
    const forged=structuredClone(saved);forged.artifacts[0].checks[0].results[0].passed=false;
    assert.equal(practiceStateSchema.safeParse(forged).success,false,'Historical evidence still requires its exact check id.');
    assert.equal(artifactCheckFreshness(task.id,{testVersion:'angular-rxjs-v1:sha256:'+'a'.repeat(64),environment:'restricted-container'}),'unverified');
  } finally { task.tests=original;store.close(); }
});

test('practice response exposes current browser versions without adding them to encrypted state', async () => {
  const f=await fixture();
  try {
    const response=await f.call('GET','/api/practice');
    assert.equal(response.statusCode,200);
    const state=response.json();
    assert.equal(state.browserTestVersions[artifactInput.taskId],browserVersion);
    const {browserTestVersions:versions,...encryptedState}=state;
    assert.ok(Object.values(versions).every(version=>/^browser-[a-f0-9]{20}$/.test(String(version))));
    assert.equal(practiceStateSchema.safeParse(encryptedState).success,true);
    assert.equal(practiceStateSchema.safeParse(state).success,false);
  } finally {await f.close();}
});

test('delivery requires explicit adequate recognition and consent for the exact current source', async () => {
  const f = await fixture();
  try {
    const saved = interview();
    f.store.put(f.owner, 'interviews', saved.id, saved);
    const before = f.store.get(f.owner, 'interviews', saved.id);
    const review = await f.call('GET', `/api/practice/delivery/${saved.id}/source`);
    assert.equal(review.statusCode, 200, review.body);
    assert.deepEqual(review.json().sources, [{turnId:'saved-turn', text:'We restored the service.'}]);
    assert.deepEqual(f.store.list(f.owner, 'delivery'), [], 'Review alone generates nothing.');
    const valid = {interviewId:saved.id, sourceHash:review.json().sourceHash, recognitionQuality:'adequate', consent:true};
    for (const payload of [
      {interviewId:saved.id}, {...valid, recognitionQuality:undefined}, {...valid, recognitionQuality:'uncertain'},
      {...valid, consent:false}, {...valid, consent:undefined}, {...valid, sourceHash:undefined},
    ]) assert.equal((await f.call('POST','/api/practice/delivery',payload)).statusCode,400);
    assert.equal((await f.call('POST','/api/practice/delivery',{...valid,sourceHash:'0'.repeat(64)})).statusCode,409);
    assert.deepEqual(f.store.list(f.owner, 'delivery'), []);
    const accepted = await f.call('POST','/api/practice/delivery',valid);
    assert.equal(accepted.statusCode,200,accepted.body);
    assert.equal(accepted.json().metrics.sourceHash,valid.sourceHash);
    assert.equal(accepted.json().metrics.enabled,true);
    assert.deepEqual(f.store.get(f.owner,'interviews',saved.id),before,'Coaching cannot change assessment scores.');
    assert.deepEqual(f.store.list(f.owner,'learner-observations'),[],'Coaching cannot establish mastery.');
    await f.call('PUT','/api/practice/corrections',{interviewId:saved.id,turnId:'saved-turn',text:'I owned the recovery.'});
    assert.deepEqual(f.store.list(f.owner,'delivery'),[],'Corrections invalidate saved coaching.');
    assert.equal((await f.call('POST','/api/practice/delivery',valid)).statusCode,409);
    const updated=(await f.call('GET',`/api/practice/delivery/${saved.id}/source`)).json();
    assert.notEqual(updated.sourceHash,valid.sourceHash);
    assert.equal(updated.sources[0].text,'I owned the recovery.');
    assert.equal((await deliveryRequest(f,saved.id)).statusCode,200);
  } finally { await f.close(); }
});
