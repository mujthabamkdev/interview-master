import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { feedbackStateSchema, reflectionInputSchema, feedbackDimensions, type FeedbackPacket, type CandidateReflection } from '../shared/feedback-contract.js';
import type { Interview, LearningTask } from '../shared/types.js';
import type { ArtifactRevision } from './practice.js';
import { VaultStore } from './store.js';
export { feedbackStateSchema } from '../shared/feedback-contract.js';
const now=()=>new Date().toISOString();
const fail=(message:string,statusCode=404):never=>{throw Object.assign(new Error(message),{statusCode});};
const required=<T>(store:VaultStore,owner:string,kind:string,id:string):T=>store.get<T>(owner,kind,id)??fail('Record not found.');
export function exportFeedbackState(store:VaultStore,owner:string){return feedbackStateSchema.parse({packets:store.list(owner,'feedback-packets'),reflections:store.list(owner,'candidate-reflections')});}
export function importFeedbackState(store:VaultStore,owner:string,raw:unknown){
 const state=feedbackStateSchema.parse(raw);
 const current=exportFeedbackState(store,owner);
 feedbackStateSchema.parse({packets:[...current.packets,...state.packets.filter(p=>!current.packets.some(c=>c.id===p.id))],reflections:[...current.reflections,...state.reflections.filter(r=>!current.reflections.some(c=>c.id===r.id))]});
 // Restore never re-enables packet consent or replaces a later local revocation.
 for(const p of state.packets){if(store.get(owner,'feedback-packets',p.id))continue;store.put(owner,'feedback-packets',p.id,{...p,consent:false,status:'revoked',snapshot:null,comments:[],audit:[...p.audit.slice(-498),{action:'restored',at:now()}]});}
 for(const r of state.reflections)if(!store.get(owner,'candidate-reflections',r.id))store.put(owner,'candidate-reflections',r.id,{...r,proposal:r.proposal?{...r.proposal,status:'proposed',taskId:undefined}:undefined});
}
export function registerFeedbackRoutes(app:FastifyInstance,store:VaultStore){
 app.get('/api/feedback',async req=>exportFeedbackState(store,req.ownerId));
 app.post('/api/feedback/packets',async req=>{
  const input=z.object({consent:z.literal(true),kind:z.enum(['report','artifact']),sourceId:z.string().min(1).max(100),turnIds:z.array(z.string().min(1).max(100)).min(1).max(10).optional()}).strict().parse(req.body);
  if(store.list(req.ownerId,'feedback-packets').length>=200)fail('Packet limit reached.',409);
  let snapshot:NonNullable<FeedbackPacket['snapshot']>;
  if(input.kind==='report'){
   const interview=required<Interview>(store,req.ownerId,'interviews',input.sourceId);
   if(interview.status!=='completed')fail('Complete the interview before preparing a packet.',409);
   if(!input.turnIds||new Set(input.turnIds).size!==input.turnIds.length)fail('Select unique answer IDs explicitly.',400);
   snapshot={title:'Selected interview answers',items:input.turnIds!.map(id=>{const t=interview.turns.find(t=>t.id===id);if(!t?.answer)fail('Selected answer not found.',404);const correction=store.list<{turnId:string;interviewId:string;text:string}>(req.ownerId,'corrections').find(c=>c.interviewId===interview.id&&c.turnId===t!.id);return {id:t!.id,question:t!.question,answer:correction?.text??t!.answer!};})};
  }else{
   if(input.turnIds)fail('Answer selection does not apply to artifacts.',400);
   const a=required<ArtifactRevision>(store,req.ownerId,'artifacts',input.sourceId);
   snapshot={title:'Selected artifact revision',items:[],artifact:{kind:a.kind,revision:a.revision,contentHash:a.contentHash,content:JSON.stringify(a.content)}};
  }
  const packet:FeedbackPacket={id:randomUUID(),kind:input.kind,sourceId:input.sourceId,consent:true,status:'local',createdAt:now(),snapshot,comments:[],audit:[{action:'created',at:now()}]};
  return store.put(req.ownerId,'feedback-packets',packet.id,feedbackStateSchema.shape.packets.element.parse(packet));
 });
 app.post('/api/feedback/packets/:id/revoke',async req=>{const id=(req.params as {id:string}).id,p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);return store.put(req.ownerId,'feedback-packets',id,{...p,consent:false,status:'revoked',snapshot:null,comments:[],audit:[...p.audit.slice(-499),{action:'revoked',at:now()}]});});
 app.delete('/api/feedback/packets/:id',async req=>{store.delete(req.ownerId,'feedback-packets',(req.params as {id:string}).id);return {ok:true};});
 app.post('/api/feedback/packets/:id/comments',async req=>{
  const input=z.object({consent:z.literal(true),source:z.string().trim().min(1).max(200),disclosure:z.string().trim().min(1).max(1000),dimension:z.enum(feedbackDimensions),comment:z.string().trim().min(1).max(4000)}).strict().parse(req.body);
  const id=(req.params as {id:string}).id,p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);
  if(p.status!=='local'||!p.consent)fail('Packet consent was revoked.',409);if(p.comments.length>=100)fail('Comment limit reached.',409);
  const {consent,...comment}=input;p.comments.push({...comment,id:randomUUID(),createdAt:now(),reported:false});p.audit=[...p.audit.slice(-499),{action:'comment-imported',at:now()}];return store.put(req.ownerId,'feedback-packets',id,p);
 });
 app.post('/api/feedback/packets/:id/comments/:commentId/report',async req=>{
  const {reason}=z.object({reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body),{id,commentId}=req.params as {id:string;commentId:string};const p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id),c=p.comments.find(c=>c.id===commentId);if(!c)fail('Comment not found.');c!.reported=true;c!.reportReason=reason;p.audit=[...p.audit.slice(-499),{action:'reported',at:now()}];return store.put(req.ownerId,'feedback-packets',id,p);
 });
 app.post('/api/feedback/reflections',async req=>{const input=reflectionInputSchema.parse(req.body);if(store.list(req.ownerId,'candidate-reflections').length>=200)fail('Reflection limit reached.',409);const r:CandidateReflection={...input,id:randomUUID(),source:'candidate-authored',createdAt:now(),updatedAt:now()};return store.put(req.ownerId,'candidate-reflections',r.id,r);});
 app.put('/api/feedback/reflections/:id',async req=>{const input=reflectionInputSchema.parse(req.body),id=(req.params as {id:string}).id,r=required<CandidateReflection>(store,req.ownerId,'candidate-reflections',id);return store.put(req.ownerId,'candidate-reflections',id,{...r,...input,proposal:undefined,updatedAt:now()});});
 app.delete('/api/feedback/reflections/:id',async req=>{store.delete(req.ownerId,'candidate-reflections',(req.params as {id:string}).id);return {ok:true};});
 app.post('/api/feedback/reflections/:id/propose',async req=>{const id=(req.params as {id:string}).id,r=required<CandidateReflection>(store,req.ownerId,'candidate-reflections',id);if(r.proposal)return r;r.proposal={title:'Practice my reflected goal',instruction:r.goals,status:'proposed'};return store.put(req.ownerId,'candidate-reflections',id,r);});
 app.post('/api/feedback/reflections/:id/accept',async req=>{
  z.object({consent:z.literal(true)}).strict().parse(req.body);const id=(req.params as {id:string}).id,r=required<CandidateReflection>(store,req.ownerId,'candidate-reflections',id);if(!r.proposal)fail('Review a practice proposal first.',409);
  const taskId=r.proposal!.taskId??randomUUID();return store.transaction(()=>{const existing=store.get<LearningTask>(req.ownerId,'tasks',taskId);const task=existing??store.put<LearningTask>(req.ownerId,'tasks',taskId,{id:taskId,title:r.proposal!.title,skill:'Candidate reflection',instruction:r.proposal!.instruction,durationMinutes:15,completed:false,dueAt:now(),source:'library'});r.proposal={...r.proposal!,status:'accepted',taskId};store.put(req.ownerId,'candidate-reflections',id,r);return {reflection:r,task};});
 });
}
