import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setImmediate as nextTick } from 'node:timers/promises';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import { configureAuth, configureLocalBoundary } from '../server/auth.js';
import { registerCandidateActivity } from '../server/candidate-activity-route.js';
import type { CandidateActivity, CandidateActivityOutput } from '../server/candidate-activity.js';
import { VaultStore } from '../server/store.js';
import type { Interview } from '../shared/types.js';
import { LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_PROTOCOL } from '../shared/live-voice.js';

// Real auth, Fastify hooks and in-process WebSocket framing; no ports or native worker.
async function fixture(t: TestContext) {
  const app = Fastify();
  const store = new VaultStore(':memory:', Buffer.alloc(32, 81));
  await app.register(websocket, { options: { maxPayload: LIVE_VOICE_INPUT_BYTES,
    handleProtocols: protocols => protocols.has(LIVE_VOICE_PROTOCOL) ? LIVE_VOICE_PROTOCOL : false } });
  // Installed injectWS uses numeric 13, whereas real ws checks the HTTP string.
  app.addHook('onRequest', async request => {
    if (request.ws) request.raw.headers['sec-websocket-version'] = '13';
  });
  const env = { NODE_ENV: 'test' };
  configureLocalBoundary(app, env);
  configureAuth(app, store, env);
  let output: CandidateActivityOutput | undefined;
  let opens = 0, releases = 0, sends = 0, unrelated = 0;
  const engine = { status: 'idle', available: () => true,
    open(next: CandidateActivityOutput) { opens++; output = next; return true; },
    send() { sends++; return true; }, release() { releases++; }, shutdown() {},
  };
  const lookups: { owner: string; id: string }[] = [];
  registerCandidateActivity(app, engine as unknown as CandidateActivity, (owner, id) => {
    lookups.push({ owner, id });
    return store.get<Interview>(owner, 'interviews', id);
  });
  app.get('/api/unrelated', { websocket: true }, socket => { unrelated++; socket.close(); });
  await app.ready();
  const clients: WebSocket[] = [];
  t.after(async () => {
    for (const client of clients) client.terminate();
    for (const socket of app.websocketServer.clients) socket.terminate();
    await nextTick();
    await app.close();
    store.close();
  });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', headers: { host: 'localhost' } })).json();
  const owner = login.user.id as string, token = login.accessToken as string;
  store.put(owner, 'interviews', 'guided', { id: 'guided', status: 'active' } as Interview);
  store.put('other-owner', 'interviews', 'private', { id: 'private', status: 'active' } as Interview);
  const headers = { host: 'localhost', 'sec-websocket-protocol': `${LIVE_VOICE_PROTOCOL}, auth.${token}` };
  const connect = async (id = 'guided') => {
    const events: unknown[] = [];
    let resolveClosed!: (code: number) => void;
    const closed = new Promise<number>(resolve => { resolveClosed = resolve; });
    const socket = await app.injectWS(`/api/interviews/${id}/candidate-activity`, { headers }, { onInit(client) {
      clients.push(client);
      client.on('message', data => events.push(JSON.parse(data.toString())));
      client.once('close', resolveClosed);
    } });
    await nextTick();
    return { socket, events, closed };
  };
  const logout = () => app.inject({ method: 'POST', url: '/api/auth/logout', headers: { host: 'localhost', authorization: `Bearer ${token}` } });
  return { app, owner, token, headers, connect, logout, lookups, output: () => output!, counts: () => ({ opens, releases, sends, unrelated }) };
}

test('activity WebSocket rejects missing, unknown and malformed token offers before opening the engine', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  for (const protocols of [undefined, `${LIVE_VOICE_PROTOCOL}, auth.${'x'.repeat(43)}`, `${LIVE_VOICE_PROTOCOL}, auth.short`, `auth.${f.token}, ${LIVE_VOICE_PROTOCOL}`]) {
    await assert.rejects(f.app.injectWS('/api/interviews/guided/candidate-activity', {
      headers: { host: 'localhost', ...(protocols ? { 'sec-websocket-protocol': protocols } : {}) },
    }), /Unexpected server response: 401/);
  }
  assert.equal(f.counts().opens, 0);
  assert.deepEqual(f.lookups, []);
});

test('the activity token subprotocol grants only the exact WebSocket upgrade route', { timeout: 5000 }, async t => {
  const f = await fixture(t);
  await assert.rejects(f.app.injectWS('/api/unrelated', { headers: f.headers }), /Unexpected server response: 401/);
  const ordinaryHttp = await f.app.inject({ method: 'GET', url: '/api/interviews/guided/candidate-activity', headers: f.headers });
  assert.equal(ordinaryHttp.statusCode, 401);
  assert.equal(f.counts().unrelated, 0);
  assert.equal(f.counts().opens, 0);
});

test('a valid activity subprotocol resolves only the authenticated owner and forwards one result per frame', { timeout: 5000 }, async t => {
  const f = await fixture(t), connection = await f.connect();
  assert.equal(f.counts().opens, 1);
  assert.deepEqual(f.lookups[0], { owner: f.owner, id: 'guided' });
  f.output().ready(); await nextTick();
  for (const speaking of [false, false, true]) {
    const previous = f.counts().sends;
    connection.socket.send(Buffer.alloc(3840)); await nextTick();
    assert.equal(f.counts().sends, previous + 1);
    f.output().activity(speaking); await nextTick();
  }
  assert.deepEqual(connection.events, [{ type: 'ready' }, { type: 'candidate-activity', speaking: false }, { type: 'candidate-activity', speaking: false }, { type: 'candidate-activity', speaking: true }]);
  const serverSocket = [...f.app.websocketServer.clients][0]!;
  assert.equal(serverSocket.protocol, LIVE_VOICE_PROTOCOL, 'Never select the token-bearing subprotocol');
  const serverClosed = new Promise<void>(resolve => serverSocket.once('close', () => resolve()));
  // Injected duplex streams otherwise wait ws's 30-second close-handshake timer.
  serverSocket.terminate(); connection.socket.terminate();
  await Promise.all([connection.closed, serverClosed]);
  assert.equal(f.counts().releases, 1);
});

test('a valid local session cannot open another owner private interview', { timeout: 5000 }, async t => {
  const f = await fixture(t), connection = await f.connect('private');
  assert.equal(await connection.closed, 1008);
  assert.deepEqual(f.lookups, [{ owner: f.owner, id: 'private' }]);
  assert.equal(f.counts().opens, 0);
  assert.deepEqual(connection.events, []);
});

test('logout during startup invalidates the captured authorization before ready', { timeout: 5000 }, async t => {
  const f = await fixture(t), connection = await f.connect();
  assert.equal((await f.logout()).statusCode, 200);
  f.output().ready();
  assert.equal(await connection.closed, 1000);
  assert.deepEqual(connection.events, []);
  assert.equal(f.counts().releases, 1);
  await assert.rejects(f.app.injectWS('/api/interviews/guided/candidate-activity', { headers: f.headers }), /Unexpected server response: 401/);
});

test('logout on an active stream prevents the next PCM frame and ignores stale activity', { timeout: 5000 }, async t => {
  const f = await fixture(t), connection = await f.connect();
  const old = f.output(); old.ready(); await nextTick();
  await f.logout();
  connection.socket.send(Buffer.alloc(3840));
  assert.equal(await connection.closed, 1000);
  old.activity(true); old.failed(); await nextTick();
  assert.equal(f.counts().sends, 0);
  assert.equal(f.counts().releases, 1);
  assert.deepEqual(connection.events, [{ type: 'ready' }]);
});
