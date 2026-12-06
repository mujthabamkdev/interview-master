import { hasInterviewFeedback } from './interview-feedback.js';
import { hasReviewableAnswer } from './interview-turns.js';
import type { Assessment, InterviewRecap, Turn } from './types.js';

type DebriefTurn = Pick<Turn, 'question' | 'answer' | 'skipped' | 'interviewerAction' | 'assessment'>;
type DebriefSession = { assessment?: Assessment; turns?: readonly DebriefTurn[]; recap?: InterviewRecap };

const clean = (value: string): string => value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
export const debriefExcerpt = (value: string, limit: number): string => {
  const text = clean(value);
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1);
  const boundary = prefix.lastIndexOf(' ');
  return `${prefix.slice(0, boundary > limit / 2 ? boundary : prefix.length).trimEnd()}…`;
};
const supported = (assessment: Assessment | undefined): assessment is Assessment =>
  hasInterviewFeedback({ assessment }) && assessment?.status === 'assessed' &&
  (assessment.confidence === 'medium' || assessment.confidence === 'high') &&
  assessment.score! >= 0 && assessment.score! <= 100;
const firstText = (values: string[]): string | undefined => values.find(value => clean(value).length > 0);

export function groundedDebriefAnswers<T extends DebriefTurn>(turns: readonly T[]) {
  return turns.filter(hasReviewableAnswer).flatMap(turn => {
    if (!supported(turn.assessment)) return [];
    const evidence = turn.assessment.evidence.find(item =>
      Boolean(item.quote.trim()) && Boolean(item.observation.trim()) && turn.answer!.includes(item.quote));
    return evidence ? [{ turn, assessment: turn.assessment, evidence }] : [];
  });
}

/** Speak saved coaching feedback only; never derive a score, readiness, or learning claim. */
export function buildSpokenDebrief(session: DebriefSession): string {
  if (session.recap) {
    const { strength, gap, example } = session.recap;
    return [strength && `What went well: ${strength}`, gap && `Work on next: ${gap}`, `One stronger way to answer: ${example}`].filter(Boolean).join(' ');
  }
  const grounded = groundedDebriefAnswers(session.turns ?? []);
  if (!grounded.length) {
    return 'There is no supported, grounded saved feedback to read aloud yet. You can review your saved answers, or complete another assessed answer for feedback.';
  }

  // The saved round assessment is authoritative. Never average answer scores here.
  // Require its cited evidence to be present in an eligible answer before speaking it.
  const round = session.assessment;
  const hasRound = grounded.length > 1 && supported(round) && round.evidence.some(item =>
    item.quote.trim() && item.observation.trim() && grounded.some(itemTurn => itemTurn.turn.answer!.includes(item.quote)));
  const parts = [hasRound
    ? `Your saved round assessment is ${round!.score} out of 100.`
    : `Saved feedback is available for ${grounded.length === 1 ? 'one answer' : `${grounded.length} answers`}. There is no supported round score to read aloud.`];
  parts.push('This is coaching feedback, not a hiring prediction or evidence of lasting mastery.');

  const priority = grounded.find(item => firstText(item.assessment.improvements)) ?? grounded[0]!;
  parts.push(`For the question, “${debriefExcerpt(priority.turn.question, 180)}”, your answer included, “${debriefExcerpt(priority.evidence.quote, 180)}”.`);
  parts.push(`The saved feedback notes: “${debriefExcerpt(priority.evidence.observation, 220)}”.`);
  const improvement = firstText(priority.assessment.improvements);
  if (improvement) parts.push(`One priority from that feedback: “${debriefExcerpt(improvement, 260)}”.`);
  else parts.push('That answer has no saved priority correction.');
  if (clean(priority.assessment.nextExercise)) {
    parts.push(`The suggested next practice is: “${debriefExcerpt(priority.assessment.nextExercise, 240)}”.`);
  }
  return parts.join(' ');
}
