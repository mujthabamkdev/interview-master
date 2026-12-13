import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildApp } from '../server/index.js';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { VaultStore } from '../server/store.js';
import type { Interview } from '../shared/types.js';

test('native voice requires an explicit live choice and a startable model', () => {
  const source = readFileSync('src/app/app.component.ts', 'utf8');
  const body = source.match(/get useNativeVoice\(\): boolean \{([\s\S]*?)\n  \}/)![1]!;
  const native = new Function(body);
  for (const participationMode of ['live', 'guided', 'text']) {
    for (const canStartNative of [false, true]) {
      const state = { participationMode, canStartNative, quickTextDrill: false };
      assert.equal(native.call(state), participationMode === 'live' && canStartNative);
      assert.equal(native.call({ ...state, quickTextDrill: true }), false);
    }
  }
});

test('live voice starts ready or idle models, but requires a supported format, device and voice', () => {
  const source = readFileSync('src/app/app.component.ts', 'utf8');
  const body = source.match(/get canStartNative\(\): boolean \{([\s\S]*?)\n  \}/)![1]!;
  const canStart = new Function(body);
  for (const state of ['ready', 'warming', 'unavailable', 'unsupported', 'assets_missing', 'busy', undefined]) {
    const model = { supportsNativeAudio: true, nativeFormatSupported: true, selectedLiveVoice: { id: 'NATF1' }, voiceCapabilities: { native: { state } } };
    assert.equal(canStart.call(model), ['ready', 'warming', 'unavailable'].includes(state || ''), state);
    for (const key of ['supportsNativeAudio', 'nativeFormatSupported', 'selectedLiveVoice']) {
      assert.equal(canStart.call({ ...model, [key]: false }), false, key);
    }
  }
});

test('returning to voice saves the draft first and leaves typing intact on failure', async () => {
  const source = readFileSync('src/app/app.component.ts', 'utf8');
  const body = source.match(/async returnToVoiceCall\(\): Promise<void> \{([\s\S]*?)\n  \}/)![1]!;
  const resume = new Function(`return async function () {${body}}`)();
  const calls: string[] = [];
  const state = {
    canReturnToVoiceCall: true, sessionStage: 'live', sessionId: 'same-round', accessToken: 'same-owner',
    sessionLiveVoice: false, answerMode: 'type', answer: 'Keep this draft', sessionError: '',
    async saveSessionProgress() { calls.push(`save:${this.answer}`); return true; },
    async request(path: string) { calls.push(path); return { id: this.sessionId }; },
    applyLiveProgress() { calls.push('progress'); }, startSessionTimer() { calls.push('timer'); },
    async startSpokenInterview() { calls.push('microphone'); },
    errorText(error: unknown) { return (error as Error).message; },
  };
  for (const guard of ['sessionComplete', 'sessionBusy', 'controlBusy', 'workSampleBusy', 'pausing', 'finishing', 'answerModeSwitching', 'progressSaving', 'listening', 'speechStarting', 'speechTranscribing', 'spokenStarting']) {
    await resume.call({ ...state, [guard]: true });
    assert.deepEqual(calls, [], guard);
  }
  const failedSave = { ...state, async saveSessionProgress() { return false; } };
  await resume.call(failedSave);
  assert.equal(failedSave.sessionLiveVoice, false);
  assert.equal(failedSave.answerMode, 'type');
  assert.equal(failedSave.answer, state.answer);
  assert.deepEqual(calls, []);
  const unavailable = { ...state, async request() { throw new Error('Voice unavailable'); } };
  await resume.call(unavailable);
  assert.equal(unavailable.sessionLiveVoice, false);
  assert.equal(unavailable.answerMode, 'type');
  assert.equal(unavailable.answer, state.answer);
  assert.equal(unavailable.sessionError, 'Voice unavailable');
  calls.length = 0;
  Object.assign(state, { voiceCapabilities: { native: { state: 'unavailable' } }, async warmForReconnect() { calls.push('warm'); } });
  await resume.call(state);
  assert.deepEqual(calls, ['save:Keep this draft', 'warm', '/api/interviews/same-round/live-voice', 'progress', 'timer', 'microphone']);
  assert.equal(state.sessionLiveVoice, true);
  assert.equal(state.answerMode, 'speak');
  assert.equal(state.answer, 'Keep this draft');
});

test('restoring a saved round preserves its voice choice without converting it at startup', async () => {
  const source = readFileSync('src/app/app.component.ts', 'utf8');
  const body = source.match(/async resumeInterview\(raw: any\): Promise<void> \{([\s\S]*?)    this.questionVoice/)![1]!;
  const resume = new Function(`return async function (raw, location) {${body}}`)();
  let attempted = 0;
  const state = {
    nativeVoiceStatus: 'unavailable', usesHostedSpeech: false, accessToken: 'same-owner', sessionStartGeneration: 0,
    rehearsal: {discard() {}}, stopTutorMedia() {}, stopSpokenInterview() {}, setAudioRetention() {},
    routeToken: () => '#/today',
    async request() { attempted++; throw new Error('Voice startup failed'); },
    notify(message: string) { assert.equal(message, 'Voice startup failed'); },
    errorText(error: unknown) { return (error as Error).message; },
  };
  for (const liveVoice of [true, false, undefined]) {
    const restored = { ...state, sessionLiveVoice: !liveVoice, answerMode: 'stale' };
    await resume.call(restored, { id: 'saved', liveVoice }, { hash: '#/today' });
    assert.equal(restored.sessionLiveVoice, liveVoice);
    assert.equal(restored.answerMode, liveVoice === false ? 'type' : 'speak');
  }
  assert.equal(attempted, 0, 'Restoring saved state must not silently request native conversion');
});

test('typing recovery can explicitly return to the same call without losing saved work', async () => {
  const original = LiveVoiceEngine.prototype.available;
  const originalCapability = Object.getOwnPropertyDescriptor(LiveVoiceEngine.prototype, 'capability')!;
  let ready = true;
  LiveVoiceEngine.prototype.available = async () => ready;
  Object.defineProperty(LiveVoiceEngine.prototype, 'capability', { configurable: true, get: () => ({ state: 'ready', reason: 'Synthetic local readiness; no model started.', languages: ['en'], destination: 'companion' }) });
  const store = new VaultStore(':memory:', Buffer.alloc(32, 14));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async () => { throw new Error('No provider calls allowed'); } });
  try {
    const login = (await app.inject({ method: 'POST', url: '/api/auth/local' })).json();
    const headers = { authorization: `Bearer ${login.accessToken}` };
    const profile = (await app.inject({ url: '/api/profile', headers })).json();
    const confirmed = { ...profile, name: 'Synthetic Candidate', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true };
    assert.equal((await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: confirmed })).statusCode, 200);
    ready = false;
    const unavailableStart = await app.inject({ method: 'POST', url: '/api/interviews', headers,
      payload: { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30, liveVoice: true } });
    assert.equal(unavailableStart.statusCode, 503, unavailableStart.body);
    assert.equal(store.list(login.user.id, 'interviews').length, 0, 'Failed voice startup cannot save a transcript-mode substitute');
    ready = true;
    const at = new Date().toISOString();
    const round: Interview = { id: 'saved-call', provider: 'codex', round: 'technical', mode: 'learn',
      liveVoice: false, status: 'active', durationMinutes: 30, createdAt: at, updatedAt: at,
      elapsedSeconds: 340, draft: 'Keep this unfinished answer.', profileSnapshot: profile,
      integrity: [], turns: [{ id: 'saved-turn', at, question: 'What did you change?', answer: 'I checked the request ID.' }] };
    const save = () => store.put(login.user.id, 'interviews', round.id, round);
    const resume = () => app.inject({ method: 'POST', url: `/api/interviews/${round.id}/live-voice`, headers });
    save();
    const resumed = await resume();
    assert.equal(resumed.statusCode, 200, resumed.body);
    const actual = resumed.json();
    assert.equal(actual.liveVoice, true);
    assert.equal(actual.id, round.id);
    assert.equal(actual.draft, round.draft);
    assert.equal(actual.elapsedSeconds, round.elapsedSeconds);
    assert.deepEqual(actual.turns, round.turns);
    assert.equal((await resume()).statusCode, 200, 'Returning is idempotent');
    const typed = await app.inject({ method: 'POST', url: `/api/interviews/${round.id}/typing`, headers });
    assert.equal(typed.statusCode, 200, typed.body);
    assert.equal(typed.json().liveVoice, false);
    assert.equal(typed.json().draft, round.draft);
    assert.equal((await resume()).json().liveVoice, true);
    // Exercise an actual typing-to-live conversion; live-to-live retries skip readiness by design.
    assert.equal((await app.inject({method:'POST',url:`/api/interviews/${round.id}/typing`,headers})).statusCode,200);
    let entered!: () => void;
    let release!: (ready: boolean) => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    LiveVoiceEngine.prototype.available = () => { entered(); return new Promise(resolve => { release = resolve; }); };
    // Fastify injection is a lazy thenable: assimilate it before waiting for readiness.
    const pending = Promise.resolve(resume());
    await checking;
    try {
      assert.equal((await resume()).statusCode, 409, 'Concurrent returns cannot overwrite the round');
      assert.equal((await app.inject({ method: 'POST', url: `/api/interviews/${round.id}/complete`, headers })).statusCode, 409);
      assert.equal((await app.inject({ method: 'DELETE', url: `/api/interviews/${round.id}`, headers })).statusCode, 409);
    } finally {
      release(true);
      assert.equal((await pending).statusCode, 200);
      LiveVoiceEngine.prototype.available = async () => ready;
    }
    ready = false; save();
    assert.equal((await resume()).statusCode, 503);
    assert.equal(store.get<Interview>(login.user.id, 'interviews', round.id)!.liveVoice, false);
    ready = true;
    save();
    assert.equal((await resume()).statusCode, 200, 'Failed return releases its lock');
    for (const changes of [{ status: 'completed' as const }, { panelId: 'panel' }, { settings: { stage: 'work_sample' as const, persona: 'neutral' as const, pressure: 'standard' as const } }]) {
      store.put(login.user.id, 'interviews', round.id, { ...round, ...changes });
      assert.equal((await resume()).statusCode, 409);
    }
    assert.equal((await app.inject({ method: 'POST', url: `/api/interviews/${round.id}/live-voice` })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/interviews/missing/live-voice', headers })).statusCode, 404);
  } finally {
    await app.close(); store.close(); LiveVoiceEngine.prototype.available = original;
    Object.defineProperty(LiveVoiceEngine.prototype, 'capability', originalCapability);
  }
});
