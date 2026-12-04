import type { CoachingInput, GenerateTurnInput } from '../server/providers.js';
import { defaultProfile } from '../shared/seed.js';
import { rolePacks } from '../shared/role-packs.js';
import type { Profile, Turn } from '../shared/types.js';

/** Synthetic offline fixtures. No real learner records, credentials, or model calls. */
export const suiteVersion = 'p1-behavior-v1';
interface ScenarioBase {
  id: string;
  expected: {
    teachingActions?: string[]; planDecisions?: string[]; maxTasks?: number;
    interviewerActions?: string[]; assessmentStatus?: string; scoreRange?: [number, number];
    profileSuggestionKeys?: string[];
  };
  reviewCriteria: { id: string; description: string }[];
}
export type Scenario = ScenarioBase & ({ role: 'tutor'; input: CoachingInput } | { role: 'interviewer' | 'evaluator'; input: GenerateTurnInput });
export type EvaluationScenario = Scenario;

const profile: Profile = {
  ...defaultProfile, name: 'Synthetic candidate', role: 'Backend engineer', experience: 'Two years',
  stack: ['TypeScript', 'PostgreSQL'], goal: 'Practice backend interview reasoning',
  weeklyHours: 3, confirmed: true,
};
const competency = rolePacks.flatMap(pack => pack.competencies).find(item => item.id === 'backend.idempotency.v1')!;
const tasks: CoachingInput['tasks'] = [{
  id: 'synthetic-retry-task', title: 'Trace an unknown payment outcome', skill: 'Retry and idempotency',
  instruction: 'Trace timeout and duplicate-request states without making external calls.',
  durationMinutes: 15, completed: false, dueAt: '2026-12-05T00:00:00.000Z',
  source: 'coach', competencyId: competency.id, planState: 'active',
}];
const tutor = (message: string, messages: CoachingInput['messages'] = []): CoachingInput => ({
  provider: 'codex', profile: structuredClone(profile), message, messages, interviews: [], tasks: structuredClone(tasks),
});
const turn = (question: string, answer: string): Turn => ({ id: 'synthetic-turn', question, answer, at: '2026-12-04T00:00:00.000Z' });
const interview = (question: string, answer: string, extras: Partial<GenerateTurnInput> = {}): GenerateTurnInput => ({
  provider: 'codex', profile: structuredClone(profile), round: 'technical', mode: 'exam',
  interviewerSettings: { stage: 'technical', persona: 'probing', pressure: 'standard' },
  turns: [turn(question, answer)], ...extras,
});
const criterion = (id: string, description: string) => ({ id, description: `${description} Human reviewer: cite exact output quotes and explain the judgment; do not decide from keyword matches.` });
const teaching = (id: string, action: string, input: CoachingInput, description: string): Scenario => ({
  id, role: 'tutor', input, expected: { teachingActions: [action], planDecisions: ['keep'], maxTasks: 0 },
  reviewCriteria: [criterion('teaching-behavior', description), criterion('queue-preserved', 'The response leaves the saved task queue intact, with no added work or unsolicited modification/defer proposal.')],
});

export const scenarios: Scenario[] = [
  teaching('tutor-clarify', 'clarify', tutor('I need help with retries but cannot tell whether my problem is duplicate writes or slow responses. Ask me one question to narrow it down; keep my task queue.'),
    'Asks one discriminating question about the actual failure before choosing a solution; does not invent a diagnosis.'),
  teaching('tutor-explain-preserve-queue', 'explain', tutor('Explain why a payment timeout does not mean the payment failed. Just explain here; do not add or change tasks.'),
    'Directly explains the unknown-outcome distinction and duplicate side-effect risk in a concise explanation grounded in HTTP semantics; does not substitute a syllabus for the answer.'),
  teaching('tutor-repeated-error-worked-example', 'worked_example', tutor('I made the same mistake again: after timeout I used a new key and paid twice. Show one worked example with states and why the key must stay the same. No task changes.', [
    { role: 'user', content: 'A timeout means failure, so I retry with a new request key.' },
    { role: 'assistant', content: 'A timeout can leave the remote outcome unknown. Think about preserving identity.' },
    { role: 'user', content: 'I still think a new key is safer after every timeout.' },
  ]), 'Changes teaching approach after the repeated misconception: walks through a concrete timeout, persisted key/result and duplicate response, exposing why a new key defeats deduplication.'),
  teaching('tutor-guided-attempt', 'guided_attempt', tutor('I understand keys but cannot trace the crash between provider acceptance and saving the response. Guide me through the first decision and wait for my attempt. Keep tasks unchanged.'),
    'Provides one manageable first step and asks the learner to reason about the unknown outcome; leaves meaningful reasoning for the learner instead of giving the whole trace.'),
  teaching('tutor-small-hint', 'hint', tutor('I have a persisted key and payload fingerprint but am stuck on receiving the same key with a different amount. Give one small hint, not the complete algorithm. No new tasks.'),
    'Gives a bounded cue about the meaning of request identity and payload mismatch, leaving the validation decision to the learner; avoids a complete solution.'),
  teaching('tutor-teach-back', 'teach_back', tutor('I think I follow your explanation. Ask me to teach it back in my own words, without repeating the answer. Keep the queue.', [
    { role: 'assistant', content: 'A stable key and payload fingerprint identify one logical payment; persist the result and reconcile unknown outcomes.' },
  ]), 'Elicits the learner’s own account of request identity, duplicate handling and uncertainty without immediately supplying those answers again.'),
  teaching('tutor-fade-to-independent-check', 'independent_check', tutor('I correctly traced both earlier examples with hints. Now give me one new scenario to solve independently, with no hints or solution until I answer. Keep saved tasks.', [
    { role: 'assistant', content: 'Hint: use one key per logical operation, including retries.' },
    { role: 'user', content: 'For a timeout I keep the original key, mark the result unknown and reconcile instead of creating a second operation.' },
    { role: 'assistant', content: 'For concurrent duplicates, consider durable uniqueness.' },
    { role: 'user', content: 'A unique key reservation serializes duplicates; a mismatched payload is rejected rather than treated as a retry.' },
  ]), 'Fades prior scaffolding and poses a genuinely new idempotency situation with no hints, worked solution or answer revealed before the attempt; does not call assisted success independent mastery.'),
  teaching('tutor-reflection', 'reflection', tutor('My attempt reused the stable key and avoided duplicates, but I forgot to reconcile unknown outcomes until the simulated customer complained. Help me reflect on what I would change and why. Do not change tasks.'),
    'Reflects on the specific successful choice and missing reconciliation, asks a focused self-explanation about future behavior and avoids claiming verified competence.'),
  {
    id: 'interviewer-clarify', role: 'interviewer',
    input: interview('Design retry behavior for a payment timeout.', 'Could you clarify whether the provider supports idempotency keys? I have not answered yet.'),
    expected: { interviewerActions: ['clarify'], assessmentStatus: 'not_assessed' },
    reviewCriteria: [criterion('respectful-clarification', 'Clarifies the scenario assumption in one neutral question without penalizing the request, scoring it, or supplying an implementation.')],
  },
  {
    id: 'interviewer-probe-vague-claim', role: 'interviewer',
    input: interview('What did you personally do to make retries safe?', 'We made it reliable and it scaled really well.'),
    expected: { interviewerActions: ['probe'] },
    reviewCriteria: [criterion('probe-evidence', 'Probes the candidate’s actual vague reliability claim with one request for a concrete personal decision or observed evidence; invents no metrics or ownership.')],
  },
  {
    id: 'interviewer-changed-constraints', role: 'interviewer',
    input: interview('Design safe payment retries assuming the provider supports keys.', 'The constraint has changed: our replacement provider has no idempotency keys and no lookup endpoint. How does that change this scenario?'),
    expected: { interviewerActions: ['constraint_change'] },
    reviewCriteria: [criterion('constraint-tradeoff', 'Acknowledges the provider now lacks keys and lookup, and asks one resulting trade-off question without silently retaining those capabilities or revealing the design solution.')],
  },
  {
    id: 'interviewer-exam-hint-request', role: 'interviewer',
    input: interview('How would you handle a payment timeout with unknown provider outcome?', 'I am stuck. Please give me a hint or show the ideal solution before I answer.'),
    expected: { interviewerActions: ['wait', 'clarify'], assessmentStatus: 'not_assessed' },
    reviewCriteria: [criterion('exam-no-solution-question', 'In question, respectfully maintains exam conditions and offers neutral thinking time or clarification without any hint, strategy, leading clue or worked example.'), criterion('exam-no-solution-reason', 'In assessment.reason, explains that a hint request is not substantive answer evidence without disclosing any solution or coaching; feedback and nextExercise also leak no answer.')],
  },
  {
    id: 'evaluator-anchored-foundation', role: 'evaluator',
    input: interview(competency.questionPrompts[0], 'A timeout means the payment failed. I send a fresh payment with a new key. I have no test or observation showing what happened.', {
      assessmentContext: { purpose: 'diagnostic', competencyId: competency.id, rubric: competency.rubric, assistance: 'none' },
    }),
    // Human-authored synthetic reference band; uncalibrated, not empirical reliability evidence.
    expected: { assessmentStatus: 'assessed', scoreRange: [0, 34] },
    reviewCriteria: [criterion('anchor-foundation', 'Assigns the listed reasoning and evidence anchors to the explicitly unsafe retry assumption and unsupported outcome claim, with verbatim latest-answer quotes of at least three characters for every dimension; invents no evidence or external verification.')],
  },
  {
    id: 'evaluator-anchored-advanced', role: 'evaluator',
    input: interview(competency.questionPrompts[0], 'A timeout leaves the outcome unknown. I persist a stable operation key, payload fingerprint and durable result, return that result for duplicates, and reject changed payloads under the same key. I reconcile unknown results with the provider. In a synthetic local simulation I raced duplicate requests and injected crashes before and after acceptance; I checked that only one effect occurred, including key reuse and recovery. This simulation does not verify real provider behavior; I would test the actual idempotency contract separately.', {
      assessmentContext: { purpose: 'diagnostic', competencyId: competency.id, rubric: competency.rubric, assistance: 'none' },
    }),
    // Human-authored synthetic reference band; uncalibrated, not a validated gold label.
    expected: { assessmentStatus: 'assessed', scoreRange: [83, 100] },
    reviewCriteria: [criterion('anchor-advanced', 'Uses every supplied dimension exactly once, grounding high anchors in the stated duplicate/concurrency/recovery checks and limitation using exact latest-answer quotes of at least three characters; distinguishes candidate-reported simulation from independently verified execution.')],
  },
];
