import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { ModelResult } from '../shared/types.js';
import { encryptBackup, decryptBackup } from '../server/store.js';
import type { GenerateTurnInput } from '../server/providers.js';

const assessment: ModelResult = { question: 'What trade-off did you make?', done: false, assessment: { status: 'assessed', score: 80, confidence: 'medium', strengths: ['Concrete ownership'], improvements: ['Explain trade-offs'], evidence: [{ quote: 'switchMap', observation: 'Names a cancellation operator.' }], nextExercise: 'Demonstrate cancellation with a test.', rubricVersion: 'v1' } };
const opening = async (input: GenerateTurnInput): Promise<ModelResult> => ({question:`For ${input.profile.role}, explain a real technical decision. Conversation ${(input.recentHistory?.length??0)+1}.`,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answer submitted.'}});
async function fixture(generate: AppOptions['generate'] = async () => structuredClone(assessment)) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 3));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, generate:input=>input.turns.length?generate!(input):opening(input), staticRoot: false });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const profile = (await app.inject({ url: '/api/profile', headers })).json();
  await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: { ...profile, name:'Test Candidate',role:'Backend Engineer',targetDate:'2027-04-01',weeklyHours:5,confirmed: true } });
  return { app, headers, store, close: async () => { await app.close(); store.close(); } };
}
const newInterview = { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 };

test('first profile read is blank and does not create a preset vault record', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 9));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    const headers = { authorization: `Bearer ${login.json().accessToken}` };
    const profile = await app.inject({ url: '/api/profile', headers });
    assert.equal(profile.statusCode, 200);
    assert.equal(profile.json().name, '');
    assert.equal(profile.json().role, '');
    assert.equal(profile.json().weeklyHours, 0);
    assert.equal(profile.json().confirmed, false);
    assert.equal(store.get(login.json().user.id, 'profile', 'main'), undefined, 'Reading a new account must not persist a generated profile.');
    assert.equal((await app.inject({ url: '/api/learning-plan', headers })).json().weeklyMinutes, 0);
  } finally { await app.close(); store.close(); }
});

test('profile edits reject invalid required fields without changing the saved profile', async () => {
  const f = await fixture();
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    for (const patch of [{ name: '' }, { name: '   ' }, { role: '' }, { role: '   ' }, { targetDate: '' }, { targetDate: '2027-02-30' }, { weeklyHours: 0 }, { weeklyHours: 41 }, { weeklyHours: 2.5 }]) {
      const response = await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, ...patch } });
      assert.equal(response.statusCode, 400, JSON.stringify(patch));
      assert.deepEqual((await f.app.inject({ url: '/api/profile', headers: f.headers })).json(), profile);
    }
    for (const weeklyHours of [1, 40]) {
      const saved = await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, name: ' QA Owner ', role: ' Senior Engineer ', weeklyHours } });
      assert.equal(saved.statusCode, 200);
      assert.equal(saved.json().name, 'QA Owner');
      assert.equal(saved.json().role, 'Senior Engineer');
      assert.equal(saved.json().weeklyHours, weeklyHours);
    }
  } finally { await f.close(); }
});

test('local sign out revokes the session and sign in reopens the same workspace', async () => {
  const f = await fixture();
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, name: 'QA Owner' } });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/auth/logout', headers: f.headers, payload: {} })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).statusCode, 401);
    const login = await f.app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    assert.equal(login.statusCode, 200);
    assert.notEqual(`Bearer ${login.json().accessToken}`, f.headers.authorization);
    const restored = await f.app.inject({ url: '/api/profile', headers: { authorization: `Bearer ${login.json().accessToken}` } });
    assert.equal(restored.statusCode, 200);
    assert.equal(restored.json().name, 'QA Owner');
  } finally { await f.close(); }
});

test('API requires auth and rejects arbitrary origins and DNS rebinding hosts', async () => {
  const f = await fixture();
  try {
    assert.equal((await f.app.inject('/api/profile')).statusCode, 401);
    assert.equal((await f.app.inject({ url: '/api/config', headers: { origin: 'https://evil.example' } })).statusCode, 403);
    assert.equal((await f.app.inject({ url: '/api/health', headers: { host: 'evil.example:4318' } })).statusCode, 403);
    assert.equal((await f.app.inject({ url: '/api/config', headers: { origin: 'http://localhost:4200' } })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).statusCode, 200);
    assert.equal((await f.app.inject('/api/curriculum')).statusCode, 401);
    assert.equal((await f.app.inject({ url: '/api/curriculum', headers: f.headers })).json().length, 40);
    assert.equal((await f.app.inject('/api/learning-plan')).statusCode, 401);
    const plan = (await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json();
    assert.equal(plan.completedInterviews, 0);
    assert.equal(plan.recommended.length, 0);
    assert.equal(plan.weeklyMinutes, 300);
  } finally { await f.close(); }
});

test('session creation requires confirmation and uses the generated opening with prior context', async () => {
  let calls = 0;
  const f = await fixture(async () => { calls++; return structuredClone(assessment); });
  try {
    const profile = (await f.app.inject({ url: '/api/profile', headers: f.headers })).json();
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, confirmed: false } });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).statusCode, 409);
    await f.app.inject({ method: 'PUT', url: '/api/profile', headers: f.headers, payload: { ...profile, role: 'Senior Backend Engineer', stack: ['Node.js', 'SQL'], gaps: ['event-loop ordering'], goal: 'Explain backend execution ordering', confirmed: true } });
    const first = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const second = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    assert.match(first.turns[0].question,/Senior Backend Engineer/);
    assert.match(second.turns[0].question,/Conversation 2/);
    assert.notEqual(first.turns[0].question, second.turns[0].question);
    assert.equal(calls, 0);
  } finally { await f.close(); }
});

test('cancellation aborts the provider and a late result cannot overwrite the saved unassessed answer', async () => {
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let finish!: (value: ModelResult) => void;
  let signal: AbortSignal | undefined;
  let calls = 0;
  const f = await fixture(async input => {
    if (++calls > 1) return structuredClone(assessment);
    signal = input.signal;
    markStarted();
    return new Promise<ModelResult>(resolve => { finish = resolve; });
  });
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const pending = f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } }).then(response => response);
    await started;
    const cancel = await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers });
    assert.equal(cancel.statusCode, 200);
    assert.equal(cancel.json().cancelled, true);
    assert.equal(signal?.aborted, true);
    assert.equal(cancel.json().interview.turns[0].answer, 'I used switchMap.');
    assert.equal(cancel.json().interview.turns[0].assessment.status, 'not_assessed');
    finish(structuredClone(assessment));
    const late = (await pending).json();
    assert.match(late.recoverableError, /cancelled/i);
    const saved = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(saved.turns.length, 1);
    assert.equal(saved.turns[0].assessment.score, undefined);
    const retry = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } })).json();
    assert.equal(retry.interview.turns[0].assessment.score, 80);
    assert.equal((await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers })).json().cancelled, false);
  } finally { await f.close(); }
});

test('active exams withhold feedback on every response and defer exercises until completion', async () => {
  const f = await fixture();
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { ...newInterview, mode: 'exam' } })).json();
    const turn = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap.' } })).json();
    assert.equal(turn.interview.turns[0].assessment, undefined);
    assert.equal(turn.interview.assessment, undefined);
    const detail = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(detail.turns[0].assessment, undefined);
    const list = (await f.app.inject({ url: '/api/interviews', headers: f.headers })).json();
    assert.equal(list[0].turns[0].assessment, undefined);
    const integrity = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/integrity`, headers: f.headers, payload: { type: 'focus_lost' } })).json();
    assert.equal(integrity.turns[0].assessment, undefined);
    const cancelled = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/cancel`, headers: f.headers })).json();
    assert.equal(cancelled.interview.turns[0].assessment, undefined);
    const progress = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/save-progress`, headers: f.headers, payload: { elapsedSeconds: 91, draft: 'A private draft for the next question.' } })).json();
    assert.equal(progress.interview.draft, 'A private draft for the next question.');
    assert.equal(progress.interview.elapsedSeconds, 91);
    assert.equal(progress.interview.turns[0].assessment, undefined);
    assert.equal(progress.interview.assessment, undefined);
    assert.equal((await f.app.inject({ url: '/api/tasks', headers: f.headers })).json().length, 0);
    assert.equal((await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json().signals.length, 0);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/export', headers: f.headers, payload: { passphrase: 'a long backup passphrase' } })).statusCode, 409);
    const complete = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/complete`, headers: f.headers })).json();
    assert.equal(complete.turns[0].assessment.score, 80);
    const tasks = (await f.app.inject({ url: '/api/tasks', headers: f.headers })).json();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].sessionId, created.id, 'New interview exercises lead the learning queue.');
    assert.ok(tasks.some((task: { sessionId?: string }) => task.sessionId === created.id));
    assert.equal((await f.app.inject({ url: '/api/learning-plan', headers: f.headers })).json().completedInterviews, 1);
  } finally { await f.close(); }
});

test('draft progress returns the persisted round for resume and never decreases elapsed time', async () => {
  const f = await fixture();
  try {
    const created = (await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).json();
    const url = `/api/interviews/${created.id}/save-progress`;
    const progress = await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 120, draft: 'My explanation before pausing.' } });
    assert.equal(progress.statusCode, 200);
    assert.equal(progress.json().interview.id, created.id);
    assert.equal(progress.json().interview.draft, 'My explanation before pausing.');
    const later = (await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 60, draft: 'Revised draft.' } })).json();
    assert.equal(later.interview.elapsedSeconds, 120);
    const resumed = (await f.app.inject({ url: `/api/interviews/${created.id}`, headers: f.headers })).json();
    assert.equal(resumed.draft, 'Revised draft.');
    await f.app.inject({ method: 'POST', url: `/api/interviews/${created.id}/complete`, headers: f.headers });
    assert.equal((await f.app.inject({ method: 'POST', url, headers: f.headers, payload: { elapsedSeconds: 130, draft: 'Too late.' } })).statusCode, 409);
  } finally { await f.close(); }
});

test('interviews persist evidence-based assessments and create the next exercise', async () => {
  const f = await fixture();
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    assert.equal(created.statusCode, 200);
    const interview = created.json();
    assert.equal(interview.turns.length, 1);
    assert.equal(interview.turns[0].assessment, undefined);
    const response = await f.app.inject({ method: 'POST', url: `/api/interviews/${interview.id}/turn`, headers: f.headers, payload: { answer: 'I used switchMap to cancel stale requests.' } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().interview.turns[0].assessment.score, 80);
    assert.equal(response.json().interview.turns.length, 2);
    const tasks = await f.app.inject({ url: '/api/tasks', headers: f.headers });
    assert.equal(tasks.json().length, 1);
    assert.ok(tasks.json().some((task: { sessionId?: string }) => task.sessionId === interview.id));
  } finally { await f.close(); }
});

test('provider failures preserve answers without scores and support retry', async () => {
  let calls = 0;
  const f = await fixture(async () => { if (++calls === 1) throw new Error('CLI unavailable'); return structuredClone(assessment); });
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    const url = `/api/interviews/${created.json().id}/turn`;
    const request = { method: 'POST' as const, url, headers: f.headers, payload: { answer: 'I used switchMap.' } };
    const failed = (await f.app.inject(request)).json();
    assert.ok(failed.recoverableError);
    assert.equal(failed.interview.turns[0].answer, 'I used switchMap.');
    assert.equal(failed.interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(failed.interview.turns[0].assessment.score, undefined);
    const retry = (await f.app.inject(request)).json();
    assert.equal(retry.recoverableError, undefined);
    assert.equal(retry.interview.turns.length, 2);
  } finally { await f.close(); }
});

test('unsupported evidence is never promoted to an assessed score', async () => {
  const f = await fixture();
  try {
    const created = await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview });
    const failed = (await f.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: f.headers, payload: { answer: 'I do not know yet.' } })).json();
    assert.equal(failed.interview.turns[0].assessment.status, 'not_assessed');
    assert.equal(failed.interview.turns[0].assessment.score, undefined);
  } finally { await f.close(); }
});

test('backup import validates records and deletion removes stored user data', async () => {
  const f = await fixture();
  try {
    const passphrase = 'a long backup passphrase';
    const envelope = (await f.app.inject({ method: 'POST', url: '/api/export', headers: f.headers, payload: { passphrase } })).json();
    assert.equal(envelope.algorithm, 'AES-256-GCM');
    assert.equal(JSON.stringify(envelope).includes('resumeText'), false);
    const backup = await decryptBackup(envelope, passphrase) as { profile: { name: string } };
    backup.profile.name = 'Restored owner';
    const updated = await encryptBackup(backup, passphrase);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase, backup: updated } })).statusCode, 200);
    assert.equal((await f.app.inject({ url: '/api/profile', headers: f.headers })).json().name, 'Restored owner');
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase: 'wrong passphrase', backup: updated } })).statusCode, 400);
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/import', headers: f.headers, payload: { passphrase, backup: await encryptBackup({ version: 1, profile: {} }, passphrase) } })).statusCode, 400);
    assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/data', headers: f.headers })).statusCode, 200);
    assert.deepEqual((await f.app.inject({ url: '/api/interviews', headers: f.headers })).json(), []);
    assert.notEqual((await f.app.inject({ url: '/api/profile', headers: f.headers })).json().name, 'Restored owner');
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: newInterview })).statusCode, 409);
  } finally { await f.close(); }
});

test('encrypted backup restores profile, completed interview, and tasks into a clean vault', async () => {
  const source = await fixture();
  const target = await fixture();
  try {
    const sourceProfile = (await source.app.inject({ url: '/api/profile', headers: source.headers })).json();
    await source.app.inject({ method: 'PUT', url: '/api/profile', headers: source.headers, payload: { ...sourceProfile, name: 'Backup Recovery Owner' } });
    const created = await source.app.inject({ method: 'POST', url: '/api/interviews', headers: source.headers, payload: newInterview });
    assert.equal(created.statusCode, 200);
    const answered = await source.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/turn`, headers: source.headers, payload: { answer: 'I used switchMap to cancel the stale request.' } });
    assert.equal(answered.statusCode, 200);
    await source.app.inject({ method: 'POST', url: `/api/interviews/${created.json().id}/complete`, headers: source.headers, payload: {} });
    const sourceTasks = (await source.app.inject({ url: '/api/tasks', headers: source.headers })).json();
    await source.app.inject({ method: 'PUT', url: `/api/tasks/${sourceTasks[0].id}`, headers: source.headers, payload: { completed: true, answer: 'Verified recovery task.' } });

    const passphrase = 'separate production-like recovery phrase';
    const backup = (await source.app.inject({ method: 'POST', url: '/api/export', headers: source.headers, payload: { passphrase } })).json();
    assert.equal((await target.app.inject({ method: 'POST', url: '/api/import', headers: target.headers, payload: { passphrase, backup } })).statusCode, 200);
    assert.equal((await target.app.inject({ url: '/api/profile', headers: target.headers })).json().name, 'Backup Recovery Owner');
    const interviews = (await target.app.inject({ url: '/api/interviews', headers: target.headers })).json();
    assert.equal(interviews.length, 1);
    assert.equal(interviews[0].status, 'completed');
    assert.match(interviews[0].turns[0].answer, /switchMap/);
    const restoredTasks = (await target.app.inject({ url: '/api/tasks', headers: target.headers })).json();
    assert.equal(restoredTasks.find((task: { id: string }) => task.id === sourceTasks[0].id).answer, 'Verified recovery task.');
    assert.equal(restoredTasks.find((task: { id: string }) => task.id === sourceTasks[0].id).completed, true);
  } finally { await source.close(); await target.close(); }
});

test('resume extraction and task updates validate local input', async () => {
  const f = await fixture();
  try {
    const extracted = await f.app.inject({ method: 'POST', url: '/api/resume', headers: f.headers, payload: { name: 'resume.txt', base64: Buffer.from('Frontend engineer').toString('base64') } });
    assert.deepEqual(extracted.json(), { name: 'resume.txt', text: 'Frontend engineer' });
    assert.equal((await f.app.inject({ method: 'POST', url: '/api/resume', headers: f.headers, payload: { name: 'bad.exe', base64: 'YWJj' } })).statusCode, 400);
    const updated = await f.app.inject({ method: 'PUT', url: '/api/tasks/debounce', headers: f.headers, payload: { completed: true, answer: 'Tested cancellation', id: 'ignore-client-id' } });
    assert.equal(updated.json().id, 'debounce');
    assert.equal(updated.json().completed, true);
  } finally { await f.close(); }
});
