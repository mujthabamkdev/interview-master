import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VaultStore } from './store.js';
import type { Assessment, ModelResult, Profile } from '../shared/types.js';
import type { GenerateTurnInput } from './providers.js';
import { rolePacks, selectRolePacks, type Competency } from '../shared/role-packs.js';
import { goalFingerprint } from './learner-identity.js';
export { goalFingerprint } from './learner-identity.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=(max:number)=>z.string().max(max);
const assessment=z.object({status:z.enum(['assessed','not_assessed']),score:z.number().finite().min(0).max(100).optional(),confidence:z.enum(['low','medium','high']).optional(),strengths:z.array(text(1500)).max(10),improvements:z.array(text(1500)).max(10),evidence:z.array(z.object({quote:text(2000),observation:text(1500)})).max(12),nextExercise:text(4000),rubricVersion:text(100),reason:text(3000).optional()});
const checkSchema=z.object({id:text(100),requestId:text(100),goalFingerprint:text(64),purpose:z.enum(['diagnostic','retrieval']),competencyId:text(100),itemId:text(100),question:text(6000),createdAt:text(80),notBeforeAt:text(80),answer:text(18000).optional(),assistance:z.enum(['none','hint','worked-example','unknown']),transcriptionQuality:z.enum(['clear','uncertain','corrected']),status:z.enum(['awaiting_answer','pending','assessed','not_assessed']),assessment:assessment.optional(),evaluator:text(200).optional(),attemptedAt:text(80).optional(),nextReviewAt:text(80).optional(),previousCheckId:text(100).optional(),exposure:z.enum(['unseen-bank-item','repeated-item']),delay:z.enum(['immediate','delayed']),revealedAt:text(80).optional(),supersedes:text(100).optional(),revisions:z.array(z.object({answer:text(18000),assessment:assessment.optional(),correctedAt:text(80),evaluator:text(200).optional(),assistance:text(30)})).max(20).optional()}).strict();
export type RecallCheck=z.infer<typeof checkSchema>;
const diagnosticSchema=z.object({id:text(100),requestId:text(100),goalFingerprint:text(64),competencyIds:z.array(text(100)).max(6),checkIds:z.array(text(100)).max(12),status:z.enum(['active','completed','invalidated']),createdAt:text(80),updatedAt:text(80),stopReason:text(1000).optional()}).strict();
export const diagnosticStateSchema=z.object({checks:z.array(checkSchema).max(5000),sessions:z.array(diagnosticSchema).max(1000)}).strict();
export function exportDiagnosticState(store:VaultStore,owner:string){return diagnosticStateSchema.parse({checks:store.list(owner,'recall-checks'),sessions:store.list(owner,'diagnostics')});}
export function importDiagnosticState(store:VaultStore,owner:string,raw:unknown){const incoming=diagnosticStateSchema.parse(raw);const state=diagnosticStateSchema.parse({checks:[...new Map([...store.list<RecallCheck>(owner,'recall-checks'),...incoming.checks].map(item=>[item.id,item])).values()],sessions:[...new Map([...store.list<z.infer<typeof diagnosticSchema>>(owner,'diagnostics'),...incoming.sessions].map(item=>[item.id,item])).values()]});for(const item of state.checks)store.put(owner,'recall-checks',item.id,item);for(const item of state.sessions)store.put(owner,'diagnostics',item.id,item);}
const competencyFor=(id:string)=>rolePacks.flatMap(pack=>pack.competencies).find(item=>item.id===id);
const itemId=(competency:Competency,index:number)=>`item-${hash([competency.id,index,competency.questionPrompts[index]]).slice(0,40)}`;
function visible(check:RecallCheck){return {...check,lessonAvailable:Boolean(check.answer?.trim()),note:'Bank-item exposure is tracked exactly; an unexposed prompt is not proof of transfer or independently validated difficulty.'};}
function makeCheck(store:VaultStore,owner:string,profile:Profile,competency:Competency,purpose:'diagnostic'|'retrieval',requestId:string,now=new Date()):RecallCheck {
 const checks=store.list<RecallCheck>(owner,'recall-checks').filter(check=>check.competencyId===competency.id), fingerprint=goalFingerprint(profile);
 if(store.list(owner,'recall-checks').length>=5000)throw Object.assign(new Error('Recall-check limit reached. Export or delete old practice data.'),{statusCode:409});
 const previouslyExposed=new Set(checks.map(check=>check.itemId));
 const index=competency.questionPrompts.findIndex((_,i)=>!previouslyExposed.has(itemId(competency,i)));
 const selected=index<0?checks.length%competency.questionPrompts.length:index;
 const previous=checks.filter(check=>check.attemptedAt&&check.goalFingerprint===fingerprint).sort((a,b)=>b.attemptedAt!.localeCompare(a.attemptedAt!))[0];
 const id=`recall-${hash([purpose,requestId]).slice(0,48)}`,notBeforeAt=purpose==='retrieval'&&previous?.nextReviewAt?previous.nextReviewAt:now.toISOString();
 return {id,requestId,goalFingerprint:fingerprint,purpose,competencyId:competency.id,itemId:itemId(competency,selected),question:competency.questionPrompts[selected]!,createdAt:now.toISOString(),notBeforeAt,assistance:'unknown',transcriptionQuality:'clear',status:'awaiting_answer',previousCheckId:previous?.id,exposure:index<0?'repeated-item':'unseen-bank-item',delay:previous&&Date.parse(notBeforeAt)>Date.parse(previous.attemptedAt!)?'delayed':'immediate'};
}
function validAssessment(value:unknown,answer:string):Assessment {
 const parsed=assessment.parse(value);
 if(parsed.status==='assessed'){
  if(parsed.score===undefined||!parsed.confidence||parsed.confidence==='low'||!parsed.evidence.length||parsed.evidence.some(item=>item.quote.trim().length<3||!answer.includes(item.quote)))throw new Error('Unsupported assessment');
 }else if(parsed.score!==undefined||parsed.confidence!==undefined||parsed.evidence.length||parsed.strengths.length||parsed.improvements.length||!parsed.reason?.trim())throw new Error('Unsupported unassessed feedback');
 return parsed;
}
function reviewDate(check:RecallCheck,previous:RecallCheck|undefined,profile:Profile,now:Date){
 // An adjustable product heuristic, not a claimed scientific universal schedule.
 const availabilityDays=Math.max(1,Math.ceil(7/Math.max(1,Math.min(7,profile.weeklyHours))));
 const elapsed=previous?.attemptedAt?Math.max(1,(now.getTime()-Date.parse(previous.attemptedAt))/86400000):availabilityDays;
 const independent=check.assistance==='none'&&check.assessment?.status==='assessed'&&(check.assessment.score??0)>=75;
 const delayDays=independent?Math.max(availabilityDays,Math.min(30,Math.ceil(elapsed*1.5))):availabilityDays;
 return new Date(now.getTime()+delayDays*86400000).toISOString();
}
export function diagnosticView(store:VaultStore,owner:string,profile:Profile){
 const state=exportDiagnosticState(store,owner),fingerprint=goalFingerprint(profile);
 const latest=new Map<string,RecallCheck>();for(const check of state.checks.filter(item=>item.goalFingerprint===fingerprint&&item.nextReviewAt)){const before=latest.get(check.competencyId);if(!before||Date.parse(check.attemptedAt??check.createdAt)>=Date.parse(before.attemptedAt??before.createdAt))latest.set(check.competencyId,check);}
 return {version:'diagnostic-v1',goalFingerprint:fingerprint,sessions:state.sessions.map(session=>session.goalFingerprint===fingerprint?session:{...session,status:'invalidated',stopReason:'Target goal changed. Earlier answers remain provenance but are not the current diagnosis.'}),checks:state.checks.map(visible),due:[...latest.values()].filter(check=>check.nextReviewAt&&Date.parse(check.nextReviewAt)<=Date.now()).map(check=>({checkId:check.id,competencyId:check.competencyId,dueAt:check.nextReviewAt})),note:'Diagnostic observations are provisional. Uncertain transcripts and unsupported evaluations do not establish a gap or competence. Completion and assisted success never award mastery.'};
}
export async function registerDiagnosticRoutes(app:FastifyInstance,store:VaultStore,options:{generate:(input:GenerateTurnInput)=>Promise<ModelResult>;busy?:Set<string>;controllers?:Map<string,AbortController>}){
 const active=new Map<string,AbortController>();
 app.addHook('preClose',async()=>{for(const controller of active.values())controller.abort();});
 const profileFor=(owner:string)=>store.get<Profile>(owner,'profile','main');
 const requireProfile=(owner:string)=>{const profile=profileFor(owner);if(!profile?.confirmed||!profile.role.trim())throw Object.assign(new Error('Review and confirm your target profile before diagnosis.'),{statusCode:409});return profile;};
 app.get('/api/diagnostics',async request=>{const profile=profileFor(request.ownerId);return profile?diagnosticView(store,request.ownerId,profile):{sessions:[],checks:[],due:[]};});
 app.post('/api/diagnostics',async(request,reply)=>{
  const {requestId}=z.object({requestId:text(100).min(1)}).strict().parse(request.body),profile=requireProfile(request.ownerId),id=`diagnostic-${hash(requestId).slice(0,48)}`;
  const existing=store.get<z.infer<typeof diagnosticSchema>>(request.ownerId,'diagnostics',id);if(existing){if(existing.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'This discovery request belongs to an earlier target. Start a new diagnostic.'});return {...existing,checks:existing.checkIds.map(id=>store.get<RecallCheck>(request.ownerId,'recall-checks',id)).filter(Boolean).map(check=>visible(check!))};}
  if(store.list(request.ownerId,'diagnostics').length>=1000)return reply.code(409).send({error:'Diagnostic session limit reached.'});
  const prior=store.list<RecallCheck>(request.ownerId,'recall-checks');
  const competencies=selectRolePacks(profile).flatMap(pack=>pack.competencies).sort((a,b)=>{
   const score=(id:string)=>{const last=prior.filter(check=>check.competencyId===id).at(-1);return !last?0:last.assessment?.status==='assessed'?(last.assessment.score??0):20;};return score(a.id)-score(b.id);
  }).slice(0,6);
  const at=new Date().toISOString(),first=makeCheck(store,request.ownerId,profile,competencies[0]!,'diagnostic',`${requestId}:0`);
  const session={id,requestId,goalFingerprint:goalFingerprint(profile),competencyIds:competencies.map(item=>item.id),checkIds:[first.id],status:'active' as const,createdAt:at,updatedAt:at};
  store.transaction(()=>{store.put(request.ownerId,'recall-checks',first.id,first);store.put(request.ownerId,'diagnostics',id,session);});
  return {...session,checks:[visible(first)]};
 });
 app.post('/api/diagnostics/:id/next',async(request,reply)=>{
  const profile=requireProfile(request.ownerId),session=store.get<z.infer<typeof diagnosticSchema>>(request.ownerId,'diagnostics',(request.params as {id:string}).id);
  if(!session)return reply.code(404).send({error:'Diagnostic not found.'});
  if(session.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'Your target changed. Start a new diagnostic; earlier evidence remains saved.'});
  const checks=session.checkIds.map(id=>store.get<RecallCheck>(request.ownerId,'recall-checks',id)!).filter(Boolean),last=checks.at(-1)!;
  if(last.status==='pending'||last.status==='awaiting_answer')return reply.code(409).send({error:'Submit or resolve the current answer first.'});
  const assessed=checks.filter(check=>check.status==='assessed'&&check.transcriptionQuality!=='uncertain');
  const stop=checks.length>=session.competencyIds.length||assessed.length>=3||checks.length>=6;
  if(stop){const result={...session,status:'completed' as const,updatedAt:new Date().toISOString(),stopReason:assessed.length>=3?'Three supported observations are enough for an initial, provisional next-step plan.':'Initial probe limit reached. Uncertainty remains visible; no full syllabus or mastery is inferred.'};store.put(request.ownerId,'diagnostics',session.id,result);return {...result,checks:checks.map(visible)};}
  if(session.status==='completed')return {...session,checks:checks.map(visible)};
  const competency=competencyFor(session.competencyIds[checks.length]!)!,check=makeCheck(store,request.ownerId,profile,competency,'diagnostic',`${session.requestId}:${checks.length}`);
  const updated={...session,checkIds:[...session.checkIds,check.id],updatedAt:new Date().toISOString()};
  store.transaction(()=>{store.put(request.ownerId,'recall-checks',check.id,check);store.put(request.ownerId,'diagnostics',session.id,updated);});
  return {...updated,checks:[...checks,check].map(visible)};
 });
 app.post('/api/retrieval',async(request,reply)=>{
  const input=z.object({requestId:text(100).min(1),competencyId:text(100).min(1)}).strict().parse(request.body),profile=requireProfile(request.ownerId),competency=competencyFor(input.competencyId);
  if(!competency||!selectRolePacks(profile).some(pack=>pack.competencies.some(item=>item.id===competency.id)))return reply.code(400).send({error:'Choose a competency in your current role packs.'});
  const id=`recall-${hash(['retrieval',input.requestId]).slice(0,48)}`,existing=store.get<RecallCheck>(request.ownerId,'recall-checks',id);
  if(existing){if(existing.competencyId!==input.competencyId)return reply.code(409).send({error:'Request key was already used for another competency.'});return visible(existing);}
  const pending=store.list<RecallCheck>(request.ownerId,'recall-checks').find(check=>check.purpose==='retrieval'&&check.competencyId===input.competencyId&&check.goalFingerprint===goalFingerprint(profile)&&['awaiting_answer','pending'].includes(check.status));if(pending)return visible(pending);
  return visible(store.put(request.ownerId,'recall-checks',id,makeCheck(store,request.ownerId,profile,competency,'retrieval',input.requestId)));
 });
 app.post('/api/retrieval/:id/answer',async(request,reply)=>{
  const input=z.object({provider:z.enum(['codex','claude','opencode','antigravity']),model:text(120).optional(),answer:text(18000).trim().min(1),assistance:z.enum(['none','hint','worked-example','unknown']),transcriptionQuality:z.enum(['clear','uncertain','corrected'])}).strict().parse(request.body),id=(request.params as {id:string}).id,owner=request.ownerId,profile=requireProfile(owner),key=`${owner}:${id}`;
  let check=store.get<RecallCheck>(owner,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(active.has(key))return reply.code(409).send({error:'This answer is still being evaluated.'});
  if(check.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'Your target changed. Start a new check; your earlier work remains saved.'});
  if(Date.parse(check.notBeforeAt)>Date.now())return reply.code(409).send({error:`This delayed check is scheduled for ${check.notBeforeAt}. You can practice with help separately meanwhile.`});
  if(check.answer!==undefined&&check.answer!==input.answer)return reply.code(409).send({error:'Your submitted answer is saved. Use the correction action to change it.'});
  if(check.status==='assessed')return visible(check);
  const at=new Date().toISOString();
  check={...check,answer:input.answer,assistance:check.revealedAt?'worked-example':input.assistance,transcriptionQuality:input.transcriptionQuality,status:'pending',attemptedAt:at,evaluator:`${input.provider}:${input.model??'unresolved-default'}`};
  store.put(owner,'recall-checks',id,check);
  if(input.transcriptionQuality==='uncertain'){
   const result={...check,status:'not_assessed' as const,assessment:{status:'not_assessed' as const,strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'diagnostic-v1',reason:'Transcription is uncertain. Review and correct it before inferring a knowledge gap.'}};
   store.put(owner,'recall-checks',id,result);return visible(result);
  }
  const controller=new AbortController();active.set(key,controller);options.busy?.add(`${owner}:diagnostic:${id}`);options.controllers?.set(`${owner}:diagnostic:${id}`,controller);const timeout=setTimeout(()=>controller.abort(),120000);
  try{
   const competency=competencyFor(check.competencyId)!;
   const generationInput={provider:input.provider,model:input.model,profile,round:'technical' as const,mode:'exam' as const,turns:[{id:check.id,question:check.question,answer:check.answer,at}],signal:controller.signal,assessmentContext:{purpose:check.purpose,competencyId:competency.id,rubric:competency.rubric,assistance:check.assistance}};
   const result=await options.generate(generationInput),evaluated=validAssessment(result.assessment,input.answer);
   if(controller.signal.aborted)throw new Error('cancelled');
   if(goalFingerprint(requireProfile(owner))!==check.goalFingerprint)return reply.code(409).send({error:'Your target changed during evaluation. Your answer remains saved and no assessment was applied.'});
   const current=store.get<RecallCheck>(owner,'recall-checks',id);
   if(current?.answer!==input.answer||current.status!=='pending')return reply.code(409).send({error:'The answer changed during evaluation. No stale assessment was applied.'});
   const updated:RecallCheck={...check,assessment:evaluated,status:evaluated.status};
   updated.nextReviewAt=reviewDate(updated,check.previousCheckId?store.get(owner,'recall-checks',check.previousCheckId):undefined,profile,new Date());
   store.put(owner,'recall-checks',id,updated);return visible(updated);
  }catch{
   const current=store.get<RecallCheck>(owner,'recall-checks',id);
   if(current?.answer===input.answer&&current.status==='pending')store.put(owner,'recall-checks',id,{...check,status:'not_assessed',assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'diagnostic-v1',reason:'Evaluation unavailable or unsupported. Your answer is saved; retry the same answer.'}});
   return {...visible(store.get<RecallCheck>(owner,'recall-checks',id)!),recoverableError:'Your answer is saved. Evaluation did not complete; retry when ready.'};
  }finally{clearTimeout(timeout);active.delete(key);options.busy?.delete(`${owner}:diagnostic:${id}`);options.controllers?.delete(`${owner}:diagnostic:${id}`);}
 });
 app.put('/api/retrieval/:id/correction',async(request,reply)=>{
  const {answer}=z.object({answer:text(18000).trim().min(1)}).strict().parse(request.body),id=(request.params as {id:string}).id,check=store.get<RecallCheck>(request.ownerId,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(active.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for evaluation before correcting the transcript.'});
  if((check.revisions?.length??0)>=20)return reply.code(409).send({error:'This check reached its correction limit. Your saved revisions remain available.'});
  const corrected:RecallCheck={...check,answer,transcriptionQuality:'corrected',status:'not_assessed',assessment:undefined,nextReviewAt:undefined,revisions:check.answer?[...(check.revisions??[]),{answer:check.answer,assessment:check.assessment,correctedAt:new Date().toISOString(),evaluator:check.evaluator,assistance:check.assistance}]:check.revisions};
  return visible(store.put(request.ownerId,'recall-checks',id,corrected));
 });
 app.post('/api/retrieval/:id/reveal',async(request,reply)=>{
  const id=(request.params as {id:string}).id,check=store.get<RecallCheck>(request.ownerId,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(!check.answer?.trim())return reply.code(409).send({error:'Try recalling an answer before revealing the worked example. You can write that you do not know yet.'});
  if(active.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for evaluation before revealing help.'});
  const updated={...check,revealedAt:check.revealedAt??new Date().toISOString()};store.put(request.ownerId,'recall-checks',id,updated);
  return {check:visible(updated),lesson:competencyFor(check.competencyId)?.lesson,scaffolding:check.assistance==='none'&&check.assessment?.status==='assessed'&&(check.assessment.score??0)>=75?'Use the active attempt; worked example is optional.':'Read the explanation, study one worked example, then try the active attempt.'};
 });
}
