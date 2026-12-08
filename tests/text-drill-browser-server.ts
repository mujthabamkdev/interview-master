// Local-only CR-02 fixture: never invokes provider CLIs, speech, or a personal vault.
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { Assessment, ProviderId, ProviderStatus } from '../shared/types.js';

globalThis.fetch = async () => { throw new Error('External requests are forbidden in the text-drill fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 37));
const statuses: ProviderStatus[] = (['codex', 'claude', 'opencode', 'antigravity'] as ProviderId[]).map(id => ({
  id, name: id, installed: true, ready: id === 'codex', models: [], message: 'Local CR-02 fixture; no inference.',
}));
const unassessed = (reason: string): Assessment => ({ status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason });
let questionSequence = 0;
let failedOnce = false;
const app = await buildApp({
  store, env: { NODE_ENV: 'test', INTERVIEW_ANTIGRAVITY_MODEL: 'gemini-4-hydrogen' },
  providerStatuses: async () => statuses,
  providerCheck: async id => statuses.find(status => status.id === id)!,
  generate: async input => {
    if (!input.textDrill) throw new Error('This fixture accepts deliberate text drills only.');
    const question = () => `Text fixture question ${++questionSequence}: how would you verify request boundary ${questionSequence}?`;
    if (!input.turns.length) return { question: question(), done: false, assessment: unassessed('No candidate answer submitted.') };
    const answer = input.turns.at(-1)!.answer!;
    if (answer === 'CLARIFY_FIXTURE') return { question: 'By request boundary, I mean where one request stops being allowed to update the result.', done: false, interviewerAction: 'clarify', assessment: unassessed('Clarification requested; no answer assessed.') };
    if (answer.includes('FAIL_ONCE') && !failedOnce) { failedOnce = true; throw new Error('Deterministic assessment outage.'); }
    const evidence = [{ quote: answer, observation: 'Exact candidate answer saved by the text fixture.' }];
    const rubric = input.assessmentContext?.rubric as { version: string; dimensions: { id: string }[] } | undefined;
    const assessment: Assessment = input.skippedTurn ? unassessed('Candidate explicitly skipped.') : {
      status: 'assessed', score: 67, confidence: 'medium', evidence,
      strengths: ['Identifies a testable boundary.'], improvements: ['State the failure assertion.'],
      nextExercise: 'Write a text answer explaining the stale-response assertion.',
      rubricVersion: rubric?.version ?? 'interview-v1',
      ...(rubric ? { dimensionScores: rubric.dimensions.map(dimension => ({ dimensionId: dimension.id, level: 2 as const, evidence })) } : {}),
    };
    const terminal = input.textDrill.returningToSkipped || input.textDrill.questionNumber >= input.textDrill.questionCount;
    return { question: terminal ? '' : question(), done: false, assessment, coachingExample: 'FIXTURE EXEMPLAR: release the older request last and assert the newest result remains visible.' };
  },
  coach: async () => ({ reply: 'Fixture text correction ready.', profileSuggestions: {}, tasks: [] }),
  recap: async ({ turns }) => ({ turnId: turns[0]!.turnId, quote: turns[0]!.answer.slice(0, 40), strength: 'A concrete boundary.', gap: 'State the failure assertion.', example: 'Release the older request last.' }),
});
await app.listen({ host: '127.0.0.1', port: Number(process.env.TEXT_DRILL_BROWSER_PORT || 4337) });
console.log('TEXT_DRILL_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
