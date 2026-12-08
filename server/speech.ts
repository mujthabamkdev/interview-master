import { practiceLanguagePreflight } from '../shared/practice-language.js';
import { DeepgramVoice, DeepgramVoiceError } from './deepgram-voice.js';
import type { VaultStore } from './store.js';
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { PIPER_VOICES } from '../shared/character-voices.js';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import type { LiveVoiceStatus, VoiceCapabilities, VoiceServiceCapability } from '../shared/live-voice.js';

const AUDIO_MAX_OUTPUT = 1024 * 1024;
const FFMPEG_TIMEOUT_MS = 20_000;
const WHISPER_TIMEOUT_MS = 90_000;
const PIPER_TIMEOUT_MS = 15_000;
const SPEECH_WAV_LIMIT = 12 * 1024 * 1024;
const synthesisInput = z.object({
  language: z.unknown().optional(),
  text: z.string().trim().min(1).max(3000),
  voiceId: z.string().min(1).max(64).optional(),
  provider: z.enum(['piper', 'deepgram']).optional(),
  voice: z.string().min(1).max(128).optional(),
  cloudConsent: z.boolean().optional(),
}).strict();
const AUDIO_KILL_GRACE_MS = 400;
let transcribing = false;

export type SpeechDestination = 'companion' | 'hosted';
export interface SpeechStatus {
  ready: boolean;
  state?: VoiceServiceCapability['state'];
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

function piperModelPath(env: NodeJS.ProcessEnv): string {
  return env.INTERVIEW_PIPER_MODEL?.trim()
    ? resolve(env.INTERVIEW_PIPER_MODEL.trim())
    : resolve(env.INTERVIEW_DATA_DIR || '.data', 'models', 'en_US-lessac-medium.onnx');
}

const voiceHashes: Record<string, [string, string]> = {
  lessac: ['5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f', 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0'],
  joe: ['abf4b998e34045cbd00eaf050de2de620f81ded6eb8b85a24b022a1c2b3f08d2', '9b91a652090ffa8a49e36569afa9acc8ead2b3a22a950e8e6ca11914f3e85d56'],
};
const verifiedFiles = new Map<string, { key: string; digest: string }>();
async function verifiedFile(path: string, expected: string) {
  const info = await stat(path);
  if (!info.isFile()) return false;
  const key = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
  let cached = verifiedFiles.get(path);
  if (cached?.key !== key) {
    cached = { key, digest: createHash('sha256').update(await readFile(path)).digest('hex') };
    verifiedFiles.set(path, cached);
  }
  return cached.digest === expected;
}
function defaultPiperVoiceId(env: NodeJS.ProcessEnv) {
  return PIPER_VOICES.find(voice => basename(piperModelPath(env)) === `en_US-${voice.id}-medium.onnx`)?.id ?? 'lessac';
}

async function piperVoice(env: NodeJS.ProcessEnv, voiceId = defaultPiperVoiceId(env)) {
  if (speechDestination(env) !== 'companion') return;
  if (!Object.hasOwn(voiceHashes, voiceId)) return;
  // An explicit override must identify a curated model; never substitute an unknown voice.
  const override = env.INTERVIEW_PIPER_MODEL?.trim();
  if (override && !PIPER_VOICES.some(voice => basename(override) === `en_US-${voice.id}-medium.onnx`)) return;
  const modelPath = override && basename(override) === `en_US-${voiceId}-medium.onnx`
    ? resolve(override) : resolve(env.INTERVIEW_DATA_DIR || '.data', 'models', `en_US-${voiceId}-medium.onnx`);
  try {
    const [model, config] = await Promise.all([realpath(modelPath), realpath(modelPath + '.json')]);
    await Promise.all([access(model, constants.R_OK), access(config, constants.R_OK)]);
    const hashes = voiceHashes[voiceId]!;
    if (!(await verifiedFile(model, hashes[0])) || !(await verifiedFile(config, hashes[1]))) return;
    const [piper, sandbox] = await Promise.all([binary('piper'), sandboxBinary()]);
    if (!piper || !sandbox) return;
    const executable = await realpath(piper);
    const toolRoot = dirname(dirname(executable));
    // uv/pipx installations keep Piper and possibly Python outside the system paths.
    const runtime: string[] = [];
    if (existsSync(join(toolRoot, 'pyvenv.cfg'))) {
      const python = await realpath(join(dirname(executable), 'python'));
      runtime.push(toolRoot, dirname(dirname(python)));
    }
    return { model, config, sandbox, executable, runtime };
  } catch { /* A missing voice or executable leaves browser speech available. */ }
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
    state: !whisper || !ffmpeg || !available ? 'assets_missing' : !sandbox ? 'unsupported' : 'ready',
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

function sandboxCommand(sandbox: string, executable: string, args: string[], directory: string, model: string, voice?: { config: string; runtime: string[] }): { binary: string; args: string[]; cwd: string } {
  if (process.platform === 'linux') {
    const argsInSandbox = args.map(arg => arg === directory ? '/work' : arg.startsWith(directory + '/') ? '/work/' + arg.slice(directory.length + 1) : arg === model ? '/model' : arg === voice?.config ? '/model.json' : arg);
    const mounts: string[] = [];
    for (const path of ['/usr', '/usr/local', '/opt', '/bin', '/sbin', '/lib', '/lib64', '/etc']) if (existsSync(path)) mounts.push('--ro-bind', path, path);
    const voiceMounts = voice ? ['--ro-bind', voice.config, '/model.json', ...voice.runtime.flatMap(path => ['--ro-bind', path, path])] : [];
    return { binary: sandbox, cwd: directory, args: ['--die-with-parent', '--new-session', '--unshare-all', '--proc', '/proc', '--dev', '/dev', ...mounts, '--tmpfs', '/tmp', '--bind', directory, '/work', '--ro-bind', model, '/model', ...voiceMounts, '--chdir', '/work', '--', executable, ...argsInSandbox] };
  }
  if (process.platform === 'darwin') {
    const quote = (value: string) => JSON.stringify(value);
    // Recent dyld versions read the root directory during startup. This literal
    // permits that directory only, without granting reads of arbitrary children.
    const voicePaths = voice ? [`(literal ${quote(voice.config)})`, ...voice.runtime.map(path => `(subpath ${quote(path)})`)].join(' ') : '';
    const profile = `(version 1)(deny default)(allow process*)(allow sysctl-read)(allow mach-lookup)(deny network*)(allow file-read-data (literal "/"))(allow file-read* (subpath "/System") (subpath "/usr") (subpath "/usr/local") (subpath "/opt/homebrew") (subpath "/Library") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal ${quote(executable)}) (literal ${quote(model)}) ${voicePaths})(allow file-read* file-write* (subpath ${quote(directory)}))`;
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

/** Remove only whole non-speech marker lines; bracketed candidate prose stays intact. */
function sanitizeTranscript(transcript: string): string {
  return transcript.split(/\r?\n/).filter(line => !/^\s*(?:\[(?:BLANK_AUDIO|SILENCE|NO_SPEECH|no audio)\]\s*)+$/.test(line)).join('\n').trim();
}

export async function registerSpeechRoutes(app: FastifyInstance, statusFor: typeof speechStatus = speechStatus, env?: NodeJS.ProcessEnv, liveVoiceStatus?: () => LiveVoiceStatus | VoiceServiceCapability, warmLiveVoice?: () => Promise<boolean>, store?: VaultStore) {
  const deepgram = new DeepgramVoice(env ?? process.env, store);
  let synthesizing = false;
  app.post('/api/speech/live-voice/retry', async (_request, reply) => {
    const native = liveVoiceStatus?.();
    if (!native || typeof native === 'string' || ['unsupported', 'assets_missing', 'busy'].includes(native.state) || !warmLiveVoice) {
      return reply.code(409).send({ error: typeof native === 'object' ? native.reason : 'Live voice cannot warm on this companion.' });
    }
    // Warm only installed local assets, without blocking on the model load.
    if (native.state === 'unavailable') void warmLiveVoice().catch(() => undefined);
    return reply.code(202).send({ ok: true });
  });
  app.get('/api/speech/voices', async request => {
    const installed = await Promise.all(PIPER_VOICES.map(async voice => env && await piperVoice(env, voice.id) ? voice : undefined));
    const voices = installed.filter(voice => voice !== undefined);
    return {providers:[
      {id:'piper',name:'Piper (on this computer)',ready:voices.length>0,message:voices.length?'Installed local voices available.':'Install Piper and a local voice model to enable playback.',voices:voices.map(voice=>({id:voice.id,name:voice.name,language:'en-US'}))},
      {id:'browser',name:'Browser (on this device)',ready:true,message:'Available on-device voices are supplied by your browser.',voices:[]},
      deepgram.status(request.ownerId),
    ]};
  });
  app.post('/api/speech/providers/deepgram', {bodyLimit:4096}, async(request,reply)=>{
    const parsed=z.object({apiKey:z.string().trim().min(1).max(512).regex(/^[A-Za-z0-9._-]+$/)}).strict().safeParse(request.body);
    if(!parsed.success)return reply.code(400).send({error:'Enter a valid Deepgram API key.'});
    return deepgram.save(request.ownerId,parsed.data.apiKey);
  });
  app.delete('/api/speech/providers/deepgram', async request=>deepgram.remove(request.ownerId));
  app.post('/api/speech/providers/deepgram/voices', async(request,reply)=>{
    try{return await deepgram.discover(request.ownerId);}catch(error){return reply.code(error instanceof DeepgramVoiceError?error.status:503).send({error:error instanceof DeepgramVoiceError?error.message:'Deepgram voice discovery failed.'});}
  });
  app.get('/api/speech', async () => {
    const [status, installed] = await Promise.all([statusFor(), Promise.all(PIPER_VOICES.map(async voice => env && await piperVoice(env, voice.id) ? voice : undefined))]);
    const voices = installed.filter(voice => voice !== undefined);
    const defaultVoiceId = env ? defaultPiperVoiceId(env) : 'lessac';
    const voice = voices.length > 0;
    const nativeStatus = liveVoiceStatus?.();
    const native: VoiceServiceCapability = typeof nativeStatus === 'object' ? nativeStatus : {
      state: nativeStatus === 'ready' || nativeStatus === 'warming' ? nativeStatus : 'unavailable',
      reason: nativeStatus === 'ready' ? 'The live voice service is ready; device checks are separate.' : nativeStatus === 'warming' ? 'The live voice service is warming up.' : 'Live voice is unavailable on this companion.',
      languages: ['en'], destination: 'companion',
    };
    const capabilities: VoiceCapabilities = {
      version: 'voice-capabilities-v1', native,
      transcription: { state: transcribing ? 'busy' : status.ready ? 'ready' : status.state ?? 'unavailable', reason: transcribing ? 'The transcription service is busy. Wait for the current clip to finish.' : status.message, languages: ['en'], destination: status.destination },
      playback: { state: synthesizing ? 'unavailable' : 'ready', engine: voice ? 'piper' : 'browser', destination: voice ? 'companion' : 'browser', languages: ['en'], reason: synthesizing ? 'Local speech playback is busy.' : voice ? 'Local speech playback is ready; confirm the speaker tone on your device.' : 'Guided voice requires an available natural English browser speech voice (enhanced, premium, or neural). Check output readiness on this device.' },
    };
    const liveVoice: LiveVoiceStatus = native.state === 'ready' || native.state === 'warming' ? native.state : 'unavailable';
    return { voices, defaultVoiceId, ready: status.ready, engine: status.engine, destination: status.destination, retention: status.retention, message: status.message, ...(voice && { playback: 'piper' }), ...(liveVoice !== 'unavailable' && { liveVoice }), capabilities };
  });
  app.post('/api/speech/synthesize', { bodyLimit: 32 * 1024 }, async (request, reply) => {
    const parsed = synthesisInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Voice playback requires 1 to 3000 characters of text.' });
    const language = practiceLanguagePreflight(parsed.data.language);
    if (!language.supported) return reply.code(400).send({ error: language.message, code: 'UNSUPPORTED_PRACTICE_LANGUAGE', coverage: language });
    if (parsed.data.voiceId && !PIPER_VOICES.some(voice => voice.id === parsed.data.voiceId)) return reply.code(400).send({ error: 'Unknown character voice.' });
    if (synthesizing) return reply.code(409).send({ error: 'The local voice is busy.' });
    synthesizing = true;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const onClose = () => { if (!reply.raw.writableEnded) cancel(); };
    request.raw.once('aborted', cancel);
    reply.raw.once('close', onClose);
    try {
      if(parsed.data.provider==='deepgram'){const audio=await deepgram.synthesize(request.ownerId,parsed.data.text,parsed.data.voice,parsed.data.cloudConsent===true,controller.signal);return reply.type('audio/wav').send(audio);}
      const selectedVoice = parsed.data.voiceId ?? parsed.data.voice;
      if(selectedVoice && !PIPER_VOICES.some(voice=>voice.id===selectedVoice))return reply.code(400).send({error:'Unknown character voice.'});
      const voice = env && await piperVoice(env, selectedVoice);

      if (!voice) return reply.code(503).send({ error: 'The configured local voice is unavailable.' });
      const audio = await withAudioWorkspace(async directory => {
        const input = join(directory, 'prompt.txt');
        const output = join(directory, 'prompt.wav');
        await writeFile(input, parsed.data.text, { mode: 0o600 });
        const args = ['--model', voice.model, '--config', voice.config, '--input-file', input, '--output-file', output, '--sentence-silence', '0.24'];
        const command = sandboxCommand(voice.sandbox, voice.executable, args, directory, voice.model, voice);
        const result = await runAudioProcess({ ...command, env: parserEnvironment(directory), signal: controller.signal, timeoutMs: PIPER_TIMEOUT_MS });
        if (result.code !== 0 || (await stat(output)).size > SPEECH_WAV_LIMIT) throw new Error('Synthesis failed');
        const wav = await readFile(output);
        if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid speech audio');
        return wav;
      });
      return reply.type('audio/wav').send(audio);
    } catch (error) {
      if(error instanceof DeepgramVoiceError)return reply.code(error.status).send({error:error.message});
      if (error instanceof AudioProcessError && error.code === 'CANCELLED') return reply.code(499).send({ error: 'Voice playback was cancelled.' });
      return reply.code(503).send({ error: 'The configured local voice could not synthesize this prompt.' });
    } finally {
      request.raw.removeListener('aborted', cancel);
      reply.raw.removeListener('close', onClose);
      synthesizing = false;
    }
  });
  app.post('/api/speech/transcribe', async (request, reply) => {
    const parsed = z.object({ language: z.unknown().optional(), base64: z.string().min(1).max(7 * 1024 * 1024) }).parse(request.body);
    const language = practiceLanguagePreflight(parsed.language);
    if (!language.supported) return reply.code(400).send({ error: language.message, code: 'UNSUPPORTED_PRACTICE_LANGUAGE', coverage: language });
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
        const text = sanitizeTranscript(await readFile(out + '.txt', 'utf8')).slice(0, 18_000);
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

export const speechTesting = { piperVoice, defaultPiperVoiceId, piperModelPath, sanitizeTranscript, runAudioProcess, parserEnvironment, sandboxCommand, withAudioWorkspace, limits: { ffmpegMs: FFMPEG_TIMEOUT_MS, whisperMs: WHISPER_TIMEOUT_MS } };
