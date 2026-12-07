import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendLearnerAttempt,
  appendLearnerObservation,
  exportLearnerEvidence,
  getLearnerState,
  importLearnerEvidence,
  rebuildLearnerState,
  supportsMasteryEvidence,
} from '../server/learner-evidence.js';
import type { EvidenceEvaluation } from '../shared/evidence-contract.js';
import { VaultStore } from '../server/store.js';

const assessed: EvidenceEvaluation = {
  status: 'assessed', outcome: 'demonstrated', evaluator: 'reviewer-v1', modelVersion: 'model-2026-01', rubricVersion: 'rubric-1',
};
const baseObservation = (key: string, itemId: string, extras: Record<string, unknown> = {}) => ({
  idempotencyKey: key,
  assessmentGroupId: `occasion-${key}`,
  identity: { competencyId: 'api-design', itemId, difficultyId: 'intermediate' },
  sourceKind: 'candidate-answer' as const,
  sourceIds: [`answer-${key}`],
  candidateResponse: 'I would validate the request and return a typed error.',
  candidateQuote: 'validate the request',
  assistance: 'none' as const,
  exposure: 'novel' as const,
  uncertainty: 'none' as const,
  evaluation: assessed,
  ...extras,
});
const baseAttempt = (key: string, itemId: string, extras: Record<string, unknown> = {}) => ({
  idempotencyKey: key,
  assessmentGroupId: `occasion-${key}`,
  identity: { competencyId: 'api-design', itemId, difficultyId: 'intermediate' },
  sourceKind: 'candidate-answer' as const,
  sourceIds: [`answer-${key}`],
  candidateResponse: 'I would validate the request and return a typed error.',
  candidateQuote: 'validate the request',
  assistance: 'none' as const,
  exposure: 'novel' as const,
  uncertainty: 'none' as const,
  evaluation: { status: 'not-assessed' as const, reason: 'Awaiting evaluation.' },
  ...extras,
});

test('append is idempotent, stable across timestamps, and rejects key reuse with different evidence', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 7));
  try {
    const first = appendLearnerObservation(store, 'owner-a', { ...baseObservation('obs-key', 'item-a'), at: '2026-01-01T00:00:00.000Z' });
    const replay = appendLearnerObservation(store, 'owner-a', { ...baseObservation('obs-key', 'item-a'), at: '2026-01-02T00:00:00.000Z' });
    assert.equal(replay.id, first.id);
    assert.equal(replay.at, first.at);
    assert.equal(exportLearnerEvidence(store, 'owner-a').observations.length, 1);
    assert.throws(() => appendLearnerObservation(store, 'owner-a', baseObservation('obs-key', 'different-item')), { statusCode: 409 });
  } finally { store.close(); }
});

test('evidence persists, rebuilds derived state, and round-trips as a plain backup', () => {
  const dir = mkdtempSync(join(tmpdir(), 'learner-evidence-'));
  const path = join(dir, 'vault.sqlite');
  const key = Buffer.alloc(32, 8);
  try {
    const store = new VaultStore(path, key);
    const first = appendLearnerObservation(store, 'owner-a', baseObservation('obs-1', 'item-a'));
    const second = appendLearnerObservation(store, 'owner-a', baseObservation('obs-2', 'item-b'));
    const attempt = appendLearnerAttempt(store, 'owner-a', baseAttempt('attempt-1', 'item-a', { targetObservationId: first.id, remediationType: 'guided-practice' }));
    const saved = rebuildLearnerState(store, 'owner-a', '2026-02-01T00:00:00.000Z');
    assert.equal(saved.competencies[0]?.mastery, 'supported');
    assert.equal(saved.competencies[0]?.distinctSupportedItems, 2);
    assert.equal(saved.competencies[0]?.distinctSupportedGroups, 2);
    assert.equal(saved.competencies[0]?.observationIds.length, 2);
    const backup = exportLearnerEvidence(store, 'owner-a');
    assert.equal(backup.version, 'learner-evidence-backup-v1');
    assert.equal(JSON.stringify(backup).includes(attempt.id), true);
    store.close();

    const reopened = new VaultStore(path, key);
    assert.deepEqual(getLearnerState(reopened, 'owner-a'), saved);
    const restored = new VaultStore(':memory:', Buffer.alloc(32, 9));
    const imported = importLearnerEvidence(restored, 'owner-b', JSON.parse(JSON.stringify(backup)));
    assert.deepEqual(imported, backup);
    assert.equal(rebuildLearnerState(restored, 'owner-b').competencies[0]?.mastery, 'supported');
    assert.equal(exportLearnerEvidence(reopened, 'owner-b').observations.length, 0);
    restored.close();
    reopened.close();
    assert.notEqual(first.id, second.id);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('owner isolation applies to records and derived learner state', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 10));
  try {
    appendLearnerObservation(store, 'owner-a', baseObservation('private-observation', 'item-a'));
    assert.equal(exportLearnerEvidence(store, 'owner-b').observations.length, 0);
    assert.equal(getLearnerState(store, 'owner-b'), undefined);
    assert.deepEqual(rebuildLearnerState(store, 'owner-b').competencies, []);
  } finally { store.close(); }
});

test('mastery support requires two distinct, unassisted, certain, assessed candidate answers', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 11));
  try {
    const strongA = appendLearnerObservation(store, 'owner', baseObservation('strong-a', 'item-a'));
    const strongB = appendLearnerObservation(store, 'owner', baseObservation('strong-b', 'item-b'));
    assert.equal(supportsMasteryEvidence(strongA), true);
    assert.equal(supportsMasteryEvidence(strongB), true);
    const unsupported = [
      baseObservation('task', 'item-c', { sourceKind: 'task-completion', candidateResponse: '', candidateQuote: '' }),
      baseObservation('assistant', 'item-d', { sourceKind: 'assistant-assertion', candidateResponse: '', candidateQuote: '' }),
      baseObservation('uncertain', 'item-e', { uncertainty: 'high' }),
      baseObservation('assisted', 'item-f', { assistance: 'hint' }),
      baseObservation('not-assessed', 'item-g', { evaluation: { status: 'not-assessed', reason: 'Unclear answer.' } }),
      baseObservation('inconclusive', 'item-h', { evaluation: { ...assessed, outcome: 'inconclusive' } }),
    ];
    for (const observation of unsupported) {
      const appended = appendLearnerObservation(store, 'owner', observation);
      assert.equal(supportsMasteryEvidence(appended), false);
    }
    const state = rebuildLearnerState(store, 'owner');
    const api = state.competencies.find(item => item.competencyId === 'api-design' && item.difficultyId === 'intermediate');
    assert.equal(api?.mastery, 'supported');
    assert.equal(api?.supportedObservationIds.length, 2);
    assert.equal(api?.observationIds.length, 8);
    assert.throws(() => appendLearnerObservation(store, 'owner', { ...baseObservation('bad-quote', 'item-z'), candidateQuote: 'not in the answer' }), { statusCode: 409 });
  } finally { store.close(); }
});

test('two distinct questions in one sitting do not establish retained competence', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 15));
  try {
    appendLearnerObservation(store, 'owner', { ...baseObservation('same-session-a', 'item-a'), assessmentGroupId: 'same-diagnostic-session' });
    appendLearnerObservation(store, 'owner', { ...baseObservation('same-session-b', 'item-b'), assessmentGroupId: 'same-diagnostic-session' });
    const state = rebuildLearnerState(store, 'owner');
    assert.equal(state.competencies[0]?.distinctSupportedItems, 2);
    assert.equal(state.competencies[0]?.distinctSupportedGroups, 1);
    assert.equal(state.competencies[0]?.mastery, 'not-established');
  } finally { store.close(); }
});

test('corrected reassessment supersedes old support without deleting its provenance', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 13));
  try {
    const oldItemA = appendLearnerObservation(store, 'owner', baseObservation('old-item-a', 'item-a'));
    appendLearnerObservation(store, 'owner', baseObservation('item-b', 'item-b'));
    const before = rebuildLearnerState(store, 'owner');
    assert.equal(before.competencies[0]?.mastery, 'supported');
    const corrected = appendLearnerObservation(store, 'owner', baseObservation('corrected-item-a', 'item-a', {
      evaluation: { ...assessed, outcome: 'inconclusive' },
      supersedesObservationIds: [oldItemA.id],
    }));
    const after = rebuildLearnerState(store, 'owner');
    assert.equal(after.competencies[0]?.mastery, 'not-established');
    assert.equal(after.competencies[0]?.distinctSupportedItems, 1);
    assert.equal(after.competencies[0]?.supportedObservationIds.includes(oldItemA.id), false);
    assert.equal(after.competencies[0]?.observationIds.includes(oldItemA.id), true);
    assert.equal(after.competencies[0]?.observationIds.includes(corrected.id), true);
    assert.equal(exportLearnerEvidence(store, 'owner').observations.some(item => item.id === oldItemA.id), true);
  } finally { store.close(); }
});

test('unassessed candidate answers and attempts may retain empty quotes but cannot support mastery', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 14));
  try {
    const observation = appendLearnerObservation(store, 'owner', baseObservation('empty-quote-observation', 'item-a', {
      candidateResponse: '', candidateQuote: '',
      evaluation: { status: 'not-assessed', reason: 'Evaluation unavailable.' },
    }));
    const attempt = appendLearnerAttempt(store, 'owner', baseAttempt('empty-quote-attempt', 'item-a', {
      candidateResponse: '', candidateQuote: '',
    }));
    assert.equal(observation.candidateQuote, '');
    assert.equal(attempt.candidateQuote, '');
    assert.equal(supportsMasteryEvidence(observation), false);
    assert.equal(rebuildLearnerState(store, 'owner').competencies[0]?.mastery, 'not-established');
  } finally { store.close(); }
});

test('attempts preserve remediation targets and retest links with owner-checked references', () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 12));
  try {
    const target = appendLearnerObservation(store, 'owner', baseObservation('target-observation', 'item-a'));
    const initial = appendLearnerAttempt(store, 'owner', baseAttempt('initial-attempt', 'item-a', { targetObservationId: target.id, remediationType: 'guided-practice' }));
    assert.equal(appendLearnerAttempt(store, 'owner', baseAttempt('initial-attempt', 'item-a', { targetObservationId: target.id, remediationType: 'guided-practice' })).id, initial.id);
    const retest = appendLearnerAttempt(store, 'owner', baseAttempt('retest-attempt', 'item-b', {
      targetObservationId: target.id,
      retestOfAttemptId: initial.id,
      remediationType: 'retest',
    }));
    assert.equal(retest.targetObservationId, target.id);
    assert.equal(retest.retestOfAttemptId, initial.id);
    assert.equal(exportLearnerEvidence(store, 'owner').attempts.length, 2);
    assert.throws(() => appendLearnerAttempt(store, 'other-owner', baseAttempt('cross-owner-retest', 'item-c', { retestOfAttemptId: initial.id, remediationType: 'retest' })), { statusCode: 409 });
  } finally { store.close(); }
});

test('incompatible evaluator, model and rubric cohorts cannot jointly establish mastery',()=>{
 for(const field of ['evaluator','modelVersion','rubricVersion'] as const){
  const store=new VaultStore(':memory:',Buffer.alloc(32,9));
  try {
   appendLearnerObservation(store,'owner',baseObservation('first','item-a'));
   appendLearnerObservation(store,'owner',baseObservation('second','item-b',{evaluation:{...assessed,[field]:'different-version'}}));
   const state=rebuildLearnerState(store,'owner');
   assert.equal(state.competencies[0]?.mastery,'not-established');
   assert.equal(state.competencies[0]?.distinctSupportedItems,1);
   appendLearnerObservation(store,'owner',baseObservation('third','item-c'));
   assert.equal(rebuildLearnerState(store,'owner').competencies[0]?.mastery,'supported');
  }finally{store.close();}
 }
});
test('placeholder evaluator identities retain activity without supporting mastery',()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,9));
 try{
  for(const [index,modelVersion] of ['unresolved','unknown','default'].entries())appendLearnerObservation(store,'owner',baseObservation(`placeholder-${index}`,`item-${index}`,{evaluation:{...assessed,modelVersion}}));
  const state=rebuildLearnerState(store,'owner').competencies[0]!;
  assert.equal(state.mastery,'not-established');assert.equal(state.observationIds.length,3);assert.equal(state.supportedObservationIds.length,0);
 }finally{store.close();}
});

test('legacy, unknown and repeated exposure cannot establish mastery',()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,9));
 try{
  for(const [index,exposure] of [undefined,'unknown','repeated'].entries())appendLearnerObservation(store,'owner',baseObservation(`exposure-${index}`,`item-${index}`,{exposure}));
  const state=rebuildLearnerState(store,'owner').competencies[0]!;
  assert.equal(state.mastery,'not-established');assert.equal(state.observationIds.length,3);assert.equal(state.supportedObservationIds.length,0);
 }finally{store.close();}
});
