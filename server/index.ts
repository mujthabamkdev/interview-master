import { localModels } from './local-models.js';
import {resumeRevisionStateSchema} from '../shared/resume-revisions.js';
import {registerResumeRevisionRoutes,exportResumeRevisions,importResumeRevisions} from './resume-revisions.js';
import {normalizePracticeLanguage,practiceLanguagePreflight} from '../shared/practice-language.js';
import {catalogQuestionViewed} from './question-exposure.js';
import {isValidTimeZone} from '../shared/practice-time.js';
import {targetPacketSnapshotSchema,targetPacketStateSchema,questionSourceSchema} from '../shared/target-packets.js';
import {registerTargetPacketRoutes,exportTargetPackets,importTargetPackets,resolvePacket,packetQuestion,profileHash,validPacket,packetReference} from './target-packets.js';
import {registerPostCallReview,projectPostCallReview,initialPostCallReview} from './post-call-review.js';
import { hasReviewableAnswer, isConversationTurn, substantiveAnswerCount } from '../shared/interview-turns.js';
import {createOperationsMonitor,registerOperationsRoutes} from './operations.js';
import {registerPanelRoutes, panelStateSchema, exportPanelState, importPanelState, preparePanelInterview, bindPanelInterview} from './panel-loops.js';
import {registerFeedbackRoutes, feedbackStateSchema, exportFeedbackState, importFeedbackState} from './p2-feedback.js';
import {registerCommunicationRoutes, communicationStateSchema, exportCommunicationState, importCommunicationState} from './communication.js';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { VaultStore, loadVaultKey, encryptBackup, decryptBackup } from './store.js';
import { configureAuth, configureLocalBoundary, isRemoteDeployment, normalizedRequestPath, type VerifiedSupabaseIdentity } from './auth.js';
import { generateTurn, generateCoaching, generateInterviewRecap, savedInterviewRecapSchema, getProviderStatuses, checkProvider, ProviderError } from './providers.js';
import { defaultProfile, rounds } from '../shared/seed.js';
import { curriculum } from '../shared/curriculum.js';
import { selectRolePacks } from './role-packs.js';
import { assessmentDimensionScoresSchema, normalizeAnchoredAssessment } from '../shared/assessment.js';
import { registerLabRoutes } from './labs.js';
import { registerNativeLabRoutes } from './native-labs.js';
import { registerSpeechRoutes, speechStatus } from './speech.js';
import { registerLiveMediaRoutes } from './live-routes.js';
import { LiveVoiceEngine } from './live-voice-engine.js';
import { registerLiveInterview } from './live-interview.js';
import { CandidateActivity } from './candidate-activity.js';
import { registerCandidateActivity } from './candidate-activity-route.js';
import { recentInterviewHistory } from './interviewer-context.js';
import { goalFingerprint } from './learner-identity.js';
import { LIVE_VOICE_WIRE_BYTES, LIVE_VOICE_PROTOCOL } from '../shared/live-voice.js';
import { artifactSchema, exportPracticeState, importPracticeState, practiceStateSchema, registerPracticeRoutes } from './practice.js';
import { registerDiagnosticRoutes, diagnosticStateSchema, exportDiagnosticState, importDiagnosticState, diagnosticView } from './diagnostics.js';
import { buildLearnerMemory, buildLearningPlan } from './learning.js';
import { targetPlanTasks } from './target-plan-tasks.js';
import { appendLearnerAttempt, appendLearnerObservation, exportLearnerEvidence, importLearnerEvidence, rebuildLearnerState } from './learner-evidence.js';
import { learnerEvidenceBackupSchema } from '../shared/evidence-contract.js';
import { summarizeInterview } from './scoring.js';
import { parseResumePdf } from './pdf.js';
import type { Assessment, CoachMessage, Interview, LearningTask, ModelResult, Profile, WorkSampleReference } from '../shared/types.js';
import type { CandidateReflection } from '../shared/feedback-contract.js';

const text = (max: number) => z.string().max(max);
const providerSchema = z.enum(['codex', 'claude', 'opencode', 'antigravity', 'local']);
const roundSchema = z.enum(['project', 'technical', 'coding', 'writing', 'design', 'behavioral', 'hr']);
const profileSchema = z.object({ name: text(160), role: text(300), experience: text(1000), employer: text(300), location: text(300).optional(), stack: z.array(text(120)).max(40), markets: z.array(text(120)).max(20), goal: text(3000), targetDate: text(30), weeklyHours: z.number().min(0).max(80), gaps: z.array(text(500)).max(30), projects: z.array(text(1000)).max(30), language:text(120).optional(),timeZone:text(100).refine(isValidTimeZone,{message:'Choose a valid IANA timezone.'}).optional(),accommodations:text(1000).optional(),interviewStages:z.array(text(200)).max(10).optional(),dailyMinutes:z.number().int().min(5).max(240).optional(),studyDays:z.array(z.number().int().min(0).max(6)).max(7).optional(),confirmed: z.boolean(), company: text(200).optional(), companyType: z.enum(['mnc','startup','product','bank']).optional(), jobDescription: text(12000).optional(), resumeText: text(60000).optional(), resumeName: text(200).optional() });
// Validate edits without invalidating older snapshots or portable archives.
const profileUpdateSchema = profileSchema.extend({ language:text(120).refine(value=>{try{normalizePracticeLanguage(value);return true;}catch{return false;}},{message:'Choose a BCP 47 language tag, such as en or en-GB.'}).transform(normalizePracticeLanguage).optional(), name: text(160).trim().min(1), role: text(300).trim().min(1), targetDate: z.iso.date(), weeklyHours: z.number().int().min(1).max(40) });
const assessmentSchema = z.object({ status: z.enum(['assessed', 'not_assessed']), score: z.number().min(0).max(100).optional(), confidence: z.enum(['low', 'medium', 'high']).optional(), strengths: z.array(text(1500)).max(10), improvements: z.array(text(1500)).max(10), evidence: z.array(z.object({ quote: text(2000), observation: text(1500) })).max(12), dimensionScores: assessmentDimensionScoresSchema.optional(), nextExercise: text(4000), rubricVersion: text(80), reason: text(3000).optional() }).superRefine((value, context) => {
  if (value.status === 'not_assessed' && value.score !== undefined) context.addIssue({ code: 'custom', message: 'Unassessed answers cannot have a score.' });
  if (value.status === 'assessed' && value.score === undefined) context.addIssue({ code: 'custom', message: 'An assessed answer needs a score.' });
});
const integritySchema = z.object({ type: text(80).min(1), at: text(80).optional(), detail: text(1000).optional() });
const workSampleReferenceSchema = z.object({
  id:text(100).min(1),taskId:text(120).min(1),kind:z.enum(['code','diagram','text']),revision:z.number().int().min(1),contentHash:text(64).regex(/^[a-f0-9]{64}$/),
  checks:z.array(z.object({codeHash:text(64).regex(/^[a-f0-9]{64}$/),testVersion:text(100),environment:z.enum(['browser-reported','restricted-container'])}).strict()).max(50),
}).strict().superRefine((reference,ctx)=>{
  const id=`artifact-${createHash('sha256').update(JSON.stringify([reference.taskId,reference.contentHash])).digest('hex').slice(0,48)}`;
  if(reference.id!==id)ctx.addIssue({code:'custom',path:['id'],message:'Question reference must identify the saved task and content hash.'});
  if(reference.checks.some(check=>reference.kind!=='code'||check.codeHash!==reference.contentHash||(check.environment==='browser-reported'?!/^browser-[a-f0-9]{20}$/.test(check.testVersion):!['signals','race'].includes(reference.taskId)||!/^angular-rxjs-v1:sha256:[a-f0-9]{64}$/.test(check.testVersion))))ctx.addIssue({code:'custom',path:['checks'],message:'Question check references must match the saved code revision and supported test version.'});
});
function questionWorkSampleReference(sample:Interview['workSample']):WorkSampleReference|null {
  if(!sample)return null;
  return {id:sample.id,taskId:sample.taskId,kind:sample.kind,revision:sample.revision,contentHash:sample.contentHash,checks:sample.checks.map(({codeHash,testVersion,environment})=>({codeHash,testVersion,environment}))};
}
const assessmentTargetSchema=z.object({competencyId:text(200).min(1),itemId:text(200).min(1),difficultyId:text(200).min(1),assistance:z.enum(['none','unknown','hint','worked-example','solution']),exposure:z.enum(['novel','repeated','unknown'])}).strict();
const assessmentEvaluatorSchema=z.object({evaluator:text(200).trim().min(1),modelVersion:text(200).trim().min(1)}).strict();
const turnSchema = z.object({ questionSource:questionSourceSchema.optional(), originalAnswer:text(18000).optional(),originalAssessment:assessmentSchema.optional(),correctionId:text(100).optional(),id: text(100).min(1), question: text(6000), followUpResolved:z.boolean().optional(), returnOfTurnId:text(100).optional(), coachingExample:text(6000).optional(), answer: text(18000).optional(), skipped:z.boolean().optional(), at: text(80), answeredAt:text(80).optional(),answerElapsedSeconds:z.number().int().min(0).max(43200).optional(),answerStartElapsedSeconds:z.number().int().min(0).max(43200).optional(),answerEndElapsedSeconds:z.number().int().min(0).max(43200).optional(),interviewerAction: z.enum(['ask','clarify','repeat','wait','probe','constraint_change','candidate_question','finish']).optional(), workSample: artifactSchema.optional(), questionWorkSampleReference:workSampleReferenceSchema.nullable().optional(), assessment: assessmentSchema.optional(), assessmentTarget:assessmentTargetSchema.optional(), assessmentEvaluator:assessmentEvaluatorSchema.optional() }).superRefine((turn,context)=>{if(turn.answerStartElapsedSeconds!==undefined&&turn.answerEndElapsedSeconds!==undefined&&turn.answerEndElapsedSeconds<turn.answerStartElapsedSeconds)context.addIssue({code:'custom',path:['answerEndElapsedSeconds'],message:'Answer end time cannot precede its start time.'});if(turn.skipped&&turn.answer===undefined)context.addIssue({code:'custom',path:['answer'],message:'A skipped question needs its explicit skip marker.'});});
const interviewerSettingsSchema=z.object({stage:z.enum(['screen','technical','behavioral','work_sample']),persona:z.enum(['supportive','neutral','probing']),pressure:z.enum(['relaxed','standard','timeboxed'])}).strict();
const learningTargetSchema=z.object({competencyId:text(100).min(1),title:text(300),observationId:text(200).min(1),sourceCheckId:text(100).min(1),attemptId:text(200).min(1),difficultyId:text(200).min(1)}).strict();
const rubricSnapshotSchema=z.object({version:z.literal('anchored-v1'),dimensions:z.array(z.object({id:text(120),label:text(300),anchors:z.array(z.object({level:z.union([z.literal(0),z.literal(1),z.literal(2),z.literal(3)]),description:text(1200)}).strict()).length(4)}).strict()).min(1).max(20)}).strict();
const roleContentSnapshotSchema=z.object({version:z.literal('role-content-snapshot-v1'),packs:z.array(z.object({id:text(100),packVersion:text(100),reviewedAt:text(80),contentHash:text(64).regex(/^[a-f0-9]{64}$/),competencies:z.array(z.object({id:text(120),competencyVersion:text(100),rubricVersion:text(100),stage:text(40),contentHash:text(64).regex(/^[a-f0-9]{64}$/),rubric:rubricSnapshotSchema.optional()}).strict()).max(100)}).strict()).max(20)}).strict();
const postCallReviewSchema=z.object({competencyId:text(160).optional(),id:text(100),requestId:text(100),sourceHash:text(64).regex(/^[a-f0-9]{64}$/),revision:text(64),status:z.enum(['not_requested','pending','failed','cancelled','complete','superseded']),provider:providerSchema,resolvedModel:text(200),evaluatorVersion:text(100),rubricVersion:text(100),groups:z.array(z.object({id:text(200),mainTurnId:text(100),candidateTurnIds:z.array(text(100)).max(1000),excluded:z.array(z.object({turnId:text(100),reason:text(1000)})).max(1000),status:z.enum(['not_assessed','assessed']),reason:text(3000).optional()})).max(1000),error:text(3000).optional(),startedAt:text(80).optional(),completedAt:text(80).optional()});
const interviewSchema = z.object({ practiceLanguage:z.object({locale:text(120),coverageVersion:z.literal('english-practice-v1')}).strict().optional(), targetPacket:targetPacketSnapshotSchema.optional(), textDrill:z.object({questionCount:z.number().int().min(1).max(10),targetVersion:text(64).regex(/^[a-f0-9]{64}$/),sourceSessionId:text(100).min(1).optional(),competencyId:text(100).optional(),difficultyId:text(200).optional()}).optional(), id: text(100).min(1), panelId:text(100).min(1).optional(), provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120), createdAt: text(80), updatedAt: text(80), status: z.enum(['active', 'completed']), settings:interviewerSettingsSchema.optional(),workSample:artifactSchema.optional(),learningTarget:learningTargetSchema.optional(),contentSnapshot:roleContentSnapshotSchema.optional(),elapsedSeconds: z.number().int().min(0).max(43200).optional(), draft: text(18000).optional(), turns: z.array(turnSchema).max(1000), integrity: z.array(z.object({ type: text(80), at: text(80), detail: text(1000).optional() })).max(1000), profileSnapshot: profileSchema, assessment: assessmentSchema.optional(), liveVoice: z.boolean().optional(), liveTranscriptMissing: z.boolean().optional(), postCallReview:postCallReviewSchema.optional(),transcriptSaved:z.boolean().optional(),recordingAvailability:z.enum(['unavailable','ready']).optional(),recap: savedInterviewRecapSchema.optional() }).refine(interview => interview.liveVoice || interview.turns.length > 0, { path: ['turns'], message: 'A guided interview needs an opening question.' });
function validatePacketInterview(interview:Interview):void {
  const snapshot=interview.targetPacket;
  const invalid=(message:string):never=>{throw Object.assign(new Error(message),{statusCode:400});};
  if(!snapshot){if(interview.turns.some(turn=>turn.questionSource?.kind==='candidate'))invalid('Candidate question provenance requires its saved target packet.');return;}
  validPacket(snapshot.packet);
  if(profileHash(interview.profileSnapshot)!==snapshot.profileHash||profileHash({...snapshot.packet.baseProfile,...snapshot.packet.overrides,interviewStages:snapshot.packet.stages})!==snapshot.profileHash)invalid('Target snapshot does not match the saved profile.');
  if(!interview.settings||!snapshot.packet.stages.includes(interview.settings.stage))invalid('Interview stage does not match the saved target packet.');
  if(snapshot.questionMode!=='adaptive'&&(interview.liveVoice||!snapshot.packet.questions.some(question=>question.enabled)))invalid('Candidate question mode does not match the saved interview.');
  const previous:Interview['turns']=[];
  for(const turn of interview.turns){
    const source=turn.questionSource;
    if(turn.returnOfTurnId){
      const original=previous.find(item=>item.id===turn.returnOfTurnId);
      if(!original||turn.question!==original.question||JSON.stringify(source)!==JSON.stringify(original.questionSource))invalid('Returned question does not match its original provenance.');
    }else{
      const expected=packetQuestion(snapshot,previous);
      if(expected){
        if(turn.question!==expected.text||source?.kind!=='candidate'||source.packetId!==expected.source.packetId||source.packetVersion!==expected.source.packetVersion||source.questionId!==expected.source.questionId)invalid('Candidate question does not match its saved packet provenance.');
      }else if(snapshot.questionMode==='candidate'||source?.kind!=='adaptive'||source.packetId!==undefined||source.packetVersion!==undefined||source.questionId!==undefined)invalid('Adaptive question does not match its saved packet provenance.');
    }
    if(source?.kind==='candidate'){
      const target=turn.assessmentTarget;
      if((target&&(target.competencyId!==`round:${interview.round}:candidate-authored`||target.difficultyId!=='candidate-authored:unvalidated'||target.exposure!=='repeated'||target.assistance!=='unknown'))||turn.assessment?.dimensionScores?.length||turn.originalAssessment?.dimensionScores?.length)invalid('Candidate questions cannot carry comparable competency evidence.');
    }
    previous.push(turn);
  }
}
function roleContentSnapshot(profile:Profile):NonNullable<Interview['contentSnapshot']>{
  return {version:'role-content-snapshot-v1',packs:selectRolePacks(profile).map(pack=>({id:pack.id,packVersion:pack.version,reviewedAt:pack.reviewedAt,contentHash:createHash('sha256').update(JSON.stringify(pack)).digest('hex'),competencies:pack.competencies.map(competency=>({id:competency.id,competencyVersion:competency.version,rubricVersion:competency.rubric.version,stage:competency.stage,contentHash:createHash('sha256').update(JSON.stringify(competency)).digest('hex'),rubric:structuredClone(competency.rubric)}))}))};
}
function roleCompetencyDifficulty(profile:Profile,competencyId:string,snapshot=roleContentSnapshot(profile)):string|undefined {
 const competency=snapshot.packs.flatMap(pack=>pack.competencies.map(item=>({pack,item}))).find(({item})=>item.id===competencyId);
 if(!competency)return undefined;
 const exp=`${profile.experience} ${profile.role}`.toLowerCase(),level=/\b(?:senior|staff|principal|lead|architect|expert|manager)\b/.test(exp)?'senior':/\b(?:intern|student|junior|entry|graduate|beginner|new to)\b/.test(exp)?'foundation':'applied';
 const versions=snapshot.packs.map(pack=>pack.packVersion).sort().join('+')||'unassigned-role-pack';
 return `${versions}:${level}:content:${createHash('sha256').update(JSON.stringify([competency.pack.contentHash,competency.item.contentHash])).digest('hex').slice(0,24)}`;
}
const taskSchema = z.object({ id: text(120).min(1), title: text(300), skill: text(300), instruction: text(4000), sourceUrl: z.string().url().max(2000).refine(value => /^https?:\/\//.test(value)).optional(), durationMinutes: z.number().int().min(1).max(240), completed: z.boolean(), dueAt: text(80), sessionId: text(100).optional(), answer: text(18000).optional(), source: z.enum(['coach','interview','diagnostic','library']).optional(),updatedAt:text(80).optional(),competencyId:text(100).optional(),prerequisiteIds:z.array(text(120)).max(12).optional(),targetObservationId:text(200).optional(),targetAttemptId:text(200).optional(),retestOfAttemptId:text(200).optional(),planState:z.enum(['active','deferred']).optional(),planReason:text(1200).optional() });
const coachMessageSchema = z.object({ id: text(100).min(1), role: z.enum(['user','assistant']), content: text(12000), at: text(80) });
const suggestionsSchema = profileSchema.pick({role:true,experience:true,employer:true,location:true,stack:true,markets:true,goal:true,gaps:true,projects:true,language:true,accommodations:true,interviewStages:true,targetDate:true,weeklyHours:true,dailyMinutes:true,studyDays:true}).partial().strict();
const suggestionSourcesSchema = z.record(z.string().min(1).max(100), z.array(text(1200)).max(4));
const coachStateSchema = z.object({ messages:z.array(coachMessageSchema).max(200), profileSuggestions:suggestionsSchema, profileSuggestionSources:suggestionSourcesSchema.optional(), generatedAt:text(80),teachingAction:z.string().max(100).optional(),planDecision:z.string().max(100).optional(),planReason:text(1200).optional() });
const taskChangeSchema=z.object({taskId:text(120).min(1),action:z.enum(['keep','modify','defer']),reason:text(1200).min(1),durationMinutes:z.number().int().min(5).max(120).optional(),instruction:text(4000).trim().min(1).optional()}).strict();
const coachResultSchema = z.object({reply:text(12000).trim().min(1),teachingAction:z.enum(['clarify','explain','worked_example','guided_attempt','hint','teach_back','independent_check','reflection']).optional(),planDecision:z.enum(['keep','append','modify','defer','replace']).optional(),planReason:text(1200).optional(),taskChanges:z.array(taskChangeSchema).max(12).optional(),profileSuggestions:suggestionsSchema,profileSuggestionSources:suggestionSourcesSchema.optional(),tasks:z.array(z.object({title:text(300).trim().min(1),skill:text(300).trim().min(1),instruction:text(4000).trim().min(1),durationMinutes:z.number().int().min(5).max(120),competencyId:text(100).optional(),prerequisiteIds:z.array(text(120)).max(12).optional()}).strict()).max(4)}).strict();
const coachReplaySchema=z.object({id:text(100).min(1),fingerprint:text(64),response:coachResultSchema.extend({tasks:z.array(taskSchema).max(50000),messages:z.array(coachMessageSchema).max(200),policyVersion:text(100).optional(),appliedChanges:z.array(taskChangeSchema).max(12).optional(),updatedProfile:profileSchema.optional()})});
const archiveSchema = z.object({ resumeRevisions:resumeRevisionStateSchema.optional(), targetPackets:targetPacketStateSchema.optional(), version: z.literal(1), profile: profileSchema, interviews: z.array(interviewSchema).max(10000), tasks: z.array(taskSchema).max(50000), coach:coachStateSchema.optional(), practice:practiceStateSchema.optional(),diagnostics:diagnosticStateSchema.optional(),learnerEvidence:learnerEvidenceBackupSchema.optional(),coachRequests:z.array(coachReplaySchema).max(200).optional(),panels:panelStateSchema.optional(),feedback:feedbackStateSchema.optional(),communication:communicationStateSchema.optional() });
const passphraseSchema = z.string().min(12).max(1024);
const encryptedBackupSchema = z.object({ version: z.literal(1), algorithm: z.literal('AES-256-GCM'), kdf: z.literal('scrypt'), salt: text(64), iv: text(64), tag: text(64), ciphertext: text(8 * 1024 * 1024) });
const notAssessed = (reason: string): Assessment => ({ status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason });
const normalizedCoachText=(value:string)=>value.toLocaleLowerCase('en-US').replace(/\s+/g,' ').trim();
function explicitGoalUpdate(message:string,goal:string,sources:string[]|undefined):boolean {
  const normalizedGoal=normalizedCoachText(goal);
  if(!normalizedGoal||!normalizedCoachText(message).includes(normalizedGoal))return false;
  const cited=sources?.some(source=>source.trim().length>0&&message.includes(source.trim())&&normalizedCoachText(source).includes(normalizedGoal));
  if(!cited)return false;
  const escapedGoal=goal.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/\s+/g,'\\s+');
  const goalMatch=new RegExp(escapedGoal,'i').exec(message);
  if(!goalMatch)return false;
  const valuePrefix=message.slice(Math.max(0,goalMatch.index-64),goalMatch.index);
  if(/\b(?:never|not|no longer|do\s+not|don't|doesn't|cannot|can't|won't|wouldn't|avoid|reject)\b(?:[^.!?;]{0,48})$/i.test(valuePrefix))return false;
  const update=/\b(?:my\s+)?(?:new\s+)?(?:goal|focus|priority|aim)\s*(?:is|:|=|now\s+is|has\s+(?:changed|shifted|updated)\s+to)\b|\b(?:please\s+)?(?:change|update|switch|shift|revise|replace|set|move)\s+(?:my\s+)?(?:learning\s+)?(?:goal|focus|priority|aim)\b|\b(?:let'?s|i\s+(?:want|need)\s+to)\s+focus\s+on\b/i.exec(message);
  if(!update)return false;
  const prefix=message.slice(Math.max(0,update.index-64),update.index);
  return !/\b(?:never|not|do\s+not|don't|doesn't|cannot|can't|won't|wouldn't|avoid)\b(?:[^.!?;]{0,36})$/i.test(prefix);
}
type GenerateInput = Parameters<typeof generateTurn>[0];
export interface AppOptions { store?: VaultStore; env?: NodeJS.ProcessEnv; generate?: (input: GenerateInput) => Promise<ModelResult>; coach?: typeof generateCoaching; recap?: typeof generateInterviewRecap; providerStatuses?: typeof getProviderStatuses; providerCheck?: typeof checkProvider; verifySupabaseToken?: (token: string) => Promise<VerifiedSupabaseIdentity | undefined>; staticRoot?: string | false }

function recapTranscript(interview: Interview) {
  const selected = interview.turns.filter(hasReviewableAnswer).slice(-8);
  const turns = selected.map(turn => ({
    turnId: turn.id, question: turn.question.slice(0, 800), answer: turn.answer!.slice(0, 2400),
    excerpted: turn.question.length > 800 || turn.answer!.length > 2400,
  }));
  const sourceHash = createHash('sha256').update(JSON.stringify(selected.map(turn => [turn.id, turn.question, turn.answer]))).digest('hex');
  return { turns, sourceHash };
}

/** Feedback is retained in the vault but withheld from an unfinished exam. */
function visibleInterview(interview: Interview): Interview {
  if (interview.mode !== 'exam' || interview.status !== 'active') return interview;
  const visible = structuredClone(interview);
  delete visible.assessment;
  visible.turns.forEach(turn => { delete turn.coachingExample; if (turn.assessment?.status === 'assessed') delete turn.assessment; });
  return visible;
}

export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const store = options.store ?? new VaultStore(resolve(env.INTERVIEW_DATA_DIR || '.data', 'vault.sqlite'), loadVaultKey(env));
  const app = Fastify({ logger: env.NODE_ENV !== 'test', bodyLimit: 8 * 1024 * 1024 });
  const liveVoice = new LiveVoiceEngine(env, () => app.log.warn('Local live voice worker stopped'));
  if (!isRemoteDeployment(env)) await app.register(fastifyWebsocket, {
    options: { maxPayload: LIVE_VOICE_WIRE_BYTES, handleProtocols: protocols => protocols.has(LIVE_VOICE_PROTOCOL) ? LIVE_VOICE_PROTOCOL : false },
  });
  configureLocalBoundary(app, env);
  configureAuth(app, store, env, options.verifySupabaseToken);
  const operations=createOperationsMonitor();
  await registerOperationsRoutes(app,operations);
  app.addHook('onResponse',async(request,reply)=>{if(request.ownerId&&request.routeOptions.url==='/api/speech/transcribe'&&reply.statusCode>=400)operations.note(request.ownerId,'media-failed');});
  const monitoredGenerate=async(owner:string,stage:string,input:GenerateInput)=>{try{return await operations.run(owner,stage,input.provider,input.model,signal=>(options.generate??generateTurn)({...input,signal,localEnv:env}),input.signal);}catch(error){if(input.turns.some(turn=>turn.answer)&&error instanceof ProviderError&&error.code!=='CANCELLED'&&error.code!=='BUSY')operations.note(owner,'failed-assessment');throw error;}};
  const monitoredCoach=(owner:string,input:Parameters<typeof generateCoaching>[0])=>operations.run(owner,'coaching',input.provider,input.model,signal=>(options.coach??generateCoaching)({...input,signal,localEnv:env}),input.signal);
  await registerPanelRoutes(app,store);
  await registerFeedbackRoutes(app,store);
  await registerCommunicationRoutes(app,store);
  await registerTargetPacketRoutes(app,store);
  await registerResumeRevisionRoutes(app,store);
  await registerLabRoutes(app, store);
  await registerNativeLabRoutes(app, store);
  await registerSpeechRoutes(app, () => speechStatus(env), env, () => liveVoice.capability, () => liveVoice.available(), store);
  await registerPracticeRoutes(app,store);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ProviderError) return reply.code(error.code === 'BUSY' ? 429 : error.code === 'INVALID_MODEL' ? 400 : 503).send({ error:error.message, code:error.code });
    if (error instanceof ZodError) return reply.code(400).send({ error: 'Invalid request.', issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
    const failure = error as Error & { statusCode?: number };
    const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode < 500 ? failure.statusCode : 500;
    if (status === 500) app.log.error({ code:'COMPANION_REQUEST_FAILED' }, 'Companion request failed');
    return reply.code(status).send({ error: status === 500 ? 'The local companion could not complete this request.' : failure.message });
  });
  const profileFor = (owner:string):Profile => {
    const saved=store.get<Profile>(owner,'profile','main');
    // Fingerprint of the exact, unconfirmed profile bundled before adaptive onboarding.
    // Any customization or explicit confirmation keeps the user's record intact.
    const untouchedLegacy=saved&&!saved.confirmed&&createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(saved).sort(([a],[b])=>a.localeCompare(b))))).digest('hex')==='4f853cb5c601c3da5cf0b5b00076953537a9f44f29153795e44e7e79f75b8cdc';
    if (untouchedLegacy) store.delete(owner, 'profile', 'main');
    return saved&&!untouchedLegacy?saved:structuredClone(defaultProfile);
  };
  const tasksFor = (owner: string) => {
    // Remove only untouched tasks automatically assigned by the old curriculum seed.
    // Completed exercises and anything containing user work are retained.
    if (!store.get<boolean>(owner,'meta','adaptiveTasksV1')) store.transaction(() => {
      for (const task of store.list<LearningTask>(owner,'tasks')) {
        const exercise=curriculum.find(item=>item.id===task.id);
        if (exercise && !task.source && !task.completed && !task.answer && task.instruction===`${exercise.prompt}\n\nDeliverable: ${exercise.deliverable}`) store.delete(owner,'tasks',task.id);
      }
      store.put(owner,'meta','adaptiveTasksV1',true);
    });
    return store.list<LearningTask>(owner,'tasks');
  };
  const coachFor = (owner:string) => store.get<z.infer<typeof coachStateSchema>>(owner,'coach','main') ?? {messages:[] as CoachMessage[],profileSuggestions:{},generatedAt:''};
  const getInterview = (owner: string, id: string) => store.get<Interview>(owner, 'interviews', id);
  const endNativeCall = isRemoteDeployment(env) ? undefined : registerLiveInterview(app, liveVoice, getInterview,
    (owner, interview) => store.put(owner, 'interviews', interview.id, interview),
    (owner, id) => !busy.has(`${owner}:import`) && !busy.has(`${owner}:${id}`),
    (owner, interview) => {
      const memory = memoryFor(owner);
      return { learnerMemory: memory.goalFingerprint === goalFingerprint(interview.profileSnapshot) ? memory : undefined,
        recentHistory: recentInterviewHistory(interview.profileSnapshot, evidenceInterviews(owner), interview.id),
        currentTurns: projectInterview(owner, interview).turns };
    });
  const endCandidateActivity = isRemoteDeployment(env) ? undefined : registerCandidateActivity(app, new CandidateActivity(env), getInterview);
  const endLiveCall = endNativeCall ? async (owner: string, id?: string, keep = true) => {
    endCandidateActivity?.(owner, id);
    await endNativeCall(owner, id, keep);
  } : undefined;
  if (!options.store) app.addHook('onClose', async () => store.close());
  const projectInterview = (owner:string,session:Interview):Interview => {
    const corrections=store.list<{id:string;interviewId:string;turnId:string;text:string;invalidatesAssessment:boolean}>(owner,'corrections').filter(item=>item.interviewId===session.id&&item.invalidatesAssessment);
    const projected=corrections.length?{...session,turns:session.turns.map(turn=>{const correction=corrections.find(item=>item.turnId===turn.id);return correction&&(turn.correctionId!==correction.id||turn.answer!==correction.text)?{...turn,originalAnswer:turn.originalAnswer??turn.answer,originalAssessment:turn.originalAssessment??turn.assessment,correctionId:correction.id,answer:correction.text,assessment:notAssessed('Transcript corrected. The original assessment does not assess the corrected wording.')}:turn;})}:session;
    if (corrections.length) projected.assessment = summarizeInterview(projected);
    if (projected.recap) {
      const { turns, sourceHash } = recapTranscript(projected);
      const { recap } = projected;
      if (projected.status !== 'completed' || recap.sourceHash !== sourceHash || !turns.some(turn => turn.turnId === recap.turnId && turn.answer.includes(recap.quote))) {
        return { ...projected, recap: undefined };
      }
    }
    return projectPostCallReview(projected);
  };
  const evidenceInterviews = (owner:string) => store.list<Interview>(owner,'interviews').map(session=>projectInterview(owner,session));
  const coachRequestsFor=(owner:string)=>(store.get<string[]>(owner,'meta','coachRequestKeys')??[]).slice(-200).flatMap(id=>{const saved=store.get<{fingerprint:string;response:unknown}>(owner,'coach-requests',id);return saved?[{id,...saved}]:[];});
  const memoryFor=(owner:string)=>({...buildLearnerMemory(profileFor(owner),evidenceInterviews(owner),16,exportDiagnosticState(store,owner).checks,exportLearnerEvidence(store,owner),store.list<LearningTask>(owner,'tasks')),learnerState:rebuildLearnerState(store,owner)});
  const learningTargetFor=(owner:string,memory:ReturnType<typeof memoryFor>,requestedId?:string,eligibleCompetencyIds?:string[]):Interview['learningTarget']=>{
    const profile=profileFor(owner),competencies=selectRolePacks(profile).flatMap(pack=>pack.competencies),evidence=exportLearnerEvidence(store,owner);
    for(const item of [...memory.observations].sort((a,b)=>b.at.localeCompare(a.at)||Number(Boolean(b.source.artifactId))-Number(Boolean(a.source.artifactId)))){
      if(requestedId&&item.source.observationId!==requestedId)continue;
      if(eligibleCompetencyIds&&!eligibleCompetencyIds.includes(item.competencyId))continue;
      if(!item.source.checkId||!item.source.observationId||!memory.unresolved.some(gap=>gap.sourceId===item.id))continue;
      const competency=competencies.find(value=>value.id===item.competencyId),observation=evidence.observations.find(value=>value.id===item.source.observationId);
      if(competency&&observation?.attemptId&&observation.identity.difficultyId===roleCompetencyDifficulty(profileFor(owner),competency.id)&&observation.evaluation.status==='assessed'&&observation.evaluation.outcome==='not-demonstrated')return {competencyId:competency.id,title:competency.title,observationId:observation.id,sourceCheckId:item.source.checkId,attemptId:observation.attemptId,difficultyId:observation.identity.difficultyId};
    }
  };
  const targetContext=(profile:Profile,target:{competencyId?:string}|undefined,mode:Interview['mode'],snapshot?:Interview['contentSnapshot'],allowCurrent=true)=>{
    const competency=target?(snapshot?snapshot.packs.flatMap(pack=>pack.competencies).find(item=>item.id===target.competencyId&&item.rubric):allowCurrent?selectRolePacks(profile).flatMap(pack=>pack.competencies).find(item=>item.id===target.competencyId):undefined):undefined;
    return competency?.rubric?{purpose:'targeted-interview',competencyId:competency.id,rubric:competency.rubric,assistance:mode==='exam'?'none':'unknown'}:undefined;
  };
  const busy = new Set<string>();
  const controllers = new Map<string, AbortController>();
  const liveBridge = registerLiveMediaRoutes(app, store, {
    cancelInterview: (ownerId, interviewId) => { controllers.get(`${ownerId}:${interviewId}`)?.abort(); },
  });
  await registerDiagnosticRoutes(app,store,{generate:(input,owner)=>monitoredGenerate(owner,'diagnostic',input),busy,controllers});
  app.addHook('preClose', async () => { controllers.forEach(controller => controller.abort()); });
  const exerciseTasks = (owner: string, interview: Interview,onlyTurnId?:string) => {
    const assessed = interview.turns.filter(turn => (!onlyTurnId||turn.id===onlyTurnId)&&turn.assessment?.status === 'assessed' && turn.assessment.nextExercise.trim());
    if (!assessed.length || (interview.mode === 'exam' && interview.status === 'active')) return;
    tasksFor(owner);
    const observations=exportLearnerEvidence(store,owner).observations;
    const supersededIds=new Set(observations.flatMap(item=>item.supersedesObservationIds??[]));
    assessed.forEach(turn => {
      const baseId = `exercise-${turn.id}`;
      const existing=store.get<LearningTask>(owner,'tasks',baseId);
      const observation=observations.find(item=>!supersededIds.has(item.id)&&item.sourceIds.includes(interview.id)&&item.sourceIds.includes(turn.id)&&item.candidateResponse===turn.answer&&item.evaluation.status==='assessed'&&selectRolePacks(interview.profileSnapshot).some(pack=>pack.competencies.some(competency=>competency.id===item.identity.competencyId)));
      const linked=observation?.attemptId?{competencyId:observation.identity.competencyId,targetObservationId:observation.id,targetAttemptId:observation.attemptId}:{};
      const instruction=turn.assessment!.nextExercise;
      if(existing&&existing.instruction===instruction&&existing.targetObservationId===linked.targetObservationId&&existing.targetAttemptId===linked.targetAttemptId)return;
      // Repoint only untouched generated work. Saved answers and artifact revisions
      // retain the exact evidence they were created against.
      const hasWork=existing&&(existing.completed||Boolean(existing.answer)||store.list<{taskId:string}>(owner,'artifacts').some(artifact=>artifact.taskId===baseId));
      const id=hasWork?`${baseId}-${createHash('sha256').update(JSON.stringify([turn.answer,instruction,linked])).digest('hex').slice(0,16)}`:baseId;
      if(hasWork&&store.get(owner,'tasks',id))return;
      if(existing&&!hasWork){store.put(owner,'tasks',id,{...existing,instruction,competencyId:linked.competencyId,targetObservationId:linked.targetObservationId,targetAttemptId:linked.targetAttemptId});return;}
      const task: LearningTask = { id, title: `${rounds[interview.round].title}: next exercise`, skill: rounds[interview.round].skills[0]!, instruction: turn.assessment!.nextExercise, durationMinutes: 20, completed: false, dueAt: new Date().toISOString(), sessionId: interview.id, source:'interview', ...linked };
      store.put(owner, 'tasks', id, task);
    });
  };
  const persistInterviewEvidence = (owner: string, interview: Interview, turn: Interview['turns'][number]) => {
    if (!turn.answer||turn.skipped||isConversationTurn(turn)) return;
    const assessment = turn.assessment;
    const quote = assessment?.status === 'assessed' ? assessment.evidence.find(item => item.quote.length >= 3 && turn.answer!.includes(item.quote))?.quote ?? '' : '';
    const evaluation = assessment?.status === 'assessed'
      ? { status: 'assessed' as const, outcome: (assessment.score ?? 0) >= 75 ? 'demonstrated' as const : (assessment.score ?? 0) < 60 ? 'not-demonstrated' as const : 'inconclusive' as const, evaluator: turn.assessmentEvaluator?.evaluator ?? 'unresolved-evaluator', modelVersion: turn.assessmentEvaluator?.modelVersion ?? 'unresolved-default', rubricVersion: assessment.rubricVersion || 'unresolved-rubric' }
      : { status: 'not-assessed' as const, reason: assessment?.reason ?? 'No supported assessment was returned.' };
    const identity = turn.assessmentTarget ? {competencyId:turn.assessmentTarget.competencyId,itemId:turn.assessmentTarget.itemId,difficultyId:turn.assessmentTarget.difficultyId} : { competencyId: interview.learningTarget?.competencyId ?? interview.textDrill?.competencyId ?? `round:${interview.round}`, itemId: `interview-item-${createHash('sha256').update(turn.question).digest('hex').slice(0, 32)}`, difficultyId: interview.learningTarget?.difficultyId ?? interview.textDrill?.difficultyId ?? `${interview.round}:${interview.profileSnapshot.experience.trim().toLowerCase().slice(0, 80) || 'unspecified'}` };
    const group = `interview:${interview.id}`;
    const uncertainty=turn.answerStartElapsedSeconds!==undefined||turn.answerEndElapsedSeconds!==undefined
      ? 'high' as const
      : assessment?.status==='assessed'&&assessment.confidence==='high'?'none' as const
        : assessment?.status==='assessed'&&assessment.confidence==='medium'?'low' as const:'medium' as const;
    const answerKey = createHash('sha256').update(JSON.stringify([turn.answer, evaluation, uncertainty, interview.postCallReview?.status==='complete'?interview.postCallReview.id:undefined])).digest('hex').slice(0, 48);
    const attempt = appendLearnerAttempt(store, owner, { idempotencyKey: `interview-attempt:${interview.id}:${turn.id}:${answerKey}`, assessmentGroupId: group, identity, sourceKind: 'candidate-answer', sourceIds: [interview.id, turn.id], candidateResponse: turn.answer, candidateQuote: quote, exposure:turn.assessmentTarget?.exposure??'unknown', assistance: interview.mode === 'exam' && interview.integrity.length === 0 ? 'none' : 'unknown', uncertainty, evaluation, ...(interview.learningTarget?{targetObservationId:interview.learningTarget.observationId,...(interview.mode==='exam'?{retestOfAttemptId:interview.learningTarget.attemptId,remediationType:'retest' as const}:{remediationType:'guided-practice' as const})}:{}), at: turn.at });
    const old = store.list<any>(owner, 'learner-observations').filter(item => item.attemptId !== attempt.id && item.sourceIds.includes(turn.id) && item.identity.competencyId === identity.competencyId && item.identity.itemId === identity.itemId && item.identity.difficultyId === identity.difficultyId).map(item => item.id);
    const observation = appendLearnerObservation(store, owner, { idempotencyKey: `interview-observation:${attempt.id}`, assessmentGroupId: group, identity, sourceKind: 'candidate-answer', sourceIds: [interview.id, turn.id], candidateResponse: turn.answer, candidateQuote: quote, exposure:turn.assessmentTarget?.exposure??'unknown', assistance: attempt.assistance, uncertainty, evaluation, attemptId: attempt.id, ...(old.length ? { supersedesObservationIds: old } : {}), at: turn.at });
    return { attempt, observation };
  };
  const visibleTasks = (owner: string) => tasksFor(owner).filter(task => {
    const session = task.sessionId ? getInterview(owner, task.sessionId) : undefined;
    return !session || session.mode !== 'exam' || session.status === 'completed';
  }).sort((a, b) => Number(Boolean(b.sessionId)) - Number(Boolean(a.sessionId)) || a.dueAt.localeCompare(b.dueAt));
  app.addHook('onRequest', async (request, reply) => {
    if (request.ownerId && busy.has(`${request.ownerId}:import`) && !['GET', 'HEAD'].includes(request.method)) return reply.code(409).send({ error: 'Wait for the backup import to finish.' });
  });
  app.get('/api/health', async () => ({ ok: true, storage: 'AES-256-GCM / SQLite', host: isRemoteDeployment(env) ? 'remote' : 'loopback', deployment: isRemoteDeployment(env) ? 'remote' : 'local' }));
  app.get('/api/profile', async request => profileFor(request.ownerId));
  app.get('/api/learner-evidence',async request=>({backup:exportLearnerEvidence(store,request.ownerId),state:rebuildLearnerState(store,request.ownerId)}));
  app.put('/api/profile', async request => {
    const profile=profileUpdateSchema.parse(request.body);
    store.transaction(()=>{store.put(request.ownerId,'profile','main',profile);if(profile.confirmed){const coach=coachFor(request.ownerId);store.put(request.ownerId,'coach','main',{...coach,profileSuggestions:{},profileSuggestionSources:{}});}});
    return profile;
  });
  app.post('/api/feedback/reflections/:id/apply-goal',async(request,reply)=>{
    const input=z.object({consent:z.literal(true),reflectionUpdatedAt:z.iso.datetime(),reflectionGoal:text(3000).trim().min(1),expectedGoal:text(3000)}).strict().parse(request.body);
    const {id}=z.object({id:text(100).trim().min(1)}).parse(request.params);
    const reflection=store.get<CandidateReflection>(request.ownerId,'candidate-reflections',id);
    if(!reflection)return reply.code(404).send({error:'Reflection not found.'});
    const current=profileFor(request.ownerId);
    if(reflection.updatedAt!==input.reflectionUpdatedAt||reflection.goals!==input.reflectionGoal||current.goal!==input.expectedGoal)return reply.code(409).send({error:'Your reflection or profile goal changed. Review the current goal before applying it.'});
    if(!current.confirmed)return reply.code(409).send({error:'Confirm your profile before replacing its goal.'});
    const profile=profileUpdateSchema.parse({...current,goal:reflection.goals});
    store.transaction(()=>{
      store.put(request.ownerId,'profile','main',profile);
      const coach=coachFor(request.ownerId);
      store.put(request.ownerId,'coach','main',{...coach,profileSuggestions:{},profileSuggestionSources:{}});
    });
    return {profile,reflection};
  });
  app.get('/api/learning-plan', async request => {
    const {targetPacketId,expectedVersion}=z.object({targetPacketId:z.uuid().optional(),expectedVersion:z.coerce.number().int().positive().optional()}).parse(request.query);
    if(Boolean(targetPacketId)!==Boolean(expectedVersion))throw Object.assign(new Error('Choose a target and its reviewed revision together.'),{statusCode:400});
    if(targetPacketId){
      const current=profileFor(request.ownerId),resolved=resolvePacket(store,request.ownerId,targetPacketId,expectedVersion!,current,'adaptive'),fingerprint=goalFingerprint(resolved.profile);
      const allInterviews=evidenceInterviews(request.ownerId),interviews=allInterviews.filter(interview=>goalFingerprint(interview.profileSnapshot)===fingerprint);
      const tasks=targetPlanTasks(visibleTasks(request.ownerId),allInterviews,exportDiagnosticState(store,request.ownerId).checks,fingerprint);
      return {...buildLearningPlan(resolved.profile,interviews,tasks,new Date(),packetReference(resolved.snapshot)),memory:buildLearnerMemory(resolved.profile,interviews),coachMessages:[],profileSuggestions:{},profileSuggestionSources:{},targetPlanNote:'Read-only plan for this reviewed target revision. Incompatible work is preserved in your general workspace; changing targets does not regenerate or delete tasks.'};
    }
    const coach=coachFor(request.ownerId);
    return {...buildLearningPlan(profileFor(request.ownerId),evidenceInterviews(request.ownerId),visibleTasks(request.ownerId)),memory:memoryFor(request.ownerId),diagnostic:diagnosticView(store,request.ownerId,profileFor(request.ownerId)),teachingAction:coach.teachingAction,planDecision:coach.planDecision,planReason:coach.planReason,coachMessages:coach.messages,profileSuggestions:coach.profileSuggestions,profileSuggestionSources:coach.profileSuggestionSources,generatedAt:coach.generatedAt||undefined};
  });
  app.post('/api/coach',async(request,reply)=>{
    const input=z.object({provider:providerSchema,model:text(200).optional(),message:text(12000).trim().min(1),requestId:text(100).min(1).optional()}).parse(request.body);
    if(store.list<Interview>(request.ownerId,'interviews').some(session=>session.mode==='exam'&&session.status==='active'))return reply.code(409).send({error:'Complete your active exam before opening teaching hints or tutor feedback.'});
    const owner=request.ownerId,lock=`${owner}:coach`;
    const requestFingerprint=createHash('sha256').update(JSON.stringify({provider:input.provider,model:input.model,message:input.message})).digest('hex');
    if(input.requestId){const cached=store.get<{fingerprint:string;response:unknown}>(owner,'coach-requests',input.requestId);if(cached){if(cached.fingerprint!==requestFingerprint)return reply.code(409).send({error:'Request key was already used for another message.'});return cached.response;}}
    if(busy.has(lock))return reply.code(409).send({error:'Your tutor is still responding. Wait before sending another message.'});
    busy.add(lock);
    const controller=new AbortController();controllers.set(lock,controller);
    const timeout=setTimeout(()=>controller.abort(),120000);
    try {
      const profile=profileFor(owner),state=coachFor(owner),taskSnapshot=JSON.stringify(visibleTasks(owner)),evidenceSnapshot=JSON.stringify({interviews:evidenceInterviews(owner),checks:exportDiagnosticState(store,owner).checks}),practice=exportPracticeState(store,owner);
      const practiceSnapshot=JSON.stringify(practice);
      const artifacts=[...practice.artifacts].sort((a,b)=>Number(b.checks.some(check=>check.codeHash===b.contentHash&&check.results.some(result=>!result.passed)))-Number(a.checks.some(check=>check.codeHash===a.contentHash&&check.results.some(result=>!result.passed)))||b.createdAt.localeCompare(a.createdAt)).slice(0,6);
      const raw=await monitoredCoach(owner,{...input,profile,messages:state.messages.slice(-24).map(({role,content})=>({role,content})),memory:memoryFor(owner),interviews:evidenceInterviews(owner).filter(session=>session.status==='completed').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,6).map(session=>({round:session.round,assessment:session.assessment,answers:session.turns.filter(turn=>turn.answer!==undefined).slice(-6).map(turn=>({question:turn.question,answer:turn.answer!}))})),tasks:visibleTasks(owner).sort((a,b)=>Number(Boolean(b.answer))-Number(Boolean(a.answer))||(b.updatedAt??b.dueAt).localeCompare(a.updatedAt??a.dueAt)).slice(0,40),artifacts,stories:practice.stories.filter(story=>story.confirmed&&story.useInPractice&&(!story.targetReference||story.targetReference.goalFingerprint===goalFingerprint(profile))).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,8),signal:controller.signal});
      if(controller.signal.aborted)throw new ProviderError('CANCELLED','Your tutor request was cancelled. Try again.');
      if(JSON.stringify(profileFor(owner))!==JSON.stringify(profile))return reply.code(409).send({error:'Your profile changed while the tutor was responding. Send your message again to use the updated profile.'});
      if(JSON.stringify({interviews:evidenceInterviews(owner),checks:exportDiagnosticState(store,owner).checks})!==evidenceSnapshot)return reply.code(409).send({error:'Your evidence changed while the tutor was responding. Send your message again to use current evidence.'});
      if(JSON.stringify(visibleTasks(owner))!==taskSnapshot)return reply.code(409).send({error:'Your saved work changed while the tutor was responding. Send your message again; your work is safe.'});
      if(JSON.stringify(exportPracticeState(store,owner))!==practiceSnapshot)return reply.code(409).send({error:'Your saved artifacts, checks or stories changed while the tutor was responding. Send your message again; your work is safe.'});
      const result=coachResultSchema.safeParse(raw);
      if(!result.success)throw new ProviderError('INVALID_RESPONSE','The tutor returned an invalid learning plan. No conversation or tasks were changed; try again.');
      const at=new Date().toISOString();
      const requestedDecision=result.data.planDecision??(result.data.tasks.length?'append':'keep');
      const directPlanRequest=input.message.trim().split(/[\n]/)[0]!.trim();
      const directChange=/^(?:please\s+)?(?:replace|revise|reset|redo|change|rework|adapt|modify|defer)\s+(?:my|the)\s+(?:learning\s+)?(?:plan|queue|tasks?|assignments?)\b/i.test(directPlanRequest)&&!/(?:[\"“”]|\b(?:not|never|don.t|do not|avoid|quote|said|document|cv|resume)\b)/i.test(directPlanRequest);
      const decision=['replace','modify','defer'].includes(requestedDecision)&&!directChange?'keep':requestedDecision;
      const planReason=decision!==requestedDecision?'The queue was kept because revising existing assignments requires your direct request.':result.data.planReason;
      const wantsReplace=decision==='replace'&&/^(?:please\s+)?(?:replace|revise|reset|redo|change|rework)\s+(?:my|the)\s+(?:learning\s+)?(?:plan|queue|tasks?|assignments?)\b/i.test(directPlanRequest)&&!/(?:[\"“”]|\b(?:not|never|don.t|do not|avoid|quote|said|document|cv|resume)\b)/i.test(directPlanRequest);
      const proposed = decision==='keep'||decision==='defer'?[]:result.data.tasks;
      const existing = tasksFor(owner);
      const allowedCompetencies=new Set(selectRolePacks(profile).flatMap(pack=>pack.competencies.map(item=>item.id)));
      if(result.data.tasks.some(task=>(task.competencyId&&!allowedCompetencies.has(task.competencyId))||task.prerequisiteIds?.some(id=>!existing.some(item=>item.id===id&&(!wantsReplace||item.source!=='coach'||item.completed||Boolean(item.answer))))))throw new ProviderError('INVALID_RESPONSE','The tutor proposed an unknown competency or prerequisite. Your queue was not changed.');
      const changes=directChange?(result.data.taskChanges??[]):[];
      if(changes.some(change=>!visibleTasks(owner).some(task=>task.id===change.taskId)))throw new ProviderError('INVALID_RESPONSE','The tutor referred to an unknown assignment. Your queue was not changed.');
      const appliedChanges=changes.filter(change=>{const old=existing.find(task=>task.id===change.taskId)!;return !old.completed&&!old.answer;});
      const identity = (task: {title:string;skill:string;instruction:string}) => `${task.title}\u0000${task.skill}\u0000${task.instruction}`;
      const existingIdentities = new Set(existing.map(identity));
      const tasks:LearningTask[]=[];
      if (wantsReplace) {
        existingIdentities.clear();
        for(const old of existing.filter(task=>task.completed||Boolean(task.answer)))existingIdentities.add(identity(old));
      }
      for (const task of proposed) {
        if (existingIdentities.has(identity(task))) continue;
        existingIdentities.add(identity(task));
        tasks.push({...task,id:`coach-${randomUUID()}`,completed:false,dueAt:at,updatedAt:at,source:'coach'});
      }
      const messages:CoachMessage[]=[...state.messages,{id:randomUUID(),role:'user' as const,content:input.message,at},{id:randomUUID(),role:'assistant' as const,content:result.data.reply,at}].slice(-200);
      let updatedProfile:Profile|undefined;
      let profileSuggestions=result.data.profileSuggestions;
      let profileSuggestionSources=result.data.profileSuggestionSources;
      const suggestedGoal=profileSuggestions.goal;
      if(profile.confirmed&&suggestedGoal&&explicitGoalUpdate(input.message,suggestedGoal,profileSuggestionSources?.goal)&&normalizedCoachText(suggestedGoal)!==normalizedCoachText(profile.goal)){
        const parsedProfile=profileUpdateSchema.safeParse({...profile,goal:suggestedGoal.trim()});
        if(parsedProfile.success){
          updatedProfile=parsedProfile.data;
          profileSuggestions={...profileSuggestions};delete profileSuggestions.goal;
          if(profileSuggestionSources?.goal){profileSuggestionSources={...profileSuggestionSources};delete profileSuggestionSources.goal;}
        }
      }
      store.transaction(()=>{
        if(wantsReplace)for(const old of existing)if(old.source==='coach'&&!old.completed&&!old.answer)store.delete(owner,'tasks',old.id);
        if (!wantsReplace && result.data.planDecision === 'keep') {
          // Keep the saved queue intact for explanations and clarifications.
          tasks.splice(0, tasks.length);
        }
        appliedChanges.forEach(change=>{const old=existing.find(task=>task.id===change.taskId)!;if(wantsReplace&&!old.completed&&!old.answer&&old.source==='coach')return;store.put(owner,'tasks',old.id,{...old,...(change.action==='modify'?{instruction:change.instruction??old.instruction,durationMinutes:change.durationMinutes??old.durationMinutes,planState:'active'}:change.action==='defer'?{planState:'deferred'}:{}),planReason:change.reason,updatedAt:at});});
        tasks.forEach(task=>{if(!store.get(owner,'tasks',task.id))store.put(owner,'tasks',task.id,task);});
        if(updatedProfile)store.put(owner,'profile','main',updatedProfile);
        store.put(owner,'coach','main',{messages,profileSuggestions,profileSuggestionSources,generatedAt:at,teachingAction:result.data.teachingAction,planDecision:decision,planReason});
        if(input.requestId){const response={...result.data,profileSuggestions,profileSuggestionSources,...(updatedProfile?{updatedProfile}:{}),planDecision:decision,planReason,tasks:visibleTasks(owner),messages,policyVersion:'tutor-policy-v1',appliedChanges};store.put(owner,'coach-requests',input.requestId,{fingerprint:requestFingerprint,response});const keys=store.get<string[]>(owner,'meta','coachRequestKeys')??[];keys.push(input.requestId);while(keys.length>200){const expired=keys.shift();if(expired)store.delete(owner,'coach-requests',expired);}store.put(owner,'meta','coachRequestKeys',keys);}
      });
      if(tasks.length||appliedChanges.some(change=>change.action!=='keep'))operations.note(owner,'plan-changed');
      const response={...result.data,profileSuggestions,profileSuggestionSources,...(updatedProfile?{updatedProfile}:{}),planDecision:decision,planReason,tasks:visibleTasks(owner),messages,policyVersion:'tutor-policy-v1',appliedChanges};
      return response;
    }finally{clearTimeout(timeout);busy.delete(lock);controllers.delete(lock);}
  });
  app.addHook('preHandler',async(request,reply)=>{if(isRemoteDeployment(env)&&((request.params as {id?:string})?.id==='local'&&request.routeOptions.url==='/api/providers/:id/check'||(request.body as {provider?:string})?.provider==='local'))return reply.code(404).send({error:'Not found'});});
  const localOnly = async (_request: unknown, reply: import('fastify').FastifyReply) => { if (isRemoteDeployment(env)) return reply.code(404).send({error:'Not found'}); };
  app.get('/api/local-models', {preHandler:localOnly}, () => localModels.status(env));
  app.get('/api/local-models/setup', {preHandler:localOnly}, () => localModels.status(env));
  app.post('/api/local-models/setup', {preHandler:localOnly}, async (request,reply) => {
    const {modelId}=z.object({modelId:z.literal('qwen3:8b')}).strict().parse(request.body);
    return reply.code(202).send(await localModels.setup(modelId,env));
  });
  app.delete('/api/local-models/setup', {preHandler:localOnly}, () => localModels.cancel(env));
  app.addHook('onClose',async()=>localModels.close());
  app.get('/api/providers', async () => (options.providerStatuses ?? getProviderStatuses)(env));
  app.post('/api/providers/:id/check', async request => (options.providerCheck ?? checkProvider)(providerSchema.parse((request.params as { id: string }).id), env));
  app.get('/api/interviews', async request => store.list<Interview>(request.ownerId, 'interviews').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(session=>visibleInterview(projectInterview(request.ownerId,session))));
  const discardInterview=async(ownerId:string,id:string,reply:FastifyReply)=>{
    const interview=getInterview(ownerId,id);if(!interview)return reply.code(404).send({error:'Interview not found.'});
    if(busy.has(`${ownerId}:${id}`))return reply.code(409).send({error:'Wait for the current answer assessment before discarding this interview.'});
    const linkedPanels=exportPanelState(store,ownerId).loops.filter(panel=>panel.activeSessionId===id||panel.completedStages.some(stage=>stage.sessionId===id));
    if(linkedPanels.some(panel=>panel.completedStages.some(stage=>stage.sessionId===id))||(interview.status==='completed'&&linkedPanels.length))return reply.code(409).send({error:'This completed interview is part of a panel. Keep it to preserve panel progress and evidence.'});
    if (interview.liveVoice) {
      const lock = `${ownerId}:${id}`;
      busy.add(lock);
      try { await endLiveCall?.(ownerId, id, false); }
      finally { busy.delete(lock); }
    }
    store.transaction(()=>{
      for(const panel of linkedPanels){const {activeSessionId:_active,...unbound}=panel;store.put(ownerId,'panels',panel.id,unbound);}
      for(const task of store.list<LearningTask>(ownerId,'tasks'))if(task.sessionId===id)store.delete(ownerId,'tasks',task.id);
      for(const attempt of store.list<any>(ownerId,'learner-attempts'))if(attempt.sourceIds?.includes(id))store.delete(ownerId,'learner-attempts',attempt.id);
      for(const observation of store.list<any>(ownerId,'learner-observations'))if(observation.sourceIds?.includes(id))store.delete(ownerId,'learner-observations',observation.id);
      store.delete(ownerId,'interviews',id);
    });
    await liveBridge.closeInterviewSession(ownerId, id, 'interview deleted');
    rebuildLearnerState(store,ownerId);return {ok:true};
  };
  app.delete('/api/interviews/:id',async(request,reply)=>discardInterview(request.ownerId,(request.params as {id:string}).id,reply));
  // A POST alias supports hosts that do not forward DELETE requests to the app.
  app.post('/api/interviews/:id/discard',async(request,reply)=>discardInterview(request.ownerId,(request.params as {id:string}).id,reply));
  app.post('/api/interviews', async (request,reply) => {
    const input = z.object({ provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120),settings:interviewerSettingsSchema.optional(),artifactId:text(100).optional(),panelId:text(100).trim().min(1).optional(), liveVoice: z.boolean().optional(), targetPacketId:z.uuid().optional(),expectedVersion:z.number().int().positive().optional(),questionMode:z.enum(['adaptive','mixed','candidate']).default('adaptive'),targetSessionId:text(100).trim().min(1).optional(), textDrill:z.object({questionCount:z.number().int().min(1).max(10).default(5)}).optional() }).parse(request.body);
    if(Boolean(input.targetPacketId)!==Boolean(input.expectedVersion))return reply.code(400).send({error:'Select a packet and its reviewed expected version together.'});
    if(input.targetPacketId&&input.targetSessionId)return reply.code(400).send({error:'Choose a named packet or a saved session target.'});
    if(input.questionMode!=='adaptive'&&!input.targetPacketId)return reply.code(400).send({error:'Candidate questions require a reviewed target packet.'});
    if(input.liveVoice&&input.questionMode!=='adaptive')return reply.code(409).send({error:'Candidate question selection currently uses guided voice or text. Choose adaptive questions for a native call.'});
    if(input.textDrill&&(input.liveVoice===true||input.panelId))return reply.code(400).send({error:'Quick text drills cannot use live voice or panel mode.'});
    if(input.targetSessionId&&!input.textDrill)return reply.code(400).send({error:'Saved targets are available only for quick text drills.'});
    const currentProfile=profileFor(request.ownerId);
    if (!currentProfile.confirmed) throw Object.assign(new Error('Confirm your profile before starting an interview.'), { statusCode: 409 });
    const sourceSession=input.targetSessionId?getInterview(request.ownerId,input.targetSessionId):undefined;
    if(input.targetSessionId&&!sourceSession)return reply.code(404).send({error:'Saved target interview not found.'});
    if(sourceSession&&!sourceSession.textDrill)return reply.code(409).send({error:'Choose a saved quick text drill target.'});
    const resolvedPacket=input.targetPacketId?resolvePacket(store,request.ownerId,input.targetPacketId,input.expectedVersion!,currentProfile,input.questionMode):undefined;
    const targetPacket=resolvedPacket?.snapshot??sourceSession?.targetPacket;
    const profile=resolvedPacket?.profile??(sourceSession?structuredClone(sourceSession.profileSnapshot):currentProfile);
    const currentProfileHash=profileHash(currentProfile);
    const verifyPacket=()=>{if(resolvedPacket)resolvePacket(store,request.ownerId,input.targetPacketId!,input.expectedVersion!,currentProfile,input.questionMode);};
    if(targetPacket&&!input.settings)input.settings={stage:targetPacket.packet.stages[0]!,persona:'neutral',pressure:'standard'};
    if(!profile.confirmed)return reply.code(409).send({error:'The selected saved target profile is not confirmed.'});
    const language=practiceLanguagePreflight(profile.language);
    if(!language.supported)return reply.code(409).send({error:language.message});
    const practiceLanguage={locale:language.language,coverageVersion:'english-practice-v1' as const};
    const matchesCurrentProfile=JSON.stringify(profile)===JSON.stringify(currentProfile);
    const panel=input.panelId?preparePanelInterview(store,request.ownerId,input.panelId,profile):undefined;
    if(panel?.existingSession)return visibleInterview(projectInterview(request.ownerId,panel.existingSession));
    if(panel){
      const expectedRound=({screen:'hr',behavioral:'behavioral',technical:'technical',work_sample:'coding'} as const)[panel.stage];
      if(input.round!==expectedRound&&!(panel.stage==='work_sample'&&['coding','writing','design'].includes(input.round)))return reply.code(409).send({error:'Choose the expected panel stage before starting.'});
      input.settings={stage:panel.stage,persona:input.settings?.persona??'neutral',pressure:'timeboxed'};
    }
    if(targetPacket&&input.settings&&!targetPacket.packet.stages.includes(input.settings.stage))return reply.code(409).send({error:'Choose a stage included in this target packet.'});
    if(!input.artifactId&&targetPacket?.packet.artifactId&&input.settings?.stage==='work_sample')input.artifactId=targetPacket.packet.artifactId;
    let workSample:Interview['workSample'];
    if(input.artifactId){
      if(input.settings?.stage!=='work_sample')return reply.code(400).send({error:'Choose the work-sample discussion stage before attaching saved work.'});
      const saved=store.get(request.ownerId,'artifacts',input.artifactId);
      if(!saved)return reply.code(404).send({error:'Saved work sample not found.'});
      const parsed=artifactSchema.safeParse(saved);
      if(!parsed.success)return reply.code(409).send({error:'Saved work sample failed integrity validation. Re-save the work before attaching it.'});
      workSample=parsed.data;
    }
    const {artifactId:_artifactId,liveVoice:wantsLive,textDrill:drillInput,targetSessionId:_targetSessionId,targetPacketId:_packetId,expectedVersion:_packetVersion,questionMode:_questionMode,...interviewInput}=input;
    const drillStage=input.round==='hr'?'hr':input.settings?.stage??(input.round==='behavioral'?'behavioral':'technical');
    const drillCompetencies=drillInput?selectRolePacks(profile).flatMap(pack=>pack.competencies).filter(competency=>competency.stage===drillStage):[];
    const drillCompetency=drillCompetencies[0];
    if(drillInput&&targetPacket?.questionMode==='candidate')drillInput.questionCount=Math.min(drillInput.questionCount,targetPacket.packet.questions.filter(item=>item.enabled).length);
    const textDrill=drillInput?{sourceSessionId:input.targetSessionId,competencyId:drillCompetency?.id,difficultyId:drillCompetency?roleCompetencyDifficulty(profile,drillCompetency.id):`${input.round}:${profile.experience.trim().toLowerCase().slice(0,80)||'unspecified'}`,questionCount:drillInput.questionCount,targetVersion:createHash('sha256').update(JSON.stringify({profile,round:input.round,stage:drillStage})).digest('hex')}:undefined;
    const lock=`${request.ownerId}:new-interview`;
    if(busy.has(lock))return reply.code(409).send({error:'An interview is already being prepared. Wait for it to finish.'});
    busy.add(lock);
    const controller=new AbortController();controllers.set(lock,controller);
    const timeout=setTimeout(()=>controller.abort(),120000);
    try {
      if (wantsLive) {
        if (panel || input.settings?.stage === 'work_sample' || workSample) return reply.code(409).send({ error: 'This round uses guided interview tools.' });
        if(liveVoice.capability.state!=='ready')return reply.code(503).send({error:liveVoice.capability.reason,code:`VOICE_${liveVoice.capability.state.toUpperCase()}`});
        if (!await liveVoice.available()) return reply.code(503).send({ error: 'Live voice could not start on this Mac.' });
        if (controller.signal.aborted || reply.raw.destroyed) return reply.code(499).send({ error: 'Call startup was cancelled.' });
        verifyPacket();
        if (profileHash(profileFor(request.ownerId)) !== currentProfileHash) return reply.code(409).send({ error: 'Your profile changed. Start again with your updated profile.' });
        const at = new Date().toISOString();
        const interview: Interview = { id: randomUUID(), ...interviewInput, practiceLanguage, targetPacket, liveVoice: true, contentSnapshot:roleContentSnapshot(profile),createdAt: at, updatedAt: at, status: 'active', elapsedSeconds: 0, turns: [], integrity: [], profileSnapshot: profile };
        return store.put(request.ownerId, 'interviews', interview.id, interview);
      }
      const recentHistory=recentInterviewHistory(profile,evidenceInterviews(request.ownerId));
      const learnerMemory=matchesCurrentProfile&&targetPacket?.questionMode!=='candidate'&&targetPacket?.questionMode!=='mixed'?memoryFor(request.ownerId):undefined,learnerMemorySnapshot=JSON.stringify(learnerMemory),learningTarget=learnerMemory?learningTargetFor(request.ownerId,learnerMemory,undefined,drillInput?drillCompetencies.map(item=>item.id):undefined):undefined;
      if(textDrill&&learningTarget){textDrill.competencyId=learningTarget.competencyId;textDrill.difficultyId=learningTarget.difficultyId;}
      const selectedQuestion=packetQuestion(targetPacket,[]);
      const raw=selectedQuestion?{question:selectedQuestion.text,done:false,interviewerAction:'ask',assessment:notAssessed('Candidate-authored practice question; no answer yet.')}:await monitoredGenerate(request.ownerId,'interview-opening',{...interviewInput,targetPacket:targetPacket?{id:targetPacket.packet.id,version:targetPacket.packet.version,contentHash:targetPacket.packet.contentHash}:undefined,textDrill:textDrill?{questionCount:textDrill.questionCount,questionNumber:0}:undefined,panelHandoff:panel?.handoffContext,interviewerSettings:input.settings,timing:{durationMinutes:input.durationMinutes,elapsedSeconds:0},profile,workSample,learnerMemory,assessmentContext:targetContext(profile,learningTarget??textDrill,input.mode),turns:[],recentHistory,signal:controller.signal});
      if(controller.signal.aborted)throw new ProviderError('CANCELLED','Interview preparation was cancelled. Try again.');
      const result=z.object({question:text(6000).trim().min(1),done:z.literal(false),interviewerAction:z.enum(['ask','clarify','repeat','wait','probe','constraint_change','candidate_question','finish']).optional(),assessment:assessmentSchema}).safeParse(raw);
      if(!result.success||result.data.assessment.status!=='not_assessed'||!result.data.assessment.reason?.trim()||result.data.assessment.confidence!==undefined||result.data.assessment.evidence.length||result.data.assessment.strengths.length||result.data.assessment.improvements.length||result.data.assessment.dimensionScores?.length)throw new ProviderError('INVALID_RESPONSE','The provider could not generate a valid opening question. No interview was created. Try again.');
      if(result.data.interviewerAction==='finish')throw new ProviderError('INVALID_RESPONSE','An opening question cannot finish an interview.');
      verifyPacket();
      if(!sourceSession&&profileHash(profileFor(request.ownerId))!==currentProfileHash)return reply.code(409).send({error:'Your profile changed while preparing the interview. Start again with your updated profile.'});
      if(learnerMemory&&JSON.stringify(memoryFor(request.ownerId))!==learnerMemorySnapshot)return reply.code(409).send({error:'Your learner evidence changed while preparing the interview. Start again to use current evidence.'});
      if(textDrill&&!selectedQuestion)assertFreshQuestion(request.ownerId,textDrill.targetVersion,result.data.question);
      const at=new Date().toISOString();
      const interview:Interview={id:randomUUID(),...interviewInput,practiceLanguage,targetPacket,textDrill,...(textDrill || wantsLive === false ? { liveVoice: false } : {}),workSample,learningTarget,contentSnapshot:roleContentSnapshot(profile),createdAt:at,updatedAt:at,status:'active',elapsedSeconds:0,draft:'',turns:[{id:randomUUID(),question:result.data.question,questionSource:selectedQuestion?.source??{kind:'adaptive'},interviewerAction:result.data.interviewerAction,questionWorkSampleReference:questionWorkSampleReference(workSample),at}],integrity:[],profileSnapshot:profile};
      if(input.panelId){bindPanelInterview(store,request.ownerId,input.panelId,interview);return interview;}
      return store.put(request.ownerId,'interviews',interview.id,interview);
    }finally{clearTimeout(timeout);busy.delete(lock);controllers.delete(lock);}
  });
  registerPostCallReview(app,{store,get:getInterview,project:(owner,interview)=>visibleInterview(projectInterview(owner,interview)),generate:(owner,input)=>monitoredGenerate(owner,'post-call-review',input),validate:value=>assessmentSchema.parse(value),difficulty:(interview,id)=>roleCompetencyDifficulty(interview.profileSnapshot,id,interview.contentSnapshot),persist:persistInterviewEvidence,tasks:exerciseTasks});
  app.get('/api/interviews/:id', async (request, reply) => {
    const interview = getInterview(request.ownerId, (request.params as { id: string }).id);
    return interview ? visibleInterview(projectInterview(request.ownerId,interview)) : reply.code(404).send({ error: 'Interview not found.' });
  });
  app.post('/api/interviews/:id/answers/:turnId/practice',async(request,reply)=>{
    z.object({}).strict().parse(request.body??{});
    const {id,turnId}=z.object({id:z.string().min(1).max(100),turnId:z.string().min(1).max(100)}).parse(request.params);
    const saved=getInterview(request.ownerId,id);
    if(!saved)return reply.code(404).send({error:'Interview not found.'});
    if(saved.status!=='completed')return reply.code(409).send({error:'Complete this interview before starting report practice.'});
    const interview=projectInterview(request.ownerId,saved),turn=interview.turns.find(item=>item.id===turnId);
    if(!turn?.answer?.trim()||turn.skipped||turn.assessment?.status!=='assessed'||!turn.assessment.nextExercise.trim())return reply.code(409).send({error:'This answer has no current supported practice exercise. Review the completed answer again.'});
    const observations=exportLearnerEvidence(store,request.ownerId).observations,superseded=new Set(observations.flatMap(item=>item.supersedesObservationIds??[]));
    const observation=observations.find(item=>!superseded.has(item.id)&&item.sourceIds.includes(id)&&item.sourceIds.includes(turnId)&&item.candidateResponse===turn.answer&&item.evaluation.status==='assessed'&&item.attemptId&&selectRolePacks(interview.profileSnapshot).some(pack=>pack.competencies.some(competency=>competency.id===item.identity.competencyId)));
    if(!observation)return reply.code(409).send({error:'The source assessment is unavailable or superseded. Review this answer before retrying.'});
    exerciseTasks(request.ownerId,interview,turnId);
    const task=store.list<LearningTask>(request.ownerId,'tasks').find(item=>item.sessionId===id&&item.targetObservationId===observation.id&&item.targetAttemptId===observation.attemptId&&item.instruction===turn.assessment!.nextExercise);
    if(!task)return reply.code(409).send({error:'A practice task could not be linked to the current source assessment.'});
    return {task};
  });
  app.post<{ Params: { id: string } }>('/api/interviews/:id/recap', async (request, reply) => {
    const { ownerId } = request;
    const { id } = request.params;
    const saved = getInterview(ownerId, id);
    if (!saved) return reply.code(404).send({ error: 'Interview not found.' });
    if (saved.status !== 'completed') return reply.code(409).send({ error: 'Finish the interview before requesting a recap.' });
    const interview = projectInterview(ownerId, saved);
    if (interview.recap) return visibleInterview(interview);
    const { turns, sourceHash } = recapTranscript(interview);
    if (!turns.length) return reply.code(422).send({ error: 'This round has no clear question and answer to review.' });
    const model = env.INTERVIEW_ANTIGRAVITY_MODEL;
    if (isRemoteDeployment(env) || env.GEMINI_API_KEY || !model || !/^gemini-4-hydrogen(?:-[a-z0-9]+)*$/.test(model)) {
      return reply.code(503).send({ error: 'Example answers require the local Antigravity Hydrogen subscription sign-in.' });
    }
    const lock = `${ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'Feedback is already being prepared for this round.' });
    busy.add(lock);
    try {
      const recap = await operations.run(ownerId, 'coaching', 'antigravity', model,
        signal => (options.recap ?? generateInterviewRecap)({ model, turns, signal }));
      if (!recap) return reply.code(422).send({ error: 'There wasn’t enough clear detail to suggest a stronger answer. Check the transcript for misheard words.' });
      const result = savedInterviewRecapSchema.safeParse({ ...recap, sourceHash });
      if (!result.success || !turns.some(turn => turn.turnId === result.data.turnId && turn.answer.includes(result.data.quote))) {
        return reply.code(422).send({ error: 'The suggested answer couldn’t be tied to your transcript. No feedback was saved.' });
      }
      const latest = getInterview(ownerId, id);
      if (!latest || latest.status !== 'completed' || recapTranscript(projectInterview(ownerId, latest)).sourceHash !== sourceHash) {
        return reply.code(409).send({ error: 'This transcript changed. Request feedback again for the updated answers.' });
      }
      latest.recap = result.data;
      store.put(ownerId, 'interviews', id, latest);
      return visibleInterview(projectInterview(ownerId, latest));
    } finally {
      busy.delete(lock);
    }
  });
  app.post<{ Params: { id: string } }>('/api/interviews/:id/live-voice', async (request, reply) => {
    const { ownerId } = request;
    const { id } = request.params;
    const lock = `${ownerId}:${id}`;
    if (busy.has(lock) || busy.has(`${ownerId}:import`)) {
      return reply.code(409).send({ error: 'Wait for the current interview action, then continue the call.' });
    }
    const interview = getInterview(ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.textDrill || interview.status !== 'active' || interview.panelId || interview.workSample || interview.settings?.stage === 'work_sample') {
      return reply.code(409).send({ error: 'This round cannot switch to live voice.' });
    }
    const language = practiceLanguagePreflight(interview.practiceLanguage?.locale ?? interview.profileSnapshot.language);
    if (!language.supported) return reply.code(409).send({ error: language.message, code: 'UNSUPPORTED_PRACTICE_LANGUAGE', coverage: language });
    busy.add(lock);
    try {
      if(!interview.liveVoice&&liveVoice.capability.state!=='ready')return reply.code(503).send({error:liveVoice.capability.reason,code:`VOICE_${liveVoice.capability.state.toUpperCase()}`});
      if (!endLiveCall || (!interview.liveVoice&&!await liveVoice.available())) return reply.code(503).send({ error: 'Live voice is unavailable on this companion.' });
      if (!interview.liveVoice) {
        interview.liveVoice = true;
        interview.updatedAt = new Date().toISOString();
        store.put(ownerId, 'interviews', id, interview);
      }
      return visibleInterview(projectInterview(ownerId, interview));
    } finally {
      busy.delete(lock);
    }
  });
  app.post('/api/interviews/:id/typing', async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const lock = `${request.ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'Wait for the current interview action.' });
    busy.add(lock);
    try {
    await endLiveCall?.(request.ownerId, id);
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.status !== 'active' || interview.liveVoice === undefined) return reply.code(409).send({ error: 'This interview cannot switch to typing.' });
    if (interview.liveVoice) {
      interview.postCallReview??=initialPostCallReview(interview);
      interview.transcriptSaved=true;
      interview.recordingAvailability='unavailable';
      const last = interview.turns.at(-1);
      if (last?.answer !== undefined || !last?.question.endsWith('?')) {
        if (interview.turns.length >= 1000) return reply.code(409).send({ error: 'The transcript is full. Save this call and start another interview to continue.' });
        interview.turns.push({ id: randomUUID(), question: rounds[interview.round].question, questionWorkSampleReference:null, at: new Date().toISOString() });
      }
      interview.liveVoice = false;
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
    }
    return visibleInterview(projectInterview(request.ownerId, interview));
    } finally { busy.delete(lock); }
  });
  app.post('/api/interviews/:id/work-sample', async (request, reply) => {
    const { id } = request.params as { id: string };
    const input = z.object({ artifactId: text(100).trim().min(1), expectedContentHash: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict().parse(request.body);
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (busy.has(`${request.ownerId}:${id}`)) return reply.code(409).send({ error: 'Wait for the current interview action before sharing a revision.' });
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    if (interview.settings?.stage !== 'work_sample') return reply.code(400).send({ error: 'Revisions can only be shared in a work-sample interview.' });
    if (interview.turns.at(-1)?.answer !== undefined) return reply.code(409).send({ error: 'Retry the saved answer before sharing a different revision.' });
    if (input.expectedContentHash !== interview.workSample?.contentHash) return reply.code(409).send({ error: 'The shared revision changed. Refresh before sharing your saved revision.' });
    const artifact = store.get(request.ownerId, 'artifacts', input.artifactId);
    if (!artifact) return reply.code(404).send({ error: 'Saved work sample not found.' });
    const parsed = artifactSchema.safeParse(artifact);
    if (!parsed.success) return reply.code(409).send({ error: 'Saved work sample failed integrity validation. Re-save the work before sharing it.' });
    // Missing historical snapshots remain unknown: an earlier answer may have
    // preceded the first shared sample. Never attribute the current sample to it.
    interview.workSample = parsed.data;
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    return { interview: visibleInterview(projectInterview(request.ownerId, interview)) };
  });
  const normalizeQuestion=(question:string)=>question.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  function assertFreshQuestion(owner:string,targetVersion:string,question:string,current?:Interview){
    const sessions=store.list<Interview>(owner,'interviews').filter(s=>s.id!==current?.id&&s.textDrill?.targetVersion===targetVersion).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,5);
    if([...sessions.flatMap(s=>s.turns),...(current?.turns??[])].some(t=>normalizeQuestion(t.question)===normalizeQuestion(question)))throw new ProviderError('INVALID_RESPONSE','The provider repeated a question from this target’s recent drills. Request a fresh comparable question by retrying.');
  }
  app.post('/api/interviews/:id/return',async(request,reply)=>{
    const {turnId,expectedCurrentTurnId}=z.object({turnId:text(100).min(1),expectedCurrentTurnId:text(100).optional()}).parse(request.body);
    const {id}=request.params as {id:string};
    if(busy.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for the current answer.'});
    const interview=getInterview(request.ownerId,id);
    if(!interview)return reply.code(404).send({error:'Interview not found.'});
    if(!interview.textDrill||interview.status!=='active')return reply.code(409).send({error:'Return is available only in an active quick text drill.'});
    const source=interview.turns.find(t=>t.id===turnId),current=interview.turns.at(-1)!;
    if(!source?.skipped)return reply.code(409).send({error:'Choose a skipped question.'});
    const root=source.returnOfTurnId??source.id;
    if(current.returnOfTurnId===root&&!(current.followUpResolved&&current.skipped&&expectedCurrentTurnId===current.id))return {interview:visibleInterview(projectInterview(request.ownerId,interview))};
    if(expectedCurrentTurnId&&current.id!==expectedCurrentTurnId)return reply.code(409).send({error:'The current question changed. Refresh before returning.'});
    if(!current.followUpResolved||current.answer===undefined||interview.turns.filter(t=>!t.returnOfTurnId).length<interview.textDrill.questionCount)return reply.code(409).send({error:'Resolve all fresh questions before returning to a skip.'});
    if(interview.turns.some(t=>t.returnOfTurnId===root&&!t.skipped))return reply.code(409).send({error:'This skipped question has already been returned to.'});
    if(interview.turns.length>=1000)return reply.code(409).send({error:'This drill reached its saved-question limit. Complete it and begin another.'});
    interview.turns.push({id:randomUUID(),question:source.question,returnOfTurnId:root,questionSource:source.questionSource,questionWorkSampleReference:source.questionWorkSampleReference,at:new Date().toISOString()});interview.updatedAt=new Date().toISOString();store.put(request.ownerId,'interviews',id,interview);
    return {interview:visibleInterview(projectInterview(request.ownerId,interview))};
  });
  app.post('/api/interviews/:id/turn', async (request, reply) => {
    const { answer, skip, elapsedSeconds, turnId, audioStartedElapsedSeconds, audioEndedElapsedSeconds } = z.object({ answer: z.string().trim().min(1).max(18000), skip:z.boolean().optional(), elapsedSeconds: z.number().int().min(0).max(43200).optional(), turnId: text(100).min(1).optional(), audioStartedElapsedSeconds:z.number().int().min(0).max(43200).optional(),audioEndedElapsedSeconds:z.number().int().min(0).max(43200).optional() }).superRefine((value,context)=>{
      if((value.audioStartedElapsedSeconds===undefined)!==(value.audioEndedElapsedSeconds===undefined))context.addIssue({code:'custom',message:'Both utterance span endpoints are required.'});
      if(value.audioStartedElapsedSeconds!==undefined&&value.audioEndedElapsedSeconds!==undefined&&value.audioEndedElapsedSeconds<value.audioStartedElapsedSeconds)context.addIssue({code:'custom',path:['audioEndedElapsedSeconds'],message:'Utterance end time cannot precede its start time.'});
      if(value.audioEndedElapsedSeconds!==undefined&&value.elapsedSeconds!==undefined&&value.audioEndedElapsedSeconds>value.elapsedSeconds)context.addIssue({code:'custom',path:['audioEndedElapsedSeconds'],message:'Utterance end time cannot follow the current interview clock.'});
    }).parse(request.body);
    const { id } = request.params as { id: string };
    const lock = `${request.ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'This answer is already being assessed.' });
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.liveVoice) return reply.code(409).send({ error: 'Switch to typing before sending a written answer.' });
    const keyedIndex = turnId === undefined ? interview.turns.length - 1 : interview.turns.findIndex(item => item.id === turnId);
    if (keyedIndex < 0) return reply.code(409).send({ error: 'This question is no longer in the saved interview. Refresh before retrying.' });
    const turn = interview.turns[keyedIndex]!;
    if (turnId !== undefined && keyedIndex !== interview.turns.length - 1) {
      if (turn.answer === answer) return { interview: visibleInterview(projectInterview(request.ownerId, interview)) };
      return reply.code(409).send({ error: 'This question has already advanced. Reuse its original answer or refresh the current question.' });
    }
    if (turn.answer !== undefined && turn.answer !== answer) return reply.code(409).send({ error: 'Retry the same saved answer, or complete this interview.' });
    if(turn.answer!==undefined&&turn.skipped!==Boolean(skip))return reply.code(409).send({error:'Retry this turn with the same answer or skip choice.'});
    if (turn.answer === answer && ((interview.textDrill && turn.followUpResolved) || turn.assessment?.status === 'assessed' || interview.status === 'completed')) return { interview: visibleInterview(projectInterview(request.ownerId, interview)) };
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    if (!turn.answer && substantiveAnswerCount(interview) >= 20) return reply.code(409).send({ error: 'This interview reached the 20-answer limit. Complete it and begin another.' });
    if (JSON.stringify(interview.turns.map(({ workSample: _workSample, ...turn }) => turn)).length + answer.length > 100000) return reply.code(413).send({ error: 'This interview reached its context limit. Complete it and begin another.' });
    busy.add(lock);
    if(turn.answer===undefined){if(interview.workSample)turn.workSample=structuredClone(interview.workSample);turn.answeredAt=new Date().toISOString();if(elapsedSeconds!==undefined)turn.answerElapsedSeconds=elapsedSeconds;if(audioStartedElapsedSeconds!==undefined&&audioEndedElapsedSeconds!==undefined){turn.answerStartElapsedSeconds=audioStartedElapsedSeconds;turn.answerEndElapsedSeconds=audioEndedElapsedSeconds;}}
    // A pending follow-up carries the previous action until its own response is classified.
    turn.interviewerAction = undefined;
    turn.answer = answer;
    turn.skipped=skip===true;
    interview.draft = '';
    if (elapsedSeconds !== undefined) interview.elapsedSeconds = Math.max(interview.elapsedSeconds??0, elapsedSeconds);
    turn.assessment = notAssessed('Assessment is pending.');
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    const controller = new AbortController();
    controllers.set(lock, controller);
    liveBridge.emitTurnPhase(request.ownerId, id, 'thinking', turn.id);
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      if(!interview.targetPacket&&!interview.textDrill&&JSON.stringify(profileFor(request.ownerId))!==JSON.stringify(interview.profileSnapshot)){
        turn.assessment=notAssessed('Target profile changed after this interview started. The answer is saved without an assessment.');
        store.put(request.ownerId,'interviews',id,interview);
        return reply.code(409).send({error:'Your target profile changed after this interview started. The answer is saved without an assessment; start a new interview with the updated profile.'});
      }
      if((interview.learningTarget?.competencyId??interview.textDrill?.competencyId)&&!targetContext(interview.profileSnapshot,interview.learningTarget??interview.textDrill,interview.mode,interview.contentSnapshot,false)){
        const reason='The original competency rubric is unavailable in this older interview. Your answer is saved without a score; start a new interview to use the current rubric.';
        turn.assessment=notAssessed(reason);store.put(request.ownerId,'interviews',id,interview);
        return reply.code(409).send({error:reason,interview:visibleInterview(projectInterview(request.ownerId,interview))});
      }
      const currentMemory=memoryFor(request.ownerId),learnerMemorySnapshot=JSON.stringify(currentMemory);
      const learnerMemory=(interview.textDrill||interview.targetPacket)&&JSON.stringify(profileFor(request.ownerId))!==JSON.stringify(interview.profileSnapshot)?undefined:currentMemory;
      const panelHandoff=interview.panelId?preparePanelInterview(store,request.ownerId,interview.panelId,interview.profileSnapshot).handoffContext:undefined;
      const recentHistory=recentInterviewHistory(interview.profileSnapshot,evidenceInterviews(request.ownerId),interview.id);
      const raw = await monitoredGenerate(request.ownerId,'interview-turn',{ targetPacket:interview.targetPacket?{id:interview.targetPacket.packet.id,version:interview.targetPacket.packet.version,contentHash:interview.targetPacket.packet.contentHash}:undefined,textDrill:interview.textDrill?{questionCount:interview.textDrill.questionCount,questionNumber:interview.turns.filter(t=>!t.returnOfTurnId).length,returningToSkipped:Boolean(turn.returnOfTurnId)}:undefined,panelHandoff,recentHistory,provider: interview.provider, model: interview.model, profile: interview.profileSnapshot, round: interview.round, mode: interview.mode,settings:interview.settings,interviewerSettings:interview.settings,timing:{durationMinutes:interview.durationMinutes,elapsedSeconds:interview.elapsedSeconds??0},workSample:interview.workSample,learnerMemory,assessmentContext:turn.questionSource?.kind==='candidate'?undefined:targetContext(interview.profileSnapshot,interview.learningTarget??interview.textDrill,interview.mode,interview.contentSnapshot),skippedTurn:skip===true,turns: interview.turns, signal: controller.signal });
      if (controller.signal.aborted) throw new ProviderError('CANCELLED', 'Assessment cancelled.');
      if(!interview.targetPacket&&!interview.textDrill&&JSON.stringify(profileFor(request.ownerId))!==JSON.stringify(interview.profileSnapshot)){
        turn.assessment=notAssessed('Target profile changed while this answer was being assessed. The saved answer remains available; restart with the updated profile.');
        interview.updatedAt=new Date().toISOString();
        store.put(request.ownerId,'interviews',id,interview);
        return reply.code(409).send({error:'Your target profile changed while this answer was being assessed. The answer is saved without an assessment; start a new interview with the updated profile.'});
      }
      if(learnerMemory&&JSON.stringify(memoryFor(request.ownerId))!==learnerMemorySnapshot){
        turn.assessment=notAssessed('Learner evidence changed while this answer was being assessed. The saved answer remains available for retry with current evidence.');
        interview.updatedAt=new Date().toISOString();
        store.put(request.ownerId,'interviews',id,interview);
        return reply.code(409).send({error:'Your learner evidence changed while this answer was being assessed. The answer is saved without an assessment; retry with current evidence.'});
      }
      const result = z.object({ question: text(6000), coachingExample:text(6000).nullish(), assessment: assessmentSchema, done: z.boolean(), interviewerAction: z.enum(['ask','clarify','repeat','wait','probe','constraint_change','candidate_question','finish']).optional() }).parse(raw);
      const competencyId=turn.questionSource?.kind==='candidate'?undefined:interview.learningTarget?.competencyId??interview.textDrill?.competencyId;
      const targetCompetency=competencyId?interview.contentSnapshot?.packs.flatMap(pack=>pack.competencies).find(item=>item.id===competencyId):undefined;
      if(interview.learningTarget&&!targetCompetency?.rubric)throw new Error('The saved assessment target has no supported competency rubric.');
      if(!skip&&result.assessment.status==='assessed'&&targetCompetency?.rubric){
        const anchored=normalizeAnchoredAssessment(result.assessment,targetCompetency.rubric,answer);
        if(!anchored)throw new Error('Every anchored assessment dimension must have matching candidate evidence.');
        result.assessment=anchored;
      }else if(!skip&&result.assessment.dimensionScores?.length)throw new Error('Dimension scores require a matching competency rubric.');
      const selectedQuestion=packetQuestion(interview.targetPacket,interview.turns);
      const candidateOnly=interview.targetPacket?.questionMode==='candidate';
      if(selectedQuestion){result.question=selectedQuestion.text;result.done=false;result.interviewerAction='ask';}
      else if(candidateOnly){result.question='';result.done=!interview.textDrill;result.interviewerAction=result.done?'finish':'ask';}
      const drillAtQuota=Boolean(interview.textDrill&&(turn.returnOfTurnId||interview.turns.filter(t=>!t.returnOfTurnId).length>=interview.textDrill.questionCount));
      if(interview.textDrill){result.done=false;if(drillAtQuota)result.question='';else if(!candidateOnly||selectedQuestion){if(!result.question.trim())throw new ProviderError('INVALID_RESPONSE','A fresh next question is unavailable. Retry this saved answer.');if(!selectedQuestion)assertFreshQuestion(request.ownerId,interview.textDrill.targetVersion,result.question,interview);}if(result.interviewerAction==='finish')result.interviewerAction='ask';}
      if(!interview.textDrill&&((result.done&&result.question.trim())||(!result.done&&!result.question.trim())))throw new Error('The provider returned an inconsistent follow-up.');
      if(result.interviewerAction==='finish'&&!result.done)throw new Error('A finish action must complete the interview.');
      if(result.done&&result.interviewerAction&&result.interviewerAction!=='finish')throw new Error('A completed interview must use the finish action.');
      if(!skip&&result.interviewerAction&&['repeat','wait','clarify','candidate_question'].includes(result.interviewerAction)&& (result.assessment.status!=='not_assessed'||result.assessment.nextExercise.trim()))throw new Error('Clarification, candidate questions and thinking time cannot be scored or reveal a teaching exercise.');
      if (!skip&&result.assessment.status==='assessed' && (!result.assessment.evidence.length||!result.assessment.confidence||result.assessment.confidence==='low'||result.assessment.evidence.some(item => item.quote.trim().length<3 || !answer.includes(item.quote)))) throw new Error('Assessment evidence did not match the saved answer.');
      if(!skip&&result?.assessment?.status==='not_assessed'&&(result.assessment.confidence!==undefined||!result.assessment.reason?.trim()||result.assessment.evidence.length||result.assessment.strengths.length||result.assessment.improvements.length))throw new Error('An unassessed answer cannot contain unsupported feedback.');
      const timeboxExpired=!interview.textDrill&&interview.settings?.pressure==='timeboxed'&&(interview.elapsedSeconds??0)>=interview.durationMinutes*60;
      if(interview.textDrill)turn.followUpResolved=true;
      if(interview.textDrill&&result.coachingExample?.trim())turn.coachingExample=result.coachingExample.trim();
      turn.assessment = skip?notAssessed('Candidate marked this question as “I don’t know.” No answer was assessed.'):result.assessment;
      turn.interviewerAction = timeboxExpired && !(result.interviewerAction && ['repeat','wait','clarify','candidate_question'].includes(result.interviewerAction))?'finish':result.interviewerAction;
      interview.assessment = turn.assessment;
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      const canonicalQuestion=(value:string)=>value.toLocaleLowerCase('en-US').trim().replace(/\s+/g,' ');
      const question=canonicalQuestion(turn.question);
      const exposed=catalogQuestionViewed(store,request.ownerId,question)||evidenceInterviews(request.ownerId).some(session=>session.turns.some(item=>item.id!==turn.id&&canonicalQuestion(item.question)===question))||exportDiagnosticState(store,request.ownerId).checks.some(check=>canonicalQuestion(check.question)===question);
      turn.assessmentTarget=targetCompetency?{competencyId:targetCompetency.id,itemId:`interview-item-${createHash('sha256').update(question).digest('hex').slice(0,32)}`,difficultyId:interview.learningTarget?.difficultyId??interview.textDrill?.difficultyId??`${interview.round}:${interview.profileSnapshot.experience.trim().toLowerCase().slice(0,80)||'unspecified'}`,assistance:interview.mode==='exam'&&interview.integrity.length===0?'none':'unknown',exposure:exposed?'repeated':'novel'}:turn.questionSource?.kind==='candidate'?{competencyId:`round:${interview.round}:candidate-authored`,itemId:`interview-item-${createHash('sha256').update(question).digest('hex').slice(0,32)}`,difficultyId:'candidate-authored:unvalidated',assistance:'unknown',exposure:'repeated'}:undefined;
      const evaluator=assessmentEvaluatorSchema.safeParse(raw.evaluator);
      turn.assessmentEvaluator=turn.assessment.status==='assessed'&&evaluator.success?evaluator.data:undefined;
      const answered = substantiveAnswerCount(interview);
      if (!interview.textDrill && (result.done || timeboxExpired || answered >= 20 || !result.question.trim())) interview.status = 'completed';
      else if(result.question.trim()) interview.turns.push({ id: randomUUID(), question: result.question, questionSource:selectedQuestion?.source??{kind:'adaptive'}, interviewerAction: result.interviewerAction, questionWorkSampleReference:questionWorkSampleReference(interview.workSample), at: new Date().toISOString() });
      interview.updatedAt = new Date().toISOString();
      if (interview.status === 'completed') {
        interview.assessment = summarizeInterview(interview);
        for (const answeredTurn of interview.turns) persistInterviewEvidence(request.ownerId, interview, answeredTurn);
        rebuildLearnerState(store, request.ownerId);
      } else if (interview.mode !== 'exam'&&!skip) {
        persistInterviewEvidence(request.ownerId, interview, turn);
        rebuildLearnerState(store, request.ownerId);
      }
      store.put(request.ownerId, 'interviews', id, interview);
      exerciseTasks(request.ownerId, interview);
      const nextTurn = interview.turns.at(-1);
      if (interview.status === 'completed') await liveBridge.closeInterviewSession(request.ownerId, id, 'interview completed');
      if (interview.status === 'active' && nextTurn && nextTurn.answer === undefined) {
        liveBridge.emitTurnPhase(request.ownerId, id, 'speaking', nextTurn.id, nextTurn.question);
      }
      return { interview: visibleInterview(projectInterview(request.ownerId,interview)) };
    } catch (error) {
      const message = controller.signal.aborted ? 'Assessment cancelled. Your answer is saved; retry the same answer when ready.' : error instanceof ProviderError ? `${error.message} Your answer is saved; retry the same answer after resolving this issue.` : 'Your answer is saved. The selected CLI could not return a valid assessment. Check the provider and retry the same answer.';
      turn.assessment = notAssessed(message);
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
      liveBridge.emitTurnPhase(request.ownerId, id, 'listening', turn.id);
      return { interview: visibleInterview(projectInterview(request.ownerId,interview)), recoverableError: message };
    } finally {
      if (getInterview(request.ownerId, id)?.turns.at(-1)?.id === turn.id) liveBridge.emitTurnPhase(request.ownerId, id, 'listening', turn.id);
      clearTimeout(timeout); busy.delete(lock); controllers.delete(lock);
    }
  });
  app.post('/api/interviews/:id/control', async (request, reply) => {
    const { action } = z.object({ action: z.enum(['wait', 'repeat']) }).strict().parse(request.body);
    const { id } = request.params as { id: string };
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    if (busy.has(`${request.ownerId}:${id}`)) return reply.code(409).send({ error: 'Wait for the current answer assessment before changing interview controls.' });
    // Conversation controls never call a provider, create an answer, score a
    // request for thinking time, or paraphrase a question into a teaching hint.
    return { interview: visibleInterview(projectInterview(request.ownerId, interview)), control: { action, question: interview.turns.at(-1)?.question ?? '' } };
  });
  app.post('/api/interviews/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    const controller = controllers.get(`${request.ownerId}:${id}`);
    if (controller) {
      controller.abort();
      const turn = interview.turns.at(-1);
      if (turn?.answer !== undefined) turn.assessment = notAssessed('Assessment cancelled. Your answer is saved; retry the same answer when ready.');
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
    }
    return { interview: visibleInterview(projectInterview(request.ownerId,interview)), cancelled: Boolean(controller) };
  });
  app.post('/api/interviews/:id/save-progress',async(request,reply)=>{
    const {id}=request.params as {id:string};
    const lock = `${request.ownerId}:${id}`;
    if(busy.has(lock))return reply.code(409).send({error:'Wait for the current assessment before saving a draft.'});
    const input=z.object({elapsedSeconds:z.number().int().min(0).max(43200),draft:text(18000), pause:z.boolean().optional()}).parse(request.body);
    if (input.pause) {
      busy.add(lock);
      try { await endLiveCall?.(request.ownerId, id); }
      finally { busy.delete(lock); }
    }
    const interview=getInterview(request.ownerId,id);if(!interview)return reply.code(404).send({error:'Interview not found.'});
    if(interview.status!=='active')return reply.code(409).send({error:'This interview is complete.'});
    interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,input.elapsedSeconds);interview.draft=input.draft;interview.updatedAt=new Date().toISOString();
    store.put(request.ownerId,'interviews',id,interview);return {ok:true,interview:visibleInterview(projectInterview(request.ownerId,interview))};
  });
  app.post('/api/interviews/:id/complete', async (request, reply) => {
    const { id } = request.params as { id: string };
    const lock = `${request.ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'Wait for the current assessment to finish.' });
    const progress=z.object({elapsedSeconds:z.number().int().min(0).max(43200).optional()}).parse(request.body??{});
    if (getInterview(request.ownerId, id)?.liveVoice) {
      busy.add(lock);
      try { await endLiveCall?.(request.ownerId, id); }
      finally { busy.delete(lock); }
    }
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if(interview.status==='completed')return visibleInterview(projectInterview(request.ownerId,interview));
    if(progress.elapsedSeconds!==undefined)interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,progress.elapsedSeconds);
    interview.status = 'completed'; interview.updatedAt = new Date().toISOString();
    interview.assessment = summarizeInterview(interview);
    if(interview.liveVoice&&!interview.postCallReview){interview.postCallReview=initialPostCallReview(projectInterview(request.ownerId,interview));interview.transcriptSaved=true;interview.recordingAvailability='unavailable';}
    for(const turn of interview.turns)if(turn.answer!==undefined)persistInterviewEvidence(request.ownerId,interview,turn);
    rebuildLearnerState(store,request.ownerId);
    store.put(request.ownerId, 'interviews', id, interview);
    exerciseTasks(request.ownerId, interview);
    await liveBridge.closeInterviewSession(request.ownerId, id, 'interview completed');
    return visibleInterview(projectInterview(request.ownerId,interview));
  });
  app.post('/api/interviews/:id/integrity', async (request, reply) => {
    const input = integritySchema.parse(request.body);
    const { id } = request.params as { id: string };
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.integrity.length >= 1000) return reply.code(409).send({ error: 'Integrity event limit reached.' });
    interview.integrity.push({ ...input, at: new Date().toISOString() });
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    return visibleInterview(projectInterview(request.ownerId,interview));
  });
  app.get('/api/tasks', async request => visibleTasks(request.ownerId));
  app.put('/api/tasks/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    tasksFor(request.ownerId);
    let task = store.get<LearningTask>(request.ownerId, 'tasks', id);
    if (!task) {
      const exercise=curriculum.find(item=>item.id===id);
      if (!exercise) return reply.code(404).send({ error: 'Task not found.' });
      task={id,title:exercise.title,skill:exercise.skill,instruction:`${exercise.prompt}\n\nDeliverable: ${exercise.deliverable}`,sourceUrl:exercise.sourceUrl,durationMinutes:exercise.minutes,completed:false,dueAt:new Date().toISOString(),source:'library'};
    }
    const session = task.sessionId ? getInterview(request.ownerId, task.sessionId) : undefined;
    if (session?.mode === 'exam' && session.status === 'active') return reply.code(409).send({ error: 'Exam exercises are available after completion.' });
    const changes = z.object({ completed: z.boolean().optional(), answer: text(18000).optional(), dueAt: text(80).optional() }).parse(request.body);
    return store.put(request.ownerId, 'tasks', id, { ...task, ...changes,updatedAt:new Date().toISOString() });
  });
  app.post('/api/export', async (request, reply) => {
    const { passphrase } = z.object({ passphrase: passphraseSchema }).parse(request.body);
    if (store.list<Interview>(request.ownerId, 'interviews').some(interview => interview.mode === 'exam' && interview.status === 'active')) return reply.code(409).send({ error: 'Complete active exams before exporting feedback.' });
    reply.header('Content-Disposition', 'attachment; filename="interview-master-backup.encrypted.json"');
    const archive = { version: 1 as const, exportedAt: new Date().toISOString(), profile: profileFor(request.ownerId), interviews: store.list<Interview>(request.ownerId, 'interviews'), tasks: tasksFor(request.ownerId),coach:coachFor(request.ownerId),practice:exportPracticeState(store,request.ownerId),diagnostics:exportDiagnosticState(store,request.ownerId),learnerEvidence:exportLearnerEvidence(store,request.ownerId),coachRequests:coachRequestsFor(request.ownerId),panels:exportPanelState(store,request.ownerId),feedback:exportFeedbackState(store,request.ownerId),communication:exportCommunicationState(store,request.ownerId),targetPackets:exportTargetPackets(store,request.ownerId),resumeRevisions:exportResumeRevisions(store,request.ownerId) };
    archiveSchema.parse(archive);
    const backup = await encryptBackup(archive, passphrase);
    if (Buffer.byteLength(JSON.stringify({passphrase,backup}), 'utf8') > 8 * 1024 * 1024) return reply.code(413).send({error:'This vault exceeds the 8 MB portable backup limit. Back up the encrypted .data directory and its vault key separately.'});
    return backup;
  });
  app.post('/api/import', async (request, reply) => {
    if ([...busy].some(key => key.startsWith(`${request.ownerId}:`))) return reply.code(409).send({ error: 'Wait for ongoing assessments before importing.' });
    const input = z.object({ passphrase: passphraseSchema, backup: encryptedBackupSchema }).parse(request.body);
    const lock = `${request.ownerId}:import`;
    busy.add(lock);
    try {
      let decrypted: unknown;
      try { decrypted = await decryptBackup(input.backup, input.passphrase); }
      catch { return reply.code(400).send({ error: 'Backup could not be decrypted. Check the passphrase and file integrity.' }); }
      const archive = archiveSchema.parse(decrypted);
      for(const interview of archive.interviews)validatePacketInterview(interview);
      await endLiveCall?.(request.ownerId);
      await liveBridge.closeOwnerSessions(request.ownerId, 'backup imported');
      tasksFor(request.ownerId);
      store.transaction(() => { store.put(request.ownerId, 'profile', 'main', archive.profile); archive.interviews.forEach(item => store.put(request.ownerId, 'interviews', item.id, item)); archive.tasks.forEach(item => store.put(request.ownerId, 'tasks', item.id, item)); if(archive.coach)store.put(request.ownerId,'coach','main',archive.coach); if(archive.practice)importPracticeState(store,request.ownerId,archive.practice); if(archive.diagnostics)importDiagnosticState(store,request.ownerId,archive.diagnostics); if(archive.learnerEvidence)importLearnerEvidence(store,request.ownerId,archive.learnerEvidence,{transactional:false}); if(archive.coachRequests){const keys=new Set(store.get<string[]>(request.ownerId,'meta','coachRequestKeys')??[]);for(const item of archive.coachRequests){store.put(request.ownerId,'coach-requests',item.id,{fingerprint:item.fingerprint,response:item.response});keys.add(item.id);}const kept=[...keys].slice(-200);for(const id of keys)if(!kept.includes(id))store.delete(request.ownerId,'coach-requests',id);store.put(request.ownerId,'meta','coachRequestKeys',kept);} if(archive.panels)importPanelState(store,request.ownerId,archive.panels);if(archive.feedback)importFeedbackState(store,request.ownerId,archive.feedback);if(archive.communication)importCommunicationState(store,request.ownerId,archive.communication);if(archive.resumeRevisions)importResumeRevisions(store,request.ownerId,archive.resumeRevisions);if(archive.targetPackets)importTargetPackets(store,request.ownerId,archive.targetPackets);store.put(request.ownerId, 'meta', 'tasksInitialized', true); });
      return { ok: true, interviews: archive.interviews.length, tasks: archive.tasks.length };
    } finally { busy.delete(lock); }
  });
  app.delete('/api/data', async (request, reply) => {
    if ([...busy].some(key => key.startsWith(`${request.ownerId}:`))) return reply.code(409).send({ error: 'Wait for ongoing assessments before deleting data.' });
    const lock = `${request.ownerId}:import`;
    busy.add(lock);
    try {
      await endLiveCall?.(request.ownerId, undefined, false);
      await liveBridge.closeOwnerSessions(request.ownerId, 'owner data deleted');
    }
    finally { busy.delete(lock); }
    operations.clear(request.ownerId);store.deleteOwner(request.ownerId); return { ok: true };
  });
  app.post('/api/resume', async request => {
    const { name, base64 } = z.object({ name: text(200).min(1), base64: z.string().min(1).max(7 * 1024 * 1024) }).parse(request.body);
    if (!/^[A-Za-z\d+/]*={0,2}$/.test(base64)) throw Object.assign(new Error('Invalid base64 resume.'), { statusCode: 400 });
    const data = Buffer.from(base64, 'base64');
    if (data.length > 5 * 1024 * 1024) throw Object.assign(new Error('Resume files must be at most 5 MB.'), { statusCode: 413 });
    let extracted: string;
    if (name.toLowerCase().endsWith('.txt')) extracted = data.toString('utf8');
    else if (name.toLowerCase().endsWith('.pdf') && data.subarray(0, 5).toString() === '%PDF-') {
      extracted = await parseResumePdf(data);
    } else throw Object.assign(new Error('Upload a PDF or UTF-8 text resume.'), { statusCode: 400 });
    if (!extracted.trim()) throw Object.assign(new Error('No readable text was found. Use a text-based PDF or paste your resume.'), { statusCode: 400 });
    return { name, text: extracted.slice(0, 60000) };
  });
  const staticRoot = options.staticRoot === false ? undefined : options.staticRoot ?? resolve('dist/web/browser');
  if (staticRoot && existsSync(staticRoot)) {
    await app.register(fastifyStatic, { root: staticRoot });
    app.setNotFoundHandler((request, reply) => normalizedRequestPath(request).startsWith('/api/') ? reply.code(404).send({ error: 'API route not found.' }) : reply.sendFile('index.html'));
  }
  return app;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (existsSync('.env')) process.loadEnvFile('.env');
  const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.PORT || '4317');
  const app = await buildApp();
  const remote = isRemoteDeployment(process.env);
  await app.listen({ host: remote ? (process.env.HOST || '0.0.0.0') : '127.0.0.1', port });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void app.close());
}
