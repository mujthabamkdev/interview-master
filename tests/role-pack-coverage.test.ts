import test from 'node:test';
import assert from 'node:assert/strict';
import { rolePacks, selectRolePacks } from '../server/role-packs.js';

const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

test('every authored competency has at least three distinct nonempty assessment prompts', () => {
  for (const pack of rolePacks) for (const competency of pack.competencies) {
    assert.ok(competency.questionPrompts.every(prompt => prompt.trim().length > 0), competency.id);
    const unique = new Set(competency.questionPrompts.map(normalized));
    assert.equal(unique.size, competency.questionPrompts.length, `${competency.id}: duplicate prompt`);
    assert.ok(unique.size >= 3, `${competency.id}: needs another distinct assessment item`);
  }
});

// Each new scenario introduces a different decision or failure boundary, rather
// than restating the first prompt with different wording. These content checks
// preserve that authored distinction and the role-specific focus.
const scenarios = [
  ['frontend.accessibility.v1', 'Design a dialog that can be completed using only a keyboard.', /validation error/i, /focus|keyboard/i],
  ['backend.transactions.v1', 'Design an order update when the payment provider is unavailable.', /dispatcher.*crashes/i, /local commit|outbox/i],
  ['platform.overload.v1', 'Your upstream slows down and memory grows. What do you measure and bound first?', /retry.*traffic/i, /recover|recovery/i],
  ['platform.rollout.v1', 'How would you release a new renderer while preserving recovery?', /new.*data format/i, /rollback|old reader/i],
  ['data.query.v1', 'A customer-status query sorts by time and paginates. How would you validate an index?', /skew|uneven/i, /write cost|writes/i],
  ['data.measurement.v1', 'A repeated-question score rose. What evidence would show independent learning?', /missing.*follow-up|follow-up.*missing/i, /denominator|attrition/i],
  ['product.discovery.v1', 'A stakeholder urgently asks for a dashboard. What do you clarify first?', /onboarding/i, /small.*test|small.*experiment/i],
  ['product.experiment.v1', 'How would you evaluate a tutor against generic chat with the same time budget?', /completion/i, /guardrail|stop/i],
  ['behavioral.tradeoffs.v1', 'Describe an architecture disagreement. What was the strongest case for the other option?', /real.*decision/i, /new evidence|changed.*constraint/i],
] as const;

test('added scenarios retain the original first prompt and introduce another applied decision', () => {
  const competencies = rolePacks.flatMap(pack => pack.competencies);
  for (const [id, original, context, decision] of scenarios) {
    const competency = competencies.find(item => item.id === id)!;
    assert.ok(competency, id);
    assert.equal(competency.questionPrompts[0], original, `${id}: preserve original item identity`);
    const applied = competency.questionPrompts[1]!;
    assert.match(applied, context, id);
    assert.match(applied, decision, id);
    assert.equal(competency.version, 'competency-v1');
    assert.equal(competency.rubric.version, 'anchored-v1');
  }
});

test('question bank additions preserve role selection boundaries', () => {
  for (const [role, id] of [['Angular frontend engineer','frontend-angular'], ['Backend engineer','backend'], ['Site reliability SRE','platform'], ['Data analyst','data'], ['Product manager','product'], ['QA Engineer','quality-engineering']] as const) {
    const packs = selectRolePacks({ role, stack: [], goal: '' });
    assert.deepEqual(packs.map(pack => pack.id), [id, 'behavioral','interview-stages']);
  }
});


test('every item has specific author-intent evidence and honest review and calibration metadata', () => {
  for (const pack of rolePacks) for (const competency of pack.competencies) {
    assert.equal(competency.questionItems?.length, competency.questionPrompts.length);
    const evidence = new Set<string>();
    for (const [index,item] of competency.questionItems!.entries()) {
      assert.equal(item.promptIndex,index);
      assert.equal(item.version,'question-item-v1');
      assert.equal(item.intendedDifficulty,'applied');
      assert.equal(item.difficultyCalibration,'not-calibrated');
      assert.equal(item.review.status,'needs-domain-review');
      assert.equal(item.review.reviewer,null);
      assert.equal(item.review.reviewedAt,null);
      assert.equal(item.provenance.kind,'original');
      assert.equal(item.provenance.license,'Apache-2.0');
      assert.equal(item.provenance.sourceUrl,competency.lesson.sourceUrl);
      assert.match(item.provenance.authoredAt,/^\d{4}-\d{2}-\d{2}$/);
      assert.ok(item.expectedObservableEvidence[0]!.length>45);
      evidence.add(item.expectedObservableEvidence[0]!);
      assert.ok(item.safeFollowUpProbes[0]!.endsWith('?'));
      assert.deepEqual(item.rubric.anchors.map(anchor=>anchor.level),[0,1,2,3]);
      assert.ok(item.rubric.anchors[2]!.description.includes(item.expectedObservableEvidence[0]!));
      assert.ok(item.knownLimits.some(limit=>limit.includes('not calibrated')));
    }
    assert.equal(evidence.size,competency.questionPrompts.length,competency.id+' item evidence must be specific');
  }
});

const legacyPromptHashes={
  "frontend.state.v1": "b37936aebfd57dfefda04a520fd6afc329a9c1099d79488a8cc1dc6d237d2124",
  "frontend.accessibility.v1": "ae3f8c46def8d5cffd1121b55fb329eb5532b295617d3f6b77292361f107403b",
  "backend.idempotency.v1": "bbc091f73d7824245c952481c47c82c528872045360538bee8e24d8a8aebe27a",
  "backend.transactions.v1": "64f151f2646ccfc517d040d1cbd9954c4c3b641c6012aae05702a4f49d8d4436",
  "platform.overload.v1": "2298df0303553884401252cd90856f7b85121c778fdc9d74ff967af0d77355bc",
  "platform.rollout.v1": "af33a313c2614c837fc0027fc5e08c4a6a0eb9f4d8b13cce7446534b43d7bc92",
  "data.query.v1": "baa328731d6f557d06065ebb1266c08720a7bec0dd8afcefc7d0af32ffcbd1ca",
  "data.measurement.v1": "3dbd8addeefc0de1f817a6737d63c3e75a6f0c69d58302cc8ff71dad2d8db965",
  "product.discovery.v1": "61f7d5eb939bf7cb711e7196e5db9dbf1c9db5ef739de2677060b1ab50377267",
  "product.experiment.v1": "4cb10f72281af3210216b41b5bc6482da8dcf6a6b63505dfb2e8ec81c2f9649c",
  "behavioral.ownership.v1": "e7972ef2f1ef2cee6d1b14a2d5c8997de5bed0ac8a83edb265d8ed4d54e5e6df",
  "behavioral.tradeoffs.v1": "7e280a56d91fadf2d7f5bdfced1c5d03c8ea8440b1f85da6bec672b1470bc08d",
  "quality.risk.v1": "c26c5c1106311ea04b350b0d3b574273f7601759c544577a7b8952128bc0573c",
  "quality.flakiness.v1": "98baa3bbffbce7d6e02a3f6e73a9471051e91f00881a6a653da91bb9e9e3c093",
  "stage.screen.v1": "ec8a55d199db52487c72c1113b8a6f4077589fed18dc9511c30bcacd666ec585",
  "stage.hr.v1": "868b6ce029796f259c47fa24440802dfc835dfa7ce2f929d1d67d81c309a0fc9",
  "stage.work-sample.v1": "46e3d1612d0b134ff235d1d831d66ab889a37682cc286bb55b2be2eff6e4d0cb"
};
test('first two legacy prompts retain their exact text and order, preserving diagnostic and catalog IDs',async()=>{
 const {createHash}=await import('node:crypto');
 for(const competency of rolePacks.flatMap(pack=>pack.competencies)){
  assert.equal(createHash('sha256').update(JSON.stringify(competency.questionPrompts.slice(0,2))).digest('hex'),legacyPromptHashes[competency.id as keyof typeof legacyPromptHashes],competency.id);
 }
});

test('item metadata revisions version the catalog without exposing assessment anchors or changing other items',async()=>{
  const {buildQuestionCatalog,catalogReferenceState}=await import('../shared/question-catalog.js');
  const packs=structuredClone(rolePacks),before=buildQuestionCatalog(packs);
  const frozen=structuredClone(before[0]!);
  const item=packs[0]!.competencies[0]!.questionItems![0]!;
  item.expectedObservableEvidence[0]+=' Include a named stale-response test.';
  const after=buildQuestionCatalog(packs);
  assert.equal(after[0]!.itemId,frozen.itemId);
  assert.notEqual(after[0]!.contentVersion,frozen.contentVersion);
  assert.equal(catalogReferenceState(frozen,after),'changed');
  assert.deepEqual(after.slice(1),before.slice(1),'A single item metadata edit versions only that item');
  assert.equal(frozen.text,before[0]!.text,'Saved catalog references remain unchanged');
  const publicCatalog=JSON.stringify(after);
  assert.ok(!publicCatalog.includes('safeFollowUpProbes'));
  assert.ok(!publicCatalog.includes('expectedObservableEvidence'));
  assert.ok(!publicCatalog.includes('authored-item-v1'));
  assert.ok(!publicCatalog.includes(item.expectedObservableEvidence[0]!));
  // Additive metadata stays optional for old in-memory content consumers.
  delete packs[0]!.competencies[0]!.questionItems;
  delete packs[0]!.competencies[0]!.questionItemVersions;
  assert.equal(buildQuestionCatalog(packs)[0]!.itemMetadataVersion,undefined);
});

test('public role packs retain only matching contract revisions and never private expectations',async()=>{
  const {rolePacks:publicPacks}=await import('../shared/role-packs.js');
  const {questionRevision}=await import('../shared/question-revision.js');
  const {buildQuestionCatalog}=await import('../shared/question-catalog.js');
  assert.deepEqual(buildQuestionCatalog(publicPacks),buildQuestionCatalog(rolePacks));
  const serialized=JSON.stringify(publicPacks);
  for(const pack of rolePacks)for(const skill of pack.competencies){
    assert.deepEqual(skill.questionItemVersions!.map(item=>item.contractRevision),skill.questionItems!.map(item=>questionRevision(JSON.stringify(item))));
    for(const item of skill.questionItems!)for(const secret of [...item.expectedObservableEvidence,...item.safeFollowUpProbes])assert.ok(!serialized.includes(secret));
  }
  assert.ok(!serialized.includes('expectedObservableEvidence'));
  assert.ok(!serialized.includes('safeFollowUpProbes'));
});
