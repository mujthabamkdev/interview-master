// Disposable MC06–08 fixture: no provider, media service, participant, or personal vault.
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { Assessment, ProviderStatus } from '../shared/types.js';

globalThis.fetch = async () => { throw new Error('External fetch forbidden in MC08 fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 68));
const status: ProviderStatus = { id: 'codex', name: 'Codex', installed: true, ready: true, models: [], message: 'Deterministic MC08 fixture; no inference.' };
let sequence = 0, retestOutage = true;
const app = await buildApp({ store, env: { NODE_ENV: 'test' }, providerStatuses: async () => [status], providerCheck: async () => status,
  generate: async input => {
    const answer = input.turns.at(-1)?.answer;
    if (answer?.startsWith('RETEST_MC08:') && retestOutage) { retestOutage = false; throw new Error('Synthetic MC08 assessment outage.'); }
    const question = `Synthetic question ${++sequence}: explain and verify the request failure boundary.`;
    const rubric = input.assessmentContext?.rubric as { version: string; dimensions: { id: string }[] } | undefined;
    const level = answer?.startsWith('RETEST_MC08:') ? 3 as const : 1 as const;
    const evidence = answer ? [{ quote: answer, observation: 'SYNTHETIC_GAP: identify the failure assertion.' }] : [];
    const assessment: Assessment = !answer ? { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Opening only.' } : {
      status: 'assessed', score: level === 3 ? 100 : 33, confidence: level === 3 ? 'high' : 'medium', strengths: [], improvements: ['SYNTHETIC_GAP: identify the failure assertion.'], evidence,
      nextExercise: 'Write your own failure assertion and explain the boundary.', rubricVersion: rubric?.version ?? 'interview-v1',
      ...(rubric ? { dimensionScores: rubric.dimensions.map(d => ({ dimensionId: d.id, level, evidence })) } : {}),
    };
    return { question, done: false, assessment, evaluator: { evaluator: 'synthetic-mc08-assessor-v1', modelVersion: 'synthetic-mc08-model-v1' }, ...(answer ? { coachingExample: 'SYNTHETIC_EXAMPLE_SENTINEL' } : {}) };
  }, coach: async () => ({ reply: 'Fixture only.', profileSuggestions: {}, tasks: [] }),
});
const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
const headers = { authorization: `Bearer ${login.accessToken}` };
const request = async (url: string, method: 'GET' | 'POST' | 'PUT' = 'GET', payload?: unknown) => {
  const result = await app.inject({ url, method, headers, ...(payload === undefined ? {} : { payload }) });
  assert.equal(result.statusCode, 200, result.body); return result.json();
};
const profile = await request('/api/profile');
await request('/api/profile', 'PUT', { ...profile, name: 'MC08 Fixture Candidate', role: 'Backend Engineer', confirmed: true, targetDate: '2027-06-01', weeklyHours: 5 });
const interview = await request('/api/interviews', 'POST', { provider: 'codex', round: 'technical', mode: 'exam', durationMinutes: 30, liveVoice: false, textDrill: { questionCount: 2 } });
await request(`/api/interviews/${interview.id}/turn`, 'POST', { answer: 'SOURCE_QUOTE_MC08: I persist a retry key but have not established the failure assertion.', turnId: interview.turns[0].id });
await request(`/api/interviews/${interview.id}/complete`, 'POST', {});
await app.listen({ host: '127.0.0.1', port: Number(process.env.MC08_BROWSER_PORT || 4348) });
console.log('MC08_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
