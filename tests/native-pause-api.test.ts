import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore, decryptBackup, encryptBackup } from '../server/store.js';
import type { Interview } from '../shared/types.js';

async function fixture() {
  const originalAvailable = LiveVoiceEngine.prototype.available;
  const originalCapability = Object.getOwnPropertyDescriptor(LiveVoiceEngine.prototype, 'capability')!;
  LiveVoiceEngine.prototype.available = async () => true;
  Object.defineProperty(LiveVoiceEngine.prototype, 'capability', { configurable: true,
    get: () => ({ state: 'ready', reason: 'Synthetic readiness; no model or device used.', languages: ['en'], destination: 'companion' }) });
  const store = new VaultStore(':memory:', Buffer.alloc(32, 31));
  let providerCalls = 0;
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async () => {
    providerCalls++;
    throw new Error('Native pause fixtures must never call a provider.');
  } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local' })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` };
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) => app.inject({ method, url, headers, payload });
  const profile = (await call('GET', '/api/profile')).json();
  const confirmed = { ...profile, name: 'Synthetic Candidate', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true };
  assert.equal((await call('PUT', '/api/profile', confirmed)).statusCode, 200);
  const start = (overrides: Record<string, unknown> = {}) => call('POST', '/api/interviews', {
    provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30, liveVoice: true, ...overrides,
  });
  return { app, store, owner: login.user.id, call, start, async close() {
    try { await app.close(); store.close(); assert.equal(providerCalls, 0); }
    finally { LiveVoiceEngine.prototype.available = originalAvailable; Object.defineProperty(LiveVoiceEngine.prototype, 'capability', originalCapability); }
  } };
}

test('native pause presets and legacy default persist through owner reads and typing recovery', async () => {
  const f = await fixture();
  try {
    for (const pause of [undefined, 1440, 3000, 6000]) {
      const response = await f.start(pause === undefined ? {} : { nativeCandidatePauseMs: pause });
      assert.equal(response.statusCode, 200, response.body);
      const round = response.json<Interview>();
      assert.equal(round.nativeCandidatePauseMs, pause ?? 1440);
      assert.equal(f.store.get<Interview>(f.owner, 'interviews', round.id)!.nativeCandidatePauseMs, pause ?? 1440);
      assert.equal((await f.call('GET', `/api/interviews/${round.id}`)).json().nativeCandidatePauseMs, pause ?? 1440);
      const typed = await f.call('POST', `/api/interviews/${round.id}/typing`);
      assert.equal(typed.statusCode, 200, typed.body);
      assert.equal(typed.json().liveVoice, false);
      assert.equal(typed.json().nativeCandidatePauseMs, pause ?? 1440);
      const returned = await f.call('POST', `/api/interviews/${round.id}/live-voice`);
      assert.equal(returned.statusCode, 200, returned.body);
      assert.equal(returned.json().nativeCandidatePauseMs, pause ?? 1440);
      assert.deepEqual(returned.json().turns, typed.json().turns);
      assert.equal((await f.app.inject({ url: `/api/interviews/${round.id}` })).statusCode, 401);
    }
  } finally { await f.close(); }
});

test('invalid and non-native pause requests reject before saving or provider access', async () => {
  const f = await fixture();
  try {
    for (const nativeCandidatePauseMs of [0, 1439, 1500, 3000.5, 6001, '3000', true, null]) {
      const rejected = await f.start({ nativeCandidatePauseMs });
      assert.equal(rejected.statusCode, 400, rejected.body);
    }
    for (const liveVoice of [false, undefined]) {
      const rejected = await f.start({ liveVoice, nativeCandidatePauseMs: 3000 });
      assert.equal(rejected.statusCode, 400, rejected.body);
      assert.match(rejected.json().error, /native live voice/);
    }
    assert.equal(f.store.list(f.owner, 'interviews').length, 0);
    const next = await f.start();
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(next.json().nativeCandidatePauseMs, 1440, 'Rejected choices cannot leak into a later round.');
  } finally { await f.close(); }
});

test('encrypted native pause backups restore presets and legacy absence; invalid imports preserve saved state', async () => {
  const f = await fixture();
  try {
    const response = await f.start({ nativeCandidatePauseMs: 6000 });
    assert.equal(response.statusCode, 200, response.body);
    const round = response.json<Interview>();
    const passphrase = 'synthetic native pause portable backup';
    const exported = await f.call('POST', '/api/export', { passphrase });
    assert.equal(exported.statusCode, 200, exported.body);
    const archive = await decryptBackup(exported.json(), passphrase) as { profile: { name: string }; interviews: Interview[] };
    assert.equal(archive.interviews[0]!.nativeCandidatePauseMs, 6000);
    assert.equal((await f.call('DELETE', '/api/data')).statusCode, 200);
    assert.equal((await f.call('GET', `/api/interviews/${round.id}`)).statusCode, 404);
    const restored = await f.call('POST', '/api/import', { passphrase, backup: exported.json() });
    assert.equal(restored.statusCode, 200, restored.body);
    assert.equal((await f.call('GET', `/api/interviews/${round.id}`)).json().nativeCandidatePauseMs, 6000);

    const malformed = structuredClone(archive);
    malformed.profile.name = 'Must not replace owner profile';
    (malformed.interviews[0] as unknown as { nativeCandidatePauseMs: number }).nativeCandidatePauseMs = 1500;
    const rejected = await f.call('POST', '/api/import', { passphrase, backup: await encryptBackup(malformed, passphrase) });
    assert.equal(rejected.statusCode, 400, rejected.body);
    assert.equal((await f.call('GET', '/api/profile')).json().name, archive.profile.name);
    assert.equal((await f.call('GET', `/api/interviews/${round.id}`)).json().nativeCandidatePauseMs, 6000);

    delete archive.interviews[0]!.nativeCandidatePauseMs;
    const legacy = await f.call('POST', '/api/import', { passphrase, backup: await encryptBackup(archive, passphrase) });
    assert.equal(legacy.statusCode, 200, legacy.body);
    assert.equal((await f.call('GET', `/api/interviews/${round.id}`)).json().nativeCandidatePauseMs, undefined);
    assert.equal((await f.call('POST', `/api/interviews/${round.id}/typing`)).statusCode, 200);
    const resumed = await f.call('POST', `/api/interviews/${round.id}/live-voice`);
    assert.equal(resumed.statusCode, 200, resumed.body);
    assert.equal(resumed.json().nativeCandidatePauseMs, undefined, 'Legacy absence remains valid; worker supplies the standard wait.');
  } finally { await f.close(); }
});
