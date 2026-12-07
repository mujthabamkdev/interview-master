// Opt-in localhost fixture. Real native voice, synthetic owner, memory-only vault.
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildApp } from '../server/index.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore } from '../server/store.js';
import type { ProviderId, ProviderStatus } from '../shared/types.js';

const mediaDirectory = process.env.NATIVE_CALL_MEDIA_DIR;
if (!mediaDirectory || process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('Requires generated fixture media and an existing Apple Silicon native installation.');
}
await stat(resolve('dist/web/browser/index.html'));
const media = await Promise.all(['silence.wav', 'answer-0.wav', 'answer-1.wav'].map(name => readFile(resolve(mediaDirectory, name))));
globalThis.fetch = async () => { throw new Error('External fetch is forbidden in the native browser fixture.'); };
const forbidden = async (): Promise<never> => { throw new Error('Provider calls are forbidden in the native browser fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 83));
const metrics = { opens: 0, releases: 0, frames: 0, workerReady: 0, controls: [] as { action: string; at: number }[],
  connections: [] as { callId: string; at: number }[], disconnects: 0 };
// Observe the real methods; never substitute model output or worker behavior.
const originalOpen = LiveVoiceEngine.prototype.open;
LiveVoiceEngine.prototype.open = function(prompt, output, opening) {
  metrics.opens++;
  return originalOpen.call(this, prompt, { ...output, ready() { metrics.workerReady++; output.ready(); } }, opening);
};
const originalSend = LiveVoiceEngine.prototype.send;
LiveVoiceEngine.prototype.send = function(input, start, captionsOnly) { metrics.frames++; return originalSend.call(this, input, start, captionsOnly); };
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
app.get('/api/native-fixture/metrics', async () => metrics);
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
