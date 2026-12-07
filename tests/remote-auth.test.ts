import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';

test('remote mode fails closed without Supabase and an exact frontend origin', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 7));
  try {
    await assert.rejects(() => buildApp({ store, env: { NODE_ENV: 'test', INTERVIEW_REMOTE_MODE: '1', INTERVIEW_ALLOWED_ORIGINS: 'https://practice.example' }, staticRoot: false }), /SUPABASE_URL/);
  } finally { store.close(); }
});

test('remote mode disables local unlock and protects per-user API routes', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 8));
  const app = await buildApp({ store, env: { NODE_ENV: 'test', INTERVIEW_REMOTE_MODE: '1', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_test', INTERVIEW_ALLOWED_ORIGINS: 'https://practice.example', INTERVIEW_API_HOSTS: 'api.example.com' }, verifySupabaseToken: async token => token === 'valid.supabase.access.token.user.one' ? { id: 'user-one', email: 'one@example.com', emailConfirmed: true, provider: 'github' } : token === 'valid.supabase.access.token.user.two' ? { id: 'user-two', email: 'two@example.com', emailConfirmed: true, provider: 'github' } : undefined, staticRoot: false });
  try {
    const publicHeaders = { host: 'api.example.com', origin: 'https://practice.example' };
    assert.deepEqual((await app.inject({ url: '/api/config', headers: publicHeaders })).json(), { deployment: 'remote', localAuth: false, supabase: { url: 'https://example.supabase.co', anonKey: 'sb_publishable_test' }, githubEnabled: true });
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/local', headers: publicHeaders, payload: {} })).statusCode, 404);
    assert.equal((await app.inject({ url: '/api/profile', headers: publicHeaders })).statusCode, 401);
    assert.equal((await app.inject({ url: '/api/health', headers: { host: 'evil.example', origin: 'https://practice.example' } })).statusCode, 403);
    assert.equal((await app.inject({ url: '/api/health', headers: { host: 'api.example.com', origin: 'https://evil.example' } })).statusCode, 403);
    assert.equal((await app.inject({ url: '/api/health', headers: { host: 'api.example.com', origin: 'https://practice.example' } })).json().host, 'remote');
    const preflight = await app.inject({ method: 'OPTIONS', url: '/api/profile', headers: { host: 'api.example.com', origin: 'https://practice.example', 'access-control-request-method': 'GET' } });
    assert.equal(preflight.statusCode, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'https://practice.example');
    const exchange = await app.inject({ method: 'POST', url: '/api/auth/github', headers: publicHeaders, payload: { accessToken: 'valid.supabase.access.token.user.one' } });
    assert.equal(exchange.statusCode, 200);
    assert.equal(exchange.json().accessToken, 'valid.supabase.access.token.user.one');
    const first = { authorization: 'Bearer valid.supabase.access.token.user.one', host: 'api.example.com', origin: 'https://practice.example' };
    const second = { authorization: 'Bearer valid.supabase.access.token.user.two', host: 'api.example.com', origin: 'https://practice.example' };
    assert.equal((await app.inject({ url: '/api/profile', headers: first })).statusCode, 200);
    await app.inject({ method: 'PUT', url: '/api/profile', headers: first, payload: { ...(await (await app.inject({ url: '/api/profile', headers: first })).json()), name: 'First User',role:'Engineer',targetDate:'2027-04-01',weeklyHours:5,confirmed:true } });
    assert.equal((await app.inject({ url: '/api/profile', headers: second })).json().name, '');
    const secondProfile = await app.inject({ url: '/api/profile', headers: second });
    await app.inject({ method: 'PUT', url: '/api/profile', headers: second, payload: { ...secondProfile.json(), name: 'Second User', role: 'Designer', targetDate: '2027-04-01', weeklyHours: 2, confirmed: true } });
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/data', headers: first })).statusCode, 200);
    assert.equal((await app.inject({ url: '/api/profile', headers: first })).json().name, '');
    assert.equal((await app.inject({ url: '/api/profile', headers: second })).json().name, 'Second User', 'Reset must remove only the authenticated account’s records.');
    assert.equal((await app.inject({ url: '/api/profile', headers: { ...first, authorization: 'Bearer invalid.supabase.access.token' } })).statusCode, 401);
  } finally { await app.close(); store.close(); }
});
