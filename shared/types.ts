export type ProviderId = 'codex' | 'claude' | 'opencode' | 'antigravity';
export type RoundType = 'project' | 'technical' | 'coding' | 'writing' | 'design' | 'behavioral' | 'hr';
export interface Profile {
  name: string; role: string; experience: string; employer: string; location?: string; stack: string[]; markets: string[];
  goal: string; targetDate: string; weeklyHours: number; gaps: string[]; projects: string[];
  confirmed: boolean; company?: string; companyType?: 'mnc'|'startup'|'product'|'bank'; jobDescription?: string; resumeText?: string; resumeName?: string;
}
export interface Assessment {
  status: 'assessed' | 'not_assessed'; score?: number; confidence?: 'low' | 'medium' | 'high';
  strengths: string[]; improvements: string[]; evidence: { quote: string; observation: string }[];
  nextExercise: string; rubricVersion: string; reason?: string;
}
export interface Turn { id: string; question: string; answer?: string; at: string; assessment?: Assessment }
export interface IntegrityEvent { type: string; at: string; detail?: string }
export interface Interview {
  id: string; provider: ProviderId; model?: string; round: RoundType; mode: 'learn' | 'exam';
  durationMinutes: number; createdAt: string; updatedAt: string; status: 'active' | 'completed';
  elapsedSeconds?: number; draft?: string; turns: Turn[]; integrity: IntegrityEvent[]; profileSnapshot: Profile; assessment?: Assessment;
}
export interface LearningTask {
  id: string; title: string; skill: string; instruction: string; sourceUrl?: string;
  durationMinutes: number; completed: boolean; dueAt: string; sessionId?: string; answer?: string;
}
export interface ProviderStatus { id: ProviderId; name: string; installed: boolean; ready: boolean; message: string; models: string[] }
export interface ModelResult { question: string; assessment: Assessment; done: boolean; usage?: { inputTokens?: number; outputTokens?: number } }
