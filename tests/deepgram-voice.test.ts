import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DeepgramVoice } from '../server/deepgram-voice.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore } from '../server/store.js';
const catalog = { tts: [{ name: 'zeus', canonical_name: 'aura-2-zeus-en', languages: ['en', 'en-US'], metadata: { accent: 'American' } }, { name: 'bad', canonical_name: 'https://evil' }] };
const json = (data: unknown) => new Response(JSON.stringify(data));
const wav = () => { const result = Buffer.alloc(46); result.write('RIFF'); result.write('WAVE', 8); return result; };
function fixture(env: NodeJS.ProcessEnv = {}) {
 const store = new VaultStore(':memory:', Buffer.alloc(32, 7)); const calls: { url: string; init: RequestInit }[] = [];
 const service = new DeepgramVoice(env, store, (async (url, init) => { calls.push({ url: String(url), init: init! }); return String(url).includes('/models') ? json(catalog) : new Response(wav()); }) as typeof fetch);
 return { service, calls, store };
}
test('owner credentials are encrypted scoped records; save/delete never call provider and output never contains key', async t => {
 const { service, calls, store } = fixture(); t.after(() => store.close());
 const result = service.save('alice', 'secret-alice');
 assert.equal(result.configured, true); assert.equal(service.status('bob').configured, false);
 assert.doesNotMatch(JSON.stringify(result), /secret-alice/); assert.equal(calls.length, 0);
 service.save('bob', 'secret-bob'); service.remove('alice'); assert.equal(service.status('alice').configured, false); assert.equal(service.status('bob').configured, true);
});
test('catalog is metadata-only, canonical, owner-scoped and credential-bound', async t => {
 const { service, calls, store } = fixture(); t.after(() => store.close()); service.save('alice', 'secret');
 const status = await service.discover('alice'); assert.deepEqual(status.voices, [{ id: 'aura-2-zeus-en', name: 'zeus', language: 'en', description: 'American' }]);
 assert.equal(calls[0].url, 'https://api.deepgram.com/v1/models'); assert.equal(calls[0].init.method, 'GET'); assert.equal(calls[0].init.redirect, 'error');
 assert.equal((calls[0].init.headers as any).Authorization, 'Token secret'); assert.equal(calls[0].init.body, undefined);
 assert.equal(service.status('bob').voices.length, 0); service.save('alice', 'replacement'); assert.equal(service.status('alice').voices.length, 0);
});
test('no-charge gate, consent, and discovered voice are mandatory before synthesis network access', async t => {
 const blocked = fixture(); t.after(() => blocked.store.close()); blocked.service.save('a', 'key'); await blocked.service.discover('a');
 await assert.rejects(blocked.service.synthesize('a', 'hello', 'aura-2-zeus-en', true), /no-charge/); assert.equal(blocked.calls.length, 1);
 const { service, calls, store } = fixture({ INTERVIEW_DEEPGRAM_NO_CHARGE_VERIFIED: '1' }); t.after(() => store.close()); service.save('a', 'key'); await service.discover('a');
 await assert.rejects(service.synthesize('a', 'hello', 'aura-2-zeus-en', false), /Consent/);
 await assert.rejects(service.synthesize('a', 'hello', 'https://evil', true), /discovered/); assert.equal(calls.length, 1);
 assert.deepEqual(await service.synthesize('a', 'hello', 'aura-2-zeus-en', true), wav());
 assert.equal(calls[1].url, 'https://api.deepgram.com/v1/speak?model=aura-2-zeus-en&encoding=linear16&container=wav'); assert.deepEqual(JSON.parse(calls[1].init.body as string), { text: 'hello' });
});
test('provider errors and malformed or oversized audio are sanitized; cancelled requests do not expose secrets', async () => {
 for (const mode of ['auth', 'invalid', 'oversized', 'cancelled']) {
  const controller = new AbortController();
  const service = new DeepgramVoice({ DEEPGRAM_API_KEY: 'secret', INTERVIEW_DEEPGRAM_NO_CHARGE_VERIFIED: '1' }, undefined, (async url => {
   if (String(url).includes('/models')) return json(catalog);
   if (mode === 'auth') return new Response('secret diagnostic', { status: 401 });
   if (mode === 'cancelled') { controller.abort(); throw Error('secret transport failure'); }
   return new Response(mode === 'oversized' ? Buffer.alloc(12 * 1024 * 1024 + 1) : Buffer.from('invalid'));
  }) as typeof fetch);
  await service.discover('a'); await assert.rejects(service.synthesize('a', 'hello', 'aura-2-zeus-en', true, controller.signal), error => { assert.doesNotMatch((error as Error).message, /secret|diagnostic|transport/); return true; });
 }
});
test('native engine construction never warms even when an installation is present', t => {
 let starts = 0;
 t.mock.method(LiveVoiceEngine.prototype as any, 'hasVoiceAssets', () => true);
 t.mock.method(LiveVoiceEngine.prototype as any, 'warm', async () => { starts++; return true; });
 const engine = new LiveVoiceEngine({}, () => {});
 assert.equal(starts, 0); assert.equal(engine.status, 'unavailable'); engine.shutdown();
});

test('speech routes save owner keys without API access and release synthesis lock after a blocked cloud request', async t => {
 const { default: Fastify } = await import('fastify');
 const { registerSpeechRoutes } = await import('../server/speech.js');
 const store = new VaultStore(':memory:', Buffer.alloc(32, 9));
 const app = Fastify(); app.addHook('preHandler', async request => { request.ownerId = String(request.headers['x-test-owner'] || 'alice'); });
 let fetches = 0;
 t.mock.method(globalThis, 'fetch', async () => { fetches++; return json(catalog); });
 await registerSpeechRoutes(app, undefined, { NODE_ENV: 'test' }, undefined, undefined, store);
 t.after(async () => { await app.close(); store.close(); });
 let result = await app.inject({ method: 'POST', url: '/api/speech/providers/deepgram', payload: { apiKey: 'secret-alice' } });
 assert.equal(result.statusCode, 200); assert.doesNotMatch(result.body, /secret-alice/); assert.equal(fetches, 0);
 result = await app.inject({ url: '/api/speech/voices', headers: { 'x-test-owner': 'bob' } });
 assert.equal(result.json().providers.find((provider: any) => provider.id === 'deepgram').configured, false);
 result = await app.inject({ method: 'POST', url: '/api/speech/providers/deepgram/voices' }); assert.equal(result.statusCode, 200); assert.equal(fetches, 1);
 for (let i = 0; i < 2; i++) {
  result = await app.inject({ method: 'POST', url: '/api/speech/synthesize', payload: { text: 'Hello', provider: 'deepgram', voice: 'aura-2-zeus-en', cloudConsent: true } });
  assert.equal(result.statusCode, 409); assert.match(result.json().error, /no-charge/);
 }
 assert.equal(fetches, 1);
 result = await app.inject({ method: 'POST', url: '/api/speech/synthesize', payload: { text: 'Hello', provider: 'deepgram', endpoint: 'https://evil' } }); assert.equal(result.statusCode, 400);
 result = await app.inject({ method: 'DELETE', url: '/api/speech/providers/deepgram' }); assert.equal(result.statusCode, 200); assert.equal(result.json().configured, false);
});

 test('speech merge preserves curated character IDs and the fifth native warm callback', async t => {
 const { default: Fastify } = await import('fastify');
 const { registerSpeechRoutes } = await import('../server/speech.js');
 const app = Fastify(); let warms = 0;
 const directory = await mkdtemp(join(tmpdir(), 'interview-speech-unavailable-'));
 t.after(() => rm(directory, { recursive: true, force: true }));
 await registerSpeechRoutes(app, undefined, { NODE_ENV: 'test', INTERVIEW_DATA_DIR: directory }, () => ({state:'unavailable',reason:'Stopped',languages:['en'],destination:'companion'}), async () => { warms++; return false; });
 t.after(() => app.close());
 assert.equal((await app.inject({method:'POST',url:'/api/speech/live-voice/retry'})).statusCode,202);
 assert.equal(warms,1);
 for (const voiceId of ['lessac','joe']) assert.equal((await app.inject({method:'POST',url:'/api/speech/synthesize',payload:{text:'Hello',voiceId}})).statusCode,503);
 assert.equal((await app.inject({method:'POST',url:'/api/speech/synthesize',payload:{text:'Hello',voiceId:'installed'}})).statusCode,400);
 assert.equal((await app.inject({method:'POST',url:'/api/speech/synthesize',payload:{text:'Hello',voiceId:'lessac',endpoint:'https://evil'}})).statusCode,400);
 });
