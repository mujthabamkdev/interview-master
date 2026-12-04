// Disposable loopback fixture; no real inference, cloud services, or personal vault.
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { ProviderStatus } from '../shared/types.js';

const store = new VaultStore(':memory:', Buffer.alloc(32, 56));
const statuses: ProviderStatus[] = [{ id: 'codex', name: 'Codex', installed: true, ready: true, models: [], message: 'Deterministic workbench fixture.' }];
const app = await buildApp({
  store, staticRoot: undefined, env: { NODE_ENV: 'test' },
  providerStatuses: async () => statuses, providerCheck: async () => statuses[0]!,
  coach: async () => ({ reply: 'Sketch the service boundary and explain the overload policy.', profileSuggestions: {}, tasks: [{ title: 'Design an overload boundary', skill: 'Reliability', instruction: 'Show a boundary and its failure policy.', durationMinutes: 20, competencyId: 'platform.overload.v1' }] }),
  generate: async input => {
    const answer = input.turns.at(-1)?.answer;
    const rubric = input.assessmentContext?.rubric as { dimensions: { id: string }[] } | undefined;
    return {
      question: 'What happens at the service boundary?', done: false,
      assessment: answer && rubric ? {
        status: 'assessed', confidence: 'medium', strengths: [], improvements: [], evidence: [], nextExercise: 'Name one bounded queue.', rubricVersion: 'anchored-v1',
        dimensionScores: rubric.dimensions.map(dimension => ({ dimensionId: dimension.id, level: 1, evidence: [{ quote: answer.slice(0, 80), observation: 'Deterministic source identity fixture, not semantic grading.' }] })),
      } : { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Opening question only.' },
    };
  },
});
await app.listen({ host: '127.0.0.1', port: Number(process.env.P1_WORKBENCH_PORT || 4563) });
console.log('P1_WORKBENCH_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
