import type { Interview, LearningTask } from '../shared/types.js';
import type { RecallCheck } from './diagnostics.js';
import { goalFingerprint } from './learner-identity.js';

/** A target preview only includes work whose saved source establishes that target. */
export function targetPlanTasks(tasks: LearningTask[], interviews: Interview[], checks: RecallCheck[], fingerprint: string): LearningTask[] {
  const sessions = new Map(interviews.map(session => [session.id, goalFingerprint(session.profileSnapshot)]));
  return tasks.filter(task => {
    if (task.sessionId) return sessions.get(task.sessionId) === fingerprint;
    const sources = checks.filter(check =>
      Boolean(task.targetObservationId && check.learnerObservationId === task.targetObservationId) ||
      Boolean(task.targetAttemptId && check.learnerAttemptId === task.targetAttemptId) ||
      check.artifactTaskId === task.id);
    return sources.length > 0 && sources.every(check => check.goalFingerprint === fingerprint);
  });
}
