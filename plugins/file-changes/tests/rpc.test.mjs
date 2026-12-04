import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../index.js';

function fixture() {
  const routes = new Map();
  const accessChecks = [];
  const sessionReads = [];
  const ctx = {
    connection: {
      browserPeer: { principal: { kind: 'owner' } },
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return async () => routes.delete(route.path);
        },
      },
    },
    effect(register) {
      return register();
    },
    remoteAccess: {
      decide(input) {
        accessChecks.push(input);
        return { kind: 'allow' };
      },
    },
    sessions: {
      get(id) {
        sessionReads.push(id);
        return undefined;
      },
    },
    workingDirectory: {},
    subprocess: {},
  };
  apply(ctx);
  return { routes, accessChecks, sessionReads };
}

function rpcRequest(method, payload, options = {}) {
  return new Request(`http://127.0.0.1/api/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...options.headers },
    body: options.body ?? JSON.stringify({ type: 'client-request', rpcId: 'test-rpc', method, payload }),
  });
}

test('registers File Changes exact Fetch routes on the shared API carrier', () => {
  const { routes } = fixture();
  assert.deepEqual([...routes.keys()].sort(), [
    '/api/fileChanges/diff',
    '/api/fileChanges/summary',
  ]);
  for (const route of routes.values()) {
    assert.deepEqual(route.methods, ['POST']);
    assert.equal(route.requestBody, 'buffered');
  }
});

test('returns a Connection RPC envelope and checks session access', async () => {
  const { routes, accessChecks, sessionReads } = fixture();
  const route = routes.get('/api/fileChanges/summary');
  const response = await route.fetch(rpcRequest('fileChanges/summary', { args: { sessionId: 'session-a' } }));
  const envelope = await response.json();

  assert.equal(response.status, 200);
  assert.equal(envelope.type, 'server-response');
  assert.equal(envelope.rpcId, 'test-rpc');
  assert.deepEqual(envelope.result, { ok: true, value: { status: 'unavailable', reason: 'session-closed' } });
  assert.deepEqual(sessionReads, ['session-a']);
  assert.equal(accessChecks[0].principal.kind, 'owner');
  assert.deepEqual(accessChecks[0].resources, [{ kind: 'session', id: 'session-a' }]);
});

test('rejects unexpected fields before reading Session state', async () => {
  const { routes, sessionReads } = fixture();
  const route = routes.get('/api/fileChanges/summary');
  const response = await route.fetch(rpcRequest('fileChanges/summary', {
    args: { sessionId: 'session-a', unexpected: true },
  }));
  const envelope = await response.json();

  assert.deepEqual(envelope.result, {
    ok: false,
    error: {
      code: 'gateway/bad-request',
      message: 'File Changes received invalid arguments.',
      details: {},
    },
  });
  assert.deepEqual(sessionReads, []);
});

test('rejects malformed and oversized transport bodies', async () => {
  const { routes } = fixture();
  const route = routes.get('/api/fileChanges/summary');
  const malformed = await route.fetch(rpcRequest('fileChanges/summary', {}, { body: '{' }));
  const oversized = await route.fetch(rpcRequest('fileChanges/summary', {}, { body: 'x'.repeat(20 * 1024) }));

  assert.equal(malformed.status, 400);
  assert.equal(oversized.status, 413);
});
