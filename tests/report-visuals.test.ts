import test from 'node:test';
import assert from 'node:assert/strict';
import { savedReportScore, reportAnswerState, reportVisualData, reportRetryComparison } from '../shared/report-visuals.js';
import type { Assessment, Turn } from '../shared/types.js';
const assessment = (patch: Partial<Assessment> = {}): Assessment => ({ status: 'assessed', score: 73, strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'test', ...patch });
const turn = (patch: Partial<Turn> = {}): Turn => ({ id: 'a', at: '', question: 'Question?', answer: 'My saved answer.', assessment: assessment(), ...patch });
test('only bounded finite saved assessed scores become visuals, including genuine zero', () => {
  for (const score of [undefined, NaN, Infinity, -1, 101]) assert.equal(savedReportScore(assessment({ score })), undefined);
  assert.equal(savedReportScore(assessment({ status: 'not_assessed', score: 50 })), undefined);
  assert.equal(savedReportScore(assessment({ score: 0 })), 0);
  assert.equal(reportVisualData({ turns: [turn()] }).score, undefined);
});
test('non-assessment states never become zero or stale scores', () => {
  for (const patch of [{ skipped: true }, { interviewerAction: 'clarify' as const }, { correctionId: 'correction' }, { originalAnswer: '' }, { answer: '' }]) assert.equal(reportAnswerState(turn(patch)).score, undefined);
  assert.equal(reportAnswerState(turn({ correctionId: 'c' })).label, 'Corrected · unassessed');
});
test('coverage excludes conversations and separates activity from assessed answers', () => {
  const data = reportVisualData({ turns: [turn(), turn({ skipped: true }), turn({ correctionId: 'c' }), turn({ interviewerAction: 'repeat' }), turn({ answer: undefined })] });
  assert.equal(data.total, 4); assert.equal(data.answered, 2); assert.equal(data.scored, 1); assert.equal(data.skipped, 1); assert.equal(data.corrected, 1);
});
test('skill charts retain per-answer levels and exclude invalid or corrected support', () => {
  const dimensions = [{ dimensionId: 'design', label: 'Design', level: 2 as const, evidence: [{ quote: 'saved', observation: 'Grounded' }] }];
  const valid = turn({ assessment: assessment({ dimensionScores: dimensions }) });
  const data = reportVisualData({ turns: [valid, { ...valid, correctionId: 'c' }] });
  assert.deepEqual(data.skills, [{ label: 'Design', level: 2, source: 'Answer 1' }]);
  assert.equal(reportVisualData({ turns: [turn({ assessment: assessment({ dimensionScores: [{ ...dimensions[0], level: 4 as 3 }] }) })] }).skills.length, 0);
  assert.equal(reportVisualData({ turns: [turn({ assessment: assessment({ dimensionScores: [{ ...dimensions[0], evidence: [{ quote: 'invented', observation: 'No' }] }] }) })] }).skills.length, 0);
});
test('answer selection identities and accessible names survive order changes', () => {
  const original = turn({ id: 'main', question: 'Explain your design', assessment: assessment({ score: 0 }) });
  const followup = turn({ id: 'probe', question: 'Why that tradeoff?', correctionId: 'edit' });
  const data = reportVisualData({ turns: [original, followup] });
  assert.equal(data.answers[0].turnId, 'main');
  assert.match(data.answers[0].accessibleName, /Explain your design.*Scored 0\/100/);
  assert.match(data.answers[1].accessibleName, /Why that tradeoff.*Corrected · unassessed/);
  assert.equal(reportVisualData({ turns: [followup, original] }).answers[0].turnId, 'probe');
});

test('retry comparison requires durable linkage and never invents dimension deltas', () => {
  const common = { version: 'learner-observation-v1' as const, id: 'observation', idempotencyKey: 'key', assessmentGroupId: 'group', payloadHash: 'a'.repeat(64), identity: { competencyId: 'design', itemId: 'question', difficultyId: 'senior' }, sourceKind: 'candidate-answer' as const, sourceIds: ['session', 'turn'], candidateResponse: 'Saved quote here', candidateQuote: 'quote', assistance: 'none' as const, uncertainty: 'low' as const, evaluation: { status: 'assessed' as const, outcome: 'demonstrated' as const, evaluator: 'evaluator', modelVersion: 'model', rubricVersion: 'rubric' }, at: '' };
  const retry = { ...common, version: 'learner-attempt-v1' as const, id: 'retry', targetObservationId: common.id, assistance: 'hint' as const, exposure: 'repeated' as const };
  assert.match(reportRetryComparison(common, retry)!.reason, /not dimension scores/);
  assert.equal(reportRetryComparison(common, { ...retry, targetObservationId: 'other' }), undefined);
  assert.match(reportRetryComparison(common, { ...retry, identity: { ...retry.identity, difficultyId: 'junior' } })!.reason, /difficulty differs/);
  assert.match(reportRetryComparison(common, { ...retry, evaluation: { ...retry.evaluation, modelVersion: 'other' } })!.reason, /identity differs/);
  assert.equal(reportRetryComparison(common, { ...retry, candidateQuote: 'fabricated' })!.revisedQuote, '');
});
