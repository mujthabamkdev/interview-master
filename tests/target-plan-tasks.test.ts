import test from 'node:test';
import assert from 'node:assert/strict';
import type { Interview, LearningTask } from '../shared/types.js';
import type { RecallCheck } from '../server/diagnostics.js';
import { defaultProfile } from '../shared/seed.js';
import { goalFingerprint } from '../server/learner-identity.js';
import { targetPlanTasks } from '../server/target-plan-tasks.js';

const target = {...defaultProfile, role: 'Platform Engineer', goal: 'Prepare for platform interviews'};
const other = {...target, role: 'Product Designer'};
const fingerprint = goalFingerprint(target);
const task = (id: string, patch: Partial<LearningTask> = {}): LearningTask => ({id, title: id, skill: 'Design', instruction: 'Practice', durationMinutes: 20, completed: false, dueAt: '2026-12-07', ...patch});
const check = (patch: Partial<RecallCheck>): RecallCheck => ({goalFingerprint: fingerprint, ...patch} as RecallCheck);

test('target plans use saved interview and diagnostic sources and exclude unknown work', () => {
  const tasks = [task('session', {sessionId: 'matching'}), task('old-session', {sessionId: 'other'}), task('diagnostic', {targetObservationId: 'finding'}), task('old-diagnostic', {targetAttemptId: 'old-attempt'}), task('artifact'), task('unknown')];
  const interviews = [{id: 'matching', profileSnapshot: target}, {id: 'other', profileSnapshot: other}] as Interview[];
  const checks = [check({learnerObservationId: 'finding'}), check({learnerAttemptId: 'old-attempt', goalFingerprint: goalFingerprint(other)}), check({artifactTaskId: 'artifact'})];
  const before = structuredClone(tasks);
  assert.deepEqual(targetPlanTasks(tasks, interviews, checks, fingerprint).map(task => task.id), ['session', 'diagnostic', 'artifact']);
  assert.deepEqual(tasks, before, 'preview must preserve all saved tasks');
});

test('missing sessions and conflicting artifact provenance cannot leak another target into a preview', () => {
  const tasks = [task('missing-session', {sessionId: 'missing', targetObservationId: 'finding'}), task('mixed'), task('unlinked', {targetObservationId: 'prior-finding'})];
  const checks = [check({learnerObservationId: 'finding'}), check({artifactTaskId: 'mixed'}), check({artifactTaskId: 'mixed', goalFingerprint: goalFingerprint(other)}), check({targetObservationId: 'prior-finding'})];
  assert.deepEqual(targetPlanTasks(tasks, [], checks, fingerprint), []);
});
