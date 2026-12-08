// Preference persistence only: no worker, model, hardware or provider execution.
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { PERSONAPLEX_VOICES } from '../shared/character-voices.js';
import type { ProviderId, ProviderStatus } from '../shared/types.js';

globalThis.fetch = async () => { throw new Error('External fetch forbidden in native pause fixture.'); };
const voice = PERSONAPLEX_VOICES.find(item => item.id === 'NATF1')!;
Object.defineProperty(LiveVoiceEngine.prototype, 'capability', { get: () => ({ state: 'ready', reason: 'Synthetic readiness; no worker.', destination: 'companion', languages: ['en'], voices: [voice], defaultVoiceId: voice.id }) });
Object.defineProperty(LiveVoiceEngine.prototype, 'voices', { get: () => [voice] });
LiveVoiceEngine.prototype.available = async () => true;
LiveVoiceEngine.prototype.open = () => { throw new Error('Native worker execution forbidden.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 83));
const statuses: ProviderStatus[] = (['codex', 'claude', 'opencode', 'antigravity'] as ProviderId[]).map(id => ({ id, name: id, installed: true, ready: id === 'codex', models: [], message: 'Synthetic readiness; no provider.' }));
let forbiddenCalls = 0;
const forbidden = async (): Promise<never> => { forbiddenCalls++; throw new Error('Provider execution forbidden in native pause fixture.'); };
const app = await buildApp({ store, env: { NODE_ENV: 'test' }, providerStatuses: async () => statuses, providerCheck: async id => statuses.find(item => item.id === id)!, generate: forbidden, coach: forbidden, recap: forbidden });
app.get('/qa/counts', async () => ({ forbiddenCalls }));
await app.listen({ host: '127.0.0.1', port: Number(process.env.NATIVE_PAUSE_BROWSER_PORT || 4361) });
console.log('NATIVE_PAUSE_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
