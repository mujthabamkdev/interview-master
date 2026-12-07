import { readGitDiff, readGitSnapshot } from './git.js';

const CHANNEL = '/api';
const SUMMARY = 'fileChanges/summary';
const DIFF = 'fileChanges/diff';
const ENDPOINTS = new Set([SUMMARY, DIFF]);
const MAX_REQUEST_BYTES = 16 * 1024;

export const inject = ['connection', 'remoteAccess', 'sessions', 'workingDirectory', 'subprocess'];

function failure(code, message, details = {}) {
  return { ok: false, error: { code, message, details } };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validArgs(endpoint, payload) {
  if (!isRecord(payload) || !isRecord(payload.args)) return null;
  const args = payload.args;
  const allowed = endpoint === SUMMARY ? ['sessionId'] : ['sessionId', 'path'];
  if (Object.keys(args).some(key => !allowed.includes(key))) return null;
  if (typeof args.sessionId !== 'string' || args.sessionId.length === 0 || args.sessionId.length > 256) return null;
  if (endpoint === DIFF && (typeof args.path !== 'string' || args.path.length === 0 || args.path.length > 4096)) return null;
  return args;
}

async function readJsonBody(request) {
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_REQUEST_BYTES)) {
    return { ok: false, status: 413, message: 'File Changes request is too large.' };
  }

  const reader = request.body?.getReader();
  if (!reader) return { ok: false, status: 400, message: 'File Changes request body is missing.' };

  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REQUEST_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, message: 'File Changes request is too large.' };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, status: 400, message: 'File Changes request body is not valid JSON.' };
  }
}

async function handleEndpointRequest(ctx, endpoint, request) {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') {
    return new Response('content type must be application/json', { status: 415 });
  }

  const body = await readJsonBody(request);
  if (!body.ok) return new Response(body.message, { status: body.status });
  const message = body.value;
  if (!isRecord(message)
    || message.type !== 'client-request'
    || typeof message.rpcId !== 'string'
    || typeof message.method !== 'string') {
    return new Response('invalid client-request message', { status: 400 });
  }

  const result = message.method === endpoint
    ? await dispatch(ctx, endpoint, message.payload, request.signal, ctx.connection.browserPeer)
    : failure('gateway/bad-request', 'File Changes RPC method does not match its route.');
  return Response.json({ type: 'server-response', rpcId: message.rpcId, result });
}

async function dispatch(ctx, endpoint, payload, signal, peer) {
  if (!ENDPOINTS.has(endpoint)) return failure('gateway/bad-request', 'Unknown File Changes endpoint.');
  const args = validArgs(endpoint, payload);
  if (args === null) return failure('gateway/bad-request', 'File Changes received invalid arguments.');

  try {
    const decision = ctx.remoteAccess.decide({
      principal: peer.principal,
      action: endpoint,
      resources: [{ kind: 'session', id: args.sessionId }],
      args,
    });
    if (decision.kind !== 'allow') {
      return failure('remote-access/denied', 'This Session is not available to the current Client.', {
        action: endpoint,
        reason: decision.reason,
      });
    }

    const services = {
      sessionId: args.sessionId,
      sessions: ctx.sessions,
      workingDirectory: ctx.workingDirectory,
      subprocess: ctx.subprocess,
      signal,
    };
    if (endpoint === SUMMARY) {
      const snapshot = await readGitSnapshot(services);
      if (snapshot.status === 'ready') {
        const { baseObject: _privateRevision, ...publicSnapshot } = snapshot;
        return { ok: true, value: publicSnapshot };
      }
      return { ok: true, value: snapshot };
    }

    const patch = await readGitDiff({ ...services, path: args.path });
    return { ok: true, value: patch };
  } catch {
    return failure('gateway/internal', 'File Changes could not read this repository.', {});
  }
}

/** Register authenticated, Session-scoped, read-only endpoints on the shared API carrier. */
export function apply(ctx) {
  for (const endpoint of ENDPOINTS) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `${CHANNEL}/${endpoint}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: request => handleEndpointRequest(ctx, endpoint, request),
    }), `file-changes: ${endpoint} fetch route`);
  }
}
