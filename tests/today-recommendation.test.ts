import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTodayRecommendation, type TodayRecommendationInput } from '../src/app/today-recommendation.js';
const base = (): TodayRecommendationInput => ({ activeInterviews: [], sessions: [], due: [], checks: [], tasks: [], learningSupportAllowed: true, goalFingerprint: 'current', competencyIds: ['skill'] });
const turn = (id: string, score: number, quote = 'real words') => ({ id, question: 'Explain?', answer: 'These are real words from me.',
  assessment: { status: 'assessed', score, confidence: 'high', evidence: [{ quote, observation: 'Saved observation' }], improvements: ['Explain the decision'], strengths: [] } });
test('active named round takes precedence and uses its frozen target, even while strict', () => {
  const input = base(); input.learningSupportAllowed = false;
  input.activeInterviews = [{ id: 'active', round: 'hr', mode: 'exam', targetPacket: { packet: { name: 'Saved target', overrides: { role: 'Backend', company: 'Recorded company' } } }, profileSnapshot: { role: 'Other' } }];
  const result = resolveTodayRecommendation(input);
  assert.equal(result.kind, 'round'); assert.equal(result.sourceId, 'active');
  assert.equal(result.title, 'Continue Recruiter & HR screen');
  assert.equal(result.context, 'Saved target · Backend · Recorded company');
});
test('due check identity, competency and goal must match; stale and deleted sources recover', () => {
  const input = base();
  input.due = [{ checkId: 'deleted', competencyId: 'skill' }, { checkId: 'old', competencyId: 'skill' }, { checkId: 'good', competencyId: 'skill' }];
  input.checks = [{ id: 'old', competencyId: 'skill', goalFingerprint: 'old', status: 'assessed' },
    { id: 'good', competencyId: 'skill', goalFingerprint: 'current', status: 'assessed', answer: 'SECRET ANSWER', hint: 'SECRET HINT' }];
  const result = resolveTodayRecommendation(input);
  assert.equal(result.kind, 'check'); assert.equal(result.sourceId, 'good'); assert.equal(result.competencyId, 'skill');
  assert.ok(result.recovery); assert.ok(result.reason.includes('different eligible question'));
  assert.ok(!JSON.stringify(result).includes('SECRET'));
  input.checks[1].competencyId = 'foreign'; assert.equal(resolveTodayRecommendation(input).kind, 'diagnostic');
  input.checks[1].competencyId = 'skill'; input.competencyIds = []; assert.equal(resolveTodayRecommendation(input).kind, 'diagnostic');
});
test('correction uses lowest supported score with exact quote and ignores unsupported recap or deleted session', () => {
  const input = base();
  input.sessions = [{ id: 'deleted', deleted: true, turns: [turn('removed', 0)] },
    { id: 'session', recap: { gap: 'Invented gap' }, turns: [turn('unsupported', 0, 'invented words'), turn('high', 80), turn('low', 30)] }];
  const result = resolveTodayRecommendation(input);
  assert.equal(result.kind, 'correction'); assert.equal(result.turnId, 'low'); assert.equal(result.sourceId, 'session');
  assert.equal(result.quote, 'real words'); assert.equal(result.reason, 'Explain the decision');
  input.sessions[1].turns = [turn('unsupported', 0, 'invented words')];
  assert.equal(resolveTodayRecommendation(input).kind, 'diagnostic');
});
test('queue skips completed and foreign source tasks, then diagnostic is the fallback', () => {
  const input = base(); input.sessions = [{ id: 'saved' }];
  input.tasks = [{ id: 'done', done: true }, { id: 'completed', completed: true }, { id: 'foreign', sessionId: 'missing' }, { id: 'task', sessionId: 'saved', title: 'Saved task' }];
  assert.equal(resolveTodayRecommendation(input).sourceId, 'task');
  input.tasks.pop(); assert.equal(resolveTodayRecommendation(input).kind, 'diagnostic');
});
test('render decision is pure and strict mode discloses no learning evidence', () => {
  const input = base(); input.sessions = [{ id: 'session', turns: [turn('turn', 20)] }]; input.tasks = [{ id: 'task' }];
  const snapshot = JSON.stringify(input);
  assert.deepEqual(resolveTodayRecommendation(input), resolveTodayRecommendation(input)); assert.equal(JSON.stringify(input), snapshot);
  input.learningSupportAllowed = false;
  const result = resolveTodayRecommendation(input); assert.equal(result.kind, 'diagnostic'); assert.equal(result.quote, undefined); assert.equal(result.sourceId, undefined);
});

for (const status of ['pending', 'failed', 'cancelled', 'superseded']) {
  test(`corrections exclude stale assessed turns when post-call review is ${status}`, () => {
    const input = base();
    input.sessions = [{ id: 'stale', postCallReview: { status }, turns: [turn('stale-turn', 10)] }];
    const fallback = resolveTodayRecommendation(input);
    assert.equal(fallback.kind, 'diagnostic');
    assert.equal(fallback.quote, undefined);
    input.sessions.push({ id: 'current', postCallReview: { status: 'complete' }, turns: [turn('current-turn', 30)] });
    const next = resolveTodayRecommendation(input);
    assert.equal(next.kind, 'correction');
    assert.equal(next.sourceId, 'current');
    assert.equal(next.turnId, 'current-turn');
  });
}

test('complete post-call review retains grounded corrections on a completed session', () => {
  const input = base();
  // PostCallReview uses "complete"; "completed" is the interview status.
  input.sessions = [{ id: 'reviewed', status: 'completed', postCallReview: { status: 'complete' }, turns: [turn('answer', 25)] }];
  const result = resolveTodayRecommendation(input);
  assert.equal(result.kind, 'correction');
  assert.equal(result.sourceId, 'reviewed');
  assert.equal(result.quote, 'real words');
  input.sessions[0].turns = [turn('unsupported', 25, 'invented words')];
  assert.equal(resolveTodayRecommendation(input).kind, 'diagnostic');
});
