import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveInterviewCall, type LiveCallState } from '../src/app/live-interview-call.js';
import { LIVE_VOICE_CONNECT_TIMEOUT_MS, LIVE_VOICE_SAMPLE_RATE } from '../shared/live-voice.js';

// Synthetic audio and socket only: no permissions, model, provider, or network.
function fixture(deferredPermission = false) {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  };
  let grant!: (value: unknown) => void;
  let stopped = 0, closed = 0, sourceDisconnected = 0, workletDisconnected = 0;
  const track = Object.assign(new EventTarget(), { enabled: true, muted: false, readyState: 'live', stop() { stopped++; } });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const contexts: Context[] = [];
  class Context {
    state = 'running';
    onstatechange: (() => void) | null = null;
    constructor() { contexts.push(this); }
    sampleRate = LIVE_VOICE_SAMPLE_RATE;
    audioWorklet = { async addModule() {} };
    destination = {};
    async resume() {}
    async close() { closed++; }
    createMediaStreamSource() { return { connect: (node: unknown) => node, disconnect() { sourceDisconnected++; } }; }
  }
  const worklets: Worklet[] = [];
  class Worklet {
    messages: unknown[] = [];
    port = { postMessage: (value: unknown) => this.messages.push(value), onmessage: undefined, close() {} };
    constructor() { worklets.push(this); }
    connect() { return this; }
    disconnect() { workletDisconnected++; }
  }
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = Socket.OPEN;
    bufferedAmount = 0;
    binaryType = '';
    onmessage?: ((event: { data: string }) => void) | null;
    onclose?: (() => void) | null;
    sent: unknown[] = [];
    callId: string;
    constructor(url: URL) { this.callId = url.searchParams.get('callId')!; sockets.push(this); }
    close() { this.readyState = 3; }
    send(value: unknown) { this.sent.push(value); }
    message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
    ready(nextFrameSequence = 0, resumed = false) { this.message({ type: 'ready', callId: this.callId, nextFrameSequence, resumed }); }
  }
  install('window', { AudioContext: Context, location: { href: 'http://127.0.0.1/' } });
  install('document', { baseURI: 'http://127.0.0.1/' });
  install('navigator', { mediaDevices: { getUserMedia: () => deferredPermission ? new Promise(resolve => { grant = resolve; }) : Promise.resolve(stream) } });
  install('AudioContext', Context);
  install('AudioWorkletNode', Worklet);
  install('WebSocket', Socket);
  let state!: LiveCallState;
  const call = new LiveInterviewCall(value => { state = value; });
  return {
    call, sockets, worklets, track, contexts,
    get state() { return state; }, get stopped() { return stopped; }, get closed() { return closed; }, get sourceDisconnected() { return sourceDisconnected; }, get workletDisconnected() { return workletDisconnected; },
    grant() { grant(stream); },
    restore() {
      call.stop();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

test('late microphone permission after call cancellation releases audio without opening a socket', async () => {
  const f = fixture(true);
  try {
    const starting = f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    assert.equal(f.state.phase, 'connecting');
    f.call.stop(); f.grant(); await starting;
    assert.equal(f.state.phase, 'off');
    assert.equal(f.sockets.length, 0);
    assert.equal(f.worklets.length, 0);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
  } finally { f.restore(); }
});

test('native call starts capture only once after readiness and mute disables microphone tracks', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!;
    assert.equal(f.worklets.length, 0);
    socket.ready(); socket.ready();
    assert.equal(f.state.phase, 'connected');
    assert.equal(f.worklets.length, 1);
    f.call.toggleMute();
    assert.equal(f.state.muted, true);
    assert.equal(f.track.enabled, false);
    assert.deepEqual(f.worklets[0]!.messages.at(-1), { type: 'mute', muted: true });
    f.call.toggleMute();
    assert.equal(f.track.enabled, true);
    socket.message({ type: 'candidate-caption', text: 'I verified recovery.', final: true, eventId: 'event-1', callId: socket.callId, turnId: 'turn-1', sequence: 1, speakerId: 'candidate', startMs: 0, endMs: 80 });
    assert.equal(f.state.finalCandidateCaption, 'I verified recovery.');
    const lateMessage = socket.onmessage!;
    f.call.stop();
    lateMessage({ data: JSON.stringify({ type: 'ready' }) });
    assert.equal(f.state.phase, 'off');
    assert.equal(f.worklets.length, 1);
    assert.equal(f.stopped, 1);
  } finally { f.restore(); }
});

test('malformed live events close audio and expose recovery instead of leaving a stuck microphone', async () => {
  for (const event of [null, {}, { type: 'caption', text: null }, { type: 'candidate-caption', text: 'hello', final: 'yes' }, { type: 'candidate-activity', speaking: 'yes' }, { type: 'error' }]) {
    const f = fixture();
    try {
      await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
      const socket = f.sockets[0]!;
      socket.ready();
      assert.doesNotThrow(() => socket.message(event));
      assert.equal(f.state.phase, 'error');
      assert.match(f.state.error, /invalid message/i);
      assert.equal(f.stopped, 1);
      assert.equal(f.closed, 1);
      assert.equal(socket.readyState, 3);
    } finally { f.restore(); }
  }
});


test('slow local prefill remains connecting at 45 seconds and readiness clears the startup deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    t.mock.timers.tick(45_000);
    assert.equal(f.state.phase, 'connecting');
    assert.equal(f.stopped, 0);
    assert.equal(f.worklets.length, 0);
    f.sockets[0]!.ready();
    assert.equal(f.state.phase, 'connected');
    assert.equal(f.worklets.length, 1);
    t.mock.timers.tick(LIVE_VOICE_CONNECT_TIMEOUT_MS + 5_000);
    assert.equal(f.state.phase, 'connected', 'The old startup deadline cannot end a ready call');
    assert.equal(f.stopped, 0);
  } finally { f.restore(); }
});

test('startup expires only after the server deadline plus browser setup allowance', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!;
    const lateMessage = socket.onmessage!;
    t.mock.timers.tick(LIVE_VOICE_CONNECT_TIMEOUT_MS + 4_999);
    assert.equal(f.state.phase, 'connecting');
    t.mock.timers.tick(1);
    assert.equal(f.state.phase, 'error');
    assert.match(f.state.error, /took too long to connect/);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
    assert.equal(socket.readyState, 3);
    lateMessage({ data: JSON.stringify({ type: 'ready' }) });
    assert.equal(f.state.phase, 'error');
    assert.equal(f.worklets.length, 0);
  } finally { f.restore(); }
});

test('cancelling a slow startup clears its timer and ignores late readiness', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!;
    const lateMessage = socket.onmessage!;
    t.mock.timers.tick(45_000);
    assert.equal(f.state.phase, 'connecting');
    f.call.stop();
    t.mock.timers.tick(LIVE_VOICE_CONNECT_TIMEOUT_MS + 5_000);
    lateMessage({ data: JSON.stringify({ type: 'ready' }) });
    assert.equal(f.state.phase, 'off');
    assert.equal(socket.readyState, 3);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
    assert.equal(f.worklets.length, 0);
  } finally { f.restore(); }
});


test('reconnect retains microphone and replays only unacknowledged ordered frames', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    const capture = f.worklets[0]!;
    const frame = () => (capture.port.onmessage as unknown as (e: {data: ArrayBuffer}) => void)({ data: new ArrayBuffer(3841) });
    frame(); frame();
    first.message({ type: 'ack', nextFrameSequence: 1 });
    first.onclose!(); frame();
    assert.equal(f.state.reconnecting, true);
    assert.equal(f.stopped, 0);
    t.mock.timers.tick(250);
    const second = f.sockets[1]!;
    assert.equal(second.callId, first.callId);
    assert.equal(second.sent.length, 0);
    second.ready(1, true);
    assert.deepEqual(second.sent.map(value => new DataView((value as Uint8Array).buffer).getUint32(0, true)), [1, 2]);
    assert.equal(f.worklets.length, 1);
    f.call.toggleThinkingTime();
    assert.equal(f.state.conversationPhase, 'holding');
    assert.equal(f.track.enabled, true);
    assert.deepEqual(capture.messages.at(-1), { type: 'clear-playback' });
    assert.equal(second.sent.at(-1), JSON.stringify({ type: 'control', action: 'hold' }));
    f.call.toggleThinkingTime(); f.call.interrupt();
    assert.equal(second.sent.at(-1), JSON.stringify({ type: 'control', action: 'interrupt' }));
    const caption = { type: 'caption', text: 'Hello', eventId: 'event-1', callId: first.callId, turnId: 'turn-1', sequence: 1, speakerId: 'interviewer', startMs: 0, endMs: 80 };
    second.message(caption); second.message(caption);
    assert.equal(f.state.interviewerCaption, 'Hello');
  } finally { f.restore(); }
});

test('reconnect buffering is bounded and cancellation prevents retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    f.sockets[0]!.ready(); f.sockets[0]!.onclose!();
    const capture = f.worklets[0]!;
    for (let i = 0; i < 26; i++) (capture.port.onmessage as unknown as (e: {data: ArrayBuffer}) => void)({ data: new ArrayBuffer(3841) });
    assert.equal(f.state.phase, 'error');
    assert.match(f.state.error, /fell behind/);
    t.mock.timers.tick(3000);
    assert.equal(f.sockets.length, 1);
  } finally { f.restore(); }
});

test('resumed caption snapshots replace previous text and each outage has three retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    const caption = (sequence: number) => ({ type: 'caption', text: 'Full sentence.', eventId: `event-${sequence}`, callId: first.callId, turnId: 'turn-1', sequence, speakerId: 'interviewer', startMs: 0, endMs: 80 });
    first.message(caption(1)); first.onclose!();
    t.mock.timers.tick(250);
    const resumed = f.sockets[1]!; resumed.ready(0, true); resumed.message(caption(2));
    assert.equal(f.state.interviewerCaption, 'Full sentence.');
    resumed.onclose!(); t.mock.timers.tick(250);
    assert.equal(f.sockets.length, 3, 'a recovered call resets its retry delay and budget');
    f.sockets[2]!.onclose!(); t.mock.timers.tick(750);
    f.sockets[3]!.onclose!(); t.mock.timers.tick(1500);
    f.sockets[4]!.onclose!();
    assert.equal(f.state.phase, 'error');
    t.mock.timers.tick(10000);
    assert.equal(f.sockets.length, 5, 'one outage cannot keep retrying forever');
  } finally { f.restore(); }
});

test('acknowledged audio cannot roll back when resuming a call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    (f.worklets[0]!.port.onmessage as unknown as (e: {data: ArrayBuffer}) => void)({ data: new ArrayBuffer(3841) });
    first.message({ type: 'ack', nextFrameSequence: 1 });
    first.onclose!(); t.mock.timers.tick(250);
    f.sockets[1]!.ready(0, true);
    assert.equal(f.state.phase, 'error');
    assert.equal(f.stopped, 1);
  } finally { f.restore(); }
});

test('stop while reconnecting cancels its pending retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    f.sockets[0]!.ready(); f.sockets[0]!.onclose!();
    f.call.stop(); t.mock.timers.tick(10000);
    assert.equal(f.sockets.length, 1);
    assert.equal(f.state.phase, 'off');
    assert.equal(f.stopped, 1);
  } finally { f.restore(); }
});

test('hold and interrupt suppress late audio and stale speaking states until acknowledged', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!; socket.ready();
    const capture = f.worklets[0]!;
    let sequence = 0;
    const phase = (value: string) => socket.message({ type: 'state', phase: value, eventId: `event-${++sequence}`, callId: socket.callId, turnId: 'turn-1', sequence, speakerId: 'interviewer' });
    const audio = () => socket.onmessage!({ data: new ArrayBuffer(3840) } as unknown as { data: string });
    f.call.toggleThinkingTime(); phase('speaking'); audio();
    assert.equal(f.state.conversationPhase, 'holding');
    assert.ok(!capture.messages.some(value => value instanceof ArrayBuffer));
    phase('holding'); audio();
    assert.ok(!capture.messages.some(value => value instanceof ArrayBuffer));
    f.call.toggleThinkingTime(); phase('listening');
    f.call.interrupt(); phase('speaking'); audio();
    assert.ok(!capture.messages.some(value => value instanceof ArrayBuffer));
    phase('listening'); audio();
    assert.ok(capture.messages.some(value => value instanceof ArrayBuffer));
    assert.equal(f.track.enabled, true);
  } finally { f.restore(); }
});

test('resume control remains resume when reconnecting before its acknowledgement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    f.call.toggleThinkingTime();
    first.message({ type: 'state', phase: 'holding', eventId: 'event-1', callId: first.callId, turnId: 'turn-1', sequence: 1, speakerId: 'interviewer' });
    f.call.toggleThinkingTime(); first.onclose!(); t.mock.timers.tick(250);
    f.sockets[1]!.ready(0, true);
    assert.equal(f.sockets[1]!.sent[0], JSON.stringify({ type: 'control', action: 'resume' }));
  } finally { f.restore(); }
});


test('failed call retains unacknowledged audio for explicit retry and discard clears it', async () => {
  const f = fixture();
  try {
    const url = '/api/interviews/synthetic/live-voice';
    await f.call.start(url, 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    (f.worklets[0]!.port.onmessage as unknown as (e: { data: ArrayBuffer }) => void)({ data: new ArrayBuffer(3841) });
    assert.equal(f.call.hasUnsentAudio, true);
    first.message({ type: 'error', message: 'Synthetic outage' });
    assert.equal(f.state.phase, 'error');
    assert.equal(f.call.hasUnsentAudio, true);
    await f.call.start(url, 'fixture-token');
    const second = f.sockets[1]!;
    assert.equal(second.callId, first.callId);
    second.ready(0, true);
    assert.equal(second.sent.filter(value => value instanceof Uint8Array).length, 1);
    f.call.stop();
    assert.equal(f.call.hasUnsentAudio, false);
  } finally { f.restore(); }
});

test('full interviewer utterance survives long captions and reconnect snapshots without replay duplication', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    const beginning = 'Beginning: ' + 'Explain your reasoning. '.repeat(40);
    const ending = ' Finally, describe the outcome?';
    const caption = (sequence: number, text: string, extra = {}) => ({ type: 'caption', text, eventId: `event-${sequence}`, callId: first.callId, turnId: 'turn-1', sequence, speakerId: 'interviewer', startMs: 0, endMs: 80, utteranceStartMs: 0, ...extra });
    first.message(caption(1, beginning));
    t.mock.timers.tick(2000);
    first.message(caption(2, ending));
    first.message(caption(2, ending));
    assert.equal(f.state.fullInterviewerCaption, beginning + ending);
    assert.equal(f.state.interviewerCaption, (beginning + ending).slice(-600));
    first.onclose!(); t.mock.timers.tick(250);
    const resumed = f.sockets[1]!; resumed.ready(0, true);
    assert.equal(f.state.fullInterviewerCaption, beginning + ending, 'question remains readable during reconnect');
    resumed.message(caption(3, beginning + ending, { snapshot: true }));
    resumed.message(caption(4, ' More detail?'));
    assert.equal(f.state.fullInterviewerCaption, beginning + ending + ' More detail?');
    resumed.message(caption(5, 'Next utterance.', { utteranceStartMs: 4000, startMs: 4000, endMs: 4080 }));
    assert.equal(f.state.fullInterviewerCaption, 'Next utterance.');
    resumed.message(caption(6, 'Next turn.', { turnId: 'turn-2' }));
    assert.equal(f.state.fullInterviewerCaption, 'Next turn.');
    assert.equal(f.state.interviewerTurnId, 'turn-2');
    f.call.stop();
    assert.equal(f.state.fullInterviewerCaption, '');
  } finally { f.restore(); }
});

test('thinking controls expose pending acknowledgement and ignore duplicate clicks', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!; socket.ready();
    f.call.toggleThinkingTime(); f.call.toggleThinkingTime();
    assert.equal(f.state.controlPending, true);
    assert.equal(socket.sent.filter(value => typeof value === 'string').length, 1);
    socket.message({ type: 'state', phase: 'holding', eventId: 'event-1', callId: socket.callId, turnId: 'turn-1', sequence: 1, speakerId: 'interviewer' });
    assert.equal(f.state.controlPending, false);
    assert.equal(f.state.conversationPhase, 'holding');
  } finally { f.restore(); }
});

test('native output interruption ends the call and releases microphone, worklet, socket, and context', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    f.sockets[0]!.ready();
    assert.equal(f.state.phase, 'connected');
    f.contexts[0]!.state = 'interrupted';
    f.contexts[0]!.onstatechange?.();
    assert.equal(f.state.phase, 'error');
    assert.match(f.state.error, /Audio output was interrupted/);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
    assert.equal(f.sockets[0]!.readyState, 3);
    assert.equal(f.worklets[0]!.port.onmessage, null);
    assert.equal(f.worklets[0]!.onprocessorerror, null);
    assert.equal(f.sourceDisconnected, 1);
    assert.equal(f.workletDisconnected, 1);
    // The old context cannot mutate the failed call after teardown.
    f.contexts[0]!.onstatechange?.();
    assert.equal(f.state.phase, 'error');
  } finally { f.restore(); }
});

test('native microphone mute interruption ends call and detaches device handlers on teardown', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    f.sockets[0]!.ready();
    f.track.dispatchEvent(new Event('mute'));
    assert.equal(f.state.phase, 'error');
    assert.match(f.state.error, /microphone disconnected or was interrupted/i);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
    assert.equal(f.sockets[0]!.readyState, 3);
    assert.equal(f.sourceDisconnected, 1);
    assert.equal(f.workletDisconnected, 1);
    // A queued device event after cleanup is inert.
    f.track.dispatchEvent(new Event('mute'));
    f.track.dispatchEvent(new Event('unmute'));
    assert.equal(f.state.phase, 'error');
  } finally { f.restore(); }
});
