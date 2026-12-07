import test from 'node:test';
import assert from 'node:assert/strict';
import { savedReportScore, reportAnswerState, reportVisualData } from '../shared/report-visuals.js';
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
