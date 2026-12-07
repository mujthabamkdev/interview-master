import { groundedDebriefAnswers } from '../../shared/interview-debrief.js';

export interface TodayRecommendation {
  kind: 'round'|'check'|'correction'|'task'|'diagnostic';
  sourceId?: string; turnId?: string; competencyId?: string;
  title: string; reason: string; context: string; quote?: string; recovery?: string;
}
export interface TodayRecommendationInput {
  activeInterviews: any[]; sessions: any[]; due: any[]; checks: any[]; tasks: any[];
  learningSupportAllowed: boolean; goalFingerprint?: string; competencyIds?: string[];
}
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const roundTitles: Record<string, string> = {
  project: 'Project deep dive', technical: 'Technical interview', coding: 'Live coding & debugging',
  writing: 'Technical writing', design: 'Full-stack system design', behavioral: 'Leading an engineering team',
  hr: 'Recruiter & HR screen', screen: 'Recruiter screen', work_sample: 'Work sample',
};
const contextFor = (source: any): string => {
  const packet = source?.targetPacket?.packet;
  const profile = source?.profileSnapshot;
  return [text(packet?.name), text(packet?.overrides?.role) || text(profile?.role),
    text(packet?.overrides?.company) || text(profile?.company)].filter(Boolean).join(' · ');
};
/** One read-only decision for both the Today card and its action. No mastery or novelty inference. */
export function resolveTodayRecommendation(input: TodayRecommendationInput): TodayRecommendation {
  const active = input.activeInterviews.find(item => text(item?.id) && item.status !== 'completed' && !item.deleted);
  if (active) return { kind: 'round', sourceId: active.id,
    title: `Continue ${text(active.title) || roundTitles[active.round] || 'your interview round'}`,
    reason: 'Your current question, saved draft and interview clock are ready to resume.', context: contextFor(active) };
  if (!input.learningSupportAllowed) return { kind: 'diagnostic', title: 'Finish your strict round first',
    reason: 'Learning support is unavailable while a strict interview is active.', context: '' };
  let recovery: string | undefined;
  for (const due of input.due) {
    const check = input.checks.find(item => item?.id === due?.checkId && text(item?.id));
    const allowed = !input.competencyIds || input.competencyIds.includes(due?.competencyId);
    if (!check || check.deleted || check.status !== 'assessed' || !text(due?.competencyId) ||
      check.competencyId !== due.competencyId || !allowed ||
      (input.goalFingerprint !== undefined && check.goalFingerprint !== input.goalFingerprint)) {
      recovery = 'An unavailable or outdated recall check was skipped. Refresh your learning plan to recover current checks.';
      continue;
    }
    return { kind: 'check', sourceId: check.id, competencyId: check.competencyId,
      title: `Check ${text(check.competencyTitle) || check.competencyId} without help`,
      reason: 'A recall check is due. A different eligible question is needed; availability must be checked before independent practice.',
      context: 'Due recall check', ...(recovery ? { recovery } : {}) };
  }
  for (const session of input.sessions) {
    if (!text(session?.id) || session.deleted) continue;
    // A replaced or unfinished review cannot lend authority to stale assessed turns.
    if (['pending', 'failed', 'cancelled', 'superseded'].includes(session.postCallReview?.status)) continue;
    // Guard malformed saved feedback before passing it to the shared grounding contract.
    const turns = (Array.isArray(session.turns) ? session.turns : []).filter((turn: any) =>
      text(turn?.id) && typeof turn.question === 'string' && typeof turn.answer === 'string' &&
      Array.isArray(turn.assessment?.evidence) && turn.assessment.evidence.every((item: any) =>
        typeof item?.quote === 'string' && typeof item?.observation === 'string') &&
      Array.isArray(turn.assessment?.improvements));
    const priority = groundedDebriefAnswers<any>(turns).filter(item =>
      item.assessment.improvements.some(value => text(value))).sort((a, b) => a.assessment.score! - b.assessment.score!)[0];
    if (priority) return { kind: 'correction', sourceId: session.id, turnId: priority.turn.id,
      title: 'Practise one correction from your last round',
      reason: priority.assessment.improvements.find(value => text(value))!,
      context: contextFor(session) || text(session.title) || roundTitles[session.round] || 'Saved interview answer',
      quote: priority.evidence.quote, ...(recovery ? { recovery } : {}) };
  }
  const sources = new Set([...input.sessions, ...input.activeInterviews].filter(item => !item?.deleted).map(item => item?.id));
  const task = input.tasks.find(item => text(item?.id) && !item.done && !item.completed && item.status !== 'completed' &&
    !item.deleted && (!item.sessionId || sources.has(item.sessionId)));
  if (task) return { kind: 'task', sourceId: task.id, title: text(task.title) || 'Continue saved practice',
    reason: 'Continue a saved assignment from your plan. Completion tracks activity; it does not establish mastery.',
    context: 'Saved practice assignment', ...(recovery ? { recovery } : {}) };
  return { kind: 'diagnostic', title: 'Find your next useful challenge',
    reason: 'Start with a short diagnostic, or choose an interview. We need your answers before drawing conclusions.',
    context: '', ...(recovery ? { recovery } : {}) };
}
