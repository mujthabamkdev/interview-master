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
  let stopped = 0, closed = 0;
  const track = { enabled: true, stop() { stopped++; }, addEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class Context {
    sampleRate = LIVE_VOICE_SAMPLE_RATE;
    audioWorklet = { async addModule() {} };
    destination = {};
    async resume() {}
    async close() { closed++; }
    createMediaStreamSource() { return { connect: (node: unknown) => node }; }
  }
  const worklets: Worklet[] = [];
  class Worklet {
    messages: unknown[] = [];
    port = { postMessage: (value: unknown) => this.messages.push(value), onmessage: undefined, close() {} };
    constructor() { worklets.push(this); }
    connect() { return this; }
    disconnect() {}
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
    binary() { this.onmessage?.({ data: new ArrayBuffer(3840) } as unknown as {data: string}); }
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
    call, sockets, worklets, track,
    get state() { return state; }, get stopped() { return stopped; }, get closed() { return closed; },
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
    assert.deepEqual(capture.messages.at(-1), { type: 'clear-playback', epoch: (capture.messages.at(-1) as any).epoch });
    assert.equal(second.sent.at(-1), JSON.stringify({ type: 'control', action: 'hold' }));
    f.call.toggleThinkingTime(); f.call.interrupt();
    assert.equal(second.sent.at(-1), JSON.stringify({ type: 'control', action: 'interrupt' }));
    const caption = { type: 'caption', text: 'Hello', eventId: 'event-1', callId: first.callId, turnId: 'turn-1', sequence: 1, speakerId: 'interviewer', startMs: 0, endMs: 80 };
    second.message(caption); second.message(caption);
    assert.equal(f.state.interviewerCaption, '', 'socket captions cannot reveal unheard text');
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

test('socket captions remain hidden and each outage has three retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const first = f.sockets[0]!; first.ready();
    const caption = (sequence: number) => ({ type: 'caption', text: 'Full sentence.', eventId: `event-${sequence}`, callId: first.callId, turnId: 'turn-1', sequence, speakerId: 'interviewer', startMs: 0, endMs: 80 });
    first.message(caption(1)); first.onclose!();
    t.mock.timers.tick(250);
    const resumed = f.sockets[1]!; resumed.ready(0, true); resumed.message(caption(2));
    assert.equal(f.state.interviewerCaption, '');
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
    let frameSequence = 0;
    const audio = () => { socket.message({ type: 'playback-frame', eventId: `event-${++sequence}`, callId: socket.callId, turnId: 'turn-1', sequence, speakerId: 'interviewer', frameSequence: frameSequence++ }); socket.binary(); };
    f.call.toggleThinkingTime(); phase('speaking'); audio();
    assert.equal(f.state.conversationPhase, 'holding');
    assert.ok(!capture.messages.some(value => (value as any).type === 'playback-frame'));
    phase('holding'); audio();
    assert.ok(!capture.messages.some(value => (value as any).type === 'playback-frame'));
    f.call.toggleThinkingTime(); phase('listening');
    f.call.interrupt(); phase('speaking'); audio();
    assert.ok(!capture.messages.some(value => (value as any).type === 'playback-frame'));
    phase('listening'); audio();
    assert.ok(capture.messages.some(value => (value as any).type === 'playback-frame'));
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

test('rendered captions survive recovery, replace utterances, and ignore cleared callbacks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    const url = '/api/interviews/synthetic/live-voice';
    await f.call.start(url, 'fixture-token');
    let socket = f.sockets[0]!; socket.ready();
    const capture = f.worklets[0]!;
    let sequence = 0;
    const frame = (text: string, utteranceStartMs = 0, turnId = 'turn-1') => {
      socket.message({ type: 'playback-frame', eventId: `event-${++sequence}`, sequence, callId: socket.callId, speakerId: 'interviewer', turnId, frameSequence: sequence, caption: {text, utteranceStartMs, sourceStartMs: utteranceStartMs, sourceEndMs: utteranceStartMs + 80} });
      socket.binary();
      return capture.messages.at(-1) as any;
    };
    const render = (message: any) => (capture.port.onmessage as any)({ data: { ...message, type: 'playback-caption' } });
    const beginning = 'Beginning ' + 'reasoning '.repeat(90);
    const first = frame(beginning);
    assert.equal(f.state.fullInterviewerCaption, ''); render(first);
    const next = frame('end'); render(next); render(next);
    assert.equal(f.state.fullInterviewerCaption, beginning + 'end');
    assert.equal(f.state.interviewerCaption, (beginning + 'end').slice(-600));
    const unheard = frame('unheard');
    socket.onclose!(); render(unheard);
    assert.equal(f.state.fullInterviewerCaption, beginning + 'end');
    t.mock.timers.tick(250); socket = f.sockets[1]!; socket.ready(0, true);
    render(frame('new', 4000)); assert.equal(f.state.fullInterviewerCaption, 'new');
    render(frame('turn', 0, 'turn-2')); assert.equal(f.state.fullInterviewerCaption, 'turn');
    socket.message({type: 'error', message: 'synthetic'});
    await f.call.start(url, 'fixture-token');
    assert.equal(f.sockets[2]!.callId, socket.callId);
    assert.equal(f.state.fullInterviewerCaption, 'turn');
  } finally { f.restore(); }
});

 test('unpaired, duplicate, and malformed playback descriptors fail without captions', async () => {
  for (const mode of ['missing', 'duplicate', 'timing', 'identity']) {
    const f = fixture();
    try {
      await f.call.start('/live', 'fixture-token'); const socket = f.sockets[0]!; socket.ready();
      const descriptor = { type: 'playback-frame', callId: socket.callId, eventId: 'e-1', turnId: 't-1', sequence: 1, frameSequence: 0, speakerId: 'interviewer', caption: {text: 'unheard', utteranceStartMs: 0, sourceStartMs: 0, sourceEndMs: 80} };
      if (mode === 'missing') socket.binary();
      else if (mode === 'duplicate') { socket.message(descriptor); socket.message(descriptor); }
      else if (mode === 'timing') socket.message({...descriptor, caption: {...descriptor.caption, sourceEndMs: -1}});
      else socket.message({...descriptor, callId: 'wrong'});
      assert.equal(f.state.phase, 'error'); assert.equal(f.state.interviewerCaption, '');
    } finally { f.restore(); }
  }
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


test('hold between descriptor and PCM discards the pair and survives reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/live', 'fixture-token'); const first = f.sockets[0]!; first.ready();
    const capture = f.worklets[0]!;
    first.message({type: 'playback-frame', eventId: 'e1', sequence: 1, callId: first.callId, turnId: 't1', speakerId: 'interviewer', frameSequence: 0});
    f.call.toggleThinkingTime(); first.binary();
    assert.equal(f.state.phase, 'connected');
    assert.equal(capture.messages.filter((m: any) => m.type === 'playback-frame').length, 0);
    first.onclose!(); t.mock.timers.tick(250);
    const second = f.sockets[1]!; second.ready(0, true);
    assert.equal(second.sent[0], JSON.stringify({type: 'control', action: 'hold'}));
    second.message({type: 'state', phase: 'holding', eventId: 'e2', sequence: 2, callId: first.callId, turnId: 't1', speakerId: 'interviewer'});
    second.message({type: 'playback-frame', eventId: 'e3', sequence: 3, callId: first.callId, turnId: 't1', speakerId: 'interviewer', frameSequence: 1}); second.binary();
    assert.equal(f.state.conversationPhase, 'holding');
    assert.equal(capture.messages.filter((m: any) => m.type === 'playback-frame').length, 0);
  } finally { f.restore(); }
});


test('terminal call without unsent input starts a fresh call on explicit retry', async () => {
  const f = fixture();
  try {
    await f.call.start('/live', 'fixture-token'); const first = f.sockets[0]!; first.ready();
    first.message({type: 'error', message: 'Call ended', terminal: true});
    assert.equal(f.state.phase, 'error');
    await f.call.start('/live', 'fixture-token');
    assert.notEqual(f.sockets[1]!.callId, first.callId);
    f.sockets[1]!.ready(); assert.equal(f.state.phase, 'connected');
  } finally { f.restore(); }
});

test('terminal call preserves unsent input until explicit discard and cannot relabel it', async () => {
  const f = fixture();
  try {
    await f.call.start('/live', 'fixture-token'); const first = f.sockets[0]!; first.ready();
    (f.worklets[0]!.port.onmessage as any)({data: new ArrayBuffer(3841)});
    first.message({type: 'error', message: 'Call ended', terminal: true});
    assert.equal(f.call.hasUnsentAudio, true);
    await f.call.start('/live', 'fixture-token');
    assert.equal(f.sockets.length, 1); assert.equal(f.call.hasUnsentAudio, true);
    assert.match(f.state.error, /explicitly discard/);
    f.call.stop(); assert.equal(f.call.hasUnsentAudio, false);
    await f.call.start('/live', 'fixture-token');
    assert.notEqual(f.sockets[1]!.callId, first.callId);
    f.sockets[1]!.ready(); assert.equal(f.sockets[1]!.sent.length, 0);
  } finally { f.restore(); }
});

test('malformed terminal error flags fail validation', async () => {
  const f = fixture();
  try {
    await f.call.start('/live', 'fixture-token'); f.sockets[0]!.ready();
    f.sockets[0]!.message({type: 'error', message: 'ended', terminal: 'yes'});
    assert.match(f.state.error, /invalid message/);
  } finally { f.restore(); }
});
