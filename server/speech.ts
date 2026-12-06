import type { LiveVoiceStatus } from '../shared/live-voice.js';
import type { FastifyInstance } from 'fastify';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';

const AUDIO_MAX_OUTPUT = 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 20_000;
const WHISPER_TIMEOUT_MS = 90_000;
const AUDIO_KILL_GRACE_MS = 400;
let transcribing = false;

export type SpeechDestination = 'companion' | 'hosted';
export interface SpeechStatus {
  ready: boolean;
  engine: 'whisper.cpp';
  destination: SpeechDestination;
  retention: 'temporary';
  message: string;
  model: string;
  whisper?: string;
  ffmpeg?: string;
  sandbox?: string;
}

function speechDestination(env: NodeJS.ProcessEnv = process.env): SpeechDestination {
  return env.INTERVIEW_REMOTE_MODE === '1' || env.INTERVIEW_DEPLOYMENT === 'remote' ? 'hosted' : 'companion';
}

async function binary(name: string) {
  for (const directory of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    const path = join(directory, name);
    try { await access(path, constants.X_OK); return path; } catch { /* Try the next directory. */ }
  }
  return undefined;
}

async function sandboxBinary() {
  // Do not run native parsers without an OS-enforced filesystem/network boundary.
  if (process.platform === 'linux') return binary('bwrap');
  if (process.platform === 'darwin') return binary('sandbox-exec');
  return undefined;
}

export async function speechStatus(env: NodeJS.ProcessEnv = process.env): Promise<SpeechStatus> {
  const model = resolve(env.WHISPER_MODEL || '.data/models/ggml-tiny.en.bin');
  const [whisper, ffmpeg, sandbox] = await Promise.all([binary('whisper-cli'), binary('ffmpeg'), sandboxBinary()]);
  let available = false;
  try { await access(model, constants.R_OK); available = true; } catch { /* Report an unavailable model below. */ }
  const destination = speechDestination(env);
  const unavailable = !whisper || !ffmpeg
    ? destination === 'hosted' ? 'Install whisper.cpp and ffmpeg on the hosted companion to enable private dictation.' : 'Install whisper.cpp and ffmpeg to use private local dictation.'
    : !sandbox ? 'Local transcription requires an OS sandbox (bubblewrap on Linux or sandbox-exec on macOS).'
    : !available ? 'Download the local speech model with npm run setup:speech.'
    : destination === 'hosted' ? 'Hosted speech is ready. Audio is sent to the authenticated companion and temporary files are removed after transcription.'
    : 'Local speech is ready. Audio is sent to this computer’s companion and temporary files are removed after transcription.';
  return {
    ready: !!whisper && !!ffmpeg && !!sandbox && available,
    engine: 'whisper.cpp',
    destination,
    retention: 'temporary',
    message: unavailable,
    model, whisper, ffmpeg, sandbox,
  };
}

interface AudioProcessRequest { binary: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal; timeoutMs: number }
interface AudioProcessResult { code: number; stdout: string; stderr: string }
class AudioProcessError extends Error {
  constructor(readonly code: 'CANCELLED' | 'TIMEOUT' | 'OUTPUT_LIMIT' | 'LAUNCH_FAILED', message: string) { super(message); this.name = 'AudioProcessError'; }
}

/** Spawn parsers without a shell, with a private cwd/environment and bounded output. */
function runAudioProcess(request: AudioProcessRequest): Promise<AudioProcessResult> {
  if (request.signal.aborted) return Promise.reject(new AudioProcessError('CANCELLED', 'Audio parsing was cancelled.'));
  return new Promise((resolve, reject) => {
    const child = spawn(request.binary, request.args, {
      cwd: request.cwd, env: request.env, shell: false, detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      ...(process.getuid ? { uid: process.getuid() } : {}), ...(process.getgid ? { gid: process.getgid() } : {}),
    });
    let stdout = '', stderr = '', bytes = 0, failure: AudioProcessError | undefined, finished = false;
    let forceKill: NodeJS.Timeout | undefined;
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const kill = (signal: NodeJS.Signals) => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
        else if (child.pid) {
          const taskkill = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
          taskkill.once('error', () => { try { child.kill(signal); } catch { /* Already exited. */ } });
        } else child.kill(signal);
      } catch { /* Already exited. */ }
    };
    const stop = (error: AudioProcessError) => {
      if (failure || finished) return;
      failure = error; kill('SIGTERM');
      // Keep escalation alive after the direct child exits; descendants may ignore TERM.
      forceKill = setTimeout(() => kill('SIGKILL'), AUDIO_KILL_GRACE_MS);
      forceKill.unref();
    };
    const cancel = () => stop(new AudioProcessError('CANCELLED', 'Audio parsing was cancelled.'));
    const timeout = setTimeout(() => stop(new AudioProcessError('TIMEOUT', 'Audio parsing exceeded its time limit.')), request.timeoutMs);
    timeout.unref();
    request.signal.addEventListener('abort', cancel, { once: true });
    const collect = (kind: 'stdout' | 'stderr', chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > AUDIO_MAX_OUTPUT) { stop(new AudioProcessError('OUTPUT_LIMIT', 'Audio parser output exceeded its limit.')); return; }
      if (kind === 'stdout') stdout += decoders.stdout.write(chunk); else stderr += decoders.stderr.write(chunk);
    };
    child.stdout.on('data', chunk => collect('stdout', chunk)); child.stderr.on('data', chunk => collect('stderr', chunk));
    child.once('error', () => stop(new AudioProcessError('LAUNCH_FAILED', 'The local audio parser could not be started.')));
    child.once('close', code => {
      stdout += decoders.stdout.end(); stderr += decoders.stderr.end(); finished = true; clearTimeout(timeout);
      request.signal.removeEventListener('abort', cancel);
      if (failure) reject(failure); else resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function parserEnvironment(directory: string): NodeJS.ProcessEnv {
  const path = (process.env.PATH || '/usr/local/bin:/usr/bin:/bin').split(delimiter).filter(Boolean);
  return { PATH: path.join(delimiter), HOME: directory, USERPROFILE: directory, TMPDIR: directory, XDG_CONFIG_HOME: join(directory, '.config'), XDG_CACHE_HOME: join(directory, '.cache'), LANG: 'C', LC_ALL: 'C', NO_COLOR: '1', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' };
}

function sandboxCommand(sandbox: string, executable: string, args: string[], directory: string, model: string): { binary: string; args: string[]; cwd: string } {
  if (process.platform === 'linux') {
    const argsInSandbox = args.map(arg => arg === directory ? '/work' : arg.startsWith(directory + '/') ? '/work/' + arg.slice(directory.length + 1) : arg === model ? '/model' : arg);
    const mounts: string[] = [];
    for (const path of ['/usr', '/usr/local', '/opt', '/bin', '/sbin', '/lib', '/lib64', '/etc']) if (existsSync(path)) mounts.push('--ro-bind', path, path);
    return { binary: sandbox, cwd: directory, args: ['--die-with-parent', '--new-session', '--unshare-all', '--proc', '/proc', '--dev', '/dev', ...mounts, '--tmpfs', '/tmp', '--bind', directory, '/work', '--ro-bind', model, '/model', '--chdir', '/work', '--', executable, ...argsInSandbox] };
  }
  if (process.platform === 'darwin') {
    const quote = (value: string) => JSON.stringify(value);
    // Recent dyld versions read the root directory during startup. This literal
    // permits that directory only, without granting reads of arbitrary children.
    const profile = `(version 1)(deny default)(allow process*)(allow sysctl-read)(allow mach-lookup)(deny network*)(allow file-read-data (literal "/"))(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/usr/local") (subpath "/opt/homebrew") (subpath "/Library") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal ${quote(executable)}) (literal ${quote(model)}))(allow file-read* file-write* (subpath ${quote(directory)}))`;
    return { binary: sandbox, cwd: directory, args: ['-p', profile, executable, ...args] };
  }
  throw new Error('No supported audio parser sandbox is available.');
}

async function withAudioWorkspace<T>(operation: (directory: string) => Promise<T>, baseDirectory = tmpdir()): Promise<T> {
  const directory = await mkdtemp(join(baseDirectory, 'interview-audio-'));
  // macOS /var is an alias for /private/var; Seatbelt checks the canonical path.
  try { return await operation(await realpath(directory)); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

export async function registerSpeechRoutes(app: FastifyInstance, statusFor: typeof speechStatus = speechStatus, _env?: NodeJS.ProcessEnv, liveVoiceStatus?: () => LiveVoiceStatus) {
  app.get('/api/speech', async () => { const status = await statusFor(); return { ready: status.ready, engine: status.engine, destination: status.destination, retention: status.retention, message: status.message, ...(liveVoiceStatus && { liveVoice: liveVoiceStatus() }) }; });
  app.post('/api/speech/transcribe', async (request, reply) => {
    const parsed = z.object({ base64: z.string().min(1).max(7 * 1024 * 1024) }).parse(request.body);
    if (!/^[A-Za-z\d+/]*={0,2}$/.test(parsed.base64)) return reply.code(400).send({ error: 'Invalid audio encoding.' });
    const buffer = Buffer.from(parsed.base64, 'base64');
    if (buffer.length > 5 * 1024 * 1024) return reply.code(413).send({ error: 'Keep dictation under 5 MB (about one minute).' });
    if (transcribing) return reply.code(409).send({ error: 'Local transcription is busy. Wait for it to finish.' });
    transcribing = true;
    const controller = new AbortController(); const onAborted = () => controller.abort();
    request.raw.once('aborted', onAborted);
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) onAborted(); });
    try {
      const status = await statusFor();
      if (!status.ready || !status.sandbox) return reply.code(503).send({ error: status.message });
      return await withAudioWorkspace(async directory => {
        const input = join(directory, 'audio.webm'), wav = join(directory, 'audio.wav'), out = join(directory, 'transcript');
        await writeFile(input, buffer, { mode: 0o600 });
        const env = parserEnvironment(directory);
        const ffmpegArgs = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', '-i', input, '-t', '90', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-threads', '1', wav];
        const ffmpegCommand = sandboxCommand(status.sandbox!, status.ffmpeg!, ffmpegArgs, directory, status.model);
        const ffmpeg = await runAudioProcess({ ...ffmpegCommand, env, signal: controller.signal, timeoutMs: FFMPEG_TIMEOUT_MS });
        if (ffmpeg.code !== 0) throw new Error('ffmpeg failed');
        // Metal allocation requires permissions outside the private parser
        // sandbox. Use CPU on macOS instead of expanding device access.
        const whisperArgs = [...(process.platform === 'darwin' ? ['-ng'] : []), '-m', status.model, '-f', wav, '-l', 'en', '-nt', '-otxt', '-of', out, '-t', '1', '-d', '90000'];
        const whisperCommand = sandboxCommand(status.sandbox!, status.whisper!, whisperArgs, directory, status.model);
        const whisper = await runAudioProcess({ ...whisperCommand, env, signal: controller.signal, timeoutMs: WHISPER_TIMEOUT_MS });
        if (whisper.code !== 0) throw new Error('whisper failed');
        const text = (await readFile(out + '.txt', 'utf8')).trim().slice(0, 18_000);
        return { text, engine: 'whisper.cpp', local: status.destination === 'companion', destination: status.destination, retention: status.retention };
      });
    } catch (error) {
      if (error instanceof AudioProcessError && error.code === 'CANCELLED') return reply.code(499).send({ error: 'Local transcription was cancelled.' });
      return reply.code(503).send({ error: 'Local transcription could not complete. Check the model and audio permissions, or type your answer.' });
    } finally {
      request.raw.removeListener('aborted', onAborted);
      transcribing = false;
    }
  });
}

export const speechTesting = { runAudioProcess, parserEnvironment, sandboxCommand, withAudioWorkspace, limits: { ffmpegMs: FFMPEG_TIMEOUT_MS, whisperMs: WHISPER_TIMEOUT_MS } };
