import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveInterviewCall, type LiveCallState } from '../src/app/live-interview-call.js';
import { LIVE_VOICE_PREPARATION_TIMEOUT_MS, LIVE_VOICE_SAMPLE_RATE } from '../shared/live-voice.js';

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
    constructor() { sockets.push(this); }
    close() { this.readyState = 3; }
    send() {}
    message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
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
    socket.message({ type: 'ready' }); socket.message({ type: 'ready' });
    assert.equal(f.state.phase, 'connected');
    assert.equal(f.worklets.length, 1);
    f.call.toggleMute();
    assert.equal(f.state.muted, true);
    assert.equal(f.track.enabled, false);
    assert.deepEqual(f.worklets[0]!.messages.at(-1), { type: 'mute', muted: true });
    f.call.toggleMute();
    assert.equal(f.track.enabled, true);
    socket.message({ type: 'candidate-caption', text: 'I verified recovery.', final: true });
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
      socket.message({ type: 'ready' });
      assert.doesNotThrow(() => socket.message(event));
      assert.equal(f.state.phase, 'error');
      assert.match(f.state.error, /invalid message/i);
      assert.equal(f.stopped, 1);
      assert.equal(f.closed, 1);
      assert.equal(socket.readyState, 3);
    } finally { f.restore(); }
  }
});

test('avatar level is bounded, silent off playback, and cleared on disconnect and stop', async () => {
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!;
    socket.message({ type: 'ready' });
    const activity = (data: unknown) => (f.worklets[0]!.port.onmessage as unknown as (event: {data: unknown}) => void)({ data });
    activity({ type: 'playback-level', level: .6 });
    assert.equal(f.state.interviewerLevel, 0);
    activity({ type: 'activity', interviewerSpeaking: true, candidateSpeaking: false });
    for (const [level, expected] of [[.3, .3], [5, 1], [-1, 0], [NaN, 0], [Infinity, 0]]) {
      activity({ type: 'playback-level', level });
      assert.equal(f.state.interviewerLevel, expected);
    }
    activity({ type: 'playback-level', level: .7 });
    activity({ type: 'activity', interviewerSpeaking: false, candidateSpeaking: false });
    assert.equal(f.state.interviewerLevel, 0);
    activity({ type: 'activity', interviewerSpeaking: true, candidateSpeaking: false });
    activity({ type: 'playback-level', level: .7 });
    socket.onclose?.();
    assert.equal(f.state.interviewerLevel, 0);
    f.call.stop();
    activity({ type: 'playback-level', level: 1 });
    assert.equal(f.state.interviewerLevel, 0, 'Late audio events cannot revive the avatar');
  } finally { f.restore(); }
});


test('readiness after 30 seconds connects within the shared preparation deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    t.mock.timers.tick(30_340);
    assert.equal(f.state.phase, 'connecting');
    f.sockets[0]!.message({ type: 'ready' });
    assert.equal(f.state.phase, 'connected');
    t.mock.timers.tick(LIVE_VOICE_PREPARATION_TIMEOUT_MS + 5_000);
    assert.equal(f.state.phase, 'connected', 'Readiness clears the connection watchdog');
    assert.equal(f.stopped, 0);
  } finally { f.restore(); }
});

test('client preparation deadline releases audio and ignores a late ready callback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture();
  try {
    await f.call.start('/api/interviews/synthetic/live-voice', 'fixture-token');
    const socket = f.sockets[0]!;
    const lateMessage = socket.onmessage!;
    t.mock.timers.tick(LIVE_VOICE_PREPARATION_TIMEOUT_MS + 4_999);
    assert.equal(f.state.phase, 'connecting', 'Client allows the server deadline plus transport margin');
    t.mock.timers.tick(1);
    assert.equal(f.state.phase, 'error');
    assert.match(f.state.error, /too long to connect/);
    assert.equal(f.stopped, 1);
    assert.equal(f.closed, 1);
    assert.equal(socket.readyState, 3);
    lateMessage({ data: JSON.stringify({ type: 'ready' }) });
    assert.equal(f.state.phase, 'error');
    assert.equal(f.worklets.length, 0);
  } finally { f.restore(); }
});
