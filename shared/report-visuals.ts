import { isConversationTurn } from './interview-turns.js';
import type { LearnerAttempt, LearnerObservation } from './evidence-contract.js';
import type { Assessment, Turn } from './types.js';

export interface ReportVisualSession { assessment?: Assessment; turns?: Turn[] }
export const savedReportScore = (assessment?: Assessment): number | undefined =>
  assessment?.status === 'assessed' && typeof assessment.score === 'number' && Number.isFinite(assessment.score) && assessment.score >= 0 && assessment.score <= 100 ? assessment.score : undefined;

export function reportAnswerState(turn: Turn): { label: string; score?: number } {
  if (turn.skipped) return { label: 'Skipped' };
  if (isConversationTurn(turn)) return { label: 'Conversation' };
  if (turn.correctionId || turn.originalAnswer !== undefined) return { label: 'Corrected · unassessed' };
  if (!turn.answer?.trim()) return { label: 'Unanswered' };
  const score = savedReportScore(turn.assessment);
  return score === undefined ? { label: 'Unscored' } : { label: `${score}/100`, score };
}

/** Display saved dimensions individually; never average different answers or rubrics. */
export function reportVisualData(session: ReportVisualSession) {
  const turns = session.turns ?? [];
  const answers = turns.map((turn, index) => ({ turn, turnId: turn.id, number: index + 1, questionExcerpt: turn.question.replace(/\s+/g, ' ').trim().slice(0, 140), accessibleName: reportAnswerAccessibleName(turn, index + 1), ...reportAnswerState(turn) }));
  const substantive = answers.filter(item => !isConversationTurn(item.turn));
  const answered = substantive.filter(item => !item.turn.skipped && Boolean(item.turn.answer?.trim())).length;
  const scored = substantive.filter(item => item.score !== undefined).length;
  const skipped = substantive.filter(item => item.turn.skipped).length;
  const corrected = substantive.filter(item => !item.turn.skipped && (item.turn.correctionId || item.turn.originalAnswer !== undefined)).length;
  const dimensions = (assessment: Assessment | undefined, source: string, answer?: string) => {
    if (assessment?.status !== 'assessed') return [];
    const seen = new Set<string>();
    return (assessment.dimensionScores ?? []).flatMap(dimension => {
      if (!dimension.dimensionId?.trim() || seen.has(dimension.dimensionId) || !Number.isInteger(dimension.level) || dimension.level < 0 || dimension.level > 3 || !dimension.evidence?.some(item => item.quote?.trim() && item.observation?.trim() && (answer === undefined || answer.includes(item.quote)))) return [];
      seen.add(dimension.dimensionId);
      return [{ label: dimension.label?.trim() || dimension.dimensionId, level: dimension.level, source }];
    });
  };
  const roundDimensions = dimensions(session.assessment, 'Round');
  const skills = roundDimensions.length ? roundDimensions : answers.flatMap(item => item.score === undefined ? [] : dimensions(item.turn.assessment, `Answer ${item.number}`, item.turn.answer));
  return { score: savedReportScore(session.assessment), answers, answered, scored, skipped, corrected, total: substantive.length, skills, roundSkills: roundDimensions.length > 0 };
}

/** Stable ID selection survives regrouping and includes conversation/follow-up turns. */
export function reportAnswerAccessibleName(turn: Turn, number: number): string {
  const state = reportAnswerState(turn);
  return `Answer ${number}: ${turn.question.replace(/\s+/g, ' ').trim().slice(0, 140) || 'Question unavailable'} — ${state.score === undefined ? state.label : `Scored ${state.label}`}. Open evidence`;
}

export interface ReportRetryComparison {
  originalQuote: string; revisedQuote: string; originalOutcome: string; revisedOutcome: string;
  reason: string; assistance: string; exposure: string;
}
/** Uses durable ledger linkage. Callers must supply current, non-superseded records only. */
export function reportRetryComparison(original: LearnerObservation, retry: LearnerAttempt): ReportRetryComparison | undefined {
  if (retry.targetObservationId !== original.id || retry.sourceKind !== 'candidate-answer' || original.sourceKind !== 'candidate-answer') return undefined;
  const sameIdentity = original.identity.competencyId === retry.identity.competencyId && original.identity.itemId === retry.identity.itemId && original.identity.difficultyId === retry.identity.difficultyId;
  const a = original.evaluation, b = retry.evaluation;
  const sameEvaluator = a.status === 'assessed' && b.status === 'assessed' && a.evaluator === b.evaluator && a.modelVersion === b.modelVersion && a.rubricVersion === b.rubricVersion;
  const quote = (record: LearnerObservation | LearnerAttempt) => record.candidateQuote && record.candidateResponse.includes(record.candidateQuote) ? record.candidateQuote : '';
  return {
    originalQuote: quote(original), revisedQuote: quote(retry),
    originalOutcome: a.status === 'assessed' ? a.outcome : 'Not assessed',
    revisedOutcome: b.status === 'assessed' ? b.outcome : 'Not assessed',
    assistance: retry.assistance, exposure: retry.exposure ?? 'unknown',
    reason: !sameIdentity ? 'No numeric comparison: competency, question or difficulty differs.' : !sameEvaluator ? 'No numeric comparison: assessment, evaluator, model or rubric identity differs or is unavailable.' : 'No numeric comparison: these saved evidence records contain outcomes, not dimension scores.',
  };
}
