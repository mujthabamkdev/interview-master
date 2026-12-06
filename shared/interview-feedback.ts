/** Availability of current feedback is separate from comparable round scoring. */
export function hasInterviewFeedback(session: { assessment?: { status?: string; score?: number }; turns?: { assessment?: { status?: string; score?: number } }[] }): boolean {
  const assessed = (assessment: { status?: string; score?: number } | undefined) => assessment?.status === 'assessed' && typeof assessment.score === 'number' && Number.isFinite(assessment.score);
  return assessed(session.assessment) || Boolean(session.turns?.some(turn => assessed(turn.assessment)));
}
