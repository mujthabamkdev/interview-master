import { questionItemContractSchema } from '../shared/question-item-contract.js';
import {catalogExposedQuestions,catalogQuestionViewed} from './question-exposure.js';
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { VaultStore } from './store.js';
import type { Assessment, Interview, LearningTask, ModelResult, Profile, RoleCompetencySnapshot } from '../shared/types.js';
import { curriculum } from '../shared/curriculum.js';
import { artifactSchema, type ArtifactRevision } from './practice.js';
import type { GenerateTurnInput } from './providers.js';
import { rolePacks, selectRolePacks, type Competency } from './role-packs.js';
import { assessmentDimensionScoresSchema, normalizeAnchoredAssessment } from '../shared/assessment.js';
import { goalFingerprint } from './learner-identity.js';
import { workbenchCompetencyIds } from '../shared/workbench.js';
import { buildLearnerMemory, linkedRetestState } from './learning.js';
import {
  appendLearnerAttempt,
  appendLearnerObservation,
  exportLearnerEvidence,
  rebuildLearnerState,
} from './learner-evidence.js';
import type { EvidenceEvaluation } from '../shared/evidence-contract.js';
export { goalFingerprint } from './learner-identity.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=(max:number)=>z.string().max(max);
const assessment=z.object({status:z.enum(['assessed','not_assessed']),score:z.number().finite().min(0).max(100).optional(),confidence:z.enum(['low','medium','high']).optional(),strengths:z.array(text(1500)).max(10),improvements:z.array(text(1500)).max(10),evidence:z.array(z.object({quote:text(2000),observation:text(1500)})).max(12),dimensionScores:assessmentDimensionScoresSchema.optional(),nextExercise:text(4000),rubricVersion:text(100),reason:text(3000).optional()});
const rubricSnapshotSchema=z.object({version:z.literal('anchored-v1'),dimensions:z.array(z.object({id:text(120),label:text(300),anchors:z.array(z.object({level:z.union([z.literal(0),z.literal(1),z.literal(2),z.literal(3)]),description:text(1200)}).strict()).length(4)}).strict()).min(1).max(20)}).strict();
const roleCompetencySnapshotSchema=z.object({version:z.literal('role-content-snapshot-v1'),pack:z.object({id:text(100),packVersion:text(100),reviewedAt:text(80),contentHash:text(64).regex(/^[a-f0-9]{64}$/)}).strict(),competency:z.object({id:text(120),competencyVersion:text(100),title:text(300),stage:text(40),contentHash:text(64).regex(/^[a-f0-9]{64}$/),rubricVersion:text(100),activeAttempt:text(4000),rubric:rubricSnapshotSchema.optional(),questionItem:questionItemContractSchema.optional()}).strict()}).strict();
const checkSchema=z.object({id:text(100),requestId:text(100),goalFingerprint:text(64),purpose:z.enum(['diagnostic','retrieval','practice']),contentSnapshot:roleCompetencySnapshotSchema.optional(),artifactId:text(100).optional(),artifactContentHash:text(64).optional(),artifactTaskId:text(120).optional(),artifactRevision:z.number().int().positive().optional(),artifactKind:z.enum(['code','diagram','text']).optional(),competencyId:text(100),itemId:text(100),difficultyId:text(200).optional(),question:text(6000),createdAt:text(80),notBeforeAt:text(80),assessmentGroupId:text(200).optional(),answer:text(18000).optional(),assistance:z.enum(['none','hint','worked-example','unknown']),transcriptionQuality:z.enum(['clear','uncertain','corrected']),status:z.enum(['awaiting_answer','pending','assessed','not_assessed']),assessment:assessment.optional(),evaluator:text(200).optional(),modelVersion:text(200).optional(),attemptedAt:text(80).optional(),nextReviewAt:text(80).optional(),previousCheckId:text(100).optional(),learnerAttemptId:text(200).optional(),learnerObservationId:text(200).optional(),targetObservationId:text(200).optional(),retestOfAttemptId:text(200).optional(),requiresIndependent:z.boolean().optional(),exposure:z.enum(['unseen-bank-item','repeated-item']),delay:z.enum(['immediate','delayed']),revealedAt:text(80).optional(),supersedes:text(100).optional(),revisions:z.array(z.object({answer:text(18000),assessment:assessment.optional(),correctedAt:text(80),evaluator:text(200).optional(),assistance:text(30)})).max(20).optional()}).strict();
export type RecallCheck=z.infer<typeof checkSchema>;
const diagnosticSchema=z.object({id:text(100),requestId:text(100),goalFingerprint:text(64),competencyIds:z.array(text(100)).max(6),checkIds:z.array(text(100)).max(12),status:z.enum(['active','completed','invalidated']),createdAt:text(80),updatedAt:text(80),stopReason:text(1000).optional()}).strict();
export const diagnosticStateSchema=z.object({checks:z.array(checkSchema).max(5000),sessions:z.array(diagnosticSchema).max(1000)}).strict();
export function exportDiagnosticState(store:VaultStore,owner:string){return diagnosticStateSchema.parse({checks:store.list(owner,'recall-checks'),sessions:store.list(owner,'diagnostics')});}
export function importDiagnosticState(store:VaultStore,owner:string,raw:unknown){const incoming=diagnosticStateSchema.parse(raw);const state=diagnosticStateSchema.parse({checks:[...new Map([...store.list<RecallCheck>(owner,'recall-checks'),...incoming.checks].map(item=>[item.id,item])).values()],sessions:[...new Map([...store.list<z.infer<typeof diagnosticSchema>>(owner,'diagnostics'),...incoming.sessions].map(item=>[item.id,item])).values()]});for(const item of state.checks)store.put(owner,'recall-checks',item.id,item);for(const item of state.sessions)store.put(owner,'diagnostics',item.id,item);}
const competencyFor=(id:string)=>rolePacks.flatMap(pack=>pack.competencies).find(item=>item.id===id);
function competencyContentSnapshot(profile:Profile,competency:Competency):NonNullable<RecallCheck['contentSnapshot']> {
 const pack=selectRolePacks(profile).find(item=>item.competencies.some(candidate=>candidate.id===competency.id));
 if(!pack)throw Object.assign(new Error('Choose a competency in your current role packs.'),{statusCode:400});
 return {version:'role-content-snapshot-v1',pack:{id:pack.id,packVersion:pack.version,reviewedAt:pack.reviewedAt,contentHash:hash(pack)},competency:{id:competency.id,competencyVersion:competency.version,title:competency.title,stage:competency.stage,contentHash:hash(competency),rubricVersion:competency.rubric.version,activeAttempt:competency.lesson.activeAttempt,rubric:structuredClone(competency.rubric)}};
}
const canonicalQuestion=(value:string)=>value.toLocaleLowerCase('en-US').trim().replace(/\s+/g,' ');
const itemId=(competency:Competency,index:number)=>`item-${hash([competency.id,index,competency.questionPrompts[index]]).slice(0,40)}`;
function visible(check:RecallCheck){
 const result=structuredClone(check);
 if(result.contentSnapshot){
  // Private author expectations never enter candidate DTOs, even after an answer.
  // Archives and evaluator input retain the exact frozen contract.
  const {questionItem,...competency}=result.contentSnapshot.competency;
  if(!check.answer?.trim()){
   const {rubric,activeAttempt,...identity}=competency;
   result.contentSnapshot={...result.contentSnapshot,competency:identity as typeof competency};
  }else result.contentSnapshot={...result.contentSnapshot,competency};
 }
 return {...result,lessonAvailable:Boolean(check.answer?.trim()),note:check.purpose==='practice'?'Model review of this exact saved revision, not execution proof or an independent transfer test. Saving or completing work does not establish mastery.':'Bank-item exposure is tracked exactly; an unexposed prompt is not proof of transfer or independently validated difficulty.'};
}
const artifactAnswer=(artifact:ArtifactRevision)=> (artifact.kind==='code'?artifact.content.code!:artifact.kind==='text'?artifact.content.text!:JSON.stringify({nodes:artifact.content.nodes,edges:artifact.content.edges??[],note:artifact.content.note??''})).trim();
function experienceLevel(profile:Profile):'foundation'|'applied'|'senior' {
 const value=`${profile.experience} ${profile.role}`.toLowerCase();
 if(/\b(?:senior|staff|principal|lead|architect|expert|manager)\b/.test(value))return 'senior';
 if(/\b(?:intern|student|junior|entry|graduate|beginner|new to)\b/.test(value))return 'foundation';
 return 'applied';
}
function makeCheck(store:VaultStore,owner:string,profile:Profile,competency:Competency,purpose:'diagnostic'|'retrieval',requestId:string,now=new Date(),assessmentGroupId?:string):RecallCheck {
 const contentSnapshot=competencyContentSnapshot(profile,competency),currentDifficulty=difficultyFor(profile,contentSnapshot);
 const checks=store.list<RecallCheck>(owner,'recall-checks').filter(check=>check.competencyId===competency.id&&check.difficultyId===currentDifficulty), fingerprint=goalFingerprint(profile);
 if(store.list(owner,'recall-checks').length>=5000)throw Object.assign(new Error('Recall-check limit reached. Export or delete old practice data.'),{statusCode:409});
 const previouslyExposed=new Set(checks.map(check=>check.itemId));
 const exposedQuestions=new Set([...catalogExposedQuestions(store,owner),...store.list<RecallCheck>(owner,'recall-checks').map(check=>canonicalQuestion(check.question)),...store.list<Interview>(owner,'interviews').flatMap(session=>session.turns.map(turn=>canonicalQuestion(turn.question)))]);
 const unseen=competency.questionPrompts.map((_,i)=>i).filter(i=>!previouslyExposed.has(itemId(competency,i))&&!exposedQuestions.has(canonicalQuestion(competency.questionPrompts[i]!)));
 const level=experienceLevel(profile);
 const selected=unseen.length
  ? (level==='senior'?unseen.at(-1)!:level==='foundation'?unseen[0]!:unseen[Math.floor(unseen.length/2)]!)
  : checks.length%competency.questionPrompts.length;
 const itemContract=competency.questionItems?.[selected];
 if(itemContract){if(itemContract.promptIndex!==selected)throw new Error('Question metadata does not match the selected prompt.');contentSnapshot.competency.questionItem=questionItemContractSchema.parse(structuredClone(itemContract));}
 const previous=checks.filter(check=>check.attemptedAt&&check.goalFingerprint===fingerprint).sort((a,b)=>b.attemptedAt!.localeCompare(a.attemptedAt!))[0];
 const evidence=exportLearnerEvidence(store,owner);
  const targetTask=purpose==='retrieval'?store.list<LearningTask>(owner,'tasks').filter(task=>['diagnostic','interview'].includes(task.source??'')&&task.competencyId===competency.id&&task.targetObservationId&&evidence.observations.some(item=>item.id===task.targetObservationId&&item.identity.difficultyId===currentDifficulty)&&linkedRetestState(evidence,task.targetObservationId,task.targetAttemptId)?.status!=='resolved'&&(checks.some(check=>check.goalFingerprint===fingerprint&&check.learnerObservationId===task.targetObservationId)||store.list<Interview>(owner,'interviews').some(session=>session.id===task.sessionId&&goalFingerprint(session.profileSnapshot)===fingerprint))).sort((a,b)=>a.dueAt.localeCompare(b.dueAt))[0]:undefined;
 const targetObservationId=targetTask?.targetObservationId??(previous?.assessment?.status==='assessed'&&(previous.assessment.score??100)<60?previous.learnerObservationId:undefined);
 const target=targetObservationId?evidence.observations.find(item=>item.id===targetObservationId&&item.identity.difficultyId===currentDifficulty):undefined;
 const difficultyId=target?.identity.difficultyId??currentDifficulty;
 const id=`recall-${hash([purpose,requestId]).slice(0,48)}`,targetedGap=Boolean(targetTask||previous?.assessment?.status==='assessed'&&(previous.assessment.score??100)<60),notBeforeAt=purpose==='retrieval'&&previous?.nextReviewAt&&!targetedGap?previous.nextReviewAt:now.toISOString();
 // Record elapsed time at prompt creation. A future scheduled date alone does not
 // mean the candidate actually completed a delayed retrieval attempt.
 const actuallyDelayed=Boolean(purpose==='retrieval'&&previous?.attemptedAt&&now.getTime()-Date.parse(previous.attemptedAt)>=86400000);
 return {id,requestId,goalFingerprint:fingerprint,purpose,contentSnapshot,competencyId:competency.id,itemId:itemId(competency,selected),difficultyId,question:competency.questionPrompts[selected]!,createdAt:now.toISOString(),notBeforeAt,assessmentGroupId:assessmentGroupId??`${purpose}-day:${now.toISOString().slice(0,10)}`,assistance:'unknown',transcriptionQuality:'clear',status:'awaiting_answer',previousCheckId:previous?.id,...targetTask?.targetObservationId?{targetObservationId:targetTask.targetObservationId}:targetedGap&&previous?.learnerObservationId?{targetObservationId:previous.learnerObservationId}:{},...targetTask?.targetAttemptId?{retestOfAttemptId:targetTask.targetAttemptId}:targetedGap&&previous?.learnerAttemptId?{retestOfAttemptId:previous.learnerAttemptId}:{},...(purpose==='retrieval'&&targetedGap?{requiresIndependent:true}:{}),exposure:unseen.length?'unseen-bank-item':'repeated-item',delay:actuallyDelayed?'delayed':'immediate'};
}
function validAssessment(value:unknown,answer:string,rubric?:NonNullable<RoleCompetencySnapshot['competency']['rubric']>):Assessment {
 const parsed=assessment.parse(value);
 if(parsed.status==='assessed'){
  if(rubric){const anchored=normalizeAnchoredAssessment(parsed,rubric,answer);if(!anchored)throw new Error('Unsupported anchored assessment');return anchored;}
  if(parsed.score===undefined||!parsed.confidence||parsed.confidence==='low'||!parsed.evidence.length||parsed.evidence.some(item=>item.quote.trim().length<3||!answer.includes(item.quote)))throw new Error('Unsupported assessment');
  if(parsed.dimensionScores?.length)throw new Error('Dimension scores require a matching competency rubric');
 }else if(parsed.score!==undefined||parsed.confidence!==undefined||parsed.evidence.length||parsed.strengths.length||parsed.improvements.length||parsed.dimensionScores?.length||!parsed.reason?.trim())throw new Error('Unsupported unassessed feedback');
 return parsed;
}
function difficultyFor(profile:Profile,snapshot?:RoleCompetencySnapshot):string {
 const versions=selectRolePacks(profile).map(pack=>pack.version).sort().join('+')||'unassigned-role-pack';
 const content=snapshot?`:content:${hash([snapshot.pack.contentHash,snapshot.competency.contentHash]).slice(0,24)}`:'';
 return `${versions}:${experienceLevel(profile)}${content}`;
}
function evidenceEvaluation(check:RecallCheck):EvidenceEvaluation {
 const evaluator=check.evaluator??'unresolved-evaluator';
 const modelVersion=check.modelVersion??'unresolved-default';
 if(check.assessment?.status==='assessed') {
  const score=check.assessment.score??0;
  return {status:'assessed',outcome:score>=75?'demonstrated':score<60?'not-demonstrated':'inconclusive',evaluator,modelVersion,rubricVersion:check.assessment.rubricVersion||'unresolved-rubric'};
 }
 return {status:'not-assessed',reason:check.assessment?.reason||'No supported assessment is available for this answer.',evaluator,modelVersion,rubricVersion:check.assessment?.rubricVersion||'unresolved-rubric'};
}
/** Persist every candidate attempt, but promote only quoted, certain and unassisted assessments. */
function persistCheckEvidence(store:VaultStore,owner:string,profile:Profile,check:RecallCheck):RecallCheck {
 if(check.answer===undefined)return check;
 const backup=exportLearnerEvidence(store,owner),explicitTarget=check.targetObservationId?backup.observations.find(item=>item.id===check.targetObservationId):undefined;
 const identity={competencyId:check.competencyId,itemId:check.itemId,difficultyId:check.difficultyId??explicitTarget?.identity.difficultyId??difficultyFor(profile,check.contentSnapshot)};
 const compatible=(attempt:typeof backup.attempts[number])=>attempt.identity.competencyId===identity.competencyId&&attempt.identity.difficultyId===identity.difficultyId;
 const priorOnCheck=backup.attempts.filter(attempt=>attempt.sourceIds.includes(check.id)&&compatible(attempt)).sort((a,b)=>b.at.localeCompare(a.at))[0];
 const previousAttempt=check.previousCheckId?backup.attempts.filter(attempt=>attempt.sourceIds.includes(check.previousCheckId!)&&compatible(attempt)).sort((a,b)=>b.at.localeCompare(a.at))[0]:undefined;
 const supersededIds=backup.observations.filter(observation=>observation.sourceIds.includes(check.id)&&observation.identity.competencyId===identity.competencyId&&observation.identity.itemId===identity.itemId&&observation.identity.difficultyId===identity.difficultyId).map(observation=>observation.id);
 const evaluation=evidenceEvaluation(check),quote=check.assessment?.status==='assessed'?check.assessment.evidence.find(item=>item.quote.length>=3&&check.answer!.includes(item.quote))?.quote??'':'';
 const uncertainty=check.transcriptionQuality==='uncertain'?'high':check.purpose==='practice'?'medium':check.assessment?.status==='assessed'&&check.assessment.confidence==='high'?'none':check.assessment?.status==='assessed'&&check.assessment.confidence==='medium'?'low':'medium';
 const unsuperseded=new Set(backup.observations.flatMap(item=>item.supersedesObservationIds??[]));
 const target=explicitTarget??(check.purpose==='retrieval'?backup.observations.filter(item=>item.identity.competencyId===identity.competencyId&&item.identity.difficultyId===identity.difficultyId&&!unsuperseded.has(item.id)&&item.evaluation.status==='assessed'&&item.evaluation.outcome==='not-demonstrated').sort((a,b)=>b.at.localeCompare(a.at))[0]:undefined);
 const retestOfAttemptId=check.purpose==='practice'?undefined:check.retestOfAttemptId??previousAttempt?.id??priorOnCheck?.id;
 const sourceIds=[check.id,...(check.artifactId?[check.artifactId,`sha256:${check.artifactContentHash}`,`task:${check.artifactTaskId}`]:[])];
 const attemptKey=`check:${check.id}:${hash([check.answer,evaluation,check.assistance,check.transcriptionQuality]).slice(0,36)}`;
 const attempt=appendLearnerAttempt(store,owner,{
  idempotencyKey:attemptKey,identity,assessmentGroupId:check.assessmentGroupId??`${check.purpose}-day:${(check.attemptedAt??check.createdAt).slice(0,10)}`,
  sourceKind:'candidate-answer',sourceIds,candidateResponse:check.answer,candidateQuote:quote,
  assistance:check.assistance,exposure:check.exposure==='unseen-bank-item'?'novel':'repeated',uncertainty,evaluation,
  ...(target?{targetObservationId:target.id}:{}),...(retestOfAttemptId?{retestOfAttemptId,remediationType:'retest' as const}:target?{remediationType:'guided-practice' as const}:{}),
  at:check.attemptedAt??new Date().toISOString(),
 });
 const observation=appendLearnerObservation(store,owner,{
  idempotencyKey:`observation:${attempt.id}`,identity,assessmentGroupId:attempt.assessmentGroupId,
  sourceKind:'candidate-answer',sourceIds,candidateResponse:check.answer,candidateQuote:quote,
  assistance:check.assistance,exposure:check.exposure==='unseen-bank-item'?'novel':'repeated',uncertainty,evaluation,attemptId:attempt.id,
  ...(supersededIds.length?{supersedesObservationIds:supersededIds}:{}),at:attempt.at,
 });
 return {...check,difficultyId:identity.difficultyId,assessmentGroupId:attempt.assessmentGroupId,learnerAttemptId:attempt.id,learnerObservationId:observation.id,targetObservationId:target?.id,retestOfAttemptId:retestOfAttemptId};
}
/** Keep the original gap and point its next check at the latest assessed saved correction. */
function updateAssessedPracticeTask(store:VaultStore,owner:string,check:RecallCheck):boolean {
 if(check.purpose!=='practice'||!check.artifactTaskId||!check.learnerAttemptId||check.assessment?.status!=='assessed')return false;
 const task=store.get<LearningTask>(owner,'tasks',check.artifactTaskId);
 if(!task?.targetObservationId||task.competencyId!==check.competencyId||task.targetObservationId!==check.targetObservationId)return false;
 const assessed=store.list<RecallCheck>(owner,'recall-checks').filter(item=>item.purpose==='practice'&&item.artifactTaskId===task.id&&item.competencyId===check.competencyId&&item.status==='assessed');
 const createdAt=(item:RecallCheck)=>item.artifactId?store.get<ArtifactRevision>(owner,'artifacts',item.artifactId)?.createdAt??item.createdAt:item.createdAt;
 // Revision numbers are scoped to artifact kind. Across kinds, use saved source chronology.
 const newer=assessed.some(item=>item.artifactKind===check.artifactKind?(item.artifactRevision??0)>(check.artifactRevision??0):createdAt(item)>createdAt(check));
 if(newer)return true;
 store.put(owner,'tasks',task.id,{...task,targetAttemptId:check.learnerAttemptId,planReason:'Saved correction assessed; an unseen independent check is still needed. Completing this task does not establish mastery.',updatedAt:new Date().toISOString()});
 return true;
}
function retargetCorrectedPracticeTask(store:VaultStore,owner:string,check:RecallCheck,updated:RecallCheck):boolean {
 if(!check.revisions?.length||!updated.learnerObservationId||!updated.learnerAttemptId)return false;
 const sourceIds=new Set(exportLearnerEvidence(store,owner).observations.filter(observation=>observation.sourceIds.includes(check.id)).map(observation=>observation.id));
 const linked=store.list<LearningTask>(owner,'tasks').filter(task=>task.source==='diagnostic'&&!task.completed&&task.competencyId===check.competencyId&&Boolean(task.targetObservationId&&sourceIds.has(task.targetObservationId)));
 if(!linked.length)return false;
 const at=new Date().toISOString();
 for(const task of linked){
  const {retestOfAttemptId:_retest,...preserved}=task;
  store.put(owner,'tasks',task.id,{...preserved,targetObservationId:updated.learnerObservationId,targetAttemptId:updated.learnerAttemptId,instruction:updated.assessment?.nextExercise.trim()||task.instruction,planReason:'Reassessed after transcript correction; the independent retest remains open.',updatedAt:at});
 }
 return true;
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
 const currentDifficulties=new Map(selectRolePacks(profile).flatMap(pack=>pack.competencies.map(competency=>[competency.id,difficultyFor(profile,competencyContentSnapshot(profile,competency))] as const)));
 const latest=new Map<string,RecallCheck>();for(const check of state.checks.filter(item=>item.goalFingerprint===fingerprint&&item.nextReviewAt&&item.difficultyId===currentDifficulties.get(item.competencyId))){const before=latest.get(check.competencyId);if(!before||Date.parse(check.attemptedAt??check.createdAt)>=Date.parse(before.attemptedAt??before.createdAt))latest.set(check.competencyId,check);}
 return {version:'diagnostic-v1',goalFingerprint:fingerprint,sessions:state.sessions.map(session=>session.goalFingerprint===fingerprint?session:{...session,status:'invalidated',stopReason:'Target goal changed. Earlier answers remain provenance but are not the current diagnosis.'}),checks:state.checks.map(visible),due:[...latest.values()].filter(check=>check.nextReviewAt&&Date.parse(check.nextReviewAt)<=Date.now()).map(check=>({checkId:check.id,competencyId:check.competencyId,dueAt:check.nextReviewAt})),learnerState:rebuildLearnerState(store,owner),note:'Diagnostic observations are provisional. Uncertain transcripts and unsupported evaluations do not establish a gap or competence. Completion and assisted success never award mastery.'};
}
export async function registerDiagnosticRoutes(app:FastifyInstance,store:VaultStore,options:{generate:(input:GenerateTurnInput,owner:string)=>Promise<ModelResult>;busy?:Set<string>;controllers?:Map<string,AbortController>}){
 const active=new Map<string,AbortController>();
 app.addHook('preClose',async()=>{for(const controller of active.values())controller.abort();});
 const profileFor=(owner:string)=>store.get<Profile>(owner,'profile','main');
 const requireProfile=(owner:string)=>{const profile=profileFor(owner);if(!profile?.confirmed||!profile.role.trim())throw Object.assign(new Error('Review and confirm your target profile before diagnosis.'),{statusCode:409});return profile;};
 app.get('/api/diagnostics',async request=>{const profile=profileFor(request.ownerId);return profile?diagnosticView(store,request.ownerId,profile):{sessions:[],checks:[],due:[]};});
 app.post('/api/diagnostics',async(request,reply)=>{
  const {requestId}=z.object({requestId:text(100).min(1)}).strict().parse(request.body),profile=requireProfile(request.ownerId),id=`diagnostic-${hash(requestId).slice(0,48)}`;
  const existing=store.get<z.infer<typeof diagnosticSchema>>(request.ownerId,'diagnostics',id);if(existing){if(existing.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'This discovery request belongs to an earlier target. Start a new diagnostic.'});return {...existing,checks:existing.checkIds.map(id=>store.get<RecallCheck>(request.ownerId,'recall-checks',id)).filter(Boolean).map(check=>visible(check!))};}
  if(store.list(request.ownerId,'diagnostics').length>=1000)return reply.code(409).send({error:'Diagnostic session limit reached.'});
  const prior=store.list<RecallCheck>(request.ownerId,'recall-checks').filter(check=>check.goalFingerprint===goalFingerprint(profile));
  const targetWords=`${profile.goal} ${profile.gaps.join(' ')} ${profile.projects.join(' ')}`.toLowerCase().split(/[^a-z0-9]+/).filter(word=>word.length>=4);
  const competencies=selectRolePacks(profile).flatMap(pack=>pack.competencies).sort((a,b)=>{
   const score=(id:string)=>{const competency=rolePacks.flatMap(pack=>pack.competencies).find(item=>item.id===id),difficulty=competency?difficultyFor(profile,competencyContentSnapshot(profile,competency)):undefined,last=prior.filter(check=>check.competencyId===id&&check.difficultyId===difficulty).at(-1);return !last?0:last.assessment?.status==='assessed'?(last.assessment.score??0):20;};
   const relevance=(item:Competency)=>{const words=new Set(`${item.id} ${item.title} ${item.questionPrompts.join(' ')}`.toLowerCase().split(/[^a-z0-9]+/));return targetWords.some(word=>words.has(word)||words.has(word.endsWith('s')?word.slice(0,-1):`${word}s`))?0:1;};
   return relevance(a)-relevance(b)||score(a.id)-score(b.id);
  }).slice(0,6);
  const at=new Date().toISOString(),first=makeCheck(store,request.ownerId,profile,competencies[0]!,'diagnostic',`${requestId}:0`,new Date(),id);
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
  const supportedCompetencies=new Set(assessed.map(check=>check.competencyId));
  const evidenceTarget=experienceLevel(profile)==='senior'?2:experienceLevel(profile)==='foundation'?4:3;
  const allTargetsProbed=session.competencyIds.every(id=>checks.some(check=>check.competencyId===id));
  const enoughEvidence=supportedCompetencies.size>=evidenceTarget;
  const stop=enoughEvidence||checks.length>=6||(allTargetsProbed&&checks.length>=session.competencyIds.length);
  if(stop){const result={...session,status:'completed' as const,updatedAt:new Date().toISOString(),stopReason:enoughEvidence?`${evidenceTarget} supported competencies are enough for an initial, provisional next-step plan.`:'Initial probe limit reached. Uncertainty remains visible; no full syllabus or mastery is inferred.'};store.put(request.ownerId,'diagnostics',session.id,result);return {...result,checks:checks.map(visible)};}
  if(session.status==='completed')return {...session,checks:checks.map(visible)};
  const lastNeedsProbe=last.status==='not_assessed'||(last.assessment?.status==='assessed'&&(last.assessment.score??0)<60);
  const probedCompetencyCount=new Set(checks.map(check=>check.competencyId)).size;
  const nextCompetencyId=lastNeedsProbe?last.competencyId:session.competencyIds[probedCompetencyCount%session.competencyIds.length]!;
  const competency=competencyFor(nextCompetencyId)!,check=makeCheck(store,request.ownerId,profile,competency,'diagnostic',`${session.requestId}:${checks.length}`,new Date(),session.id);
  const updated={...session,checkIds:[...session.checkIds,check.id],updatedAt:new Date().toISOString()};
  store.transaction(()=>{store.put(request.ownerId,'recall-checks',check.id,check);store.put(request.ownerId,'diagnostics',session.id,updated);});
  return {...updated,checks:[...checks,check].map(visible)};
 });
 app.post('/api/practice/artifacts/:id/review',async(request,reply)=>{
  const input=z.object({requestId:text(100).min(1),competencyId:text(100).min(1),assistance:z.enum(['none','hint','worked-example','unknown'])}).strict().parse(request.body),owner=request.ownerId,profile=requireProfile(owner);
  if(store.list<Interview>(owner,'interviews').some(interview=>interview.mode==='exam'&&interview.status==='active'))return reply.code(409).send({error:'Complete your active exam before requesting workbench feedback.'});
  const saved=store.get(owner,'artifacts',(request.params as {id:string}).id);
  if(!saved)return reply.code(404).send({error:'Saved artifact revision not found.'});
  const parsed=artifactSchema.safeParse(saved);
  if(!parsed.success)return reply.code(409).send({error:'Saved artifact failed integrity validation. Save a new revision before requesting review.'});
  const artifact=parsed.data,competency=competencyFor(input.competencyId);
  if(!competency||!selectRolePacks(profile).some(pack=>pack.competencies.some(item=>item.id===competency.id)))return reply.code(400).send({error:'Choose a competency in your current role packs.'});
  const task=store.get<LearningTask>(owner,'tasks',artifact.taskId),library=curriculum.find(item=>item.id===artifact.taskId);
  if(!task&&!library)return reply.code(404).send({error:'The source task is unavailable. Your saved revision remains in the vault.'});
  if(task?.competencyId&&task.competencyId!==competency.id)return reply.code(409).send({error:'Choose the saved task’s competency before reviewing this revision.'});
  const mappedCompetencies=workbenchCompetencyIds(artifact.taskId,task?[task]:[],selectRolePacks(profile));
  if(mappedCompetencies.length&&!mappedCompetencies.includes(competency.id))return reply.code(409).send({error:'Choose a competency mapped to this work sample before reviewing this revision.'});
  const response=artifactAnswer(artifact);
  if(response.length>18000)return reply.code(413).send({error:'This revision is too long for a supported assessment. Save a focused revision of at most 18,000 characters; the original remains saved.'});
  const id=`recall-${hash(['practice',input.requestId]).slice(0,48)}`,existing=store.get<RecallCheck>(owner,'recall-checks',id),fingerprint=goalFingerprint(profile);
  if(existing){if(existing.artifactId!==artifact.id||existing.competencyId!==competency.id||existing.goalFingerprint!==fingerprint||existing.assistance!==input.assistance)return reply.code(409).send({error:'Request key was already used for a different review.'});return visible(existing);}
  const prior=store.list<RecallCheck>(owner,'recall-checks').filter(check=>check.purpose==='practice'&&check.artifactId===artifact.id&&check.competencyId===competency.id&&check.goalFingerprint===fingerprint);
  const matching=prior.find(check=>check.assistance===input.assistance);if(matching)return visible(matching);
  if(prior.length)return reply.code(409).send({error:'This revision already has saved assistance provenance. Save a new revision to assess different work.'});
  if(store.list(owner,'recall-checks').length>=5000)return reply.code(409).send({error:'Recall-check limit reached. Export or delete old practice data.'});
  const instruction=task?.instruction??`${library!.prompt}\nDeliverable: ${library!.deliverable}`,at=new Date().toISOString();
  const target=task?.targetObservationId?exportLearnerEvidence(store,owner).observations.find(item=>item.id===task.targetObservationId&&item.identity.competencyId===competency.id):undefined;
  const contentSnapshot=competencyContentSnapshot(profile,competency),difficultyId=difficultyFor(profile,contentSnapshot);
  if(target&&target.identity.difficultyId!==difficultyId)return reply.code(409).send({error:'The saved task uses an earlier competency version. Keep its historical evidence and select a current competency to assess this revision.'});
  const check:RecallCheck={id,requestId:input.requestId,goalFingerprint:fingerprint,purpose:'practice',contentSnapshot,competencyId:competency.id,difficultyId,itemId:`practice-item-${hash([artifact.taskId,artifact.kind,instruction,competency.id,contentSnapshot.competency.contentHash]).slice(0,40)}`,question:`Review this saved ${artifact.kind} revision against ${competency.title}. Task: ${instruction}`.slice(0,6000),createdAt:at,notBeforeAt:at,assessmentGroupId:`practice-artifact:${artifact.id}`,answer:response,assistance:input.assistance,transcriptionQuality:'clear',status:'awaiting_answer',exposure:'repeated-item',delay:'immediate',artifactId:artifact.id,artifactContentHash:artifact.contentHash,artifactTaskId:artifact.taskId,artifactRevision:artifact.revision,artifactKind:artifact.kind,...(target?{targetObservationId:target.id}:{})};
  return visible(store.put(owner,'recall-checks',id,check));
 });
 app.post('/api/retrieval',async(request,reply)=>{
  const input=z.object({requestId:text(100).min(1),competencyId:text(100).min(1),targetObservationId:text(200).min(1).optional()}).strict().parse(request.body),owner=request.ownerId,profile=requireProfile(owner),competency=competencyFor(input.competencyId);
  if(!competency||!selectRolePacks(profile).some(pack=>pack.competencies.some(item=>item.id===competency.id)))return reply.code(400).send({error:'Choose a competency in your current role packs.'});
  let target:ReturnType<typeof exportLearnerEvidence>['observations'][number]|undefined;
  if(input.targetObservationId){
   const evidence=exportLearnerEvidence(store,owner),memory=buildLearnerMemory(profile,store.list<Interview>(owner,'interviews'),24,store.list<RecallCheck>(owner,'recall-checks'),evidence,store.list<LearningTask>(owner,'tasks'));
   const source=memory.observations.find(item=>item.source.observationId===input.targetObservationId&&item.competencyId===competency.id&&memory.unresolved.some(gap=>gap.sourceId===item.id));
   target=evidence.observations.find(item=>item.id===source?.source.observationId);
   if(!target?.attemptId||target.evaluation.status!=='assessed'||target.evaluation.outcome!=='not-demonstrated')return reply.code(409).send({error:'This finding is no longer an eligible gap for your current goal. Refresh and review the current source evidence.'});
   if(target.identity.difficultyId!==difficultyFor(profile,competencyContentSnapshot(profile,competency)))return reply.code(409).send({error:'This finding was assessed against an earlier competency version. Keep it as historical evidence and establish a new baseline for the current rubric.'});
  }
  const id=`recall-${hash(['retrieval',input.requestId]).slice(0,48)}`,existing=store.get<RecallCheck>(owner,'recall-checks',id);
  if(existing){if(existing.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'This retrieval request belongs to an earlier target. Start a new check.'});if(existing.competencyId!==input.competencyId||input.targetObservationId&&existing.targetObservationId!==input.targetObservationId)return reply.code(409).send({error:'Request key was already used for another competency or finding.'});return visible(existing);}
  const pending=store.list<RecallCheck>(owner,'recall-checks').find(check=>check.purpose==='retrieval'&&check.competencyId===input.competencyId&&check.goalFingerprint===goalFingerprint(profile)&&['awaiting_answer','pending'].includes(check.status));
  if(pending){if(target&&pending.targetObservationId!==target.id)return reply.code(409).send({error:'A check for a different finding in this competency is already open. Complete that check before selecting this target; your saved answer remains available.'});return visible(pending);}
  const check=makeCheck(store,owner,profile,competency,'retrieval',input.requestId);
  if(target){
   const task=store.list<LearningTask>(owner,'tasks').find(item=>item.competencyId===competency.id&&item.targetObservationId===target!.id);
   check.targetObservationId=target.id;check.difficultyId=target.identity.difficultyId;check.retestOfAttemptId=task?.targetAttemptId??target.attemptId;check.requiresIndependent=true;check.notBeforeAt=new Date().toISOString();
  }
  if(check.requiresIndependent&&check.exposure!=='unseen-bank-item')return reply.code(409).send({error:'No unseen question remains for this competency. Your correction is saved; a repeated practice item cannot serve as a novel transfer check.'});
  return visible(store.put(owner,'recall-checks',id,check));
 });
 app.post('/api/retrieval/:id/answer',async(request,reply)=>{
  const input=z.object({provider:z.enum(['codex','claude','opencode','antigravity','local']),model:text(120).optional(),answer:text(18000).trim().min(1),assistance:z.enum(['none','hint','worked-example','unknown']),transcriptionQuality:z.enum(['clear','uncertain','corrected'])}).strict().parse(request.body),id=(request.params as {id:string}).id,owner=request.ownerId,profile=requireProfile(owner),key=`${owner}:${id}`;
  let check=store.get<RecallCheck>(owner,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(check.purpose==='practice'){
   if(store.list<Interview>(owner,'interviews').some(interview=>interview.mode==='exam'&&interview.status==='active'))return reply.code(409).send({error:'Complete your active exam before requesting workbench feedback.'});
   const saved=store.get(owner,'artifacts',check.artifactId??''),artifact=artifactSchema.safeParse(saved);
   if(!artifact.success||artifact.data.contentHash!==check.artifactContentHash||artifactAnswer(artifact.data)!==input.answer)return reply.code(409).send({error:'A workbench review must assess the exact saved artifact revision. Save changed work as a new revision.'});
   if(input.assistance!==check.assistance||input.transcriptionQuality!=='clear')return reply.code(409).send({error:'Keep the review’s saved assistance and source provenance. Save a new revision to change the work.'});
  }
  if(active.has(key))return reply.code(409).send({error:'This answer is still being evaluated.'});
  if(check.status!=='assessed'&&catalogQuestionViewed(store,owner,check.question)){check={...check,exposure:'repeated-item'};store.put(owner,'recall-checks',id,check);}
   if(check.requiresIndependent&&(input.assistance!=='none'||check.revealedAt||check.exposure!=='unseen-bank-item'))return reply.code(409).send({error:'This transfer check must be answered independently without hints or a revealed solution.'});
  if(check.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'Your target changed. Start a new check; your earlier work remains saved.'});
  if(Date.parse(check.notBeforeAt)>Date.now())return reply.code(409).send({error:`This delayed check is scheduled for ${check.notBeforeAt}. You can practice with help separately meanwhile.`});
  if(check.answer!==undefined&&check.answer!==input.answer)return reply.code(409).send({error:'Your submitted answer is saved. Use the correction action to change it.'});
  if(check.status==='assessed')return visible(check);
  const at=new Date().toISOString();
  const previous=check.previousCheckId?store.get<RecallCheck>(owner,'recall-checks',check.previousCheckId):undefined;
  const actualDelay=check.purpose==='retrieval'&&previous?.attemptedAt&&Date.parse(at)-Date.parse(previous.attemptedAt)>=86400000?'delayed':'immediate';
  check={...check,answer:input.answer,assistance:check.revealedAt?'worked-example':input.assistance,transcriptionQuality:input.transcriptionQuality,status:'pending',attemptedAt:at,delay:actualDelay,evaluator:'unresolved-evaluator',modelVersion:'unresolved-default'};
  store.put(owner,'recall-checks',id,check);
  if(input.transcriptionQuality==='uncertain'){
   const result=persistCheckEvidence(store,owner,profile,{...check,status:'not_assessed' as const,assessment:{status:'not_assessed' as const,strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'diagnostic-v1',reason:'Transcription is uncertain. Review and correct it before inferring a knowledge gap.'}});
   store.put(owner,'recall-checks',id,result);rebuildLearnerState(store,owner);return visible(result);
  }
  if(!check.contentSnapshot?.competency.rubric){
   const legacy={...check,status:'not_assessed' as const,assessment:{status:'not_assessed' as const,strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'diagnostic-v1',reason:'The original competency rubric is not stored with this older check. Your answer is saved without a score; start a new check using the current rubric.'}};
   const saved=persistCheckEvidence(store,owner,profile,legacy);store.put(owner,'recall-checks',id,saved);rebuildLearnerState(store,owner);
   return reply.code(409).send({error:'The original competency rubric is unavailable. Your answer is saved without an assessment; start a new check with the current rubric.',check:visible(saved)});
  }
  const controller=new AbortController();active.set(key,controller);options.busy?.add(`${owner}:diagnostic:${id}`);options.controllers?.set(`${owner}:diagnostic:${id}`,controller);const timeout=setTimeout(()=>controller.abort(),120000);
  try{
   const rubric=check.contentSnapshot.competency.rubric as Competency['rubric'];
   const generationInput={provider:input.provider,model:input.model,profile,round:'technical' as const,mode:'exam' as const,turns:[{id:check.id,question:check.question,answer:check.answer,at}],signal:controller.signal,assessmentContext:{purpose:check.purpose,competencyId:check.contentSnapshot.competency.id,rubric,assistance:check.assistance,...(check.contentSnapshot.competency.questionItem?{itemContract:structuredClone(check.contentSnapshot.competency.questionItem)}:{})}};
   const result=await options.generate(generationInput,owner),evaluated=validAssessment(result.assessment,input.answer,rubric);
   if(controller.signal.aborted)throw new Error('cancelled');
   if(goalFingerprint(requireProfile(owner))!==check.goalFingerprint)return reply.code(409).send({error:'Your target changed during evaluation. Your answer remains saved and no assessment was applied.'});
   const current=store.get<RecallCheck>(owner,'recall-checks',id);
   if(current?.answer!==input.answer||current.status!=='pending')return reply.code(409).send({error:'The answer changed during evaluation. No stale assessment was applied.'});
   const evaluator=z.object({evaluator:z.string().trim().min(1).max(200),modelVersion:z.string().trim().min(1).max(200)}).strict().safeParse(result.evaluator);
   let updated:RecallCheck={...check,...(catalogQuestionViewed(store,owner,check.question)?{exposure:'repeated-item' as const}:{}),assessment:evaluated,status:evaluated.status,evaluator:evaluator.success?evaluator.data.evaluator:'unresolved-evaluator',modelVersion:evaluator.success?evaluator.data.modelVersion:'unresolved-default'};
   updated.nextReviewAt=reviewDate(updated,check.previousCheckId?store.get(owner,'recall-checks',check.previousCheckId):undefined,profile,new Date());
   updated=persistCheckEvidence(store,owner,profile,updated);
   const retargeted=updated.status==='assessed'&&(updateAssessedPracticeTask(store,owner,updated)||retargetCorrectedPracticeTask(store,owner,check,updated));
    if(!retargeted && updated.assessment?.status==='assessed' && (updated.assessment.score??100)<60 && updated.learnerObservationId) {
    const taskId=`diagnostic-practice-${updated.learnerObservationId}`;
    const savedCompetency=check.contentSnapshot?.competency;
    if(savedCompetency&&!store.get(owner,'tasks',taskId)) store.put(owner,'tasks',taskId,{id:taskId,title:`Practice ${savedCompetency.title}`,skill:savedCompetency.title,instruction:updated.assessment.nextExercise||savedCompetency.activeAttempt,durationMinutes:20,completed:false,dueAt:new Date().toISOString(),source:'diagnostic',competencyId:updated.competencyId,targetObservationId:updated.learnerObservationId,targetAttemptId:updated.learnerAttemptId,planState:'active'});
   }
   store.put(owner,'recall-checks',id,updated);rebuildLearnerState(store,owner);return visible(updated);
  }catch{
   const current=store.get<RecallCheck>(owner,'recall-checks',id);
   if(current?.answer===input.answer&&current.status==='pending'){
    const failed=persistCheckEvidence(store,owner,profile,{...check,status:'not_assessed',assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'diagnostic-v1',reason:'Evaluation unavailable or unsupported. Your answer is saved; retry the same answer.'}});
    store.put(owner,'recall-checks',id,failed);rebuildLearnerState(store,owner);
   }
   return {...visible(store.get<RecallCheck>(owner,'recall-checks',id)!),recoverableError:'Your answer is saved. Evaluation did not complete; retry when ready.'};
  }finally{clearTimeout(timeout);active.delete(key);options.busy?.delete(`${owner}:diagnostic:${id}`);options.controllers?.delete(`${owner}:diagnostic:${id}`);}
 });
 app.put('/api/retrieval/:id/correction',async(request,reply)=>{
  const {answer}=z.object({answer:text(18000).trim().min(1)}).strict().parse(request.body),id=(request.params as {id:string}).id,profile=requireProfile(request.ownerId),check=store.get<RecallCheck>(request.ownerId,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(check.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'Your target changed. Start a new check; your earlier work remains saved.'});
  if(check.purpose==='practice')return reply.code(409).send({error:'Save a new artifact revision to correct this work. The earlier review stays linked to its original content.'});
  if(active.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for evaluation before correcting the transcript.'});
  if((check.revisions?.length??0)>=20)return reply.code(409).send({error:'This check reached its correction limit. Your saved revisions remain available.'});
  const corrected:RecallCheck={...check,answer,transcriptionQuality:'corrected',status:'not_assessed',assessment:undefined,nextReviewAt:undefined,revisions:check.answer?[...(check.revisions??[]),{answer:check.answer,assessment:check.assessment,correctedAt:new Date().toISOString(),evaluator:check.evaluator,assistance:check.assistance}]:check.revisions};
  const withEvidence=persistCheckEvidence(store,request.ownerId,profile,corrected),updated=visible(withEvidence),sessions=store.list<z.infer<typeof diagnosticSchema>>(request.ownerId,'diagnostics').filter(session=>session.goalFingerprint===check.goalFingerprint&&session.checkIds.includes(id));
  store.transaction(()=>{store.put(request.ownerId,'recall-checks',id,withEvidence);for(const session of sessions)store.put(request.ownerId,'diagnostics',session.id,{...session,status:'active',updatedAt:new Date().toISOString()});});
  return updated;
 });
 app.post('/api/retrieval/:id/reveal',async(request,reply)=>{
  const id=(request.params as {id:string}).id,profile=requireProfile(request.ownerId),check=store.get<RecallCheck>(request.ownerId,'recall-checks',id);
  if(!check)return reply.code(404).send({error:'Recall check not found.'});
  if(check.goalFingerprint!==goalFingerprint(profile))return reply.code(409).send({error:'Your target changed. Start a new check; your earlier work remains saved.'});
  if(check.requiresIndependent)return reply.code(409).send({error:'This transfer check must be completed without revealing a lesson or solution.'});
  if(!check.answer?.trim())return reply.code(409).send({error:'Try recalling an answer before revealing the worked example. You can write that you do not know yet.'});
  if(active.has(`${request.ownerId}:${id}`))return reply.code(409).send({error:'Wait for evaluation before revealing help.'});
  if(store.list<Interview>(request.ownerId,'interviews').some(interview=>interview.mode==='exam'&&interview.status==='active'))return reply.code(409).send({error:'Complete your active exam before opening teaching hints.'});
  const updated={...check,revealedAt:check.revealedAt??new Date().toISOString()};store.put(request.ownerId,'recall-checks',id,updated);
  return {check:visible(updated),lesson:competencyFor(check.competencyId)?.lesson,scaffolding:check.assistance==='none'&&check.assessment?.status==='assessed'&&(check.assessment.score??0)>=75?'Use the active attempt; worked example is optional.':'Read the explanation, study one worked example, then try the active attempt.'};
 });
}
