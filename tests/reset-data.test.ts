import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';
import type { ModelResult } from '../shared/types.js';

// Every record here lives only in a disposable in-memory store. Nothing is
// inserted into a developer's local vault or a deployed account.
async function workspace(options: Partial<AppOptions> = {}) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 47));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, ...options });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  assert.equal(login.statusCode, 200);
  const owner = login.json().user.id as string;
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  return { app, store, owner, headers, close: async () => { await app.close(); store.close(); } };
}

test('reset requires authentication and removes every owner record while retaining system and other-owner records', async () => {
  const f = await workspace();
  try {
    assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/data' })).statusCode, 401);
    const systemOwner = f.store.get('_system', 'auth', 'owner');
    const kinds = ['profile', 'interviews', 'tasks', 'meta', 'coach', 'coach-requests', 'artifacts', 'stories', 'delivery', 'corrections', 'outcome-consent', 'outcomes', 'recall-checks', 'diagnostics', 'future-record-kind'];
    for (const kind of kinds) {
      f.store.put(f.owner, kind, 'main', { private: `discard ${kind}` });
      f.store.put('another-owner', kind, 'main', { private: `retain ${kind}` });
    }
    const deleted = await f.app.inject({ method: 'DELETE', url: '/api/data', headers: f.headers });
    assert.equal(deleted.statusCode, 200, deleted.body);
    assert.deepEqual(deleted.json(), { ok: true });
    for (const kind of kinds) {
      assert.deepEqual(f.store.list(f.owner, kind), [], `${kind} must be fully deleted`);
      assert.deepEqual(f.store.get('another-owner', kind, 'main'), { private: `retain ${kind}` }, `${kind} for another owner must survive`);
    }
    assert.deepEqual(f.store.get('_system', 'auth', 'owner'), systemOwner, 'Reset retains the local identity binding');

    const profile = await f.app.inject({ url: '/api/profile', headers: f.headers });
    assert.equal(profile.statusCode, 200);
    assert.deepEqual(profile.json(), defaultProfile);
    assert.equal(f.store.get(f.owner, 'profile', 'main'), undefined, 'Reading the blank account must not save a preset profile');
    for (const url of ['/api/tasks', '/api/interviews']) {
      const response = await f.app.inject({ url, headers: f.headers });
      assert.equal(response.statusCode, 200, response.body);
      assert.deepEqual(response.json(), [], url);
    }
    const plan = await f.app.inject({ url: '/api/learning-plan', headers: f.headers });
    assert.equal(plan.statusCode, 200, plan.body);
    assert.deepEqual(plan.json().coachMessages, []);
    assert.deepEqual(plan.json().profileSuggestions, {});
    assert.deepEqual(plan.json().schedule, []);
    assert.deepEqual(plan.json().recommended, []);
    assert.equal(plan.json().weeklyMinutes, 0);
    const practice = await f.app.inject({ url: '/api/practice', headers: f.headers });
    assert.equal(practice.statusCode, 200, practice.body);
    for (const field of ['artifacts', 'stories', 'delivery', 'corrections', 'outcomes']) assert.deepEqual(practice.json()[field], [], field);
    assert.equal(practice.json().consent, undefined);
    const diagnostics = await f.app.inject({ url: '/api/diagnostics', headers: f.headers });
    assert.equal(diagnostics.statusCode, 200, diagnostics.body);
    assert.deepEqual(diagnostics.json(), { sessions: [], checks: [], due: [] });
    assert.equal(f.store.get(f.owner, 'profile', 'main'), undefined, 'Hydrating an empty workspace does not recreate a profile');
  } finally { await f.close(); }
});

test('reset cannot race a pending provider opening and succeeds once the operation settles', { timeout: 5000 }, async () => {
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let finish!: (value: ModelResult) => void;
  const result = new Promise<ModelResult>(resolve => { finish = resolve; });
  const opening: ModelResult = { question: 'Explain a decision from your own experience.', done: false, assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'No answer submitted.' } };
  const f = await workspace({ generate: async () => { markStarted(); return result; } });
  try {
    f.store.put(f.owner, 'profile', 'main', { ...defaultProfile, name: 'Temporary test owner', role: 'Engineer', weeklyHours: 2, targetDate: '2027-06-01', confirmed: true });
    const pending = f.app.inject({ method: 'POST', url: '/api/interviews', headers: f.headers, payload: { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30 } }).then(response => response);
    await started;
    const blocked = await f.app.inject({ method: 'DELETE', url: '/api/data', headers: f.headers });
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.match(blocked.json().error, /ongoing assessments/);
    assert.ok(f.store.get(f.owner, 'profile', 'main'), 'A blocked reset does not delete part of the account');
    finish(opening);
    assert.equal((await pending).statusCode, 200);
    assert.equal((await f.app.inject({ method: 'DELETE', url: '/api/data', headers: f.headers })).statusCode, 200);
    assert.deepEqual(f.store.list(f.owner, 'interviews'), []);
    assert.deepEqual(f.store.list(f.owner, 'profile'), []);
  } finally { finish(opening); await f.close(); }
});
