import test from 'node:test';
import assert from 'node:assert/strict';
import { questionCatalog,searchQuestionCatalog,buildQuestionCatalog,catalogReferenceState } from '../shared/question-catalog.js';
import { rolePacks } from '../shared/role-packs.js';

test('authored catalog searches software roles and skills together with combined filters',()=>{
  assert.ok(questionCatalog.length>0);
  assert.equal(new Set(questionCatalog.map(item=>item.itemId)).size,questionCatalog.length);
  const software=searchQuestionCatalog({query:'SOFTWARE developer',roleId:'backend',round:'technical',difficulty:'unspecified'});
  assert.ok(software.length>0);
  assert.ok(software.every(item=>item.roleId==='backend'&&item.round==='technical'));
  assert.ok(searchQuestionCatalog({query:'software accessible'}).some(item=>item.competencyId==='frontend.accessibility.v1'));
  assert.deepEqual(searchQuestionCatalog({query:'absent-nonexistent-topic'}),[]);
  assert.deepEqual(searchQuestionCatalog({difficulty:'senior'}),[],'No authored difficulty calibration is invented');
});
test('catalog references distinguish changed/removed content and attempted filters',()=>{
  const original=questionCatalog[0]!;
  const packs=structuredClone(rolePacks);packs[0]!.competencies[0]!.questionPrompts[0]+=' Changed constraint.';
  const changed=buildQuestionCatalog(packs);
  assert.equal(changed[0]!.itemId,original.itemId);
  assert.notEqual(changed[0]!.contentVersion,original.contentVersion);
  assert.equal(catalogReferenceState(original),'current');
  assert.equal(catalogReferenceState(original,changed),'changed');
  assert.equal(catalogReferenceState(original,[]),'removed');
  assert.deepEqual(searchQuestionCatalog({attempted:'attempted',attemptedIds:[original.itemId]}),[original]);
  assert.ok(!searchQuestionCatalog({attempted:'unattempted',attemptedIds:[original.itemId]}).some(item=>item.itemId===original.itemId));
  assert.equal(original.reviewStatus,'needs-domain-review');
  assert.equal(original.license,'Apache-2.0');
  assert.ok(original.sourceUrl&&original.sourceVersion&&original.rubricVersion);
});
