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
  writeFileSync(join(directory, 'live-voice', 'installed'), 'test fixture');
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
