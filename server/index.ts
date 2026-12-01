import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, ZodError } from 'zod';
import { VaultStore, loadVaultKey, encryptBackup, decryptBackup } from './store.js';
import { configureAuth, configureLocalBoundary, isRemoteDeployment, type VerifiedSupabaseIdentity } from './auth.js';
import { generateTurn, generateCoaching, getProviderStatuses, checkProvider, ProviderError } from './providers.js';
import { defaultProfile, rounds } from '../shared/seed.js';
import { curriculum } from '../shared/curriculum.js';
import { selectRolePacks } from '../shared/role-packs.js';
import { registerLabRoutes } from './labs.js';
import { registerNativeLabRoutes } from './native-labs.js';
import { registerSpeechRoutes, speechStatus } from './speech.js';
import { exportPracticeState, importPracticeState, practiceStateSchema, registerPracticeRoutes } from './practice.js';
import { registerDiagnosticRoutes, diagnosticStateSchema, exportDiagnosticState, importDiagnosticState, diagnosticView } from './diagnostics.js';
import { buildLearnerMemory, buildLearningPlan } from './learning.js';
import { summarizeInterview } from './scoring.js';
import { parseResumePdf } from './pdf.js';
import type { Assessment, CoachMessage, Interview, LearningTask, ModelResult, Profile } from '../shared/types.js';

const text = (max: number) => z.string().max(max);
const providerSchema = z.enum(['codex', 'claude', 'opencode', 'antigravity']);
const roundSchema = z.enum(['project', 'technical', 'coding', 'writing', 'design', 'behavioral', 'hr']);
const profileSchema = z.object({ name: text(160), role: text(300), experience: text(1000), employer: text(300), location: text(300).optional(), stack: z.array(text(120)).max(40), markets: z.array(text(120)).max(20), goal: text(3000), targetDate: text(30), weeklyHours: z.number().min(0).max(80), gaps: z.array(text(500)).max(30), projects: z.array(text(1000)).max(30), language:text(120).optional(),accommodations:text(1000).optional(),interviewStages:z.array(text(200)).max(10).optional(),dailyMinutes:z.number().int().min(5).max(240).optional(),studyDays:z.array(z.number().int().min(0).max(6)).max(7).optional(),confirmed: z.boolean(), company: text(200).optional(), companyType: z.enum(['mnc','startup','product','bank']).optional(), jobDescription: text(12000).optional(), resumeText: text(60000).optional(), resumeName: text(200).optional() });
// Validate edits without invalidating older snapshots or portable archives.
const profileUpdateSchema = profileSchema.extend({ name: text(160).trim().min(1), role: text(300).trim().min(1), targetDate: z.iso.date(), weeklyHours: z.number().int().min(1).max(40) });
const assessmentSchema = z.object({ status: z.enum(['assessed', 'not_assessed']), score: z.number().min(0).max(100).optional(), confidence: z.enum(['low', 'medium', 'high']).optional(), strengths: z.array(text(1500)).max(10), improvements: z.array(text(1500)).max(10), evidence: z.array(z.object({ quote: text(2000), observation: text(1500) })).max(12), nextExercise: text(4000), rubricVersion: text(80), reason: text(3000).optional() }).superRefine((value, context) => {
  if (value.status === 'not_assessed' && value.score !== undefined) context.addIssue({ code: 'custom', message: 'Unassessed answers cannot have a score.' });
  if (value.status === 'assessed' && value.score === undefined) context.addIssue({ code: 'custom', message: 'An assessed answer needs a score.' });
});
const integritySchema = z.object({ type: text(80).min(1), at: text(80).optional(), detail: text(1000).optional() });
const turnSchema = z.object({ id: text(100).min(1), question: text(6000), answer: text(18000).optional(), at: text(80), assessment: assessmentSchema.optional() });
const interviewerSettingsSchema=z.object({stage:z.enum(['screen','technical','behavioral','work_sample']),persona:z.enum(['supportive','neutral','probing']),pressure:z.enum(['relaxed','standard','timeboxed'])}).strict();
const interviewSchema = z.object({ id: text(100).min(1), provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120), createdAt: text(80), updatedAt: text(80), status: z.enum(['active', 'completed']), settings:interviewerSettingsSchema.optional(),elapsedSeconds: z.number().int().min(0).max(43200).optional(), draft: text(18000).optional(), turns: z.array(turnSchema).min(1).max(21), integrity: z.array(z.object({ type: text(80), at: text(80), detail: text(1000).optional() })).max(1000), profileSnapshot: profileSchema, assessment: assessmentSchema.optional() });
const taskSchema = z.object({ id: text(120).min(1), title: text(300), skill: text(300), instruction: text(4000), sourceUrl: z.string().url().max(2000).refine(value => /^https?:\/\//.test(value)).optional(), durationMinutes: z.number().int().min(1).max(240), completed: z.boolean(), dueAt: text(80), sessionId: text(100).optional(), answer: text(18000).optional(), source: z.enum(['coach','interview','library']).optional(),updatedAt:text(80).optional(),competencyId:text(100).optional(),prerequisiteIds:z.array(text(120)).max(12).optional(),planState:z.enum(['active','deferred']).optional(),planReason:text(1200).optional() });
const coachMessageSchema = z.object({ id: text(100).min(1), role: z.enum(['user','assistant']), content: text(12000), at: text(80) });
const suggestionsSchema = profileSchema.pick({role:true,experience:true,employer:true,location:true,stack:true,markets:true,goal:true,gaps:true,projects:true}).partial().strict();
const coachStateSchema = z.object({ messages:z.array(coachMessageSchema).max(200), profileSuggestions:suggestionsSchema, generatedAt:text(80),teachingAction:z.string().max(100).optional(),planDecision:z.string().max(100).optional(),planReason:text(1200).optional() });
const taskChangeSchema=z.object({taskId:text(120).min(1),action:z.enum(['keep','modify','defer']),reason:text(1200).min(1),durationMinutes:z.number().int().min(5).max(120).optional(),instruction:text(4000).trim().min(1).optional()}).strict();
const coachResultSchema = z.object({reply:text(12000).trim().min(1),teachingAction:z.enum(['clarify','explain','worked_example','guided_attempt','hint','teach_back','independent_check','reflection']).optional(),planDecision:z.enum(['keep','append','modify','defer','replace']).optional(),planReason:text(1200).optional(),taskChanges:z.array(taskChangeSchema).max(12).optional(),profileSuggestions:suggestionsSchema,tasks:z.array(z.object({title:text(300).trim().min(1),skill:text(300).trim().min(1),instruction:text(4000).trim().min(1),durationMinutes:z.number().int().min(5).max(120),competencyId:text(100).optional(),prerequisiteIds:z.array(text(120)).max(12).optional()}).strict()).max(4)}).strict();
const coachReplaySchema=z.object({id:text(100).min(1),fingerprint:text(64),response:coachResultSchema.extend({tasks:z.array(taskSchema).max(50000),messages:z.array(coachMessageSchema).max(200),policyVersion:text(100).optional(),appliedChanges:z.array(taskChangeSchema).max(12).optional()})});
const archiveSchema = z.object({ version: z.literal(1), profile: profileSchema, interviews: z.array(interviewSchema).max(10000), tasks: z.array(taskSchema).max(50000), coach:coachStateSchema.optional(), practice:practiceStateSchema.optional(),diagnostics:diagnosticStateSchema.optional(),coachRequests:z.array(coachReplaySchema).max(200).optional() });
const passphraseSchema = z.string().min(12).max(1024);
const encryptedBackupSchema = z.object({ version: z.literal(1), algorithm: z.literal('AES-256-GCM'), kdf: z.literal('scrypt'), salt: text(64), iv: text(64), tag: text(64), ciphertext: text(8 * 1024 * 1024) });
const notAssessed = (reason: string): Assessment => ({ status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'v1', reason });
type GenerateInput = Parameters<typeof generateTurn>[0];
export interface AppOptions { store?: VaultStore; env?: NodeJS.ProcessEnv; generate?: (input: GenerateInput) => Promise<ModelResult>; coach?: typeof generateCoaching; providerStatuses?: typeof getProviderStatuses; providerCheck?: typeof checkProvider; verifySupabaseToken?: (token: string) => Promise<VerifiedSupabaseIdentity | undefined>; staticRoot?: string | false }

/** Feedback is retained in the vault but withheld from an unfinished exam. */
function visibleInterview(interview: Interview): Interview {
  if (interview.mode !== 'exam' || interview.status !== 'active') return interview;
  const visible = structuredClone(interview);
  delete visible.assessment;
  visible.turns.forEach(turn => { if (turn.assessment?.status === 'assessed') delete turn.assessment; });
  return visible;
}

export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const env = options.env ?? process.env;
  const store = options.store ?? new VaultStore(resolve(env.INTERVIEW_DATA_DIR || '.data', 'vault.sqlite'), loadVaultKey(env));
  const app = Fastify({ logger: env.NODE_ENV !== 'test', bodyLimit: 8 * 1024 * 1024 });
  configureLocalBoundary(app, env);
  configureAuth(app, store, env, options.verifySupabaseToken);
  await registerLabRoutes(app, store);
  await registerNativeLabRoutes(app, store);
  await registerSpeechRoutes(app, () => speechStatus(env));
  await registerPracticeRoutes(app,store);
  if (!options.store) app.addHook('onClose', async () => store.close());
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ProviderError) return reply.code(error.code === 'BUSY' ? 429 : error.code === 'INVALID_MODEL' ? 400 : 503).send({ error:error.message, code:error.code });
    if (error instanceof ZodError) return reply.code(400).send({ error: 'Invalid request.', issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
    const failure = error as Error & { statusCode?: number };
    const status = failure.statusCode && failure.statusCode >= 400 && failure.statusCode < 500 ? failure.statusCode : 500;
    if (status === 500) app.log.error({ err: error }, 'Companion request failed');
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
  const projectInterview = (owner:string,session:Interview):Interview => {
    const corrections=store.list<{id:string;interviewId:string;turnId:string;text:string;invalidatesAssessment:boolean}>(owner,'corrections').filter(item=>item.interviewId===session.id&&item.invalidatesAssessment);
    if(!corrections.length)return session;
    const projected={...session,turns:session.turns.map(turn=>{const correction=corrections.find(item=>item.turnId===turn.id);return correction?{...turn,originalAnswer:turn.answer,originalAssessment:turn.assessment,correctionId:correction.id,answer:correction.text,assessment:notAssessed('Transcript corrected. The original assessment does not assess the corrected wording.')}:turn;})};
    projected.assessment=summarizeInterview(projected);return projected;
  };
  const evidenceInterviews = (owner:string) => store.list<Interview>(owner,'interviews').map(session=>projectInterview(owner,session));
  const coachRequestsFor=(owner:string)=>(store.get<string[]>(owner,'meta','coachRequestKeys')??[]).slice(-200).flatMap(id=>{const saved=store.get<{fingerprint:string;response:unknown}>(owner,'coach-requests',id);return saved?[{id,...saved}]:[];});
  const memoryFor=(owner:string)=>buildLearnerMemory(profileFor(owner),evidenceInterviews(owner),16,exportDiagnosticState(store,owner).checks);
  const busy = new Set<string>();
  const controllers = new Map<string, AbortController>();
  await registerDiagnosticRoutes(app,store,{generate:options.generate??generateTurn,busy,controllers});
  app.addHook('preClose', async () => { controllers.forEach(controller => controller.abort()); });
  const exerciseTasks = (owner: string, interview: Interview) => {
    const assessed = interview.turns.filter(turn => turn.assessment?.status === 'assessed' && turn.assessment.nextExercise.trim());
    if (!assessed.length || (interview.mode === 'exam' && interview.status === 'active')) return;
    tasksFor(owner);
    assessed.forEach(turn => {
      const id = `exercise-${turn.id}`;
      if (store.get(owner, 'tasks', id)) return;
      const task: LearningTask = { id, title: `${rounds[interview.round].title}: next exercise`, skill: rounds[interview.round].skills[0]!, instruction: turn.assessment!.nextExercise, durationMinutes: 20, completed: false, dueAt: new Date().toISOString(), sessionId: interview.id, source:'interview' };
      store.put(owner, 'tasks', id, task);
    });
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
  app.put('/api/profile', async request => {
    const profile=profileUpdateSchema.parse(request.body);
    store.transaction(()=>{store.put(request.ownerId,'profile','main',profile);if(profile.confirmed){const coach=coachFor(request.ownerId);store.put(request.ownerId,'coach','main',{...coach,profileSuggestions:{}});}});
    return profile;
  });
  app.get('/api/learning-plan', async request => {
    const coach=coachFor(request.ownerId);
    return {...buildLearningPlan(profileFor(request.ownerId),evidenceInterviews(request.ownerId),visibleTasks(request.ownerId)),memory:memoryFor(request.ownerId),diagnostic:diagnosticView(store,request.ownerId,profileFor(request.ownerId)),teachingAction:coach.teachingAction,planDecision:coach.planDecision,planReason:coach.planReason,coachMessages:coach.messages,profileSuggestions:coach.profileSuggestions,generatedAt:coach.generatedAt||undefined};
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
      const profile=profileFor(owner),state=coachFor(owner),taskSnapshot=JSON.stringify(visibleTasks(owner)),evidenceSnapshot=JSON.stringify({interviews:evidenceInterviews(owner),checks:exportDiagnosticState(store,owner).checks});
      const raw=await(options.coach??generateCoaching)({...input,profile,messages:state.messages.slice(-24).map(({role,content})=>({role,content})),memory:memoryFor(owner),interviews:evidenceInterviews(owner).filter(session=>session.status==='completed').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,6).map(session=>({round:session.round,assessment:session.assessment,answers:session.turns.filter(turn=>turn.answer!==undefined).slice(-6).map(turn=>({question:turn.question,answer:turn.answer!}))})),tasks:visibleTasks(owner).sort((a,b)=>Number(Boolean(b.answer))-Number(Boolean(a.answer))||(b.updatedAt??b.dueAt).localeCompare(a.updatedAt??a.dueAt)).slice(0,40),signal:controller.signal});
      if(controller.signal.aborted)throw new ProviderError('CANCELLED','Your tutor request was cancelled. Try again.');
      if(JSON.stringify(profileFor(owner))!==JSON.stringify(profile))return reply.code(409).send({error:'Your profile changed while the tutor was responding. Send your message again to use the updated profile.'});
      if(JSON.stringify({interviews:evidenceInterviews(owner),checks:exportDiagnosticState(store,owner).checks})!==evidenceSnapshot)return reply.code(409).send({error:'Your evidence changed while the tutor was responding. Send your message again to use current evidence.'});
      if(JSON.stringify(visibleTasks(owner))!==taskSnapshot)return reply.code(409).send({error:'Your saved work changed while the tutor was responding. Send your message again; your work is safe.'});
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
      if(result.data.tasks.some(task=>(task.competencyId&&!allowedCompetencies.has(task.competencyId))||task.prerequisiteIds?.some(id=>!existing.some(item=>item.id===id))))throw new ProviderError('INVALID_RESPONSE','The tutor proposed an unknown competency or prerequisite. Your queue was not changed.');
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
      store.transaction(()=>{
        if(wantsReplace)for(const old of existing)if(old.source==='coach'&&!old.completed&&!old.answer)store.delete(owner,'tasks',old.id);
        if (!wantsReplace && result.data.planDecision === 'keep') {
          // Keep the saved queue intact for explanations and clarifications.
          tasks.splice(0, tasks.length);
        }
        appliedChanges.forEach(change=>{const old=existing.find(task=>task.id===change.taskId)!;if(wantsReplace&&!old.completed&&!old.answer&&old.source==='coach')return;store.put(owner,'tasks',old.id,{...old,...(change.action==='modify'?{instruction:change.instruction??old.instruction,durationMinutes:change.durationMinutes??old.durationMinutes,planState:'active'}:change.action==='defer'?{planState:'deferred'}:{}),planReason:change.reason,updatedAt:at});});
        tasks.forEach(task=>{if(!store.get(owner,'tasks',task.id))store.put(owner,'tasks',task.id,task);});
        store.put(owner,'coach','main',{messages,profileSuggestions:result.data.profileSuggestions,generatedAt:at,teachingAction:result.data.teachingAction,planDecision:decision,planReason});
        if(input.requestId){const response={...result.data,planDecision:decision,planReason,tasks:visibleTasks(owner),messages,policyVersion:'tutor-policy-v1',appliedChanges};store.put(owner,'coach-requests',input.requestId,{fingerprint:requestFingerprint,response});const keys=store.get<string[]>(owner,'meta','coachRequestKeys')??[];keys.push(input.requestId);while(keys.length>200){const expired=keys.shift();if(expired)store.delete(owner,'coach-requests',expired);}store.put(owner,'meta','coachRequestKeys',keys);}
      });
      const response={...result.data,planDecision:decision,planReason,tasks:visibleTasks(owner),messages,policyVersion:'tutor-policy-v1',appliedChanges};
      return response;
    }finally{clearTimeout(timeout);busy.delete(lock);controllers.delete(lock);}
  });
  app.get('/api/providers', async () => (options.providerStatuses ?? getProviderStatuses)());
  app.post('/api/providers/:id/check', async request => (options.providerCheck ?? checkProvider)(providerSchema.parse((request.params as { id: string }).id)));
  app.get('/api/interviews', async request => store.list<Interview>(request.ownerId, 'interviews').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(session=>visibleInterview(projectInterview(request.ownerId,session))));
  app.post('/api/interviews', async (request,reply) => {
    const input = z.object({ provider: providerSchema, model: text(200).optional(), round: roundSchema, mode: z.enum(['learn', 'exam']), durationMinutes: z.number().int().min(5).max(120),settings:interviewerSettingsSchema.optional() }).parse(request.body);
    const profile = profileFor(request.ownerId);
    if (!profile.confirmed) throw Object.assign(new Error('Confirm your profile before starting an interview.'), { statusCode: 409 });
    const lock=`${request.ownerId}:new-interview`;
    if(busy.has(lock))return reply.code(409).send({error:'An interview is already being prepared. Wait for it to finish.'});
    busy.add(lock);
    const controller=new AbortController();controllers.set(lock,controller);
    const timeout=setTimeout(()=>controller.abort(),120000);
    try {
      const recentHistory=store.list<Interview>(request.ownerId,'interviews').sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,8).map(session=>({round:session.round,questions:session.turns.slice(-6).map(turn=>turn.question),improvements:session.status==='completed'?session.assessment?.improvements??[]:[]}));
      const raw=await(options.generate??generateTurn)({...input,interviewerSettings:input.settings,profile,turns:[],recentHistory,signal:controller.signal});
      if(controller.signal.aborted)throw new ProviderError('CANCELLED','Interview preparation was cancelled. Try again.');
      const result=z.object({question:text(6000).trim().min(1),done:z.literal(false),assessment:assessmentSchema}).safeParse(raw);
      if(!result.success||result.data.assessment.status!=='not_assessed'||!result.data.assessment.reason?.trim()||result.data.assessment.confidence!==undefined||result.data.assessment.evidence.length||result.data.assessment.strengths.length||result.data.assessment.improvements.length)throw new ProviderError('INVALID_RESPONSE','The provider could not generate a valid opening question. No interview was created. Try again.');
      if(JSON.stringify(profileFor(request.ownerId))!==JSON.stringify(profile))return reply.code(409).send({error:'Your profile changed while preparing the interview. Start again with your updated profile.'});
      const at=new Date().toISOString();
      const interview:Interview={id:randomUUID(),...input,createdAt:at,updatedAt:at,status:'active',elapsedSeconds:0,draft:'',turns:[{id:randomUUID(),question:result.data.question,at}],integrity:[],profileSnapshot:profile};
      return store.put(request.ownerId,'interviews',interview.id,interview);
    }finally{clearTimeout(timeout);busy.delete(lock);controllers.delete(lock);}
  });
  app.get('/api/interviews/:id', async (request, reply) => {
    const interview = getInterview(request.ownerId, (request.params as { id: string }).id);
    return interview ? visibleInterview(projectInterview(request.ownerId,interview)) : reply.code(404).send({ error: 'Interview not found.' });
  });
  app.post('/api/interviews/:id/turn', async (request, reply) => {
    const { answer, elapsedSeconds } = z.object({ answer: z.string().trim().min(1).max(18000), elapsedSeconds: z.number().int().min(0).max(43200).optional() }).parse(request.body);
    const { id } = request.params as { id: string };
    const lock = `${request.ownerId}:${id}`;
    if (busy.has(lock)) return reply.code(409).send({ error: 'This answer is already being assessed.' });
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    if (interview.status !== 'active') return reply.code(409).send({ error: 'This interview is complete.' });
    const turn = interview.turns.at(-1)!;
    if (turn.answer && (turn.assessment?.status !== 'not_assessed' || turn.answer !== answer)) return reply.code(409).send({ error: 'Retry the same saved answer, or complete this interview.' });
    if (!turn.answer && interview.turns.filter(t => t.answer !== undefined).length >= 20) return reply.code(409).send({ error: 'This interview reached the 20-answer limit. Complete it and begin another.' });
    if (JSON.stringify(interview.turns).length + answer.length > 100000) return reply.code(413).send({ error: 'This interview reached its context limit. Complete it and begin another.' });
    busy.add(lock);
    turn.answer = answer;
    interview.draft = '';
    if (elapsedSeconds !== undefined) interview.elapsedSeconds = Math.max(interview.elapsedSeconds??0, elapsedSeconds);
    turn.assessment = notAssessed('Assessment is pending.');
    interview.updatedAt = new Date().toISOString();
    store.put(request.ownerId, 'interviews', id, interview);
    const controller = new AbortController();
    controllers.set(lock, controller);
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const raw = await (options.generate ?? generateTurn)({ provider: interview.provider, model: interview.model, profile: interview.profileSnapshot, round: interview.round, mode: interview.mode,settings:interview.settings,interviewerSettings:interview.settings, turns: interview.turns, signal: controller.signal });
      if (controller.signal.aborted) throw new ProviderError('CANCELLED', 'Assessment cancelled.');
      const result = z.object({ question: text(6000), assessment: assessmentSchema, done: z.boolean() }).parse(raw);
      if((result.done&&result.question.trim())||(!result.done&&!result.question.trim()))throw new Error('The provider returned an inconsistent follow-up.');
      if (result.assessment.status==='assessed' && (!result.assessment.evidence.length||!result.assessment.confidence||result.assessment.confidence==='low'||result.assessment.evidence.some(item => item.quote.trim().length<3 || !answer.includes(item.quote)))) throw new Error('Assessment evidence did not match the saved answer.');
      if(result.assessment.status==='not_assessed'&&(result.assessment.confidence!==undefined||!result.assessment.reason?.trim()||result.assessment.evidence.length||result.assessment.strengths.length||result.assessment.improvements.length))throw new Error('An unassessed answer cannot contain unsupported feedback.');
      turn.assessment = result.assessment;
      interview.assessment = result.assessment;
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      const answered = interview.turns.filter(t => t.answer !== undefined).length;
      if (result.done || answered >= 20 || !result.question.trim()) interview.status = 'completed';
      else interview.turns.push({ id: randomUUID(), question: result.question, at: new Date().toISOString() });
      interview.updatedAt = new Date().toISOString();
      if (interview.status === 'completed') interview.assessment = summarizeInterview(interview);
      store.put(request.ownerId, 'interviews', id, interview);
      exerciseTasks(request.ownerId, interview);
      return { interview: visibleInterview(projectInterview(request.ownerId,interview)) };
    } catch (error) {
      const message = controller.signal.aborted ? 'Assessment cancelled. Your answer is saved; retry the same answer when ready.' : error instanceof ProviderError ? `${error.message} Your answer is saved; retry the same answer after resolving this issue.` : 'Your answer is saved. The selected CLI could not return a valid assessment. Check the provider and retry the same answer.';
      turn.assessment = notAssessed(message);
      interview.integrity = getInterview(request.ownerId, id)?.integrity ?? interview.integrity;
      interview.updatedAt = new Date().toISOString();
      store.put(request.ownerId, 'interviews', id, interview);
      return { interview: visibleInterview(projectInterview(request.ownerId,interview)), recoverableError: message };
    } finally { clearTimeout(timeout); busy.delete(lock); controllers.delete(lock); }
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
    if(busy.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for the current assessment before saving a draft.'});
    const input=z.object({elapsedSeconds:z.number().int().min(0).max(43200),draft:text(18000)}).parse(request.body);
    const interview=getInterview(request.ownerId,id);if(!interview)return reply.code(404).send({error:'Interview not found.'});
    if(interview.status!=='active')return reply.code(409).send({error:'This interview is complete.'});
    interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,input.elapsedSeconds);interview.draft=input.draft;interview.updatedAt=new Date().toISOString();
    store.put(request.ownerId,'interviews',id,interview);return {ok:true,interview:visibleInterview(projectInterview(request.ownerId,interview))};
  });
  app.post('/api/interviews/:id/complete', async (request, reply) => {
    const { id } = request.params as { id: string };
    if (busy.has(`${request.ownerId}:${id}`)) return reply.code(409).send({ error: 'Wait for the current assessment to finish.' });
    const interview = getInterview(request.ownerId, id);
    if (!interview) return reply.code(404).send({ error: 'Interview not found.' });
    const progress=z.object({elapsedSeconds:z.number().int().min(0).max(43200).optional()}).parse(request.body??{});
    if(progress.elapsedSeconds!==undefined)interview.elapsedSeconds=Math.max(interview.elapsedSeconds??0,progress.elapsedSeconds);
    interview.status = 'completed'; interview.updatedAt = new Date().toISOString();
    interview.assessment = summarizeInterview(interview);
    store.put(request.ownerId, 'interviews', id, interview);
    exerciseTasks(request.ownerId, interview);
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
    const archive = { version: 1 as const, exportedAt: new Date().toISOString(), profile: profileFor(request.ownerId), interviews: store.list<Interview>(request.ownerId, 'interviews'), tasks: tasksFor(request.ownerId),coach:coachFor(request.ownerId),practice:exportPracticeState(store,request.ownerId),diagnostics:exportDiagnosticState(store,request.ownerId),coachRequests:coachRequestsFor(request.ownerId) };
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
      tasksFor(request.ownerId);
      store.transaction(() => { store.put(request.ownerId, 'profile', 'main', archive.profile); archive.interviews.forEach(item => store.put(request.ownerId, 'interviews', item.id, item)); archive.tasks.forEach(item => store.put(request.ownerId, 'tasks', item.id, item)); if(archive.coach)store.put(request.ownerId,'coach','main',archive.coach); if(archive.practice)importPracticeState(store,request.ownerId,archive.practice); if(archive.diagnostics)importDiagnosticState(store,request.ownerId,archive.diagnostics); if(archive.coachRequests){const keys=new Set(store.get<string[]>(request.ownerId,'meta','coachRequestKeys')??[]);for(const item of archive.coachRequests){store.put(request.ownerId,'coach-requests',item.id,{fingerprint:item.fingerprint,response:item.response});keys.add(item.id);}const kept=[...keys].slice(-200);for(const id of keys)if(!kept.includes(id))store.delete(request.ownerId,'coach-requests',id);store.put(request.ownerId,'meta','coachRequestKeys',kept);} store.put(request.ownerId, 'meta', 'tasksInitialized', true); });
      return { ok: true, interviews: archive.interviews.length, tasks: archive.tasks.length };
    } finally { busy.delete(lock); }
  });
  app.delete('/api/data', async (request, reply) => {
    if ([...busy].some(key => key.startsWith(`${request.ownerId}:`))) return reply.code(409).send({ error: 'Wait for ongoing assessments before deleting data.' });
    store.deleteOwner(request.ownerId); return { ok: true };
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
    app.setNotFoundHandler((request, reply) => request.url.startsWith('/api/') ? reply.code(404).send({ error: 'API route not found.' }) : reply.sendFile('index.html'));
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
