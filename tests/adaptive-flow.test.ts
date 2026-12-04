import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { CoachingInput, CoachingResult, GenerateTurnInput } from '../server/providers.js';
import type { Assessment, LearningTask, ModelResult, Profile } from '../shared/types.js';
import { curriculum } from '../shared/curriculum.js';

// Every model used by this suite is deterministic test data, never real inference.
const openingQuestion = 'Deterministic fixture: how would you verify cancellation in your own service?';
const nextQuestion = 'Deterministic fixture: which failure would you reproduce next?';
const request = { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 };
const unassessed = (reason = 'No candidate answer has been provided.'): Assessment => ({ status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason });
const opening = (): ModelResult => ({ question: openingQuestion, assessment: unassessed(), done: false });
const assessed = (answer: string, done = false): ModelResult => ({ question: done ? '' : nextQuestion, done, assessment: { status: 'assessed', score: 77, confidence: 'medium', strengths: ['Names a concrete test boundary.'], improvements: ['Explain the failure path.'], evidence: [{ quote: answer, observation: 'Exact candidate answer in this deterministic fixture.' }], nextExercise: 'Reproduce a delayed response and verify cancellation.', rubricVersion: 'interview-v1' } });
const deterministicGenerate = async (input: GenerateTurnInput): Promise<ModelResult> => input.turns.length ? assessed(input.turns.at(-1)?.answer ?? '') : opening();
const task = (title: string) => ({ title, skill: 'Cancellation', instruction: `Explain and test ${title}.`, durationMinutes: 15 });
const coaching = (suffix = 'one'): CoachingResult => ({ reply: `Deterministic tutor reply ${suffix}: explain your cancellation boundary.`, profileSuggestions: { role: 'Backend engineer', stack: ['Node.js'], goal: 'Explain cancellation clearly' }, tasks: [task(`Cancellation drill ${suffix}`)] });

// Literal pre-adaptive default from HEAD:shared/seed.ts. This deliberately does
// not import the new default: migration must recognize the exact old record.
const legacyDefaultProfile: Profile = {
  name: 'Mujthaba', role: 'Senior / Lead Frontend Engineer', experience: '8+ years', employer: 'BASF, Kuala Lumpur', location: 'Kuala Lumpur, Malaysia',
  stack: ['Angular', 'TypeScript', 'JavaScript', 'Node.js', 'Java / Spring', 'SQL'], markets: ['Kuala Lumpur', 'Germany (English-speaking)'],
  goal: 'Senior Angular-first roles with full-stack capability; explain decisions and own implementations confidently.',
  targetDate: '2027-04-01', weeklyHours: 5, gaps: ['Backend internals', 'Trade-off explanations', 'Practical DSA'],
  projects: ['BASF Angular frontend development', 'Payments and installment card binding', 'Insurance payment recovery', 'Java to Angular / Spring modernization'], confirmed: false,
};

async function fixture(options: Partial<AppOptions> = {}) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 21));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false, generate: deterministicGenerate, coach: async () => coaching(), ...options });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  assert.equal(login.statusCode, 200);
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const get = async (url: string) => (await app.inject({ url, headers })).json();
  const saveProfile = async (patch: Partial<Profile> = {}) => {
    const current = await get('/api/profile');
    const result = await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...current, name: 'Deterministic QA Candidate', role: 'Backend engineer', experience: '3 years', targetDate: '2027-06-01', weeklyHours: 5, confirmed: true, ...patch } });
    assert.equal(result.statusCode, 200, result.body);
    return result.json();
  };
  const start = async (patch: Record<string, unknown> = {}) => {
    const result = await app.inject({ method: 'POST', url: '/api/interviews', headers, payload: { ...request, ...patch } });
    assert.equal(result.statusCode, 200, result.body);
    return result.json();
  };
  const coach = async (message: string) => app.inject({ method: 'POST', url: '/api/coach', headers, payload: { provider: 'codex', message } });
  return { app, store, headers, get, saveProfile, start, coach, owner: login.json().user.id as string, close: async () => { await app.close(); store.close(); } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}
const waitFor = async (promise: Promise<unknown>) => Promise.race([promise, new Promise<never>((_, reject) => { const timer = setTimeout(() => reject(new Error('Deterministic provider was not invoked within 2 seconds.')), 2_000); timer.unref(); })]);

test('adaptive onboarding starts blank without seeded tasks, recommendations, or evidence', async () => {
  const f = await fixture();
  try {
    const profile = await f.get('/api/profile');
    for (const field of ['name', 'role', 'experience', 'employer', 'location', 'goal', 'targetDate']) assert.equal(profile[field], '', field);
    for (const field of ['stack', 'markets', 'gaps', 'projects']) assert.deepEqual(profile[field], [], field);
    assert.equal(profile.confirmed, false);
    assert.deepEqual(await f.get('/api/tasks'), []);
    const plan = await f.get('/api/learning-plan');
    assert.deepEqual(plan.recommended, []);
    assert.deepEqual(plan.coachMessages, []);
    assert.deepEqual(plan.signals, []);
    assert.deepEqual(plan.schedule, [], 'Blank onboarding never invents a fixed drill schedule.');
    assert.equal(plan.completedInterviews, 0);
    assert.equal(plan.independentInterviews, 0);
    const blocked = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: request });
    assert.equal(blocked.statusCode, 409, 'An unconfirmed profile cannot start an interview.');
    assert.deepEqual(await f.get('/api/interviews'), []);
  } finally { await f.close(); }
});

test('legacy profile migration clears only the complete untouched unconfirmed fingerprint', async () => {
  const f = await fixture();
  try {
    f.store.put(f.owner, 'profile', 'main', structuredClone(legacyDefaultProfile));
    const migrated = await f.get('/api/profile');
    assert.equal(migrated.name, '');
    assert.equal(migrated.role, '');
    assert.equal(migrated.confirmed, false);
    assert.deepEqual(migrated.stack, []);
    assert.deepEqual(migrated.projects, []);
    assert.equal(f.store.get(f.owner, 'profile', 'main'), undefined, 'An untouched bundled default is removed instead of being recreated.');
    assert.deepEqual(await f.get('/api/profile'), migrated, 'Repeated reads are stable.');

    for (const [key, value] of Object.entries(legacyDefaultProfile)) {
      const customized = { ...structuredClone(legacyDefaultProfile), [key]: Array.isArray(value) ? [...value, 'One custom entry'] : typeof value === 'number' ? value + 1 : typeof value === 'boolean' ? true : `${value} (customized)` };
      f.store.put(f.owner, 'profile', 'main', customized);
      assert.deepEqual(await f.get('/api/profile'), customized, `A single changed ${key} must preserve the entire saved profile.`);
    }
    const extraField = { ...structuredClone(legacyDefaultProfile), company: '' };
    f.store.put(f.owner, 'profile', 'main', extraField);
    assert.deepEqual(await f.get('/api/profile'), extraField, 'An additional saved field prevents an exact fingerprint match.');
  } finally { await f.close(); }
});

test('legacy task migration removes untouched curriculum assignments and preserves user work', async () => {
  const f = await fixture();
  try {
    const legacyTasks: LearningTask[] = curriculum.slice(0, 5).map(exercise => ({ id: exercise.id, title: exercise.title, skill: exercise.skill, instruction: `${exercise.prompt}\n\nDeliverable: ${exercise.deliverable}`, sourceUrl: exercise.sourceUrl, durationMinutes: exercise.minutes, completed: false, dueAt: '2026-01-01T00:00:00.000Z' }));
    legacyTasks[1]!.completed = true;
    legacyTasks[2]!.answer = 'Previously saved candidate work must survive migration.';
    legacyTasks[3]!.source = 'library';
    legacyTasks[4]!.instruction += '\nA customized instruction must be preserved.';
    f.store.transaction(() => {
      legacyTasks.forEach(entry => f.store.put(f.owner, 'tasks', entry.id, entry));
      f.store.put(f.owner, 'meta', 'tasksInitialized', true);
    });
    const saved: LearningTask[] = await f.get('/api/tasks');
    assert.equal(saved.some(entry => entry.id === legacyTasks[0]!.id), false);
    assert.equal(f.store.get(f.owner, 'tasks', legacyTasks[0]!.id), undefined);
    for (const preserved of legacyTasks.slice(1)) assert.deepEqual(saved.find(entry => entry.id === preserved.id), preserved);
    assert.deepEqual(await f.get('/api/tasks'), saved, 'Migration is stable on subsequent task loads.');
  } finally { await f.close(); }
});

test('learning schedule follows outstanding task durations and task saves update their timestamp', async () => {
  const f = await fixture();
  try {
    await f.saveProfile();
    const dueAt = '2026-01-01T00:00:00.000Z';
    const assignments: LearningTask[] = [
      { id: 'schedule-short', ...task('Specific short exercise'), durationMinutes: 7, completed: false, dueAt, updatedAt: dueAt, source: 'library' },
      { id: 'schedule-long', ...task('Specific long exercise'), durationMinutes: 43, completed: false, dueAt: '2026-01-02T00:00:00.000Z', updatedAt: dueAt, source: 'library' },
      { id: 'schedule-completed', ...task('Already completed exercise'), durationMinutes: 99, completed: true, dueAt, source: 'library' },
    ];
    assignments.forEach(entry => f.store.put(f.owner, 'tasks', entry.id, entry));
    const plan = await f.get('/api/learning-plan');
    assert.deepEqual(plan.schedule, [
      { title: 'Specific short exercise', count: 1, minutesEach: 7 },
      { title: 'Specific long exercise', count: 1, minutesEach: 43 },
    ]);
    assert.deepEqual(plan.schedule, plan.outstanding.map((entry: LearningTask) => ({ title: entry.title, count: 1, minutesEach: entry.durationMinutes })));
    const beforeSave = Date.now();
    const updated = await f.app.inject({ method: 'PUT', url: '/api/tasks/schedule-short', headers: f.headers, payload: { answer: 'A saved explanation with evidence.', completed: true } });
    assert.equal(updated.statusCode, 200, updated.body);
    assert.ok(Date.parse(updated.json().updatedAt) >= beforeSave, 'Saving work writes a fresh task timestamp.');
    assert.ok(Date.parse(updated.json().updatedAt) <= Date.now());
    const saved: LearningTask[] = await f.get('/api/tasks');
    assert.deepEqual(saved.find(entry => entry.id === 'schedule-short'), updated.json());
    assert.deepEqual((await f.get('/api/learning-plan')).schedule, [{ title: 'Specific long exercise', count: 1, minutesEach: 43 }], 'Completed tasks leave the schedule.');
  } finally { await f.close(); }
});

test('opening and follow-up questions use the provider with profile, transcript, and recent history', async () => {
  const calls: GenerateTurnInput[] = [];
  const f = await fixture({ generate: async input => { calls.push(structuredClone({ ...input, signal: undefined })); return deterministicGenerate(input); } });
  try {
    await f.saveProfile({ role: 'Platform engineer', stack: ['Rust'], gaps: ['backpressure'] });
    const first = await f.start({ model: 'deterministic-fixture-model' });
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0]!.turns, []);
    assert.deepEqual(calls[0]!.recentHistory, []);
    assert.equal(calls[0]!.profile.role, 'Platform engineer');
    assert.deepEqual(calls[0]!.profile.stack, ['Rust']);
    assert.equal(calls[0]!.model, 'deterministic-fixture-model');
    assert.equal(first.turns[0].question, openingQuestion);
    assert.equal(first.turns[0].assessment, undefined, 'An opening question never earns an assessment.');
    assert.equal(first.status, 'active');
    const answer = 'I cancel the previous request and assert that a delayed response cannot win.';
    const turn = await f.app.inject({ method: 'POST', url: `/api/interviews/${first.id}/turn`, headers: f.headers, payload: { answer } });
    assert.equal(turn.statusCode, 200);
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.turns[0]!.question, openingQuestion);
    assert.equal(calls[1]!.turns[0]!.answer, answer);
    assert.equal(turn.json().interview.turns[1].question, nextQuestion);
    await f.start();
    assert.ok(calls[2]!.recentHistory?.some(session => session.questions.includes(openingQuestion)), 'A new interview receives actual prior questions.');
  } finally { await f.close(); }
});

test('provider failures and invalid opening output never save dummy sessions or tasks', async () => {
  const cases: [string, () => Promise<ModelResult>][] = [
    ['provider error', async () => { throw new Error('Deterministic unavailable-provider fixture'); }],
    ['empty opening', async () => ({ ...opening(), question: '  ' })],
    ['premature completion', async () => ({ ...opening(), done: true })],
    ['fabricated opening assessment', async () => assessed('No candidate answer exists')],
  ];
  for (const [label, generate] of cases) {
    const f = await fixture({ generate });
    try {
      await f.saveProfile();
      const response = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: request });
      assert.ok(response.statusCode >= 400, `${label}: ${response.statusCode} ${response.body}`);
      assert.deepEqual(await f.get('/api/interviews'), [], label);
      assert.deepEqual(await f.get('/api/tasks'), [], label);
    } finally { await f.close(); }
  }
});

test('concurrent starts are serialized and a profile change invalidates pending opening output', async () => {
  const entered = deferred<void>();
  const finish = deferred<ModelResult>();
  let calls = 0;
  const f = await fixture({ generate: async () => { calls++; entered.resolve(); return finish.promise; } });
  try {
    await f.saveProfile();
    const pending = f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: request }).then(response => response);
    await waitFor(entered.promise);
    const concurrent = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: request });
    assert.equal(concurrent.statusCode, 409);
    assert.equal(calls, 1);
    await f.saveProfile({ role: 'Changed platform role' });
    finish.resolve(opening());
    const stale = await pending;
    assert.ok(stale.statusCode >= 400, stale.body);
    assert.deepEqual(await f.get('/api/interviews'), []);
    assert.equal((await f.get('/api/profile')).role, 'Changed platform role');
  } finally { finish.resolve(opening()); await f.close(); }
});

test('honest not-assessed answers advance without invented scores or exercises', async () => {
  const f = await fixture({ generate: async input => input.turns.length ? { question: nextQuestion, done: false, assessment: unassessed('The answer does not contain enough evidence yet.') } : opening() });
  try {
    await f.saveProfile();
    const interview = await f.start();
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer: 'I am unsure.' } });
    assert.equal(response.statusCode, 200);
    const saved = response.json().interview;
    assert.equal(response.json().recoverableError, undefined);
    assert.equal(saved.turns[0].assessment.status, 'not_assessed');
    assert.equal(saved.turns[0].assessment.score, undefined);
    assert.match(saved.turns[0].assessment.reason, /not contain enough evidence/);
    assert.equal(saved.turns[1].question, nextQuestion);
    assert.deepEqual(await f.get('/api/tasks'), []);
  } finally { await f.close(); }
});

test('unsupported assessment quotes cannot create a score, task, or progress signal', async () => {
  const f = await fixture({ generate: async input => input.turns.length ? assessed('This quote was never said by the candidate.') : opening() });
  try {
    await f.saveProfile();
    const interview = await f.start();
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer: 'I do not know yet.' } });
    assert.equal(response.statusCode, 200);
    assert.ok(response.json().recoverableError);
    assert.equal(response.json().interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(response.json().interview.turns[0].assessment.score, undefined);
    assert.deepEqual(await f.get('/api/tasks'), []);
    assert.deepEqual((await f.get('/api/learning-plan')).signals, []);
  } finally { await f.close(); }
});

test('exam feedback stays private until completion, including tutor context', async () => {
  const contexts: CoachingInput[] = [];
  const f = await fixture({ coach: async input => { contexts.push(input); return coaching(); } });
  try {
    await f.saveProfile();
    const interview = await f.start({ mode: 'exam' });
    const answer = 'I use a delayed response test to prove the newer request wins.';
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer } });
    assert.equal(response.json().interview.turns[0].assessment, undefined);
    assert.equal((await f.get(`/api/interviews/${interview.id}`)).turns[0].assessment, undefined);
    assert.equal((await f.get('/api/interviews'))[0].assessment, undefined);
    assert.deepEqual(await f.get('/api/tasks'), []);
    assert.deepEqual((await f.get('/api/learning-plan')).signals, []);
    await f.coach('Explain cancellation without revealing my current exam feedback.');
    assert.ok(contexts.every(context => context.interviews.every(session => session.assessment === undefined)), 'Tutor context cannot disclose feedback from an unfinished exam.');
    const completed = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/complete`, headers: f.headers, payload: {} });
    assert.equal(completed.json().turns[0].assessment.score, 77);
    assert.ok((await f.get('/api/tasks')).some((entry: LearningTask) => entry.sessionId === interview.id));
    const plan = await f.get('/api/learning-plan');
    assert.equal(plan.completedInterviews, 1);
    assert.equal(plan.signals[0].latestScore, 77);
    assert.deepEqual(plan.signals[0].evidence, [answer]);
  } finally { await f.close(); }
});

test('tutor works before profile confirmation, persists dialogue, and leaves suggestions for review', async () => {
  const contexts: CoachingInput[] = [];
  const f = await fixture({ coach: async input => { contexts.push(structuredClone({ ...input, signal: undefined })); return coaching(String(contexts.length)); } });
  try {
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/coach', payload: { provider: 'codex', message: 'hello' } })).statusCode, 401);
    const original = await f.get('/api/profile');
    const first = await f.coach('I am a backend engineer learning Node.js cancellation.');
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().reply, coaching('1').reply);
    assert.equal(first.json().tasks.length, 1);
    assert.equal(first.json().tasks[0].source, 'coach');
    assert.ok(first.json().tasks[0].id);
    assert.deepEqual(first.json().messages.map((entry: { role: string }) => entry.role), ['user', 'assistant']);
    assert.deepEqual(await f.get('/api/profile'), original, 'A suggestion must never silently edit identity or confirm a profile.');
    assert.equal(contexts[0]!.profile.confirmed, false);
    assert.deepEqual(contexts[0]!.tasks, []);
    assert.deepEqual(contexts[0]!.interviews, []);
    await f.coach('Why does cancellation not always stop server work?');
    assert.ok(contexts[1]!.messages.some(entry => entry.role === 'user' && entry.content.includes('backend engineer')));
    assert.ok(contexts[1]!.messages.some(entry => entry.role === 'assistant' && entry.content === coaching('1').reply));
    const plan = await f.get('/api/learning-plan');
    assert.equal(plan.coachMessages.length, 4);
    assert.equal(plan.profileSuggestions.role, 'Backend engineer');
    assert.deepEqual(plan.profileSuggestions.stack, ['Node.js']);
    assert.deepEqual(await f.get('/api/profile'), original);
    await f.saveProfile();
    const confirmed = await f.get('/api/learning-plan');
    assert.deepEqual(confirmed.profileSuggestions, {}, 'A confirmed profile save clears stale pending proposals.');
    assert.deepEqual(confirmed.coachMessages, plan.coachMessages, 'Confirming a profile preserves the tutor conversation.');
  } finally { await f.close(); }
});

test('tutor applies only an exact, explicitly stated latest goal update and returns the confirmed profile', async () => {
  const message='My focus is to prepare for senior platform system-design interviews.';
  const f=await fixture({coach:async()=>({reply:'I updated your focus and kept the other profile detail for review.',profileSuggestions:{goal:'prepare for senior platform system-design interviews',role:'Staff platform engineer'},profileSuggestionSources:{goal:[message],role:[message]},tasks:[],planDecision:'keep'})});
  try{
    const original=await f.saveProfile({goal:'Prepare for backend interviews.'});
    const coached=await f.app.inject({method:'POST',url:'/api/coach',headers:f.headers,payload:{provider:'codex',message,requestId:'explicit-goal-update'}});
    assert.equal(coached.statusCode,200,coached.body);
    assert.deepEqual(coached.json().updatedProfile,{...original,goal:'prepare for senior platform system-design interviews'});
    assert.equal((await f.get('/api/profile')).goal,'prepare for senior platform system-design interviews');
    assert.equal((await f.get('/api/profile')).role,original.role,'A separate role suggestion is never applied with a goal update.');
    assert.deepEqual(coached.json().profileSuggestions,{role:'Staff platform engineer'});
    const pending=await f.get('/api/learning-plan');
    assert.deepEqual(pending.profileSuggestions,{role:'Staff platform engineer'});
    assert.equal(pending.profileSuggestionSources.goal,undefined,'The applied goal citation is removed with its pending suggestion.');
    const retry=await f.app.inject({method:'POST',url:'/api/coach',headers:f.headers,payload:{provider:'codex',message,requestId:'explicit-goal-update'}});
    assert.deepEqual(retry.json().updatedProfile,coached.json().updatedProfile,'An idempotent retry returns the original update result.');
    assert.equal((await f.get('/api/learning-plan')).coachMessages.length,2,'A retry does not duplicate the conversation.');
    const exported=await f.app.inject({method:'POST',url:'/api/export',headers:f.headers,payload:{passphrase:'adaptive fixture backup recovery phrase'}});
    assert.equal(exported.statusCode,200,exported.body,'A saved coach response containing updatedProfile remains exportable.');
  }finally{await f.close();}
});

test('goal suggestions stay reviewable unless exact evidence comes from an explicit latest-message update',async()=>{
  let mode:'statement'|'missing-citation'='statement';
  const f=await fixture({coach:async input=>({reply:'Let us keep working from your stated goal.',profileSuggestions:{goal:'preparing for senior platform interviews'},profileSuggestionSources:{goal:[mode==='missing-citation'?'Earlier message: My focus is preparing for senior platform interviews.':input.message]},tasks:[],planDecision:'keep'})});
  try{
    const original=await f.saveProfile({goal:'Prepare for backend interviews.'});
    const statement='I am interested in preparing for senior platform interviews.';
    const notAnUpdate=await f.app.inject({method:'POST',url:'/api/coach',headers:f.headers,payload:{provider:'codex',message:statement}});
    assert.equal(notAnUpdate.statusCode,200,notAnUpdate.body);
    assert.equal(notAnUpdate.json().updatedProfile,undefined,'Interest or preparation language alone does not replace the goal.');
    assert.equal((await f.get('/api/profile')).goal,original.goal);
    mode='missing-citation';
    const explicit='My focus is preparing for senior platform interviews.';
    const uncited=await f.app.inject({method:'POST',url:'/api/coach',headers:f.headers,payload:{provider:'codex',message:explicit}});
    assert.equal(uncited.statusCode,200,uncited.body);
    assert.equal(uncited.json().updatedProfile,undefined,'A cited earlier message cannot update the profile for a new turn.');
    assert.equal((await f.get('/api/profile')).goal,original.goal);
  }finally{await f.close();}
});

test('an explicit chat goal remains a proposal until the profile is confirmed',async()=>{
  const message='My goal is to prepare for senior platform interviews.';
  const f=await fixture({coach:async()=>({reply:'I saved your goal suggestion for profile review.',profileSuggestions:{goal:'prepare for senior platform interviews'},profileSuggestionSources:{goal:[message]},tasks:[],planDecision:'keep'})});
  try{
    const before=await f.get('/api/profile');
    const response=await f.app.inject({method:'POST',url:'/api/coach',headers:f.headers,payload:{provider:'codex',message}});
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().updatedProfile,undefined);
    assert.deepEqual(await f.get('/api/profile'),before);
    assert.equal((await f.get('/api/learning-plan')).profileSuggestions.goal,'prepare for senior platform interviews');
  }finally{await f.close();}
});

test('tutor receives saved interview and task work and preserves untouched coach assignments by default', async () => {
  const contexts: CoachingInput[] = [];
  const f = await fixture({ coach: async input => { contexts.push(input); return contexts.length === 1 ? { ...coaching(), tasks: [task('Completed drill'), task('Answered drill'), task('Pristine drill')] } : coaching('replacement'); } });
  try {
    await f.saveProfile();
    const interview = await f.start();
    const answer = 'I reproduce stale results by releasing the older response last.';
    await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer } });
    await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/complete`, headers: f.headers, payload: {} });
    const legacy: LearningTask = { id: 'legacy-saved-task', title: 'Legacy saved assignment', skill: 'Debugging', instruction: 'Preserve previously saved work.', durationMinutes: 20, completed: false, dueAt: '2026-01-01T00:00:00.000Z' };
    f.store.put(f.owner, 'tasks', legacy.id, legacy);
    await f.coach('Please build my next assignments from my interview.');
    const assigned = (await f.get('/api/tasks')).filter((entry: LearningTask) => entry.source === 'coach');
    const completed = assigned.find((entry: LearningTask) => entry.title === 'Completed drill');
    const answered = assigned.find((entry: LearningTask) => entry.title === 'Answered drill');
    const pristine = assigned.find((entry: LearningTask) => entry.title === 'Pristine drill');
    await f.app.inject({ method: 'PUT', url: `/api/tasks/${completed.id}`, headers: f.headers, payload: { completed: true } });
    await f.app.inject({ method: 'PUT', url: `/api/tasks/${answered.id}`, headers: f.headers, payload: { answer: 'My saved reasoning: cancellation and timeouts solve different problems.' } });
    const second = await f.coach('Here is my work; make the next challenge harder.');
    assert.equal(second.statusCode, 200, second.body);
    const context = contexts[1]!;
    assert.ok(context.interviews.some(session => session.answers.some(turn => turn.answer === answer && turn.question === openingQuestion)));
    assert.ok(context.tasks.some(entry => entry.id === answered.id && entry.answer?.includes('My saved reasoning')));
    assert.ok(context.tasks.some(entry => entry.id === legacy.id), 'Existing saved tasks are loaded for each tutor request.');
    const saved: LearningTask[] = await f.get('/api/tasks');
    assert.equal(saved.find(entry => entry.id === completed.id)?.completed, true);
    assert.equal(saved.find(entry => entry.id === answered.id)?.answer, 'My saved reasoning: cancellation and timeouts solve different problems.');
    assert.equal(saved.some(entry => entry.id === pristine.id), true);
    assert.ok(saved.some(entry => entry.title === 'Cancellation drill replacement'));
    assert.ok(saved.some(entry => entry.id === legacy.id));
    assert.ok(saved.some(entry => entry.sessionId === interview.id));
  } finally { await f.close(); }
});

test('tutor failure and stale profile responses leave no partial messages, suggestions, or tasks', async () => {
  let fail = false;
  const entered = deferred<void>();
  const finish = deferred<CoachingResult>();
  const f = await fixture({ coach: async () => { if (fail) throw new Error('Deterministic tutor failure'); entered.resolve(); return finish.promise; } });
  try {
    await f.saveProfile();
    fail = true;
    const before = await f.get('/api/learning-plan');
    const failure = await f.coach('Teach me cancellation.');
    assert.ok(failure.statusCode >= 400, failure.body);
    assert.deepEqual((await f.get('/api/learning-plan')).coachMessages, before.coachMessages);
    assert.deepEqual(await f.get('/api/tasks'), []);
    fail = false;
    const pending = f.coach('Use the current profile.').then(response => response);
    await waitFor(entered.promise);
    await f.saveProfile({ role: 'Changed tutor context' });
    finish.resolve(coaching());
    const stale = await pending;
    assert.ok(stale.statusCode >= 400, stale.body);
    const after = await f.get('/api/learning-plan');
    assert.deepEqual(after.coachMessages, before.coachMessages);
    assert.deepEqual(after.profileSuggestions, before.profileSuggestions);
    assert.deepEqual(await f.get('/api/tasks'), []);
  } finally { finish.resolve(coaching()); await f.close(); }
});

test('encrypted backups round-trip optional tutor dialogue, suggestions, and user work', async () => {
  const source = await fixture();
  const target = await fixture();
  try {
    await source.coach('I want to learn cancellation.');
    const tasks: LearningTask[] = await source.get('/api/tasks');
    await source.app.inject({ method: 'PUT', url: `/api/tasks/${tasks[0]!.id}`, headers: source.headers, payload: { answer: 'I wrote a test that releases stale work last.' } });
    const passphrase = 'adaptive fixture backup recovery phrase';
    const exported = await source.app.inject({ method: 'POST', url: '/api/export', headers: source.headers, payload: { passphrase } });
    assert.equal(exported.statusCode, 200);
    const restored = await target.app.inject({ method: 'POST', url: '/api/import', headers: target.headers, payload: { passphrase, backup: exported.json() } });
    assert.equal(restored.statusCode, 200, restored.body);
    const sourcePlan = await source.get('/api/learning-plan');
    const targetPlan = await target.get('/api/learning-plan');
    assert.deepEqual(targetPlan.coachMessages, sourcePlan.coachMessages);
    assert.deepEqual(targetPlan.profileSuggestions, sourcePlan.profileSuggestions);
    assert.deepEqual(await target.get('/api/tasks'), await source.get('/api/tasks'));
    assert.equal((await target.get('/api/profile')).confirmed, false);
  } finally { await source.close(); await target.close(); }
});

test('remote tutor, profile, task, and interview data stay scoped to two verified identities', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 22));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test', INTERVIEW_REMOTE_MODE: '1', SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_deterministic_fixture', INTERVIEW_ALLOWED_ORIGINS: 'https://practice.example', INTERVIEW_API_HOSTS: 'api.example' }, verifySupabaseToken: async token => token === 'deterministic.identity.token.one' ? { id: 'fixture-one', provider: 'github', emailConfirmed: true } : token === 'deterministic.identity.token.two' ? { id: 'fixture-two', provider: 'github', emailConfirmed: true } : undefined, generate: deterministicGenerate, coach: async input => ({ ...coaching(input.message), profileSuggestions: { goal: input.message } }) });
  const headers = (who: 'one' | 'two') => ({ host: 'api.example', origin: 'https://practice.example', authorization: `Bearer deterministic.identity.token.${who}` });
  try {
    const one = headers('one'), two = headers('two');
    const profile = (await app.inject({ url: '/api/profile', headers: one })).json();
    const saved = await app.inject({ method: 'PUT', url: '/api/profile', headers: one, payload: { ...profile, name: 'Identity One', role: 'Platform engineer', targetDate: '2027-06-01', weeklyHours: 5, confirmed: true } });
    assert.equal(saved.statusCode, 200, saved.body);
    const coached = await app.inject({ method: 'POST', url: '/api/coach', headers: one, payload: { provider: 'codex', message: 'Identity one private learning goal' } });
    assert.equal(coached.statusCode, 200, coached.body);
    const started = await app.inject({ method: 'POST', url: '/api/interviews', headers: one, payload: request });
    assert.equal(started.statusCode, 200);
    assert.equal((await app.inject({ url: '/api/profile', headers: two })).json().name, '');
    assert.deepEqual((await app.inject({ url: '/api/tasks', headers: two })).json(), []);
    assert.deepEqual((await app.inject({ url: '/api/interviews', headers: two })).json(), []);
    assert.deepEqual((await app.inject({ url: '/api/learning-plan', headers: two })).json().coachMessages, []);
    assert.equal((await app.inject({ url: `/api/interviews/${started.json().id}`, headers: two })).statusCode, 404);
    assert.equal((await app.inject({ method: 'PUT', url: `/api/tasks/${coached.json().tasks[0].id}`, headers: two, payload: { completed: true } })).statusCode, 404);
    await app.inject({ method: 'POST', url: '/api/coach', headers: two, payload: { provider: 'codex', message: 'Identity two separate learning goal' } });
    const firstPlan = (await app.inject({ url: '/api/learning-plan', headers: one })).json();
    assert.ok(firstPlan.coachMessages.every((entry: { content: string }) => !entry.content.includes('Identity two')));
  } finally { await app.close(); store.close(); }
});
