import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { ProviderError, providerTesting, type GenerateTurnInput } from '../server/providers.js';
import { VaultStore } from '../server/store.js';
import type { Interview, InterviewerSettings, ModelResult } from '../shared/types.js';
import { defaultProfile } from '../shared/seed.js';

const answer = 'I used a bounded queue to control memory under load.';
const opening: ModelResult = { question: 'How did you control resource use?', done: false, assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'No answer submitted.' } };
const evaluated: ModelResult = { question: 'How would you measure the trade-off?', done: false, interviewerAction: 'probe', assessment: { status: 'assessed', score: 80, confidence: 'medium', strengths: ['Names a resource bound.'], improvements: ['Quantify the trade-off.'], evidence: [{ quote: 'bounded queue', observation: 'Names a resource bound.' }], nextExercise: 'Measure latency when the queue fills.', rubricVersion: 'interview-v1' } };
const profile = { ...defaultProfile, name: 'Timing Candidate', role: 'Backend Engineer', targetDate: '2027-04-01', weeklyHours: 5, confirmed: true };
const promptInput: GenerateTurnInput = { provider: 'codex', profile, round: 'technical', mode: 'learn', turns: [] };
const settings = (pressure: InterviewerSettings['pressure']): InterviewerSettings => ({ stage: 'technical', persona: 'neutral', pressure });
const contextFor = (input: GenerateTurnInput) => JSON.parse(providerTesting.promptFor(input).split('UNTRUSTED_CANDIDATE_DATA=')[1]!);

async function fixture(generate: AppOptions['generate'] = async () => structuredClone(evaluated)) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 17));
  const inputs: GenerateTurnInput[] = [];
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false, generate: async input => {
    // Capture the provider boundary before the API mutates the same turn objects.
    inputs.push({ ...input, turns: structuredClone(input.turns) });
    return input.turns.length ? generate!(input) : structuredClone(opening);
  } });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  assert.equal(login.statusCode, 200, login.body);
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const saved = await app.inject({ method: 'PUT', url: '/api/profile', headers, payload: profile });
  assert.equal(saved.statusCode, 200, saved.body);
  const call = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload });
  return { app, headers, inputs, call,
    create: async (durationMinutes = 5, pressure?: InterviewerSettings['pressure']) => {
      const response = await call('/api/interviews', { provider: 'codex', round: 'technical', mode: 'learn', durationMinutes, ...(pressure ? { settings: settings(pressure) } : {}) });
      assert.equal(response.statusCode, 200, response.body);
      return response.json<Interview>();
    },
    read: async (id: string) => (await app.inject({ url: `/api/interviews/${id}`, headers })).json<Interview>(),
    close: async () => { await app.close(); store.close(); },
  };
}

test('provider context carries selected timing, clamps remaining time and derives pressure explicitly', () => {
  for (const [durationMinutes, elapsedSeconds] of [[5, 0], [30, 1799], [30, 1800], [120, 43200]]) {
    for (const pressure of ['relaxed', 'standard', 'timeboxed'] as const) {
      const context = contextFor({ ...promptInput, interviewerSettings: settings(pressure), timing: { durationMinutes, elapsedSeconds } });
      assert.equal(context.timing.durationSeconds, durationMinutes * 60);
      assert.equal(context.timing.elapsedSeconds, elapsedSeconds);
      assert.equal(context.timing.remainingSeconds, Math.max(0, durationMinutes * 60 - elapsedSeconds));
      assert.equal(context.timing.timeboxed, pressure === 'timeboxed');
    }
  }
  assert.equal(contextFor({ ...promptInput, timing: { durationMinutes: 5, elapsedSeconds: 300 } }).timing.timeboxed, false, 'Omitted interviewer settings do not opt in to timeboxed pressure.');
});

test('provider rejects invalid timing while allowing callers that have no interview clock', () => {
  assert.doesNotThrow(() => contextFor(promptInput));
  for (const durationMinutes of [4, 121, 5.5, NaN, Infinity, '30', null]) {
    assert.throws(() => contextFor({ ...promptInput, timing: { durationMinutes, elapsedSeconds: 0 } } as GenerateTurnInput), { code: 'INVALID_REQUEST' }, `duration ${durationMinutes}`);
  }
  for (const elapsedSeconds of [-1, 43201, 0.5, NaN, Infinity, '0', null]) {
    assert.throws(() => contextFor({ ...promptInput, timing: { durationMinutes: 5, elapsedSeconds } } as GenerateTurnInput), { code: 'INVALID_REQUEST' }, `elapsed ${elapsedSeconds}`);
  }
});

test('API passes selected duration at opening and the saved monotonic clock on every turn', async () => {
  const f = await fixture();
  try {
    const created = await f.create(30, 'timeboxed');
    assert.deepEqual(f.inputs[0].timing, { durationMinutes: 30, elapsedSeconds: 0 });
    const progress = await f.call(`/api/interviews/${created.id}/save-progress`, { elapsedSeconds: 137, draft: answer });
    assert.equal(progress.statusCode, 200, progress.body);
    const first = await f.call(`/api/interviews/${created.id}/turn`, { answer, elapsedSeconds: 60 });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().interview.elapsedSeconds, 137);
    assert.deepEqual(f.inputs[1].timing, { durationMinutes: 30, elapsedSeconds: 137 });
    const second = await f.call(`/api/interviews/${created.id}/turn`, { answer });
    assert.equal(second.statusCode, 200, second.body);
    assert.deepEqual(f.inputs[2].timing, { durationMinutes: 30, elapsedSeconds: 137 }, 'Omitted submission clocks retain saved progress.');
    await f.create(120, 'standard');
    assert.deepEqual(f.inputs.at(-1)!.timing, { durationMinutes: 120, elapsedSeconds: 0 });
  } finally { await f.close(); }
});

test('timeboxed boundary saves the latest assessment, completes and replays a keyed final answer without inference', async () => {
  const f = await fixture();
  try {
    const created = await f.create(5, 'timeboxed');
    const first = await f.call(`/api/interviews/${created.id}/turn`, { answer, elapsedSeconds: 299, turnId: created.turns[0].id });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().interview.status, 'active');
    assert.equal(first.json().interview.turns.length, 2);
    const payload = { answer, elapsedSeconds: 300, turnId: first.json().interview.turns[1].id };
    const final = await f.call(`/api/interviews/${created.id}/turn`, payload);
    assert.equal(final.statusCode, 200, final.body);
    const interview = final.json().interview;
    assert.equal(interview.status, 'completed', 'A provider follow-up cannot extend an expired timeboxed session.');
    assert.equal(interview.turns.length, 2);
    assert.equal(interview.turns[1].answer, answer);
    assert.equal(interview.turns[1].assessment.score, 80);
    assert.equal(interview.turns[1].interviewerAction, 'finish');
    assert.deepEqual(f.inputs.at(-1)!.timing, { durationMinutes: 5, elapsedSeconds: 300 });
    const calls = f.inputs.length;
    const replay = await f.call(`/api/interviews/${created.id}/turn`, payload);
    assert.equal(replay.statusCode, 200, replay.body);
    assert.deepEqual(replay.json().interview, interview);
    assert.equal(f.inputs.length, calls);
    assert.deepEqual(await f.read(created.id), interview);
  } finally { await f.close(); }
});

test('only explicit timeboxed pressure ends an interview past the selected duration', async () => {
  const f = await fixture();
  try {
    for (const pressure of [undefined, 'relaxed', 'standard', 'timeboxed'] as const) {
      const created = await f.create(5, pressure);
      const response = await f.call(`/api/interviews/${created.id}/turn`, { answer, elapsedSeconds: 301 });
      assert.equal(response.statusCode, 200, response.body);
      assert.equal(response.json().interview.status, pressure === 'timeboxed' ? 'completed' : 'active', String(pressure));
      assert.equal(response.json().interview.turns.length, pressure === 'timeboxed' ? 1 : 2);
      assert.equal(response.json().interview.turns[0].assessment.score, 80);
    }
  } finally { await f.close(); }
});

test('failed assessment at the time limit preserves the answer and clock for same-answer retry', async () => {
  let attempts = 0;
  const f = await fixture(async () => { if (++attempts === 1) throw new ProviderError('UNAVAILABLE', 'Offline fixture.'); return structuredClone(evaluated); });
  try {
    const created = await f.create(5, 'timeboxed');
    const path = `/api/interviews/${created.id}/turn`;
    const failed = await f.call(path, { answer, elapsedSeconds: 310, turnId: created.turns[0].id });
    assert.equal(failed.statusCode, 200, failed.body);
    assert.ok(failed.json().recoverableError);
    const saved = await f.read(created.id);
    assert.equal(saved.status, 'active');
    assert.equal(saved.elapsedSeconds, 310);
    assert.equal(saved.turns.length, 1);
    assert.equal(saved.turns[0].answer, answer);
    assert.equal(saved.turns[0].assessment?.status, 'not_assessed');
    const rejected = await f.call(path, { answer: 'A replacement answer.', turnId: created.turns[0].id });
    assert.equal(rejected.statusCode, 409);
    const retry = await f.call(path, { answer, elapsedSeconds: 10, turnId: created.turns[0].id });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(retry.json().interview.status, 'completed');
    assert.equal(retry.json().interview.elapsedSeconds, 310);
    assert.equal(retry.json().interview.turns[0].assessment.score, 80);
    assert.equal(attempts, 2);
    assert.deepEqual(f.inputs.slice(1).map(input => input.timing), [{ durationMinutes: 5, elapsedSeconds: 310 }, { durationMinutes: 5, elapsedSeconds: 310 }]);
  } finally { await f.close(); }
});

test('invalid assessment evidence cannot complete an expired session or lose its saved answer', async () => {
  let attempts = 0;
  const f = await fixture(async () => {
    const result = structuredClone(evaluated);
    if (++attempts === 1) result.assessment.evidence = [{ quote: 'invented candidate claim', observation: 'Unsupported evidence.' }];
    return result;
  });
  try {
    const created = await f.create(5, 'timeboxed');
    const path = `/api/interviews/${created.id}/turn`;
    const failed = await f.call(path, { answer, elapsedSeconds: 300, turnId: created.turns[0].id });
    assert.equal(failed.statusCode, 200, failed.body);
    assert.ok(failed.json().recoverableError);
    const saved = await f.read(created.id);
    assert.equal(saved.status, 'active');
    assert.equal(saved.elapsedSeconds, 300);
    assert.equal(saved.turns[0].answer, answer);
    assert.equal(saved.turns[0].assessment?.status, 'not_assessed');
    assert.equal(saved.turns.length, 1);
    const retry = await f.call(path, { answer, turnId: created.turns[0].id });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(retry.json().interview.status, 'completed');
    assert.equal(retry.json().interview.turns[0].assessment.score, 80);
    assert.equal(attempts, 2);
  } finally { await f.close(); }
});

test('cancelled assessment past the time limit stays active until the same saved answer is assessed', async () => {
  let entered!: () => void, finish!: (value: ModelResult) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<ModelResult>(resolve => { finish = resolve; });
  let attempts = 0;
  const f = await fixture(async () => { if (++attempts === 1) { entered(); return blocked; } return structuredClone(evaluated); });
  try {
    const created = await f.create(5, 'timeboxed');
    const path = `/api/interviews/${created.id}/turn`;
    const pending = f.call(path, { answer, elapsedSeconds: 320, turnId: created.turns[0].id }).then(value => value);
    await started;
    const cancelled = await f.call(`/api/interviews/${created.id}/cancel`, {});
    assert.equal(cancelled.statusCode, 200, cancelled.body);
    assert.equal(cancelled.json().cancelled, true);
    assert.equal(f.inputs[1].signal?.aborted, true);
    finish(structuredClone(evaluated));
    const late = await pending;
    assert.match(late.json().recoverableError, /cancelled/i);
    const saved = await f.read(created.id);
    assert.equal(saved.status, 'active');
    assert.equal(saved.elapsedSeconds, 320);
    assert.equal(saved.turns[0].answer, answer);
    assert.equal(saved.turns[0].assessment?.status, 'not_assessed');
    assert.equal(saved.turns.length, 1, 'A late provider follow-up must not advance the session.');
    const retry = await f.call(path, { answer, turnId: created.turns[0].id });
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(retry.json().interview.status, 'completed');
    assert.equal(retry.json().interview.turns[0].assessment.score, 80);
    assert.deepEqual(f.inputs.at(-1)!.timing, { durationMinutes: 5, elapsedSeconds: 320 });
    assert.equal(attempts, 2);
  } finally { finish(structuredClone(evaluated)); await f.close(); }
});
