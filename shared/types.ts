export type ProviderId = 'codex' | 'claude' | 'opencode' | 'antigravity';
export type RoundType = 'project' | 'technical' | 'coding' | 'writing' | 'design' | 'behavioral' | 'hr';
export interface Profile {
  name: string; role: string; experience: string; employer: string; location?: string; stack: string[]; markets: string[];
  goal: string; targetDate: string; weeklyHours: number; gaps: string[]; projects: string[];
  language?: string; timeZone?: string; accommodations?: string; interviewStages?: string[]; dailyMinutes?: number; studyDays?: number[];
  confirmed: boolean; company?: string; companyType?: 'mnc'|'startup'|'product'|'bank'; jobDescription?: string; resumeText?: string; resumeName?: string;
}
export interface AssessmentDimensionScore {
  dimensionId: string; level: 0|1|2|3; evidence: { quote: string; observation: string }[]; label?: string;
}
export interface Assessment {
  status: 'assessed' | 'not_assessed'; score?: number; confidence?: 'low' | 'medium' | 'high';
  strengths: string[]; improvements: string[]; evidence: { quote: string; observation: string }[];
  dimensionScores?: AssessmentDimensionScore[];
  nextExercise: string; rubricVersion: string; reason?: string;
}
export interface InterviewerSettings { stage:'screen'|'technical'|'behavioral'|'work_sample'; persona:'supportive'|'neutral'|'probing'; pressure:'relaxed'|'standard'|'timeboxed' }
export type InterviewerAction = 'ask'|'clarify'|'repeat'|'wait'|'probe'|'constraint_change'|'candidate_question'|'finish';
export interface WorkSampleReference {
  id:string; taskId:string; kind:'code'|'diagram'|'text'; revision:number; contentHash:string;
  checks:{codeHash:string;testVersion:string;environment:'browser-reported'|'restricted-container'}[];
}
export type ConversationAction = 'clarify'|'repeat'|'wait'|'candidate_question';
export interface Turn {
  interviewerMessage?: {action:ConversationAction;text:string};
  questionSource?: import('./target-packets.js').QuestionSource;
  assessmentTarget?: {competencyId:string;itemId:string;difficultyId:string;assistance:'none'|'unknown'|'hint'|'worked-example'|'solution';exposure:'novel'|'repeated'|'unknown'};
  assessmentEvaluator?: {evaluator:string;modelVersion:string};
 followUpResolved?:boolean; returnOfTurnId?:string; coachingExample?:string; id: string; question: string; answer?: string; skipped?:boolean; at: string; answeredAt?:string; answerElapsedSeconds?:number; answerStartElapsedSeconds?:number; answerEndElapsedSeconds?:number; assessment?: Assessment; interviewerAction?:InterviewerAction; originalAnswer?:string;originalAssessment?:Assessment;correctionId?:string; workSample?: Interview['workSample']; questionWorkSampleReference?:WorkSampleReference|null }
export interface IntegrityEvent { type: string; at: string; detail?: string }
export interface InterviewRecap {
  turnId: string; quote: string; strength: string; gap: string; example: string; sourceHash: string;
}
export interface RoleCompetencySnapshot { version:'role-content-snapshot-v1'; pack:{id:string;packVersion:string;reviewedAt:string;contentHash:string}; competency:{id:string;competencyVersion:string;title:string;stage:string;contentHash:string;rubricVersion:string;activeAttempt:string;rubric?:{version:'anchored-v1';dimensions:{id:string;label:string;anchors:{level:0|1|2|3;description:string}[]}[]}} }
export interface RoleContentSnapshot { version:'role-content-snapshot-v1'; packs:{id:string;packVersion:string;reviewedAt:string;contentHash:string;competencies:{id:string;competencyVersion:string;rubricVersion:string;stage:string;contentHash:string;rubric?:{version:'anchored-v1';dimensions:{id:string;label:string;anchors:{level:0|1|2|3;description:string}[]}[]}}[]}[] }
export interface PostCallReview {
 id:string; requestId:string; sourceHash:string; revision:string; competencyId?:string;
 status:'not_requested'|'pending'|'failed'|'cancelled'|'complete'|'superseded';
 provider:ProviderId; resolvedModel:string; evaluatorVersion:string; rubricVersion:string;
 groups:{id:string;mainTurnId:string;candidateTurnIds:string[];excluded:{turnId:string;reason:string}[];status:'not_assessed'|'assessed';reason?:string}[];
 error?:string;startedAt?:string;completedAt?:string;
}
export interface Interview { practiceLanguage?:{locale:string;coverageVersion:'english-practice-v1'}; targetPacket?: import('./target-packets.js').TargetPacketSnapshot; textDrill?:{questionCount:number;targetVersion:string;sourceSessionId?:string;competencyId?:string;difficultyId?:string};
  id: string; provider: ProviderId; model?: string; round: RoundType; mode: 'learn' | 'exam';
  postCallReview?:PostCallReview; transcriptSaved?:boolean; recordingAvailability?:'unavailable'|'ready';
  liveVoice?: boolean;
  nativeCandidatePauseMs?: import('./live-voice.js').NativeCandidatePauseMs;
  liveTranscriptMissing?: boolean;
  recap?: InterviewRecap;
  panelId?: string;
  interviewerSettings?:InterviewerSettings;
  settings?:InterviewerSettings;
  workSample?: { id:string;taskId:string;kind:'code'|'diagram'|'text';revision:number;contentHash:string;content:{code?:string;text?:string;nodes?:{id:number;label:string;x:number;y:number}[];edges?:{from:number;to:number}[];note?:string};checks:{codeHash:string;testVersion:string;environment:'browser-reported'|'restricted-container';results:{name:string;passed:boolean}[];error?:string}[] };
  durationMinutes: number; createdAt: string; updatedAt: string; status: 'active' | 'completed';
  learningTarget?: { competencyId: string; title: string; observationId: string; sourceCheckId: string; attemptId: string; difficultyId: string };
  contentSnapshot?: RoleContentSnapshot;
  elapsedSeconds?: number; draft?: string; turns: Turn[]; integrity: IntegrityEvent[]; profileSnapshot: Profile; assessment?: Assessment;
}
export interface LearningTask {
  id: string; title: string; skill: string; instruction: string; sourceUrl?: string;
  durationMinutes: number; completed: boolean; dueAt: string; sessionId?: string; answer?: string;
  source?: 'coach' | 'interview' | 'diagnostic' | 'library';
  updatedAt?: string; competencyId?: string; prerequisiteIds?: string[]; planState?: 'active'|'deferred'; planReason?: string;
  targetObservationId?: string; targetAttemptId?: string; retestOfAttemptId?: string;
}
export interface CoachMessage { id: string; role: 'user' | 'assistant'; content: string; at: string }
export interface ProviderStatus { id: ProviderId; name: string; installed: boolean; ready: boolean; message: string; models: string[] }
export interface ModelResult { evaluator?: {evaluator:string;modelVersion:string}; coachingExample?:string; interviewerAction?:InterviewerAction; question: string; assessment: Assessment; done: boolean; usage?: { inputTokens?: number; outputTokens?: number } }

/** Teaching and planning choices are proposals, never evidence of competence. */
export type TeachingAction = 'clarify' | 'explain' | 'worked_example' | 'guided_attempt' | 'hint' | 'teach_back' | 'independent_check' | 'reflection';
export type PlanDecision = 'keep' | 'append' | 'modify' | 'defer' | 'replace';
export interface LearnerObservation {
  retest?: {status:'resolved'|'open';correctionAttemptId:string;retestAttemptId?:string};
  id: string; source: { sessionId: string; turnId: string; checkId?: string; artifactId?: string; taskId?: string; observationId?: string; attemptId?: string }; competencyId: string;
  quote: string; observation: string; at: string; assisted: boolean;
  uncertainty: 'medium' | 'high'; rubricVersion: string; evaluator: string;
}
export interface LearnerMemory {
  version: 'learner-context-v1'; goalFingerprint: string;
  observations: LearnerObservation[]; unresolved: { id: string; sourceId: string; competencyId: string; text: string }[];
  learnerState?: import('./evidence-contract.js').LearnerState;
  context: { maxObservations: number; omitted: number; estimatedCharacters: number };
}
