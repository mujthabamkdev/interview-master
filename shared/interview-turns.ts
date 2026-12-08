import type { ConversationAction, Interview, Turn } from './types.js';

/** An answered conversation control is retained without becoming answer evidence. */
export const isConversationTurn = (turn: Pick<Turn, 'skipped' | 'interviewerAction'>): boolean =>
  !turn.skipped && turn.interviewerAction !== undefined && ['repeat', 'wait', 'clarify', 'candidate_question'].includes(turn.interviewerAction);

export const hasReviewableAnswer = (turn: Pick<Turn, 'question' | 'answer' | 'skipped' | 'interviewerAction'>): boolean =>
  !turn.skipped && !isConversationTurn(turn) && Boolean(turn.question.trim() && turn.answer?.trim());

/** Explicit skips still consume an interview question; conversation controls do not. */
export const substantiveAnswerCount = (interview: Pick<Interview, 'turns'>): number =>
  interview.turns.filter(turn => turn.answer !== undefined && !isConversationTurn(turn)).length;

/** Presentation is distinct from the canonical question used for provenance and scoring. */
export const interviewerTurnText = (turn: Pick<Turn, 'question' | 'interviewerMessage'>): string =>
  turn.interviewerMessage?.text || turn.question;

export function neutralConversationText(action: ConversationAction, question: string): string {
  switch(action) {
    case 'repeat': return question;
    case 'wait': return 'Take your time. Continue when you are ready.';
    case 'clarify': return 'Which wording in the question would you like clarified?';
    case 'candidate_question': return 'Your question is noted. We can discuss technical explanations after the interview is complete. Please continue with your own answer when ready.';
  }
}
