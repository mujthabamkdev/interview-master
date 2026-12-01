export type ProviderId = 'codex' | 'claude' | 'opencode' | 'antigravity';
export type RoundType = 'project' | 'technical' | 'coding' | 'writing' | 'design' | 'behavioral' | 'hr';
export interface Profile {
  name: string; role: string; experience: string; employer: string; location?: string; stack: string[]; markets: string[];
  goal: string; targetDate: string; weeklyHours: number; gaps: string[]; projects: string[];
  language?: string; accommodations?: string; interviewStages?: string[]; dailyMinutes?: number; studyDays?: number[];
  confirmed: boolean; company?: string; companyType?: 'mnc'|'startup'|'product'|'bank'; jobDescription?: string; resumeText?: string; resumeName?: string;
}
export interface Assessment {
  status: 'assessed' | 'not_assessed'; score?: number; confidence?: 'low' | 'medium' | 'high';
  strengths: string[]; improvements: string[]; evidence: { quote: string; observation: string }[];
  nextExercise: string; rubricVersion: string; reason?: string;
}
export interface InterviewerSettings { stage:'screen'|'technical'|'behavioral'|'work_sample'; persona:'supportive'|'neutral'|'probing'; pressure:'relaxed'|'standard'|'timeboxed' }
export type InterviewerAction = 'ask'|'clarify'|'repeat'|'wait'|'probe'|'constraint_change'|'candidate_question'|'finish';
export interface Turn { id: string; question: string; answer?: string; at: string; assessment?: Assessment; interviewerAction?:InterviewerAction; originalAnswer?:string;originalAssessment?:Assessment;correctionId?:string }
export interface IntegrityEvent { type: string; at: string; detail?: string }
export interface Interview {
  id: string; provider: ProviderId; model?: string; round: RoundType; mode: 'learn' | 'exam';
  interviewerSettings?:InterviewerSettings;
  settings?:InterviewerSettings;
  durationMinutes: number; createdAt: string; updatedAt: string; status: 'active' | 'completed';
  elapsedSeconds?: number; draft?: string; turns: Turn[]; integrity: IntegrityEvent[]; profileSnapshot: Profile; assessment?: Assessment;
}
export interface LearningTask {
  id: string; title: string; skill: string; instruction: string; sourceUrl?: string;
  durationMinutes: number; completed: boolean; dueAt: string; sessionId?: string; answer?: string;
  source?: 'coach' | 'interview' | 'library';
  updatedAt?: string; competencyId?: string; prerequisiteIds?: string[]; planState?: 'active'|'deferred'; planReason?: string;
}
export interface CoachMessage { id: string; role: 'user' | 'assistant'; content: string; at: string }
export interface ProviderStatus { id: ProviderId; name: string; installed: boolean; ready: boolean; message: string; models: string[] }
export interface ModelResult { interviewerAction?:InterviewerAction; question: string; assessment: Assessment; done: boolean; usage?: { inputTokens?: number; outputTokens?: number } }

/** Teaching and planning choices are proposals, never evidence of competence. */
export type TeachingAction = 'clarify' | 'explain' | 'worked_example' | 'guided_attempt' | 'hint' | 'teach_back' | 'independent_check' | 'reflection';
export type PlanDecision = 'keep' | 'append' | 'modify' | 'defer' | 'replace';
export interface LearnerObservation {
  id: string; source: { sessionId: string; turnId: string; checkId?: string }; competencyId: string;
  quote: string; observation: string; at: string; assisted: boolean;
  uncertainty: 'medium' | 'high'; rubricVersion: string; evaluator: string;
}
export interface LearnerMemory {
  version: 'learner-context-v1'; goalFingerprint: string;
  observations: LearnerObservation[]; unresolved: { id: string; sourceId: string; competencyId: string; text: string }[];
  context: { maxObservations: number; omitted: number; estimatedCharacters: number };
}
