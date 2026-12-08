import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { isRemoteDeployment } from './auth.js';

/** 80 ms of 24 kHz mono signed 16-bit little-endian PCM. */
export const CANDIDATE_ACTIVITY_FRAME_BYTES = 1920 * 2;
export const CANDIDATE_ACTIVITY_STARTUP_MS = 10_000;
export const CANDIDATE_ACTIVITY_FRAME_MS = 2_000;
export const CANDIDATE_ACTIVITY_QUEUE_FRAMES = 3;
export type CandidateActivityStatus = 'unavailable' | 'idle' | 'starting' | 'ready' | 'stopping';
export type CandidateActivityOutput = {
  ready(): void;
  activity(speaking: boolean): void;
  failed(): void;
};

type SpawnWorker = (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams;

/** Local-only, one stream per application instance. No model is loaded until open().
 * The authenticated caller owns PCM validation, stream lifetime and callback guards.
 * available() checks installation only; ready() confirms imports/model initialization.
 */
export class CandidateActivity {
  private readonly assets: string;
  private readonly supported: boolean;
  private process?: ChildProcessWithoutNullStreams;
  private output?: CandidateActivityOutput;
  private phase: 'starting' | 'ready' | 'stopping' = 'stopping';
  private queue: Buffer[] = [];
  private inFlight = false;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(env: NodeJS.ProcessEnv, private readonly spawnWorker: SpawnWorker = spawn, private readonly fileExists: typeof existsSync = existsSync) {
    this.assets = resolve(env.INTERVIEW_DATA_DIR || '.data', 'live-voice');
    this.supported = !isRemoteDeployment(env) && env.NODE_ENV !== 'test' && process.platform === 'darwin' && process.arch === 'arm64';
  }

  available(): boolean {
    return !this.stopped && this.supported && this.fileExists('/usr/bin/sandbox-exec')
      && this.fileExists(resolve(this.assets, 'venv/bin/python')) && this.fileExists(resolve(this.assets, 'silero_vad.onnx'));
  }

  get status(): CandidateActivityStatus {
    if (this.stopped || !this.available()) return 'unavailable';
    return this.process ? this.phase : 'idle';
  }

  open(output: CandidateActivityOutput): boolean {
    if (this.process || !this.available()) return false;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.spawnWorker('/usr/bin/sandbox-exec', [
        '-p', '(version 1)(allow default)(deny network*)',
        resolve(this.assets, 'venv/bin/python'), '-I',
        resolve('server/candidate-activity-worker.py'), this.assets,
      ], { env: { PATH: '/usr/bin:/bin', HOME: this.assets, HF_HUB_OFFLINE: '1', OMP_NUM_THREADS: '1' } });
    } catch {
      output.failed();
      return false;
    }
    this.process = child;
    this.output = output;
    this.phase = 'starting';
    const fail = () => { if (this.process === child && this.phase !== 'stopping') this.stop(true); };
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdin.on('close', fail);
    child.stdout.on('error', fail);
    child.stdout.on('end', fail);
    child.stderr.on('error', fail);
    // Discard diagnostics without storing/logging possible input or unbounded text.
    child.stderr.resume();
    child.on('close', () => {
      if (this.process !== child) return;
      const output = this.output;
      this.clear();
      this.process = undefined;
      this.output = undefined;
      if (output) output.failed();
    });
    child.stdout.on('data', (chunk: Buffer) => {
      if (this.process !== child || this.phase === 'stopping') return;
      // One request at a time means exactly one byte is legal, with no accumulator.
      if (!Buffer.isBuffer(chunk) || chunk.length !== 1) return fail();
      if (this.phase === 'starting') {
        if (chunk[0] !== 0) return fail();
        this.clearTimer();
        this.phase = 'ready';
        this.output?.ready();
      } else {
        if (!this.inFlight || (chunk[0] !== 1 && chunk[0] !== 2)) return fail();
        this.clearTimer();
        this.inFlight = false;
        this.output?.activity(chunk[0] === 2);
        if (this.process === child && this.phase === 'ready') this.pump();
      }
    });
    this.timer = setTimeout(fail, CANDIDATE_ACTIVITY_STARTUP_MS);
    return true;
  }

  /** false means the frame was rejected; failures require closing the caller stream. */
  send(frame: Buffer): boolean {
    if (!this.process || this.phase !== 'ready' || !this.output) return false;
    if (!Buffer.isBuffer(frame) || frame.length !== CANDIDATE_ACTIVITY_FRAME_BYTES
      || this.queue.length >= CANDIDATE_ACTIVITY_QUEUE_FRAMES) {
      this.stop(true);
      return false;
    }
    this.queue.push(Buffer.from(frame));
    this.pump();
    return !!this.output;
  }

  /** Cancel startup/stream. A new open waits for child close, with stale events ignored. */
  release(): void { this.stop(false); }

  shutdown(): void {
    this.stopped = true;
    this.stop(false);
  }

  private pump(): void {
    const child = this.process;
    if (!child || this.phase !== 'ready' || this.inFlight || !this.queue.length) return;
    const frame = this.queue.shift()!;
    this.inFlight = true;
    this.timer = setTimeout(() => { if (this.process === child) this.stop(true); }, CANDIDATE_ACTIVITY_FRAME_MS);
    try {
      // Never accumulate audio in Node's writable queue when a child stops reading.
      if (child.stdin.writableLength > CANDIDATE_ACTIVITY_FRAME_BYTES || !child.stdin.write(frame)) this.stop(true);
    } catch { this.stop(true); }
  }

  private stop(failed: boolean): void {
    if (this.phase === 'stopping') return;
    const child = this.process;
    const output = this.output;
    this.output = undefined;
    this.phase = 'stopping';
    this.clear();
    // Retain process ownership until close: rapid retries cannot create extra workers.
    if (child) child.kill('SIGKILL');
    if (failed) output?.failed();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private clear(): void {
    this.clearTimer();
    this.queue = [];
    this.inFlight = false;
  }
}
