import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';

async function fixture() {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 73));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async () => ({ question: 'Describe a decision you made.', done: false, assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'test', reason: 'Opening question.' } }) });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  store.put(login.user.id, 'profile', 'main', { ...defaultProfile, name: 'Panel candidate', role: 'Engineer', goal: 'Explain systems', confirmed: true });
  const panel = (await app.inject({ method: 'POST', url: '/api/panels', headers, payload: { title: 'Panel discard regression', stages: ['screen', 'technical'] } })).json();
  const start = (round = 'hr') => app.inject({ method: 'POST', url: '/api/interviews', headers, payload: { provider: 'codex', round, mode: 'exam', durationMinutes: 5, panelId: panel.id } });
  return { app, store, headers, panel, start, close: async () => { await app.close(); store.close(); } };
}

for (const alias of [false, true]) test(`discard ${alias ? 'POST alias' : 'DELETE'} unbinds an active panel stage and permits restart`, async () => {
  const f = await fixture();
  try {
    const first = (await f.start()).json();
    const discarded = await f.app.inject({ method: alias ? 'POST' : 'DELETE', url: `/api/interviews/${first.id}${alias ? '/discard' : ''}`, headers: f.headers });
    assert.equal(discarded.statusCode, 200, discarded.body);
    assert.equal((await f.app.inject({ url: `/api/panels/${f.panel.id}`, headers: f.headers })).json().activeSessionId, undefined);
    assert.equal((await f.app.inject({ url: `/api/interviews/${first.id}`, headers: f.headers })).statusCode, 404);
    const restarted = await f.start();
    assert.equal(restarted.statusCode, 200, restarted.body);
    assert.notEqual(restarted.json().id, first.id);
    assert.equal((await f.app.inject({ url: '/api/panels', headers: f.headers })).statusCode, 200);
  } finally { await f.close(); }
});

test('completed panel interview cannot be discarded before or after advancing; later active stage remains replaceable', async () => {
  const f = await fixture();
  try {
    const first = (await f.start()).json();
    await f.app.inject({ method: 'POST', url: `/api/interviews/${first.id}/complete`, headers: f.headers, payload: {} });
    for (const advanced of [false, true]) {
      if (advanced) {
        const result = await f.app.inject({ method: 'POST', url: `/api/panels/${f.panel.id}/advance`, headers: f.headers, payload: { sessionId: first.id, fatigue: 2, timeManagement: 'Enough time' } });
        assert.equal(result.statusCode, 200, result.body);
      }
      for (const alias of [false, true]) {
        const result = await f.app.inject({ method: alias ? 'POST' : 'DELETE', url: `/api/interviews/${first.id}${alias ? '/discard' : ''}`, headers: f.headers });
        assert.equal(result.statusCode, 409, result.body);
      }
      assert.equal((await f.app.inject({ url: `/api/interviews/${first.id}`, headers: f.headers })).statusCode, 200);
      assert.equal((await f.app.inject({ url: '/api/panels', headers: f.headers })).statusCode, 200);
    }
    const second = (await f.start('technical')).json();
    assert.equal((await f.app.inject({ method: 'DELETE', url: `/api/interviews/${second.id}`, headers: f.headers })).statusCode, 200);
    const panel = (await f.app.inject({ url: `/api/panels/${f.panel.id}`, headers: f.headers })).json();
    assert.equal(panel.completedStages[0].sessionId, first.id);
    assert.equal(panel.activeSessionId, undefined);
    const restarted = await f.start('technical');
    assert.equal(restarted.statusCode, 200, restarted.body);
    assert.notEqual(restarted.json().id, second.id);
  } finally { await f.close(); }
});
