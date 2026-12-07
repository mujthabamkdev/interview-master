// Opt-in localhost fixture. Real native voice, synthetic owner, memory-only vault.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { constants } from 'node:fs';
import { open, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { buildApp } from '../server/index.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore } from '../server/store.js';
import type { ProviderId, ProviderStatus } from '../shared/types.js';

// Fixture-only opt-in: keep sandbox, isolated Python, assets and voice arguments.
const requestedProfile = process.env.NATIVE_CALL_PROFILE_OUTPUT;
let profileOutput: string | undefined;
if (requestedProfile) {
  profileOutput = resolve(requestedProfile);
  const parent = await realpath(dirname(profileOutput));
  if (!profileOutput.startsWith('/private/tmp/') || (parent !== '/private/tmp' && !parent.startsWith('/private/tmp/'))) {
    throw new Error('Native fixture profile output must remain under /private/tmp.');
  }
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = ((command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) => {
    if (command === '/usr/bin/sandbox-exec' && args?.[3] === '-I' && args[4] === 'server/live-voice-worker.py') {
      const profiledArgs = [...args];
      profiledArgs[4] = resolve('tests/native-call-profile-worker.py');
      return originalSpawn(command, profiledArgs, { ...options,
        env: { ...options.env, NATIVE_CALL_PROFILE_OUTPUT: profileOutput } });
    }
    return originalSpawn(command, args, options);
  }) as typeof childProcess.spawn;
  syncBuiltinESMExports();
}
const readWorkerProfile = async () => {
  if (!profileOutput) return undefined;
  let file;
  try {
    file = await open(profileOutput, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.size > 256_000) return { unavailable: 'invalid-profile-file' };
    const buffer = Buffer.alloc(256_001);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 256_000) return { unavailable: 'profile-size-limit' };
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } catch { return { unavailable: 'profile-not-ready' }; }
  finally { await file?.close(); }
};

const mediaDirectory = process.env.NATIVE_CALL_MEDIA_DIR;
if (!mediaDirectory || process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('Requires generated fixture media and an existing Apple Silicon native installation.');
}
await stat(resolve('dist/web/browser/index.html'));
const media = await Promise.all(['silence.wav', 'answer-0.wav', 'answer-1.wav'].map(name => readFile(resolve(mediaDirectory, name))));
globalThis.fetch = async () => { throw new Error('External fetch is forbidden in the native browser fixture.'); };
const forbidden = async (): Promise<never> => { throw new Error('Provider calls are forbidden in the native browser fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 83));
const metrics = { opens: 0, releases: 0, frames: 0, workerReady: 0, syntheticPrompt: '', controls: [] as { action: string; at: number }[],
  connections: [] as { callId: string; at: number }[], disconnects: 0,
  processing: [] as { fromMs: number; frames: number; totalMs: number; maxMs: number; maxMediaLagMs: number }[] };
let readyAt = 0;
let pendingFrame: { start: number; at: number } | undefined;
// Observe the real methods; never substitute model output or worker behavior.
const originalOpen = LiveVoiceEngine.prototype.open;
LiveVoiceEngine.prototype.open = function(prompt, output, opening, voiceId) {
  metrics.opens++;
  metrics.syntheticPrompt = prompt;
  return originalOpen.call(this, prompt, { ...output,
    ready() { metrics.workerReady++; readyAt = Date.now(); output.ready(); },
    frame(audio, captions) {
      if (audio && pendingFrame) {
        const now = Date.now(), fromMs = Math.floor(pendingFrame.start / 5000) * 5000;
        let bucket = metrics.processing.at(-1);
        if (!bucket || bucket.fromMs !== fromMs) {
          bucket = { fromMs, frames: 0, totalMs: 0, maxMs: 0, maxMediaLagMs: 0 };
          metrics.processing.push(bucket);
        }
        const duration = now - pendingFrame.at;
        bucket.frames++; bucket.totalMs += duration; bucket.maxMs = Math.max(bucket.maxMs, duration);
        bucket.maxMediaLagMs = Math.max(bucket.maxMediaLagMs, now - readyAt - pendingFrame.start - 80);
        pendingFrame = undefined;
      }
      output.frame(audio, captions);
    },
  }, opening, voiceId);
};
const originalSend = LiveVoiceEngine.prototype.send;
LiveVoiceEngine.prototype.send = function(input, start, captionsOnly) {
  metrics.frames++;
  if (!captionsOnly) pendingFrame = { start, at: Date.now() };
  return originalSend.call(this, input, start, captionsOnly);
};
const originalControl = LiveVoiceEngine.prototype.control;
LiveVoiceEngine.prototype.control = function(action) { metrics.controls.push({ action, at: Date.now() }); return originalControl.call(this, action); };
const originalRelease = LiveVoiceEngine.prototype.release;
LiveVoiceEngine.prototype.release = function() { metrics.releases++; return originalRelease.call(this); };
const statuses: ProviderStatus[] = (['codex', 'claude', 'opencode', 'antigravity'] as ProviderId[]).map(id => ({
  id, name: id, installed: false, ready: false, models: [], message: 'Disabled: offline native browser fixture.',
}));
const app = await buildApp({ store, env: { NODE_ENV: 'development', INTERVIEW_DATA_DIR: resolve('.data'), INTERVIEW_LIVE_VOICE: 'NATF1' },
  generate: forbidden, coach: forbidden, recap: forbidden,
  providerStatuses: async () => statuses, providerCheck: async id => statuses.find(item => item.id === id)!,
});
app.websocketServer.on('connection', (_socket, request) => {
  metrics.connections.push({ callId: new URL(request.url!, 'http://localhost').searchParams.get('callId') || '', at: Date.now() });
});
app.get('/api/native-fixture/metrics', async () => profileOutput ? { ...metrics, workerProfile: await readWorkerProfile() } : metrics);
app.post('/api/native-fixture/disconnect', async () => {
  const clients = [...app.websocketServer.clients];
  if (clients.length !== 1) throw new Error('Expected exactly one native fixture connection.');
  metrics.disconnects++;
  clients[0]!.terminate();
  return { disconnected: true };
});
app.get<{ Params: { index: string } }>('/api/native-fixture/media/:index', async (request, reply) => {
  const index = Number(request.params.index);
  if (!Number.isInteger(index) || index < 0 || index >= media.length) return reply.code(404).send();
  return reply.type('audio/wav').send(media[index]);
});
const watchdog = setTimeout(() => { void close().finally(() => { process.exitCode = 1; }); }, 420_000);
let closing: Promise<void> | undefined;
function close() {
  return closing ||= app.close().finally(() => { clearTimeout(watchdog); store.close(); });
}
process.on('SIGTERM', () => { void close(); });
process.on('SIGINT', () => { void close(); });
await app.listen({ host: '127.0.0.1', port: Number(process.env.NATIVE_CALL_BROWSER_PORT || 4378) });
console.log('NATIVE_CALL_BROWSER_READY');
