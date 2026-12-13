import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandidateActivity, type CandidateActivityOptions } from '../src/app/candidate-activity.js';
import { LIVE_VOICE_FRAME_BYTES as BYTES, LIVE_VOICE_PROTOCOL } from '../shared/live-voice.js';

// Entirely synthetic audio graph, local clock and sockets; no device or network.
function fixture(options: { rate?: number; deferredModule?: boolean; moduleFails?: boolean } = {}) {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value }); };
  let time = 0, id = 0, stopped = 0, closedContexts = 0, disconnected = 0, ready = 0, unavailable = 0;
  let retentionToken = -1;
  let finishModule!: () => void;
  const timers = new Map<number, { at: number; run: () => void }>();
  const worklets: Worklet[] = [], sockets: Socket[] = [], events: { speaking: boolean; preRoll?: Blob; retentionToken?: number }[] = [];
  const stream = { getTracks: () => [{ stop() { stopped++; } }] } as unknown as MediaStream;
  const context = { sampleRate: options.rate ?? 24000, destination: {},
    audioWorklet: { addModule: async () => { if (options.moduleFails) throw new Error('unsupported'); if (options.deferredModule) await new Promise<void>(resolve => { finishModule = resolve; }); } },
    createMediaStreamSource: (value: MediaStream) => { assert.equal(value, stream); return { connect() {}, disconnect() { disconnected++; } }; },
    close() { closedContexts++; },
  } as unknown as AudioContext;
  class Worklet {
    onprocessorerror: (() => void) | null = null;
    port = { onmessage: null as ((event: { data: unknown }) => void) | null, closeCount: 0, close() { this.closeCount++; } };
    constructor(public owner: AudioContext, public name: string, public options: AudioWorkletNodeOptions) { worklets.push(this); }
    connect() {} disconnect() { disconnected++; }
    frame(value = 1, size = BYTES + 1) { const data = new ArrayBuffer(size); new Uint8Array(data).fill(value); this.port.onmessage?.({ data }); return data; }
  }
  class Socket {
    static OPEN = 1; readyState = 1; bufferedAmount = 0; binaryType = ''; closeCount = 0; sent: ArrayBuffer[] = [];
    onmessage: ((event: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor(public url: URL, public protocols: string[]) { sockets.push(this); }
    close() { this.closeCount++; this.readyState = 3; } send(value: ArrayBuffer) { this.sent.push(value); }
    message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
    result(speaking: boolean) { this.message({ type: 'candidate-activity', speaking }); }
  }
  install('document', { baseURI: 'http://127.0.0.1:4000/' }); install('AudioWorkletNode', Worklet); install('WebSocket', Socket);
  install('performance', { now: () => time });
  install('setTimeout', (run: () => void, delay: number) => { const key = ++id; timers.set(key, { at: time + delay, run }); return key; });
  install('clearTimeout', (key: number) => timers.delete(key));
  const controller = new AbortController();
  const args: CandidateActivityOptions = { url: '/api/interviews/synthetic/candidate-activity', token: 'test-only', context, stream, signal: controller.signal, ready: () => { ready++; }, unavailable: () => { unavailable++; }, retentionToken: () => retentionToken, activity: (speaking, preRoll, retentionToken) => events.push({ speaking, preRoll, retentionToken }) };
  const monitor = createCandidateActivity(args);
  const flush = async () => { for (let n = 0; n < 8; n++) await Promise.resolve(); };
  return { monitor, controller, context, stream, worklets, sockets, events, flush,
    get ready() { return ready; }, get unavailable() { return unavailable; }, get stopped() { return stopped; }, get closedContexts() { return closedContexts; }, get disconnected() { return disconnected; }, get timers() { return timers.size; },
    finishModule() { finishModule(); },
    setRetentionToken(value: number) { retentionToken = value; },
    async advance(ms: number) { time += ms; for (const [key, timer] of [...timers]) if (timer.at <= time && timers.has(key)) { timers.delete(key); timer.run(); } await flush(); },
    restore() { monitor.close(); for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); },
  };
}

test('neural readiness gates exact PCM frames and reuses the caller audio graph', async () => {
  const f = fixture();
  try {
    await f.flush(); const socket = f.sockets[0]!;
    assert.deepEqual(socket.protocols, [LIVE_VOICE_PROTOCOL, 'auth.test-only']);
    assert.equal(socket.url.href, 'ws://127.0.0.1:4000/api/interviews/synthetic/candidate-activity');
    assert.equal(f.worklets.length, 0); socket.result(true); assert.equal(f.events.length, 0);
    socket.message({ type: 'ready' }); socket.message({ type: 'ready' });
    assert.equal(f.ready, 1); assert.equal(f.worklets.length, 1);
    const worklet = f.worklets[0]!;
    assert.equal(worklet.owner, f.context); assert.equal(worklet.name, 'interview-audio');
    assert.equal(worklet.options.processorOptions.frameSamples, 1920);
    const input = worklet.frame(7); new Uint8Array(input)[BYTES] = 99;
    assert.equal(socket.sent.length, 1); assert.equal(socket.sent[0]!.byteLength, 3840);
    assert.equal(new Uint8Array(socket.sent[0]!)[3839], 7);
    worklet.port.onmessage?.({ data: { type: 'activity', candidateSpeaking: true } });
    assert.equal(f.events.length, 0, 'worklet loudness/activity is not neural speech');
    socket.result(true); assert.equal(f.events.length, 1);
    assert.equal(f.events[0]!.preRoll!.type, 'audio/wav');
    f.monitor.close(); assert.equal(socket.closeCount, 1); assert.equal(worklet.port.closeCount, 1);
    assert.equal(f.disconnected, 2); assert.equal(f.timers, 0); assert.equal(f.stopped, 0); assert.equal(f.closedContexts, 0);
  } finally { f.restore(); }
});

test('pre-roll is a valid bounded 640ms WAV and repeated speech results are deduplicated', async () => {
  const f = fixture();
  try {
    await f.flush(); const socket = f.sockets[0]!; socket.message({ type: 'ready' }); const worklet = f.worklets[0]!;
    for (let n = 1; n <= 12; n++) { worklet.frame(n); socket.result(n === 12); }
    assert.equal(f.events.length, 1); const wave = await f.events[0]!.preRoll!.arrayBuffer(), view = new DataView(wave);
    assert.equal(wave.byteLength, 44 + 8 * BYTES); assert.equal(view.getUint32(24, true), 24000);
    assert.equal(view.getUint16(22, true), 1); assert.equal(view.getUint16(34, true), 16);
    assert.equal(view.getUint32(40, true), 8 * BYTES);
    assert.equal(new TextDecoder().decode(wave.slice(0, 4)), 'RIFF'); assert.equal(new Uint8Array(wave)[44], 5);
    worklet.frame(); socket.result(true); assert.equal(f.events.length, 1);
    worklet.frame(); socket.result(false); assert.equal(f.events.length, 2);
    worklet.frame(); socket.result(true); assert.equal(f.events.length, 3);
  } finally { f.restore(); }
});

test('clear discards old frame results and ring data; abort removes every callback', async () => {
  const f = fixture();
  try {
    await f.flush(); const socket = f.sockets[0]!; socket.message({ type: 'ready' }); const worklet = f.worklets[0]!;
    worklet.frame(8); f.monitor.clear(); worklet.frame(9);
    socket.result(true); assert.equal(f.events.length, 0, 'pre-clear response cannot interrupt a later phase');
    socket.result(true); assert.equal(f.events.length, 1); assert.equal(f.events[0]!.preRoll!.size, 44 + BYTES);
    assert.equal(new Uint8Array(await f.events[0]!.preRoll!.arrayBuffer())[44], 9);
    const lateFrame = worklet.port.onmessage!, lateMessage = socket.onmessage!;
    f.controller.abort(); lateFrame({ data: new ArrayBuffer(BYTES + 1) }); lateMessage({ data: JSON.stringify({ type: 'candidate-activity', speaking: true }) });
    assert.equal(f.events.length, 1); assert.equal(socket.sent.length, 2); assert.equal(f.timers, 0);
    assert.equal(f.stopped, 0); assert.equal(f.closedContexts, 0);
  } finally { f.restore(); }
});

for (const mode of ['wrong-rate', 'module-error', 'init-timeout', 'ready-timeout', 'frame-timeout', 'backpressure', 'pending-bound', 'wrong-frame', 'server-error'] as const) {
  test(`optional activity fails closed without touching caller audio: ${mode}`, async () => {
    const f = fixture({ rate: mode === 'wrong-rate' ? 48000 : 24000, moduleFails: mode === 'module-error', deferredModule: mode === 'init-timeout' });
    try {
      await f.flush();
      if (mode === 'init-timeout') { await f.advance(12000); f.finishModule(); await f.flush(); assert.equal(f.sockets.length, 0); }
      else if (mode === 'ready-timeout') await f.advance(12000);
      else if (!['wrong-rate', 'module-error'].includes(mode)) {
        const socket = f.sockets[0]!; socket.message({ type: 'ready' }); const node = f.worklets[0]!;
        if (mode === 'frame-timeout') { node.frame(); await f.advance(2500); }
        if (mode === 'backpressure') { socket.bufferedAmount = BYTES * 4 + 1; node.frame(); }
        if (mode === 'pending-bound') { for (let n = 0; n < 5; n++) node.frame(); assert.equal(socket.sent.length, 4); }
        if (mode === 'wrong-frame') node.frame(1, BYTES);
        if (mode === 'server-error') socket.message({ type: 'error', error: 'not exposed or logged' });
      }
      assert.equal(f.unavailable, 1); assert.equal(f.events.length, 0); assert.equal(f.timers, 0);
      assert.equal(f.stopped, 0); assert.equal(f.closedContexts, 0);
    } finally { f.restore(); }
  });
}

test('abort while worklet module loads cannot open a late socket or worklet', async () => {
  const f = fixture({ deferredModule: true });
  try { f.controller.abort(); f.finishModule(); await f.flush(); assert.equal(f.sockets.length, 0); assert.equal(f.worklets.length, 0); assert.equal(f.unavailable, 0); assert.equal(f.timers, 0); }
  finally { f.restore(); }
});


test('pre-roll retention uses the capture boundary epoch rather than the delayed neural-result preference', async () => {
  const f = fixture();
  try {
    await f.flush(); const socket = f.sockets[0]!; socket.message({ type: 'ready' }); const node = f.worklets[0]!;
    node.frame(4); f.setRetentionToken(7); socket.result(true);
    assert.equal(f.events[0]!.retentionToken, -1, 'audio captured while off stays off after enabling');
    node.frame(); socket.result(false);
    for (let index = 0; index < 8; index++) { node.frame(8); socket.result(false); }
    node.frame(8); f.setRetentionToken(9); socket.result(true);
    assert.equal(f.events.at(-1)!.retentionToken, 7, 'delayed result preserves old capture epoch, which the retention owner rejects');
  } finally { f.restore(); }
});

test('pre-roll spanning retention off/on or a clear is conservatively ineligible until the full ring is current', async () => {
  const f = fixture();
  try {
    f.setRetentionToken(11); await f.flush(); const socket = f.sockets[0]!; socket.message({ type: 'ready' }); const node = f.worklets[0]!;
    node.frame(); socket.result(false); f.setRetentionToken(-1); node.frame(); socket.result(false); f.setRetentionToken(13); node.frame(); socket.result(true);
    assert.equal(f.events.at(-1)!.retentionToken, -1);
    node.frame(); socket.result(false); f.monitor.clear(); node.frame(); socket.result(true);
    assert.equal(f.events.at(-1)!.retentionToken, -1, 'a partly captured frame after clear cannot inherit newly enabled retention');
    node.frame(); socket.result(false);
    for (let index = 0; index < 8; index++) { node.frame(); socket.result(false); }
    node.frame(); socket.result(true); assert.equal(f.events.at(-1)!.retentionToken, 13);
  } finally { f.restore(); }
});
