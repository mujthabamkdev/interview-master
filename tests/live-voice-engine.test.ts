import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';

// Exercise the engine lifecycle without native models, network, or microphone.
type WorkerState = {
  supported: boolean;
  process?: { kill(): void };
  ready: boolean;
  startup?: Promise<boolean>;
  warm(): Promise<boolean>;
};

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'interview-voice-engine-'));
  mkdirSync(join(directory, 'live-voice', 'voices'), { recursive: true });
  writeFileSync(join(directory, 'live-voice', 'voices', 'NATF1.npz'), 'synthetic voice');
  writeFileSync(join(directory, 'live-voice', 'installed'), 'personaplex-natf1-streaming-captions-smart-turn-v3.2\n');
  writeFileSync(join(directory, 'live-voice', 'smart-turn-v3.2-cpu.onnx'), 'synthetic semantic model');
  for (const file of ['venv/bin/python', 'model.q4.safetensors', 'tokenizer-e351c8d8-checkpoint125.safetensors', 'tokenizer_spm_32k_3.model', 'silero_vad.onnx', 'sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/model.int8.onnx', 'sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/tokens.txt']) {
    mkdirSync(join(directory, 'live-voice', file, '..'), { recursive: true });
    writeFileSync(join(directory, 'live-voice', file), 'synthetic installed asset');
  }
  const engine = new LiveVoiceEngine({ NODE_ENV: 'test', INTERVIEW_DATA_DIR: directory }, () => {});
  const state = engine as unknown as WorkerState;
  // Simulate a supported Mac while keeping warm() entirely test-controlled.
  state.supported = true;
  t.after(() => { engine.shutdown(); rmSync(directory, { recursive: true, force: true }); });
  return { engine, state, directory };
}

test('a stopped live voice worker warms again on the next interview request', async t => {
  const { engine, state } = fixture(t);
  let starts = 0;
  state.warm = async () => {
    starts++;
    state.process = { kill() {} };
    state.ready = true;
    return true;
  };
  state.startup = Promise.resolve(true); // Previous worker started, then stopped.
  assert.equal(engine.status, 'unavailable');
  assert.equal(await engine.available(), true);
  assert.equal(starts, 1);
  assert.equal(engine.status, 'ready');
  assert.equal(await engine.available(), true);
  assert.equal(starts, 1, 'Do not restart a healthy worker');
  engine.shutdown();
  assert.equal(await engine.available(), true);
  assert.equal(starts, 2, 'Recover after another worker stops');
});

test('concurrent live voice requests share warm-up and a failed attempt can be retried', async t => {
  const { engine, state } = fixture(t);
  let starts = 0;
  let finish!: (ready: boolean) => void;
  state.warm = () => {
    starts++;
    state.process = { kill() {} };
    return new Promise(resolve => { finish = resolve; });
  };
  const first = engine.available(), second = engine.available();
  assert.equal(starts, 1);
  assert.equal(engine.status, 'warming');
  engine.shutdown();
  finish(false);
  assert.deepEqual(await Promise.all([first, second]), [false, false]);
  assert.equal(starts, 1, 'Do not loop on a failing startup');
  const retry = engine.available(), concurrentRetry = engine.available();
  assert.equal(starts, 2);
  state.ready = true;
  finish(true);
  assert.deepEqual(await Promise.all([retry, concurrentRetry]), [true, true]);
});

test('live voice retry never bypasses unsupported environments or missing installation', async t => {
  const { engine, state, directory } = fixture(t);
  let starts = 0;
  state.warm = async () => { starts++; return false; };
  state.supported = false;
  assert.equal(await engine.available(), false);
  state.supported = true;
  rmSync(join(directory, 'live-voice', 'installed'));
  assert.equal(await engine.available(), false);
  assert.equal(starts, 0);
  for (const env of [{ NODE_ENV: 'test' }, { INTERVIEW_REMOTE_MODE: '1' }, { INTERVIEW_DEPLOYMENT: 'remote' }]) {
    const disabled = new LiveVoiceEngine({ ...env, INTERVIEW_DATA_DIR: directory }, () => {});
    assert.equal((disabled as unknown as WorkerState).supported, false);
    assert.equal(await disabled.available(), false);
  }
});


test('the default requires the female voice asset instead of silently using the installed male voice', async t => {
  const { engine, state, directory } = fixture(t);
  rmSync(join(directory, 'live-voice', 'voices', 'NATF1.npz'));
  writeFileSync(join(directory, 'live-voice', 'voices', 'NATM1.npz'), 'synthetic old voice');
  let starts = 0;
  state.warm = async () => { starts++; return false; };
  assert.equal(await engine.available(), false);
  assert.equal(starts, 0);
  const explicit = new LiveVoiceEngine({ NODE_ENV: 'test', INTERVIEW_DATA_DIR: directory, INTERVIEW_LIVE_VOICE: 'NATM1' }, () => {});
  const explicitState = explicit as unknown as WorkerState;
  explicitState.supported = true;
  explicitState.warm = async () => { starts++; return false; };
  assert.equal(await explicit.available(), false);
  assert.equal(starts, 1, 'an explicit installed voice remains usable');
});

test('open serializes prompt and optional trusted opening as one intact worker packet', t => {
  for (const opening of ['I’m Maya. What did you own?\nExplain "your" decision.', undefined]) {
    const { engine, state } = fixture(t);
    const writes: string[] = [];
    state.process = { kill() {}, stdin: { write(value: string) { writes.push(value); } } } as WorkerState['process'];
    state.ready = true;
    const prompt = 'Policy\nUNTRUSTED_INTERVIEW_BRIEF={"resume":"candidate text \\ escapes"}';
    const callbacks = { ready() {}, frame() {}, failed() {} };
    assert.equal(engine.open(prompt, callbacks, opening), true);
    assert.equal(writes.length, 1);
    const packet = writes[0]!;
    assert.equal(packet[0], '\x00');
    assert.equal(packet.at(-1), '\n');
    assert.equal(packet.slice(1, -1).includes('\n'), false, 'Embedded newlines stay JSON escaped');
    const payload = JSON.parse(packet.slice(1, -1));
    assert.deepEqual(payload, opening === undefined ? { prompt, voiceId: 'NATF1', nativeCandidatePauseMs: 1440 } : { prompt, opening, voiceId: 'NATF1', nativeCandidatePauseMs: 1440 });
    assert.equal(Object.hasOwn(payload, 'opening'), opening !== undefined);
    assert.equal(engine.open('replacement', callbacks, opening), false, 'An active call cannot overwrite the worker packet');
    assert.equal(writes.length, 1);
  }
});

test('turn controls validate actions and only write to an active unreleased call', t => {
  const { engine, state } = fixture(t);
  const writes: Array<string | Buffer> = [];
  state.process = { kill() {}, stdin: { write(value: string | Buffer) { writes.push(value); } } } as WorkerState['process'];
  state.ready = true;
  assert.equal(engine.control('hold'), false);
  assert.equal(engine.open('prompt', { ready() {}, frame() {}, failed() {} }), true);
  for (const [index, action] of (['hold', 'resume', 'interrupt'] as const).entries()) {
    assert.equal(engine.control(action), true);
    assert.deepEqual(writes.at(-1), Buffer.from([4, index]));
  }
  assert.equal(engine.control('invalid' as 'hold'), false);
  assert.equal(writes.length, 4);
  (engine as unknown as { onRelease?: () => void }).onRelease = () => {};
  assert.equal(engine.control('resume'), false);
  assert.equal(writes.length, 4);
});

test('old voice installations and missing semantic model never trigger expensive warm retries', async t => {
  const { engine, state, directory } = fixture(t);
  const marker = join(directory, 'live-voice', 'installed');
  const model = join(directory, 'live-voice', 'smart-turn-v3.2-cpu.onnx');
  let starts = 0;
  state.warm = async () => { starts++; state.process = { kill() {} }; state.ready = true; return true; };
  for (const old of ['personaplex-natf1-streaming-captions\n', 'test fixture', '', 'personaplex-natf1-streaming-captions-smart-turn-v3.20']) {
    writeFileSync(marker, old);
    assert.equal(await engine.available(), false);
    assert.equal(await engine.available(), false);
  }
  writeFileSync(marker, 'personaplex-natf1-streaming-captions-smart-turn-v3.2\n');
  rmSync(model);
  assert.equal(await engine.available(), false);
  assert.equal(starts, 0);
  writeFileSync(model, 'synthetic semantic model');
  assert.equal(await engine.available(), true);
  assert.equal(starts, 1, 'Current marker and model permit one ordinary startup');
});

test('capabilities distinguish unsupported, missing, stopped, warming, ready and occupied workers', t => {
  const { engine, state, directory } = fixture(t);
  state.supported = false;
  assert.equal(engine.capability.state, 'unsupported');
  state.supported = true;
  assert.equal(engine.capability.state, 'unavailable');
  state.process = { kill() {}, stdin: { write() {} } } as WorkerState['process'];
  assert.equal(engine.capability.state, 'warming');
  state.ready = true;
  assert.equal(engine.capability.state, 'ready');
  engine.open('fixture', { ready() {}, frame() {}, failed() {} });
  assert.equal(engine.capability.state, 'busy');
  assert.equal(engine.status, 'ready', 'Legacy call flag retains compatibility; capability is authoritative for new starts.');
  engine.shutdown();
  rmSync(join(directory, 'live-voice', 'model.q4.safetensors'));
  assert.equal(engine.capability.state, 'assets_missing');
  assert.deepEqual(engine.capability.languages, ['en']);
  assert.equal(engine.capability.destination, 'companion');
});

 test('voice choices expose only installed curated voices and reject substitutions', t => {
  const { engine, state, directory } = fixture(t);
  writeFileSync(join(directory, 'live-voice', 'voices', 'NATM1.npz'), 'synthetic voice');
  assert.deepEqual(engine.voices.map(v => v.id).sort(), ['NATF1', 'NATM1']);
  const writes: string[] = [];
  state.process = { kill() {}, stdin: { write(value: string) { writes.push(value); } } } as WorkerState['process'];
  state.ready = true;
  const output = { ready() {}, frame() {}, failed() {} };
  for (const id of ['NATF0', '../NATM1', '', 'ROBOT']) assert.equal(engine.open('brief', output, undefined, id), false);
  assert.equal(writes.length, 0);
  assert.equal(engine.open('brief', output, undefined, 'NATM1'), true);
  assert.equal(JSON.parse(writes[0]!.slice(1)).voiceId, 'NATM1');
 });

 test('open forwards each candidate pause preset to the synthetic worker', t => {
  for (const pause of [1440, 3000, 6000] as const) {
    const { engine, state } = fixture(t);
    const writes: string[] = [];
    state.process = { kill() {}, stdin: { write(value: string) { writes.push(value); } } } as WorkerState['process'];
    state.ready = true;
    assert.equal(engine.open('brief', { ready() {}, frame() {}, failed() {} }, undefined, undefined, pause), true);
    assert.equal(JSON.parse(writes[0]!.slice(1)).nativeCandidatePauseMs, pause);
  }
});
