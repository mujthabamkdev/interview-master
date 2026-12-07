import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {FastifyInstance} from 'fastify';
import type {Interview,PostCallReview,Turn,Assessment,ModelResult} from '../shared/types.js';
import {hasReviewableAnswer} from '../shared/interview-turns.js';
import {normalizeAnchoredAssessment} from '../shared/assessment.js';
import type {GenerateTurnInput} from './providers.js';
import type {VaultStore} from './store.js';
import {summarizeInterview} from './scoring.js';

const reviewStage=(interview:Interview)=>interview.settings?.stage??(interview.round==='project'?'technical':interview.round);
const interviewNotFound=()=>Object.assign(new Error('Interview not found.'),{statusCode:404});

export const reviewSourceHash=(interview:Interview)=>createHash('sha256').update(JSON.stringify([interview.turns.map(t=>[t.id,t.question,t.answer,t.skipped,t.interviewerAction,t.correctionId]),interview.profileSnapshot,interview.contentSnapshot,interview.provider,interview.model])).digest('hex');
export function initialPostCallReview(interview:Interview):PostCallReview {
  const sourceHash=reviewSourceHash(interview);
  return {id:sourceHash,requestId:'',sourceHash,revision:sourceHash,status:'not_requested',provider:interview.provider,resolvedModel:interview.model??'provider-default',evaluatorVersion:'post-call-v1',rubricVersion:'anchored-v1',groups:interview.turns.map(t=>({id:`answer-${t.id}`,mainTurnId:t.id,candidateTurnIds:hasReviewableAnswer(t)?[t.id]:[],excluded:hasReviewableAnswer(t)?[]:[{turnId:t.id,reason:t.skipped?'Skipped':!t.answer?.trim()?'Missing candidate transcript':'Conversation control or missing question'}],status:'not_assessed',reason:'No assessment requested; legacy turns have no verified follow-up lineage.'}))};
}
export function projectPostCallReview(interview:Interview):Interview {
  if(!interview.liveVoice&&!interview.postCallReview)return interview;
  const review=interview.postCallReview??initialPostCallReview(interview);
  if(review.sourceHash===reviewSourceHash(interview))return {...interview,postCallReview:review,transcriptSaved:true,recordingAvailability:'unavailable'};
  return {...interview,postCallReview:{...initialPostCallReview(interview),status:'superseded',error:'Transcript changed. Request a new review.'},transcriptSaved:true,recordingAvailability:'unavailable'};
}
interface Dependencies {
 difficulty?:(interview:Interview,competencyId:string)=>string|undefined;
 store:VaultStore; get:(owner:string,id:string)=>Interview|undefined;
 project:(owner:string,interview:Interview)=>Interview;
 generate:(owner:string,input:GenerateTurnInput)=>Promise<ModelResult>;
 validate:(value:unknown)=>Assessment;
 persist:(owner:string,interview:Interview,turn:Turn)=>unknown;
 tasks:(owner:string,interview:Interview)=>void;
}
export function registerPostCallReview(app:FastifyInstance,d:Dependencies){
 const running=new Map<string,{controller:AbortController,promise:Promise<Interview>}>();
 const read=(owner:string,id:string)=>{const saved=d.get(owner,id);return saved?projectPostCallReview(d.project(owner,saved)):undefined;};
 app.addHook('preClose',async()=>{for(const item of running.values())item.controller.abort();});
 const recover=(owner:string,interview:Interview)=>{if(interview.status==='completed'&&interview.postCallReview?.status==='pending'&&!running.has(`${owner}:${interview.id}`)){interview.postCallReview={...interview.postCallReview,status:'failed',error:'Review interrupted by server restart. Retry safely.'};d.store.put(owner,'interviews',interview.id,interview);}return interview;};
 app.get('/api/interviews/:id/review',async(req,reply)=>{const saved=d.get(req.ownerId,(req.params as {id:string}).id);if(!saved)return reply.code(404).send({error:'Interview not found.'});if(saved.status!=='completed')return reply.code(409).send({error:'Complete the interview before requesting feedback.'});const i=projectPostCallReview(d.project(req.ownerId,saved));return recover(req.ownerId,i);});
 app.post('/api/interviews/:id/review/cancel',async(req,reply)=>{const id=(req.params as {id:string}).id,owner=req.ownerId,saved=d.get(owner,id);if(!saved)return reply.code(404).send({error:'Interview not found.'});if(saved.status!=='completed')return reply.code(409).send({error:'Complete the interview before requesting feedback.'});const i=projectPostCallReview(d.project(owner,saved));const body=z.object({reviewId:z.string().max(100).optional()}).parse(req.body??{});if(body.reviewId&&body.reviewId!==i.postCallReview?.id)return reply.code(409).send({error:'This review was replaced.'});running.get(`${owner}:${id}`)?.controller.abort();if(i.postCallReview?.status==='pending'){i.postCallReview={...i.postCallReview,status:'cancelled',error:'Review cancelled. Transcript remains saved.'};d.store.put(owner,'interviews',id,i);}return i;});
 app.post('/api/interviews/:id/review',async(req,reply)=>{
  const id=(req.params as {id:string}).id,owner=req.ownerId,key=`${owner}:${id}`;
  let interview=read(owner,id);if(!interview)return reply.code(404).send({error:'Interview not found.'});
  if(interview.status!=='completed')return reply.code(409).send({error:'Complete the interview before requesting feedback.'});
  const body=z.object({requestId:z.string().trim().min(1).max(100),competencyId:z.string().trim().min(1).max(160).optional(),sourceHash:z.string().regex(/^[a-f0-9]{64}$/).optional()}).parse(req.body??{});
  const sourceHash=reviewSourceHash(interview);if(body.sourceHash&&body.sourceHash!==sourceHash)return reply.code(409).send({error:'Transcript changed. Reload before reviewing.'});
  const automaticTargets=interview.contentSnapshot?.packs.flatMap(p=>p.competencies).filter(c=>c.rubric&&c.stage===reviewStage(interview!))??[];
  const competencyId=body.competencyId??interview.learningTarget?.competencyId??interview.textDrill?.competencyId??(automaticTargets.length===1?automaticTargets[0]?.id:undefined);
  const fingerprint=createHash('sha256').update(JSON.stringify([sourceHash,competencyId,interview.provider,interview.model,'post-call-v1','anchored-v1'])).digest('hex');
  const requestKey=createHash('sha256').update(JSON.stringify([id,body.requestId])).digest('hex');
  const oldRequest=d.store.get<string>(owner,'review-requests',requestKey);
  if(oldRequest&&oldRequest!==fingerprint)return reply.code(409).send({error:'Request identity already refers to different transcript or review configuration.'});
  const requestKeys=d.store.get<string[]>(owner,'meta','reviewRequestKeys')??[];
  if(!requestKeys.includes(requestKey)){requestKeys.push(requestKey);while(requestKeys.length>200)d.store.delete(owner,'review-requests',requestKeys.shift()!);d.store.put(owner,'meta','reviewRequestKeys',requestKeys);}
  d.store.put(owner,'review-requests',requestKey,fingerprint);
  if(interview.postCallReview?.status==='complete'){if(competencyId&&competencyId!==interview.postCallReview.competencyId)return reply.code(409).send({error:'This transcript already has a completed review with a different focus.'});return interview;}
  const pending=running.get(key);if(pending){if(interview.postCallReview?.status!=='pending'||interview.postCallReview.sourceHash!==sourceHash||(competencyId&&competencyId!==interview.postCallReview.competencyId))return reply.code(409).send({error:'The prior review is finishing cancellation or uses different transcript/focus. Retry shortly.'});return pending.promise;}
  if(running.size>=2)return reply.code(429).send({error:'Review capacity is busy. Transcript saved; retry shortly.'});
  interview=recover(owner,interview);
  const review:PostCallReview={...initialPostCallReview(interview),competencyId,id:randomUUID(),requestId:body.requestId,status:'pending' as const,startedAt:new Date().toISOString()};
  interview.postCallReview=review;interview.transcriptSaved=true;interview.recordingAvailability='unavailable';
  d.store.put(owner,'interviews',id,interview);
  const controller=new AbortController();
  const snapshot=structuredClone(interview);
  const promise=Promise.resolve().then(async()=>{
   const timeout=setTimeout(()=>controller.abort(),60_000);
   try{
    if(snapshot.liveTranscriptMissing)review.groups.push({id:'missing-transcript',mainTurnId:'unavailable',candidateTurnIds:[],excluded:[{turnId:'unavailable',reason:'Some live transcript was unavailable; only the saved candidate turns are assessed.'}],status:'not_assessed',reason:'Missing transcript cannot be scored.'});
    if(snapshot.turns.length>32||snapshot.turns.reduce((n,t)=>n+(t.answer?.length??0)+t.question.length,0)>100_000)throw new Error('Transcript exceeds bounded review coverage.');
    const targetId=review.competencyId;
    const candidates=snapshot.contentSnapshot?.packs.flatMap(p=>p.competencies).filter(c=>c.rubric&&(targetId?c.id===targetId:c.stage===reviewStage(snapshot)))??[];
    // A single frozen target is required: never guess which of several competencies an answer demonstrates.
    const target=candidates.length===1?candidates[0]:undefined;
    if(!target?.rubric)throw new Error('No unambiguous frozen competency rubric is available for this transcript.');
    review.competencyId=target.id;
    let supported=0;
    for(const group of review.groups){
     const turn=snapshot.turns.find(t=>t.id===group.mainTurnId);
     if(!turn||!hasReviewableAnswer(turn))continue;
     if(controller.signal.aborted)throw new Error('Review cancelled.');
     const result=await Promise.race([d.generate(owner,{provider:snapshot.provider,model:snapshot.model,profile:snapshot.profileSnapshot,round:snapshot.round,mode:snapshot.mode,turns:[turn],assessmentContext:{purpose:'post-call-review-v1',competencyId:target.id,rubric:target.rubric,assistance:'unknown'},signal:controller.signal}),new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(new Error('Review cancelled or timed out.')),{once:true}))]);
     const assessment=d.validate(result.assessment);
     if(assessment.status!=='assessed'){group.reason=assessment.reason??'Insufficient evidence.';continue;}
     const normalized=normalizeAnchoredAssessment(assessment,target.rubric,turn.answer!);
     if(!normalized||!normalized.nextExercise.trim()||assessment.evidence.some(e=>e.quote.trim().length<3||!turn.answer!.includes(e.quote)))throw new Error('Review evidence did not match the saved candidate transcript.');
     if(!result.evaluator?.modelVersion||!result.evaluator.evaluator)throw new Error('Evaluator identity is unavailable.');
     turn.assessment=normalized;turn.assessmentEvaluator=result.evaluator;
     turn.assessmentTarget={competencyId:target.id,itemId:`interview-item-${createHash('sha256').update(turn.question).digest('hex').slice(0,32)}`,difficultyId:snapshot.learningTarget?.difficultyId??snapshot.textDrill?.difficultyId??d.difficulty?.(snapshot,target.id)??`${snapshot.round}:${snapshot.profileSnapshot.experience.trim().toLowerCase().slice(0,80)||'unspecified'}`,assistance:'unknown',exposure:'unknown'};
     review.resolvedModel=result.evaluator.modelVersion;group.status='assessed';group.reason=undefined;supported++;
    }
    if(!supported)throw new Error('No saved answers have sufficient supported evidence.');
    const current=read(owner,id);
    if(!current)throw interviewNotFound();
    if(current.postCallReview?.id!==review.id||current.postCallReview.status!=='pending'||reviewSourceHash(current)!==sourceHash||controller.signal.aborted)return current;
    snapshot.postCallReview={...review,status:'complete',completedAt:new Date().toISOString()};snapshot.assessment=summarizeInterview(snapshot);
    d.store.transaction(()=>{for(const turn of snapshot.turns)if(turn.assessment?.status==='assessed')d.persist(owner,snapshot,turn);d.store.put(owner,'interviews',id,snapshot);d.tasks(owner,snapshot);});
    return snapshot;
   }catch(_error){const current=read(owner,id);if(!current)throw interviewNotFound();if(current.postCallReview?.id===review.id&&current.postCallReview.status==='pending'){current.postCallReview={...review,groups:review.groups.map(group=>({...group,status:'not_assessed' as const,reason:group.reason??'Review did not complete; no assessment was persisted.'})),status:controller.signal.aborted?'cancelled':'failed',error:controller.signal.aborted?'Review cancelled or timed out. Transcript saved; retry safely.':'Assessment unavailable: '+(_error instanceof Error?_error.message:'Review failed.')};d.store.put(owner,'interviews',id,current);}return current;
   }finally{clearTimeout(timeout);running.delete(key);}
  });
  running.set(key,{controller,promise});return promise;
 });
}
