// Disposable CR-04 fixture. All inference and restricted checks below are synthetic.
import { createHash } from 'node:crypto';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { recordArtifactCheck } from '../server/practice.js';
import { curriculum } from '../shared/curriculum.js';
import type { Assessment, ProviderId, ProviderStatus } from '../shared/types.js';

globalThis.fetch = async () => { throw new Error('External fetch forbidden in CR-04 fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 49));
const statuses: ProviderStatus[] = (['codex', 'claude', 'opencode', 'antigravity'] as ProviderId[]).map(id => ({ id, name: id, installed: true, ready: id === 'codex', models: [], message: 'Synthetic local deep-dive fixture; no inference.' }));
let sequence = 0;
const unassessed: Assessment = { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'No submitted answer.' };
const app = await buildApp({ store, env: { NODE_ENV: 'test' }, providerStatuses: async () => statuses, providerCheck: async id => statuses.find(s => s.id === id)!, generate: async input => {
  if (!input.workSample) throw new Error('Deep-dive fixture requires explicit saved material.');
  const question = `Synthetic deep-dive question ${++sequence}: explain the boundary in revision ${input.workSample.revision}.`;
  const answer = input.turns.at(-1)?.answer;
  if (!answer) return { question, done: false, assessment: unassessed };
  const evidence = [{ quote: answer, observation: `Synthetic assessment of shared revision ${input.workSample.revision}.` }];
  const rubric = input.assessmentContext?.rubric as { version: string; dimensions: { id: string }[] } | undefined;
  return { question, done: false, coachingExample: 'SYNTHETIC_SOLUTION_SENTINEL', assessment: { status: 'assessed', score: 67, confidence: 'medium', strengths: ['Explains a boundary.'], improvements: ['Name a failure assertion.'], evidence, nextExercise: 'Verify the boundary.', rubricVersion: rubric?.version ?? 'interview-v1', ...(rubric ? { dimensionScores: rubric.dimensions.map(d => ({ dimensionId: d.id, level: 2 as const, evidence })) } : {}) } };
}, coach: async () => ({ reply: 'Synthetic local reply.', profileSuggestions: {}, tasks: [] }), recap: async ({ turns }) => ({ turnId: turns[0]!.turnId, quote: turns[0]!.answer.slice(0, 40), strength: 'Boundary explained.', gap: 'Failure assertion.', example: 'Synthetic example.' }) });
// Seed through the production artifact API, preserving real IDs and content hashes.
const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
const headers = { authorization: `Bearer ${login.accessToken}` };
const save = async (taskId: string, kind: string, content: unknown) => {
  const r = await app.inject({ method: 'POST', url: '/api/practice/artifacts', headers, payload: { taskId, kind, content } });
  if (r.statusCode !== 200) throw new Error(r.body);
  return r.json();
};
const code = await save('dedupe', 'code', { code: 'function uniqueById(items) {\n  // CANDIDATE_CODE_V1\n  return items;\n}' });
const suite = curriculum.find(e => e.id === 'dedupe')!.tests!;
const checked = await app.inject({ method: 'POST', url: `/api/practice/artifacts/${code.id}/checks`, headers, payload: { testVersion: `browser-${createHash('sha256').update(suite).digest('hex').slice(0,20)}`, results: [{ name: 'SYNTHETIC_BROWSER_FAILURE', passed: false }], error: 'SYNTHETIC_BROWSER_ERROR: display only; not an execution.' } });
if (checked.statusCode !== 200) throw new Error(checked.body);
// Historical browser suite metadata is synthetic display data, not execution proof.
const historicalArtifact = checked.json();
const oldVersion = 'browser-00000000000000000000';
const oldResults = [{ name: 'SYNTHETIC_HISTORICAL_FAILURE', passed: false }];
const oldError = 'SYNTHETIC_HISTORICAL_ERROR: suite no longer current.';
const oldId = `check-${createHash('sha256').update(JSON.stringify([code.id, oldVersion, 'browser-reported', oldResults, oldError])).digest('hex').slice(0,48)}`;
store.put(login.user.id, 'artifacts', code.id, { ...historicalArtifact, checks: [...historicalArtifact.checks, { id: oldId, codeHash: code.contentHash, testVersion: oldVersion, environment: 'browser-reported', results: oldResults, error: oldError, at: new Date().toISOString() }] });
const restricted = await save('race', 'code', { code: '// SYNTHETIC_RESTRICTED_CANDIDATE\nconst search = queries;' });
recordArtifactCheck(store, login.user.id, restricted.id, { environment: 'restricted-container', testVersion: `angular-rxjs-v1:sha256:${createHash('sha256').update('synthetic display fixture, never executed').digest('hex')}`, results: [{ name: 'SYNTHETIC_RESTRICTED_FAILURE', passed: false }], error: 'SYNTHETIC_RESTRICTED_ERROR: no container was run.' });
await save('release', 'text', { text: 'CANDIDATE_TEXT_V1: release to a canary and observe rollback boundaries.', note: 'CANDIDATE_TEXT_NOTE' });
await save('backpressure', 'diagram', { nodes: [{ id: 11, label: 'CANDIDATE_INGRESS', x: 24, y: 16 }, { id: 29, label: 'CANDIDATE_QUEUE', x: 260, y: 96 }], edges: [{ from: 11, to: 29 }], note: 'CANDIDATE_DIAGRAM_NOTE: reject excess load.' });
await app.listen({ host: '127.0.0.1', port: Number(process.env.DEEP_DIVE_BROWSER_PORT || 4339) });
console.log('DEEP_DIVE_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
