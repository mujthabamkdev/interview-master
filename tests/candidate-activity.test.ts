import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs, { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { CandidateActivity, CANDIDATE_ACTIVITY_FRAME_BYTES, CANDIDATE_ACTIVITY_FRAME_MS, CANDIDATE_ACTIVITY_QUEUE_FRAMES, CANDIDATE_ACTIVITY_STARTUP_MS } from '../server/candidate-activity.js';

class FakeWorker extends EventEmitter {
  writes: Buffer[] = [];
  writeAccepted = true;
  kills = 0;
  stdin = Object.assign(new EventEmitter(), {
    writableLength: 0,
    write: (data: Buffer) => { this.writes.push(Buffer.from(data)); return this.writeAccepted; },
  });
  stdout = new EventEmitter();
  stderr = Object.assign(new EventEmitter(), { resume() {} });
  kill(signal: string) { assert.equal(signal, 'SIGKILL'); this.kills++; return true; }
  result(value: number) { this.stdout.emit('data', Buffer.from([value])); }
}

function fixture(t: TestContext) {
  // CandidateActivity is macOS/arm64-only in production. The worker protocol
  // remains portable to Linux CI when the fixture supplies the sandbox binary
  // as a controlled capability, while runtime/VAD assets stay real temp files.
  const originalExistsSync = fs.existsSync;
  const sandboxAvailable = process.env.CANDIDATE_ACTIVITY_TEST_SANDBOX !== 'missing';
  fs.existsSync = path => path === '/usr/bin/sandbox-exec' ? sandboxAvailable : originalExistsSync(path);
  syncBuiltinESMExports();
  t.after(() => { fs.existsSync = originalExistsSync; syncBuiltinESMExports(); });
  const directory = mkdtempSync(join(tmpdir(), 'candidate-activity-'));
  mkdirSync(join(directory, 'live-voice/venv/bin'), { recursive: true });
  writeFileSync(join(directory, 'live-voice/venv/bin/python'), 'fake runtime');
  writeFileSync(join(directory, 'live-voice/silero_vad.onnx'), 'fake VAD');
  const workers: FakeWorker[] = [];
  const commands: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const env = { NODE_ENV: 'test', INTERVIEW_DATA_DIR: directory };
  const factory = (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
    commands.push({ command, args, env: options.env });
    const worker = new FakeWorker(); workers.push(worker);
    return worker as unknown as ChildProcessWithoutNullStreams;
  };
  const engine = new CandidateActivity(env, factory);
  (engine as unknown as { supported: boolean }).supported = true;
  if (!sandboxAvailable) assert.equal(engine.available(), false);
  let ready = 0, failed = 0;
  const activity: boolean[] = [];
  const output = { ready() { ready++; }, failed() { failed++; }, activity(value: boolean) { activity.push(value); } };
  t.after(() => { engine.shutdown(); rmSync(directory, { recursive: true, force: true }); });
  return { engine, workers, commands, env, factory, directory, output, activity, counts: () => ({ ready, failed }) };
}

const frame = () => Buffer.alloc(CANDIDATE_ACTIVITY_FRAME_BYTES, 42);

test('availability never spawns or performs inference; open is local-only and exclusive', t => {
  const f = fixture(t);
  assert.equal(f.engine.available(), true);
  assert.equal(f.engine.status, 'idle');
  assert.equal(f.workers.length, 0);
  for (const env of [{ INTERVIEW_REMOTE_MODE: '1' }, { INTERVIEW_DEPLOYMENT: 'remote' }, { NODE_ENV: 'test' }]) {
    const disabled = new CandidateActivity({ ...f.env, ...env }, f.factory);
    assert.equal(disabled.available(), false);
    assert.equal(disabled.open(f.output), false);
  }
  assert.equal(f.engine.open(f.output), true);
  assert.equal(f.engine.open(f.output), false);
  assert.equal(f.engine.status, 'starting');
  assert.equal(f.engine.send(frame()), false);
  assert.deepEqual(f.workers[0].writes, [], 'No startup silence or synthetic inference');
  const command = f.commands[0];
  assert.equal(command.command, '/usr/bin/sandbox-exec');
  assert.ok(command.args.includes('(version 1)(allow default)(deny network*)'));
  assert.ok(command.args.includes(join(f.directory, 'live-voice/venv/bin/python')));
  assert.ok(command.args.some(arg => arg.endsWith('/candidate-activity-worker.py')));
  assert.deepEqual(Object.keys(command.env).sort(), ['HF_HUB_OFFLINE', 'HOME', 'OMP_NUM_THREADS', 'PATH']);
});

test('a missing sandbox capability stays unavailable without spawning', t => {
  const previous = process.env.CANDIDATE_ACTIVITY_TEST_SANDBOX;
  process.env.CANDIDATE_ACTIVITY_TEST_SANDBOX = 'missing';
  t.after(() => { if (previous === undefined) delete process.env.CANDIDATE_ACTIVITY_TEST_SANDBOX; else process.env.CANDIDATE_ACTIVITY_TEST_SANDBOX = previous; });
  const f = fixture(t);
  assert.equal(f.engine.available(), false);
  assert.equal(f.engine.open(f.output), false);
  assert.equal(f.workers.length, 0);
});

test('a missing runtime or VAD asset stays unavailable without spawning', t => {
  const f = fixture(t);
  rmSync(join(f.directory, 'live-voice/silero_vad.onnx'));
  assert.equal(f.engine.available(), false);
  assert.equal(f.engine.open(f.output), false);
  writeFileSync(join(f.directory, 'live-voice/silero_vad.onnx'), 'fake VAD');
  rmSync(join(f.directory, 'live-voice/venv/bin/python'));
  assert.equal(f.engine.available(), false);
  assert.equal(f.engine.open(f.output), false);
  assert.equal(f.workers.length, 0);
});

test('frames produce booleans in order with bounded copies and no unsolicited activity', t => {
  const f = fixture(t); f.engine.open(f.output);
  const w = f.workers[0]; w.result(0);
  assert.equal(f.engine.status, 'ready');
  assert.deepEqual(f.counts(), { ready: 1, failed: 0 });
  const input = frame();
  assert.equal(f.engine.send(input), true);
  assert.equal(f.engine.send(input), true);
  input.fill(0);
  assert.equal(w.writes.length, 1);
  w.result(2);
  assert.equal(w.writes.length, 2);
  assert.equal(w.writes[1][0], 42, 'Queued input is copied');
  w.result(1);
  assert.deepEqual(f.activity, [true, false]);
  w.result(2);
  assert.equal(f.counts().failed, 1, 'Unsolicited result fails closed');
  assert.equal(w.kills, 1);
});

test('oversized, undersized and nonbinary PCM fail closed without writing', t => {
  const f = fixture(t);
  for (const input of [Buffer.alloc(CANDIDATE_ACTIVITY_FRAME_BYTES + 1), Buffer.alloc(1), 'audio' as unknown as Buffer]) {
    f.engine.open(f.output); const w = f.workers.at(-1)!; w.result(0);
    assert.equal(f.engine.send(input), false);
    assert.equal(w.writes.length, 0);
    assert.equal(w.kills, 1);
    w.emit('close');
  }
  assert.equal(f.counts().failed, 3);
});

test('stdout is bounded and malformed startup/output is rejected', t => {
  const f = fixture(t);
  for (const data of [Buffer.from([2]), Buffer.alloc(65536), Buffer.from('ready'), '0']) {
    f.engine.open(f.output); const w = f.workers.at(-1)!;
    w.stdout.emit('data', data);
    assert.equal(w.kills, 1); w.emit('close');
  }
  f.engine.open(f.output); const w = f.workers.at(-1)!; w.result(0);
  f.engine.send(frame()); w.result(9);
  assert.equal(w.kills, 1);
  assert.equal(f.counts().failed, 5);
});

test('queue overflow and writable backpressure terminate without unbounded buffering', t => {
  const f = fixture(t); f.engine.open(f.output);
  let w = f.workers[0]; w.result(0);
  for (let i = 0; i <= CANDIDATE_ACTIVITY_QUEUE_FRAMES; i++) assert.equal(f.engine.send(frame()), true);
  assert.equal(f.engine.send(frame()), false);
  assert.equal(w.writes.length, 1);
  w.emit('close'); f.engine.open(f.output); w = f.workers[1]; w.result(0);
  w.writeAccepted = false;
  assert.equal(f.engine.send(frame()), false);
  assert.equal(w.kills, 1);
  w.emit('close'); f.engine.open(f.output); w = f.workers[2]; w.result(0);
  w.stdin.writableLength = CANDIDATE_ACTIVITY_FRAME_BYTES + 1;
  assert.equal(f.engine.send(frame()), false);
  assert.equal(w.writes.length, 0);
  assert.equal(f.counts().failed, 3);
});

test('startup and frame deadlines clean up once and ignore late output', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t); f.engine.open(f.output);
  const first = f.workers[0];
  t.mock.timers.tick(CANDIDATE_ACTIVITY_STARTUP_MS);
  first.result(0); first.emit('error', new Error('late'));
  assert.deepEqual(f.counts(), { ready: 0, failed: 1 });
  assert.equal(first.kills, 1);
  assert.equal(f.engine.open(f.output), false, 'Keep ownership until the stopped child closes');
  first.emit('close'); f.engine.open(f.output);
  const second = f.workers[1]; second.result(0); f.engine.send(frame());
  t.mock.timers.tick(CANDIDATE_ACTIVITY_FRAME_MS);
  second.result(2);
  assert.deepEqual(f.activity, []);
  assert.deepEqual(f.counts(), { ready: 1, failed: 2 });
});

test('release is idempotent, close permits reuse, stale callbacks cannot affect a new stream', t => {
  const f = fixture(t); f.engine.open(f.output);
  const first = f.workers[0];
  f.engine.release(); f.engine.release();
  assert.equal(first.kills, 1);
  assert.equal(f.engine.status, 'stopping');
  first.result(0); first.emit('close');
  assert.deepEqual(f.counts(), { ready: 0, failed: 0 });
  assert.equal(f.engine.open(f.output), true);
  const second = f.workers[1]; second.result(0);
  first.result(2); first.emit('error', new Error('old')); first.emit('close');
  assert.equal(f.engine.send(frame()), true); second.result(2);
  assert.deepEqual(f.activity, [true]);
  second.emit('close'); second.emit('error', new Error('after close'));
  assert.equal(f.counts().failed, 1);
  f.engine.shutdown();
  assert.equal(f.engine.available(), false);
  assert.equal(f.engine.open(f.output), false);
});

test('worker errors and stdin closure fail once; callback cancellation never pumps queued audio', t => {
  const f = fixture(t);
  for (const fail of [(w: FakeWorker) => w.emit('error', Error('spawn')), (w: FakeWorker) => w.stdin.emit('error', Error('closed')), (w: FakeWorker) => w.stdout.emit('end'), (w: FakeWorker) => w.stdin.emit('close')]) {
    f.engine.open(f.output); const w = f.workers.at(-1)!;
    fail(w); fail(w); w.emit('close');
    assert.equal(w.kills, 1);
  }
  f.engine.open({ ...f.output, activity() { f.engine.release(); } });
  const w = f.workers.at(-1)!; w.result(0);
  f.engine.send(frame()); f.engine.send(frame()); w.result(2);
  assert.equal(w.writes.length, 1);
  assert.equal(f.counts().failed, 4);
});

test('worker framing and VAD semantics are checked with stdlib AST only, without importing models', () => {
  const proof = spawnSync('python3', ['-c', String.raw`
import ast, io
from pathlib import Path
source = ast.parse(Path('server/candidate-activity-worker.py').read_text())
original = ast.parse(Path('server/live-voice-worker.py').read_text())
imports = [n for n in source.body if isinstance(n, (ast.Import, ast.ImportFrom))]
assert {n.names[0].name if isinstance(n, ast.Import) else n.module for n in imports} == {'sys', 'pathlib', 'numpy', 'sherpa_onnx'}
classes = [next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'CandidateSpeech') for tree in [source, original]]
# Compare all model/window configuration assignments, including threshold/timing.
initializers = [next(n for n in c.body if isinstance(n, ast.FunctionDef) and n.name == '__init__') for c in classes]
configuration = [[ast.dump(n, include_attributes=False) for n in init.body if isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id == 'config' or isinstance(t, ast.Attribute) and (ast.unparse(t).startswith('config.') or t.attr in ('vad', 'window')) for t in n.targets)] for init in initializers]
assert configuration[0] == configuration[1]
advance = [next(n for n in c.body if isinstance(n, ast.FunctionDef) and n.name == 'advance') for c in classes]
# The original also caches its return in self.speaking, unused by this worker.
advance[1].body = [n for n in advance[1].body if not (isinstance(n, ast.Assign) and any(isinstance(t, ast.Attribute) and t.attr == 'speaking' for t in n.targets))]
assert ast.dump(advance[0], include_attributes=False) == ast.dump(advance[1], include_attributes=False)
reader = next(n for n in source.body if isinstance(n, ast.FunctionDef) and n.name == 'read_frame')
ns = {'FRAME_BYTES': 3840}
exec(compile(ast.Module(body=[reader], type_ignores=[]), '<reader>', 'exec'), ns)
assert ns['read_frame'](io.BytesIO(b'')) == b''
stream = io.BytesIO(b'x' * 7680)
assert len(ns['read_frame'](stream)) == 3840 and stream.tell() == 3840
assert len(ns['read_frame'](stream)) == 3840
for count in [1, 3839]:
    try: ns['read_frame'](io.BytesIO(b'x' * count))
    except ValueError: pass
    else: raise AssertionError('accepted incomplete frame')
main = next(n for n in source.body if isinstance(n, ast.FunctionDef) and n.name == 'main')
# Prove an empty stream initializes only VAD and emits ready, without a single advance.
class Detector:
    def __init__(self, assets): pass
    def advance(self, samples): raise AssertionError('startup inference')
class FakePath:
    def __init__(self, value): pass
    def resolve(self, strict): return self
    def __truediv__(self, value): return self
    def is_file(self): return True
class Channel:
    def __init__(self): self.buffer = io.BytesIO()
class Sys:
    argv = ['worker', 'assets']
    stdin, stdout = Channel(), Channel()
ns.update({'Path': FakePath, 'CandidateSpeech': Detector, 'sys': Sys})
exec(compile(ast.Module(body=[main], type_ignores=[]), '<main>', 'exec'), ns)
ns['main']()
assert Sys.stdout.buffer.getvalue() == b'\x00'
`], { encoding: 'utf8', timeout: 5000 });
  assert.equal(proof.status, 0, proof.stderr || proof.error?.message);
});
