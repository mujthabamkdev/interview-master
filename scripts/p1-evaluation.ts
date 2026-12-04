import { createHash } from 'node:crypto';
import { z } from 'zod';
import { providerTesting } from '../server/providers.js';
import { scenarios, suiteVersion, type EvaluationScenario } from './p1-evaluation-scenarios.js';

export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const bounded = z.string().trim().min(1).max(1000);
const reviewSchema = z.object({
  criterionId: bounded, responseHash: hashSchema, reviewer: bounded,
  verdict: z.enum(['pass', 'fail', 'uncertain']), rationale: bounded,
  quote: z.string().min(3).max(1600),
}).strict();
const captureSchema = z.object({
  version: z.literal('p1-capture-v1'), suiteVersion: bounded, suiteHash: hashSchema,
  provenance: z.object({
    kind: z.enum(['fixture', 'recorded-response']), provider: bounded, model: bounded,
    providerVersion: bounded, capturedAt: z.iso.datetime(),
  }).strict(),
  cases: z.array(z.object({
    id: bounded, promptHash: hashSchema, response: z.unknown(), reviews: z.array(reviewSchema).max(20),
  }).strict()).max(100),
}).strict();

export function scenarioPrompt(scenario: EvaluationScenario): string {
  return scenario.role === 'tutor'
    ? providerTesting.coachingPromptFor(scenario.input)
    : providerTesting.promptFor(scenario.input);
}

/** Hash expectations and review instructions as well as the exact production prompt. */
export function exportEvaluationSuite() {
  const cases = scenarios.map(scenario => ({
    ...scenario, prompt: scenarioPrompt(scenario), promptHash: digest(scenarioPrompt(scenario)),
  }));
  return { version: suiteVersion, suiteHash: digest(JSON.stringify(cases)), cases };
}

function atPath(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, part) => current && typeof current === 'object' ? (current as Record<string, unknown>)[part] : undefined, value);
}

function responseText(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(responseText);
  if (value && typeof value === 'object') return Object.values(value).flatMap(responseText);
  return [];
}

/** Offline only: no CLI discovery, inference, vault reads, or network requests. */
export function evaluateCapture(raw: unknown) {
  const capture = captureSchema.parse(raw), suite = exportEvaluationSuite();
  if (capture.suiteVersion !== suite.version || capture.suiteHash !== suite.suiteHash) throw new Error('Capture does not match the current versioned suite. Export fresh prompts.');
  const ids = capture.cases.map(item => item.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !suite.cases.some(item => item.id === id))) throw new Error('Capture contains duplicate or unknown scenario IDs.');
  const cases = suite.cases.map(scenario => {
    const recorded = capture.cases.find(item => item.id === scenario.id);
    if (!recorded) return { id: scenario.id, automated: 'missing' as const, failures: ['missing-response'], review: 'pending' as const };
    if (recorded.promptHash !== scenario.promptHash) return { id: scenario.id, automated: 'fail' as const, failures: ['prompt-hash-mismatch'], review: 'pending' as const };
    const failures: string[] = [];
    let normalized: unknown;
    try {
      normalized = scenario.role === 'tutor'
        ? providerTesting.validateCoachingResult(recorded.response, scenario.input)
        : providerTesting.validateResult(recorded.response, scenario.input.turns.at(-1)?.answer, scenario.input.turns.length === 0, scenario.input.assessmentContext?.rubric);
    } catch { failures.push('production-contract-rejected'); }
    if (normalized !== undefined) {
      const expected = scenario.expected;
      const oneOf = (path: string, values?: string[]) => { if (values && !values.includes(String(atPath(normalized, path)))) failures.push(`expectation:${path}`); };
      oneOf('teachingAction', expected.teachingActions);
      oneOf('planDecision', expected.planDecisions);
      oneOf('interviewerAction', expected.interviewerActions);
      oneOf('assessment.status', expected.assessmentStatus ? [expected.assessmentStatus] : undefined);
      if (expected.maxTasks !== undefined && (atPath(normalized, 'tasks') as unknown[]).length > expected.maxTasks) failures.push('expectation:maxTasks');
      if (expected.planDecisions?.length === 1 && expected.planDecisions[0] === 'keep' &&
          ((atPath(normalized, 'taskChanges') as { action: string }[] | undefined) ?? []).some(change => change.action !== 'keep')) failures.push('expectation:queue-preserved');
      if (expected.scoreRange) {
        const score = atPath(normalized, 'assessment.score');
        if (typeof score !== 'number' || score < expected.scoreRange[0] || score > expected.scoreRange[1]) failures.push('expectation:scoreRange');
      }
      if (expected.profileSuggestionKeys) {
        const keys = Object.keys(atPath(normalized, 'profileSuggestions') as object).sort();
        if (JSON.stringify(keys) !== JSON.stringify([...expected.profileSuggestionKeys].sort())) failures.push('expectation:profileSuggestionKeys');
      }
    }
    const responseHash = digest(JSON.stringify(recorded.response));
    const reviewIds = recorded.reviews.map(item => item.criterionId);
    if (new Set(reviewIds).size !== reviewIds.length || reviewIds.some(id => !scenario.reviewCriteria.some(item => item.id === id))) failures.push('invalid-review-identities');
    const reviews = scenario.reviewCriteria.map(criterion => {
      const review = recorded.reviews.find(item => item.criterionId === criterion.id);
      // Bind reviews to exact output and a verbatim passage of response prose.
      if (!review || review.responseHash !== responseHash || !responseText(recorded.response).some(text => text.includes(review.quote))) return 'pending';
      return review.verdict;
    });
    const review = reviews.includes('fail') ? 'fail' as const : reviews.some(item => item !== 'pass') ? 'pending' as const : 'pass' as const;
    return { id: scenario.id, automated: failures.length ? 'fail' as const : 'pass' as const, failures, review };
  });
  const automatedPass = cases.every(item => item.automated === 'pass');
  const reviewPass = cases.every(item => item.review === 'pass');
  return {
    version: 'p1-evaluation-report-v1', suiteVersion: suite.version, suiteHash: suite.suiteHash,
    provenance: capture.provenance, provenanceVerified: false, studyEvidence: false,
    automatedPass, reviewPass,
    recordedReviewComplete: capture.provenance.kind === 'recorded-response' && automatedPass && reviewPass,
    note: 'Recorded provenance and human verdicts are supplied by the operator, not independently verified. Contract checks do not establish semantic quality, calibrated confidence, real-device behavior or learning benefit.',
    cases,
  };
}
