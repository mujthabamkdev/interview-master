import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { CandidateActivity, CandidateActivityOutput } from '../server/candidate-activity.js';
import { registerCandidateActivity } from '../server/candidate-activity-route.js';
import type { Interview } from '../shared/types.js';

class Socket extends EventEmitter {
  OPEN = 1; readyState = 1; bufferedAmount = 0; events: any[] = [];
  send(value: string) { this.events.push(JSON.parse(value)); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}
function fixture() {
  let route: any, closing: any, output: CandidateActivityOutput | undefined;
  let authorized = true, opens = 0, releases = 0, shutdowns = 0, sends = 0;
  const interview = { status: 'active', liveVoice: undefined } as unknown as Interview;
  const app = { addHook(_name: string, callback: any) { closing = callback; }, get(_path: string, _options: unknown, callback: any) { route = callback; } } as unknown as FastifyInstance;
  const engine = { status: 'idle', available: () => true,
    open(next: CandidateActivityOutput) { opens++; output = next; return true; },
    send() { sends++; return true; }, release() { releases++; }, shutdown() { shutdowns++; },
  };
  const lookups: { owner: string; id: string }[] = [];
  const stop = registerCandidateActivity(app, engine as unknown as CandidateActivity, (owner, id) => {
    lookups.push({ owner, id });
    return owner === 'owner' && id === 'round' ? interview : undefined;
  });
  const connect = (owner = 'owner', id = 'round', auth = true) => {
    const socket = new Socket();
    route(socket, { ownerId: owner, params: { id }, ...(auth ? { liveVoiceAuthorized: () => authorized } : {}) });
    return socket;
  };
  return { connect, stop, engine, interview, lookups, closing: () => closing(), output: () => output!, revoke: () => { authorized = false; }, counts: () => ({ opens, releases, shutdowns, sends }) };
}

test('activity requires an authorized active guided interview', () => {
  for (const mode of ['missing-auth', 'native', 'typing', 'completed']) {
    const f = fixture();
    if (mode === 'native') f.interview.liveVoice = true;
    if (mode === 'typing') f.interview.liveVoice = false;
    if (mode === 'completed') f.interview.status = 'completed';
    assert.equal(f.connect('owner', 'round', mode !== 'missing-auth').readyState, 3);
    assert.equal(f.counts().opens, 0);
  }
});

test('activity gates PCM until ready and forwards every neural result', () => {
  const f = fixture(), socket = f.connect();
  socket.emit('message', Buffer.alloc(3840), true);
  assert.equal(f.counts().sends, 0);
  f.output().ready();
  for (const speaking of [false, false, true]) {
    socket.emit('message', Buffer.alloc(3840), true);
    f.output().activity(speaking);
  }
  assert.equal(f.counts().sends, 3, 'Each result corresponds to its own accepted PCM frame');
  assert.deepEqual(socket.events, [{ type: 'ready' }, { type: 'candidate-activity', speaking: false }, { type: 'candidate-activity', speaking: false }, { type: 'candidate-activity', speaking: true }]);
  socket.close(); assert.equal(f.counts().releases, 1);
});

test('malformed input, slow output, worker failure and revocation close only the owner', () => {
  for (const mode of ['text', 'short', 'slow', 'failure', 'revoke']) {
    const f = fixture(), socket = f.connect(); f.output().ready();
    if (mode === 'text') socket.emit('message', Buffer.from('invalid'), false);
    if (mode === 'short') socket.emit('message', Buffer.alloc(20), true);
    if (mode === 'slow') { socket.bufferedAmount = 20_000; f.output().activity(true); }
    if (mode === 'failure') f.output().failed();
    if (mode === 'revoke') { f.revoke(); socket.emit('message', Buffer.alloc(3840), true); }
    assert.equal(socket.readyState, 3, mode); assert.equal(f.counts().releases, 1, mode);
    f.output().failed(); socket.emit('error', new Error('late')); assert.equal(f.counts().releases, 1);
  }
});

test('busy, stale callbacks, owner boundaries and stopped workers cannot steal a stream', () => {
  const f = fixture(), first = f.connect(), old = f.output();
  assert.equal(f.connect('another').readyState, 3); assert.equal(f.counts().opens, 1);
  f.stop('another'); f.stop('owner', 'another-round'); assert.equal(first.readyState, 1);
  f.stop('owner'); assert.equal(first.readyState, 3); assert.equal(f.counts().releases, 1);
  const second = f.connect();
  old.ready(); old.activity(true); old.failed(); first.emit('close');
  assert.equal(second.readyState, 1); assert.equal(f.counts().releases, 1); assert.deepEqual(second.events, []);
  f.stop('owner'); f.engine.status = 'stopping'; assert.equal(f.connect().readyState, 3); assert.equal(f.counts().opens, 2);
});

test('synchronous startup failure and disconnect during startup release ownership safely', async () => {
  const f = fixture();
  f.engine.open = (output: CandidateActivityOutput) => { output.failed(); return false; };
  assert.equal(f.connect().readyState, 3); assert.equal(f.counts().releases, 0);
  f.engine.open = () => true;
  const socket = f.connect(); socket.close(); assert.equal(f.counts().releases, 1);
  await f.closing(); assert.equal(f.counts().shutdowns, 1); assert.equal(f.counts().releases, 1);
});

test('lookup always uses the authenticated owner and exact requested interview', () => {
  const f = fixture();
  assert.equal(f.connect('another', 'round').readyState, 3);
  assert.equal(f.connect('owner', 'private').readyState, 3);
  assert.deepEqual(f.lookups, [{ owner: 'another', id: 'round' }, { owner: 'owner', id: 'private' }]);
  assert.equal(f.counts().opens, 0);
});
