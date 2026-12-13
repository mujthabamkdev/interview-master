import { createHash } from 'node:crypto';
import type { VaultStore } from './store.js';
import type { SpeechVoice, SpeechVoiceProvider } from '../shared/voice.js';
export class DeepgramVoiceError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = () => new DeepgramVoiceError(503, 'Deepgram voice is unavailable. Check the configured key and try again.');
const validVoice = (id: unknown): id is string => typeof id === 'string' && /^aura-[a-z0-9]+(?:-[a-z0-9]+){1,5}$/.test(id) && id.length <= 100;
export class DeepgramVoice {
  private cache = new Map<string, { fingerprint: string; voices: SpeechVoice[] }>();
  constructor(private env: NodeJS.ProcessEnv, private store?: Pick<VaultStore, 'get' | 'put' | 'delete'>, private fetcher: typeof fetch = fetch) {}
  private key(owner: string) { return this.store?.get<{ apiKey: string }>(owner, 'voice-credentials', 'deepgram')?.apiKey || this.env.DEEPGRAM_API_KEY; }
  private fingerprint(key: string) { return createHash('sha256').update(key).digest('hex'); }
  private voices(owner: string, key?: string) { const entry = this.cache.get(owner); return key && entry?.fingerprint === this.fingerprint(key) ? entry.voices : []; }
  status(owner: string): SpeechVoiceProvider {
    const key = this.key(owner), voices = this.voices(owner, key), permitted = this.env.INTERVIEW_DEEPGRAM_NO_CHARGE_VERIFIED === '1';
    return { id: 'deepgram', name: 'Deepgram', configured: !!key, ready: !!key && permitted && voices.length > 0, message: !key ? 'Add a Deepgram API key to list available voices.' : !permitted ? 'Voice synthesis is disabled until no-charge use is verified by the operator. Voice discovery remains available.' : voices.length ? 'Cloud voice available. Speaking sends the selected text to Deepgram with your consent.' : 'Load available voices before speaking.', voices };
  }
  save(owner: string, apiKey: string) { if (!this.store) throw new DeepgramVoiceError(503, 'Encrypted voice credential storage is unavailable.'); this.store.put(owner, 'voice-credentials', 'deepgram', { apiKey }); this.cache.delete(owner); return this.status(owner); }
  remove(owner: string) { this.store?.delete(owner, 'voice-credentials', 'deepgram'); this.cache.delete(owner); return this.status(owner); }
  private async request(url: string, key: string, signal?: AbortSignal, body?: unknown) {
    try {
      const response = await this.fetcher(url, { method: body ? 'POST' : 'GET', redirect: 'error', headers: { Authorization: `Token ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) });
      if (!response.ok) { await response.body?.cancel(); throw fail(); }
      return response;
    } catch { throw signal?.aborted ? new DeepgramVoiceError(499, 'Voice playback was cancelled.') : fail(); }
  }
  private async bytes(response: Response, limit: number, signal?: AbortSignal) {
    const reader = response.body?.getReader(); if (!reader) throw fail();
    const parts: Uint8Array[] = []; let size = 0;
    try { while (true) { signal?.throwIfAborted(); const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > limit) throw fail(); parts.push(part.value); } return Buffer.concat(parts); }
    catch { throw signal?.aborted ? new DeepgramVoiceError(499, 'Voice playback was cancelled.') : fail(); }
    finally { await reader.cancel().catch(() => {}); }
  }
  async discover(owner: string, signal?: AbortSignal) {
    const key = this.key(owner); if (!key) throw new DeepgramVoiceError(409, 'Configure a Deepgram API key first.');
    try {
      const response = await this.request('https://api.deepgram.com/v1/models', key, signal);
      const data = JSON.parse((await this.bytes(response, 1024 * 1024, signal)).toString('utf8'));
      if (!Array.isArray(data.tts)) throw fail();
      const voices: SpeechVoice[] = [];
      for (const model of data.tts.slice(0, 500)) {
        if (!validVoice(model.canonical_name) || voices.some(voice => voice.id === model.canonical_name)) continue;
        voices.push({ id: model.canonical_name, name: typeof model.name === 'string' ? model.name.slice(0, 100) : model.canonical_name, ...(Array.isArray(model.languages) && typeof model.languages[0] === 'string' ? { language: model.languages[0].slice(0, 30) } : {}), ...(typeof model.metadata?.accent === 'string' ? { description: model.metadata.accent.slice(0, 100) } : {}) });
      }
      if (this.key(owner) !== key) throw fail();
      if (this.cache.size >= 200 && !this.cache.has(owner)) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(owner, { fingerprint: this.fingerprint(key), voices }); return this.status(owner);
    } catch (error) { if (error instanceof DeepgramVoiceError) throw error; throw fail(); }
  }
  async synthesize(owner: string, text: string, voice: string | undefined, consent: boolean, signal?: AbortSignal) {
    if (!consent) throw new DeepgramVoiceError(400, 'Consent is required before sending text to Deepgram.');
    if (this.env.INTERVIEW_DEEPGRAM_NO_CHARGE_VERIFIED !== '1') throw new DeepgramVoiceError(409, 'Deepgram synthesis is disabled until no-charge use is verified.');
    const key = this.key(owner); if (!key) throw new DeepgramVoiceError(409, 'Configure a Deepgram API key first.');
    if (!voice || !this.voices(owner, key).some(item => item.id === voice)) throw new DeepgramVoiceError(400, 'Choose a discovered Deepgram voice.');
    const response = await this.request(`https://api.deepgram.com/v1/speak?model=${encodeURIComponent(voice)}&encoding=linear16&container=wav`, key, signal, { text });
    const wav = await this.bytes(response, 12 * 1024 * 1024, signal);
    if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw fail();
    return wav;
  }
}
