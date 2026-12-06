import { isConversationTurn } from './interview-turns.js';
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
  const answers = turns.map((turn, index) => ({ turn, number: index + 1, ...reportAnswerState(turn) }));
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
