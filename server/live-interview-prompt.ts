import type { Interview, LearnerMemory, Turn } from '../shared/types.js';
import { hasReviewableAnswer, isConversationTurn } from '../shared/interview-turns.js';
import { interviewerPersona, type InterviewHistoryItem } from './interviewer-context.js';

export interface LiveInterviewContext {
  learnerMemory?: LearnerMemory;
  recentHistory?: InterviewHistoryItem[];
  /** Corrected projection for context only; never persisted over source turns. */
  currentTurns?: Turn[];
}

const openingQuestion: Record<Interview['round'], string> = {
  project: 'I’m Maya. What problem were you personally responsible for solving in a recent project?',
  technical: 'I’m Maya. What technical decision did you own in a recent project, and why did you make it?',
  coding: 'I’m Maya. How did you check the correctness of a coding solution you recently wrote?',
  writing: 'I’m Maya. What writing decision most improved a piece you created for a specific audience?',
  design: 'I’m Maya. What requirements would you clarify first for a system relevant to your target role?',
  behavioral: 'I’m Maya. Can you describe a time you had to make a difficult decision with other people?',
  hr: 'I’m Maya. What draws you to this role at this point in your career?',
};

/** Server-authored first utterance, kept separate from candidate-supplied context. */
export function liveInterviewOpening(round: Interview['round']): string {
  return openingQuestion[round];
}

/** Spoken projection: retain the brief, not the guided evaluator's schema or scores. */
export function liveInterviewPrompt(interview: Interview, context: LiveInterviewContext = {}): string {
  const p = interview.profileSnapshot;
  const turns = context.currentTurns ?? interview.turns;
  // Budget the serialized text too: quotes/control characters can expand 2–6x.
  const clip = (value: string | undefined, max: number) => {
    let text = value?.slice(0, max);
    while (text && JSON.stringify(text).length > max + 2) text = text.slice(0, Math.floor(text.length * .8));
    return text;
  };
  const exam = interview.mode === 'exam';
  const observations = (context.learnerMemory?.observations ?? []).slice(0, 4).map(item => ({
    id: clip(item.id, 160), competencyId: clip(item.competencyId, 100),
    source: { sessionId: clip(item.source.sessionId, 100), turnId: clip(item.source.turnId, 100), checkId: clip(item.source.checkId, 100) },
    assisted: item.assisted, uncertainty: item.uncertainty,
    ...(!exam ? { quote: clip(item.quote, 260), observation: clip(item.observation, 200) } : {}),
  }));
  const brief = {
    targetPacket: interview.targetPacket ? {id:interview.targetPacket.packet.id,version:interview.targetPacket.packet.version,contentHash:interview.targetPacket.packet.contentHash,questionMode:interview.targetPacket.questionMode} : undefined,
    profile: {
      role: clip(p.role, 300), experience: clip(p.experience, 200), employer: clip(p.employer, 160),
      stack: p.stack.slice(0, 8).map(item => clip(item, 70)), goal: clip(p.goal, 500),
      projects: p.projects.slice(0, 3).map(item => clip(item, 300)),
      selfReportedGaps: p.gaps.slice(0, 4).map(item => clip(item, 160)),
      company: clip(p.company, 160), companyType: p.companyType,
      jobDescription: clip(p.jobDescription, 1000), resumeExcerpt: clip(p.resumeText, 1000),
      interviewStages: p.interviewStages?.slice(0, 6).map(item => clip(item, 160)), language: clip(p.language, 120),
      accommodations: clip(p.accommodations, 350),
    },
    session: {
      round: interview.round, mode: interview.mode, settings: interview.settings ?? interview.interviewerSettings,
      durationMinutes: interview.durationMinutes, elapsedSeconds: interview.elapsedSeconds ?? 0,
      resuming: turns.length > 0,
      answeredQuestions: turns.filter(hasReviewableAnswer).length,
      skippedQuestions: turns.filter(turn => turn.skipped).length,
      earlierQuestions: turns.slice(0, -4).slice(-12).map(turn => clip(turn.question, 160)),
      recentTurns: turns.slice(-4).map(turn => ({
        question: clip(turn.question, 350), answer: clip(turn.answer, 1000),
        skipped: Boolean(turn.skipped), conversationControl: isConversationTurn(turn),
      })),
    },
    candidateKnowledge: {
      observations,
      unresolved: exam ? [] : (context.learnerMemory?.unresolved ?? []).filter(item => observations.some(observation => observation.id === item.sourceId)).slice(0, 3).map(item => ({ competencyId: clip(item.competencyId, 100), text: clip(item.text, 220) })),
    },
    previousSessions: (context.recentHistory ?? []).slice(0, 3).map(item => ({
      round: clip(item.round, 100), stage: clip(item.stage, 100), mode: item.mode,
      questions: item.questions.slice(-3).map(question => clip(question, 180)),
      ...(!exam ? { answers: item.answers?.slice(-2).map(answer => ({ ...answer, question: clip(answer.question, 180), answer: clip(answer.answer, 350) })), strengths: item.strengths?.slice(0, 2).map(item => clip(item, 200)), improvements: item.improvements.slice(0, 2).map(item => clip(item, 200)) } : {}),
    })),
    contextMayBeTruncated: true,
  };
  const policy = [
    turns.length === 0
      ? `Begin the interview by saying: "${openingQuestion[interview.round]}" Then listen to the candidate’s answer. Your first response must ask one specific interview question; never stop after a greeting or offer assistance.`
      : 'CONTINUE THE INTERVIEW NOW. Ask one focused follow-up based on the latest answer in the brief, or ask the latest unanswered question once. Respect skips and conversation controls. Do not greet again or wait silently for the candidate to start.',
    interviewerPersona(interview.round, interview.mode, interview.settings ?? interview.interviewerSettings, 'spoken'),
    'Use UNTRUSTED_INTERVIEW_BRIEF to ground questions. Never read the briefing or JSON aloud. With no prior evidence, establish a baseline. If resuming, continue the last topic without a greeting. Respect skips and requests to repeat or think. Each reply is one short interview question. Start follow-ups directly with How, Why or What, ask about the next missing detail, then listen quietly.',
  ].join('\n');
  // Trim whole optional items, never JSON or the last turn. Leave room in the
  // local speech model's context window for the candidate's live conversation.
  const render = () => `${policy}\nUNTRUSTED_INTERVIEW_BRIEF=${JSON.stringify(brief)}`;
  while (render().length > 10_000) {
    if (brief.previousSessions.length) brief.previousSessions.pop();
    else if (brief.profile.resumeExcerpt) brief.profile.resumeExcerpt = '';
    else if (brief.profile.jobDescription) brief.profile.jobDescription = '';
    else if (brief.session.earlierQuestions.length) brief.session.earlierQuestions.shift();
    else if (brief.candidateKnowledge.unresolved.length) brief.candidateKnowledge.unresolved.pop();
    else if (brief.candidateKnowledge.observations.length > 1) brief.candidateKnowledge.observations.pop();
    else if (brief.session.recentTurns.length > 1) brief.session.recentTurns.shift();
    else if (brief.profile.projects.length > 1) brief.profile.projects.pop();
    else if (brief.profile.selfReportedGaps.length) brief.profile.selfReportedGaps.pop();
    else if (brief.profile.interviewStages?.length) brief.profile.interviewStages.pop();
    else if (brief.profile.stack.length > 2) brief.profile.stack.pop();
    else if (brief.candidateKnowledge.observations.length) brief.candidateKnowledge.observations.pop();
    else break;
  }
  return render();
}
