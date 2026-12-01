// Isolated deterministic browser fixture. No real provider or personal vault is used.
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { Assessment, ProviderId, ProviderStatus } from '../shared/types.js';

const store = new VaultStore(':memory:', Buffer.alloc(32, 23));
const names: Record<ProviderId, string> = { codex: 'Codex', claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity' };
const statuses: ProviderStatus[] = (Object.keys(names) as ProviderId[]).map(id => ({ id, name: names[id], installed: true, ready: id === 'codex', message: 'Deterministic adaptive browser fixture; no real inference.', models: [] }));
const unassessed: Assessment = { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'No candidate answer has been provided.' };
let tutorFailureTriggered = false;
const app = await buildApp({
  store,
  env: { NODE_ENV: 'test' },
  providerStatuses: async () => statuses,
  providerCheck: async id => statuses.find(status => status.id === id)!,
  generate: async input => {
    if (!input.turns.length) return { question: `Deterministic fixture: as a ${input.profile.role} using ${input.profile.stack.join(', ')}, how would you verify cancellation?`, assessment: structuredClone(unassessed), done: false };
    const answer = input.turns.at(-1)?.answer ?? '';
    const done = input.turns.filter(turn => turn.answer !== undefined).length >= 2;
    return { question: done ? '' : 'Deterministic fixture: which delayed-response failure would you test next?', done, assessment: { status: 'assessed', score: 82, confidence: 'medium', strengths: ['Names an observable cancellation boundary.'], improvements: ['Explain how server work can outlive cancellation.'], evidence: [{ quote: answer, observation: 'Exact saved answer in the deterministic browser fixture.' }], nextExercise: 'Write a test that releases an older response after the newest response.', rubricVersion: 'interview-v1' } };
  },
  coach: async input => {
    if (input.message.includes('trigger deterministic failure') && !tutorFailureTriggered) {
      tutorFailureTriggered = true;
      throw new Error('Deterministic tutor failure; no partial writes are expected.');
    }
    const answer = input.interviews.flatMap(session => session.answers).at(-1)?.answer;
    const savedTask = input.tasks.find(task => task.answer)?.answer;
    return {
      reply: answer ? `Deterministic tutor review of your interview: "${answer}". Explain one failure this test would miss.` : savedTask ? `Deterministic tutor received saved task evidence: "${savedTask}". Explain how you would falsify the result.` : `Deterministic tutor: client cancellation may leave server work running. Identify the cancellation boundary and test the failure. Prior conversation messages: ${input.messages.length}.`,
      profileSuggestions: { role: 'Platform engineer', experience: '3 years', stack: ['Rust', 'PostgreSQL'], goal: 'Explain cancellation and backpressure', gaps: ['backpressure'], projects: ['A request cancellation service'], location: 'Kuala Lumpur', markets: ['Malaysia'] },
      tasks: [{ title: 'Deterministic cancellation drill', skill: 'Cancellation', instruction: 'Delay two responses, release the newer response first, then prove that stale work cannot win.', durationMinutes: 20 }],
    };
  },
});
await app.listen({ host: '127.0.0.1', port: Number(process.env.ADAPTIVE_BROWSER_PORT || 4326) });
console.log('ADAPTIVE_BROWSER_READY');
process.on('SIGTERM', () => void app.close().then(() => { store.close(); process.exit(); }));
