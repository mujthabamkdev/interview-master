import test from 'node:test';
import assert from 'node:assert/strict';
import { buildQuestionCoverage } from '../shared/question-coverage.js';
import { questionCatalog } from '../shared/question-catalog.js';
import { rolePacks } from '../shared/role-packs.js';

test('inventory counts original questions separately from domain review and preserves every role and stage', () => {
  const result = buildQuestionCoverage();
  assert.deepEqual(result.totals, { packCount: 8, competencyCount: 17, questionCount: 34,
    originalQuestionCount: 34, domainReviewedQuestionCount: 0, needsDomainReviewQuestionCount: 34,
    exposedCount: 0, unseenCount: 34, competenciesWithInsufficientUnseenDepth: 17 });
  assert.deepEqual(result.packs.map(pack => pack.id), rolePacks.map(pack => pack.id));
  assert.deepEqual(result.stages.map(item => [item.stage, item.questionCount]), [
    ['screen', 2], ['technical', 24], ['behavioral', 4], ['work_sample', 2], ['hr', 2],
  ]);
  for (const pack of result.packs) {
    assert.equal(pack.reviewStatus, 'needs-domain-review');
    assert.equal(pack.reviewerChecklist.expertValidated, false);
    assert.equal(pack.reviewerChecklist.sourceLinksVerified, false);
    assert.deepEqual(pack.intendedLevels, ['foundation', 'applied', 'senior']);
    assert.equal(pack.levelCalibration, 'not-calibrated');
    assert.ok(pack.competencies.every(item => item.threeCheckShortfall === 1));
  }
  assert.deepEqual(result.packs.filter(pack => pack.priority === 'supported-engineering-depth').map(pack => pack.id),
    ['frontend-angular', 'backend', 'platform', 'data', 'quality-engineering']);
  assert.deepEqual(result.packs[0]!.workSampleModes, ['restricted-container', 'browser-reported']);
});

test('view exposure reduces unseen depth once without treating unknown IDs as exposure', () => {
  const id = questionCatalog[0]!.itemId;
  const result = buildQuestionCoverage({ exposedItemIds: [id, id, 'removed-question'] });
  assert.equal(result.totals.exposedCount, 1);
  assert.equal(result.totals.unseenCount, 33);
  assert.equal(result.packs[0]!.competencies[0]!.threeCheckShortfall, 2);
  const all = buildQuestionCoverage({ exposedItemIds: questionCatalog.map(item => item.itemId) });
  assert.equal(all.totals.unseenCount, 0);
  assert.ok(all.packs.flatMap(pack => pack.competencies).every(item => item.threeCheckShortfall === 3));
});

test('empty inventory has zero counts and subset inventory ignores other roles exposure', () => {
  const empty = buildQuestionCoverage({ packs: [] });
  assert.ok(Object.values(empty.totals).every(value => value === 0));
  assert.deepEqual(empty.packs, []);
  assert.ok(empty.stages.every(stage => stage.questionCount === 0 && stage.competencyCount === 0));
  const backend = buildQuestionCoverage({ packs: [rolePacks[1]!], exposedItemIds: [questionCatalog[0]!.itemId] });
  assert.equal(backend.totals.questionCount, 4);
  assert.equal(backend.totals.exposedCount, 0);
});

test('metadata omits prompt and lesson content and does not mutate source banks', () => {
  const before = JSON.stringify(rolePacks);
  const result = buildQuestionCoverage();
  const serialized = JSON.stringify(result);
  for (const question of questionCatalog) assert.ok(!serialized.includes(question.text));
  assert.ok(!serialized.includes('workedExample'));
  result.packs[0]!.intendedLevels.pop();
  result.packs[0]!.reviewerChecklist.originalAuthorship = false;
  assert.equal(JSON.stringify(rolePacks), before);
});
