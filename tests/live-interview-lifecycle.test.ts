import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as nextTick } from 'node:timers/promises';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_PREPARATION_TIMEOUT_MS } from '../shared/live-voice.js';
import { registerLiveInterview } from '../server/live-interview.js';
import type { LiveVoiceEngine } from '../server/live-voice-engine.js';
import type { Interview } from '../shared/types.js';

// In-memory sockets only: no listening port, native worker or provider calls.
class Socket extends EventEmitter {
  OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  events: unknown[] = [];
  send(value: string) { this.events.push(JSON.parse(value)); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close');
  }
}

test('reentrant close shares cleanup and reconnect stays blocked only until release finishes', async () => {
  let route!: (socket: WebSocket, request: unknown) => void;
  const app = { addHook() {}, log: { error() {} }, get(_path: string, _options: unknown, handler: typeof route) { route = handler; } } as unknown as FastifyInstance;
  let releases = 0, opens = 0;
  let finish!: (flushed: boolean) => void;
  const engine = {
    async available() { return true; },
    open() { opens++; return true; },
    release() { releases++; return new Promise<boolean>(resolve => { finish = resolve; }); },
    shutdown() {},
  } as unknown as LiveVoiceEngine;
  const current = { id: 'synthetic', liveVoice: true, status: 'active', round: 'technical', mode: 'learn',
    durationMinutes: 30, turns: [], profileSnapshot: { role: 'Engineer', stack: [], projects: [], gaps: [] } } as unknown as Interview;
  const stop = registerLiveInterview(app, engine, () => current, () => assert.fail('No audio to persist'), () => true);
  const connect = () => {
    const socket = new Socket();
    route(socket as unknown as WebSocket, { ownerId: 'owner-a', params: { id: current.id }, liveVoiceAuthorized: () => true });
    return socket;
  };
  const first = connect();
  await stop('other-owner');
  assert.equal(first.readyState, 1, 'Another owner cannot release this call');
  assert.match(JSON.stringify(connect().events), /Live voice is busy/, 'An active call retains exclusive ownership');
  const stopping = stop('owner-a');
  await Promise.resolve();
  assert.equal(first.readyState, 3);
  assert.equal(releases, 1, 'Synchronous close cannot start a second worker release');
  const busy = connect();
  assert.match(JSON.stringify(busy.events), /Live voice is busy/);
  assert.equal(opens, 1, 'Never steal an occupied worker');
  const stoppingAgain = stop('owner-a');
  finish(true);
  await Promise.all([stopping, stoppingAgain]);
  const second = connect();
  await nextTick();
  assert.equal(opens, 2, 'Completed cleanup unlocks the singleton call');
  assert.deepEqual(second.events, []);
  const ending = stop('owner-a');
  await Promise.resolve();
  finish(true); await ending;
  assert.equal(releases, 2);
});


function warmingFixture() {
  let route!: (socket: WebSocket, request: unknown) => void;
  const app = { addHook() {}, log: { error() {} }, get(_path: string, _options: unknown, handler: typeof route) { route = handler; } } as unknown as FastifyInstance;
  let authorized = true, allowed = true, releases = 0, opens = 0, warms = 0;
  const finishes: ((available: boolean) => void)[] = [];
  let current: Interview | undefined = { id: 'synthetic', liveVoice: true, status: 'active', round: 'technical', mode: 'learn',
    durationMinutes: 30, turns: [], profileSnapshot: { role: 'Engineer', stack: [], projects: [], gaps: [] } } as unknown as Interview;
  const engine = {
    available() { warms++; return new Promise<boolean>(resolve => { finishes.push(resolve); }); },
    open() { opens++; return true; },
    async release() { releases++; return true; }, shutdown() {},
  } as unknown as LiveVoiceEngine;
  const stop = registerLiveInterview(app, engine, owner => owner === 'owner-a' ? current : undefined,
    () => assert.fail('No microphone audio to persist'), () => allowed);
  return {
    connect(owner = 'owner-a') {
      const socket = new Socket();
      route(socket as unknown as WebSocket, { ownerId: owner, params: { id: 'synthetic' }, liveVoiceAuthorized: () => authorized });
      return socket;
    },
    finish(value = true, index = finishes.length - 1) { finishes[index]!(value); }, stop,
    invalidate(kind: string) {
      if (kind === 'auth') authorized = false;
      else if (kind === 'lock') allowed = false;
      else if (kind === 'deleted') current = undefined;
      else if (kind === 'typing') current!.liveVoice = false;
      else current!.status = 'completed';
    },
    get opens() { return opens; }, get warms() { return warms; }, get releases() { return releases; },
  };
}

test('an unavailable worker retry warms before opening and reserves exclusive ownership', async () => {
  const f = warmingFixture();
  const first = f.connect();
  assert.equal(f.warms, 1, 'The socket retries available() rather than rejecting a stopped worker');
  assert.equal(f.opens, 0);
  assert.equal(first.listenerCount('close'), 1, 'Attach disconnect handlers before awaiting warmup');
  assert.equal(first.listenerCount('message'), 1);
  first.emit('message', Buffer.from('not audio'), true); // Ignore input before readiness.
  const concurrent = f.connect();
  assert.match(JSON.stringify(concurrent.events), /busy/);
  assert.equal(f.warms, 1, 'Another waiter must not share or steal the reserved call');
  f.finish(); await nextTick();
  assert.equal(f.opens, 1);
  assert.equal(first.readyState, 1);
  assert.match(JSON.stringify(f.connect().events), /busy/, 'A warmed active call remains exclusive');
  await f.stop('owner-a');
  assert.equal(f.releases, 1);
});

test('disconnect while warming never opens or releases a worker owned by a newer call', async () => {
  const f = warmingFixture();
  const first = f.connect();
  first.close(); await nextTick();
  assert.equal(f.releases, 0, 'Cancellation before engine.open must not release shared worker state');
  const next = f.connect();
  f.finish(true, 0); await nextTick();
  assert.equal(f.opens, 0, 'Late warmup completion cannot revive a disconnected call or steal a new reservation');
  f.finish(true, 1); await nextTick();
  assert.equal(f.opens, 1);
  assert.equal(next.readyState, 1);
  await f.stop('owner-a');
});

for (const kind of ['auth', 'lock', 'deleted', 'typing', 'completed']) {
  test(`warmup revalidates ${kind} before claiming the engine`, async () => {
    const f = warmingFixture();
    const socket = f.connect();
    f.invalidate(kind); f.finish(); await nextTick();
    assert.equal(f.opens, 0);
    assert.equal(f.releases, 0);
    assert.equal(socket.readyState, 3);
    await f.stop('owner-a');
  });
}

test('failed warmup frees the reservation so another retry can recover', async () => {
  const f = warmingFixture();
  const first = f.connect();
  f.finish(false); await nextTick();
  assert.equal(first.readyState, 3);
  assert.equal(f.opens, 0);
  const retry = f.connect();
  f.finish(); await nextTick();
  assert.equal(f.opens, 1);
  assert.deepEqual(retry.events, []);
  await f.stop('owner-a');
});


test('warmup uses the existing preparation deadline and ignores completion after timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = warmingFixture();
  const socket = f.connect();
  t.mock.timers.tick(LIVE_VOICE_PREPARATION_TIMEOUT_MS - 1);
  assert.equal(socket.readyState, 1);
  t.mock.timers.tick(1); await nextTick();
  assert.match(JSON.stringify(socket.events), /too long to connect/);
  assert.equal(socket.readyState, 3);
  assert.equal(f.releases, 0);
  f.finish(); await nextTick();
  assert.equal(f.opens, 0);
  await f.stop('owner-a');
});

test('an initially unauthorized socket never warms or claims the worker', () => {
  const f = warmingFixture();
  f.invalidate('auth');
  assert.equal(f.connect().readyState, 3);
  assert.equal(f.warms, 0);
  assert.equal(f.opens, 0);
});


test('deferred warmup captures refreshed elapsed progress from cloned store records', async () => {
  let route!: (socket: WebSocket, request: unknown) => void;
  const app = { addHook() {}, log: { error() {} }, get(_path: string, _options: unknown, handler: typeof route) { route = handler; } } as unknown as FastifyInstance;
  let finish!: (available: boolean) => void;
  let output!: Parameters<LiveVoiceEngine['open']>[1];
  let stored = { id: 'synthetic', liveVoice: true, status: 'active', round: 'technical', mode: 'learn',
    elapsedSeconds: 5, durationMinutes: 30, turns: [],
    profileSnapshot: { role: 'Engineer', stack: [], projects: [], gaps: [] } } as unknown as Interview;
  const engine = {
    available() { return new Promise<boolean>(resolve => { finish = resolve; }); },
    open(_prompt: string, callbacks: typeof output) { output = callbacks; return true; },
    send() {}, async release() { return true; }, shutdown() {},
  } as unknown as LiveVoiceEngine;
  const stop = registerLiveInterview(app, engine, () => structuredClone(stored),
    (_owner, value) => { stored = structuredClone(value); }, () => true);
  const socket = new Socket();
  route(socket as unknown as WebSocket, { ownerId: 'owner-a', params: { id: stored.id }, liveVoiceAuthorized: () => true });
  stored = { ...stored, elapsedSeconds: 45 }; // A save-progress request completes while availability waits.
  finish(true); await nextTick();
  output.ready();
  output.frame(undefined, { candidate: [{ text: 'I checked the plan.', start: 1_000, end: 2_000, final: true }] });
  for (let index = 0; index < 13; index++) socket.emit('message', Buffer.alloc(LIVE_VOICE_INPUT_BYTES), true);
  await stop('owner-a');
  assert.equal(stored.turns.length, 1);
  assert.equal(stored.turns[0]!.answerStartElapsedSeconds, 46);
  assert.equal(stored.turns[0]!.answerEndElapsedSeconds, 47);
  assert.equal(stored.turns[0]!.answerElapsedSeconds, 47);
  assert.equal(stored.elapsedSeconds, 47, 'Account for the call duration after refreshed saved progress');
});
