import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { feedbackStateSchema, feedbackEvidenceSchema, feedbackGrantSchema, reflectionInputSchema, feedbackDimensions, type FeedbackGrant, type FeedbackPacket, type CandidateReflection } from '../shared/feedback-contract.js';
import type { Interview, LearningTask } from '../shared/types.js';
import type { ArtifactRevision } from './practice.js';
import { VaultStore } from './store.js';
export { feedbackStateSchema } from '../shared/feedback-contract.js';
const now=()=>new Date().toISOString();
const fail=(message:string,statusCode=404):never=>{throw Object.assign(new Error(message),{statusCode});};
const required=<T>(store:VaultStore,owner:string,kind:string,id:string):T=>store.get<T>(owner,kind,id)??fail('Record not found.');
const reviewerCode=(owner:string)=>createHash('sha256').update('interview-master/reviewer/v1\0'+owner).digest('hex');
const activeGrant=(grant:FeedbackGrant)=>!grant.revokedAt&&Date.parse(grant.expiresAt)>Date.now();
const audit=(packet:FeedbackPacket,action:FeedbackPacket['audit'][number]['action'])=>{packet.audit=[...packet.audit.slice(-499),{action,at:now()}];};
function clearPacketGrants(store:VaultStore,owner:string,packetId:string){for(const g of store.list<FeedbackGrant>(owner,'feedback-grants'))if(g.packetId===packetId)store.delete(owner,'feedback-grants',g.id);}
function reviewerAccess(store:VaultStore,owner:string,params:unknown){
 const parsed=z.object({issuer:z.string().min(1).max(100),packet:z.string().min(1).max(100),grant:z.string().min(1).max(100)}).strict().safeParse(params);
 if(!parsed.success)fail('Record not found.');
 const {issuer,packet,grant}=parsed.data!,g=store.get<FeedbackGrant>(issuer,'feedback-grants',grant),p=store.get<FeedbackPacket>(issuer,'feedback-packets',packet);
 if(!g||g.packetId!==packet||g.reviewerCode!==reviewerCode(owner)||!activeGrant(g)||!p||p.status!=='local'||!p.consent||!p.snapshot)fail('Record not found.');
 return {issuer,grant:g!,packet:p!};
}
const reviewerView=(packet:FeedbackPacket,grant:FeedbackGrant)=>({snapshot:packet.snapshot?{title:packet.snapshot.title,items:packet.snapshot.items.map(({question,answer})=>({question,answer})),...(packet.snapshot.artifact?{artifact:{kind:packet.snapshot.artifact.kind,revision:packet.snapshot.artifact.revision,contentHash:packet.snapshot.artifact.contentHash,content:packet.snapshot.artifact.content}}:{})}:null,expiresAt:grant.expiresAt,comments:packet.comments.filter(c=>c.reviewerGrantId===grant.id).map(({id,source,disclosure,dimension,comment,createdAt,reported,evidence})=>({id,source,disclosure,dimension,comment,createdAt,reported,...(evidence?{evidence}: {})}))});
function validateEvidence(packet:FeedbackPacket,evidence:z.infer<typeof feedbackEvidenceSchema>|undefined){
 if(!evidence)return;
 const content=evidence.itemId?packet.snapshot?.items.find(item=>item.id===evidence.itemId)?.answer:packet.snapshot?.artifact?.content??packet.snapshot?.items.find(item=>item.answer.includes(evidence.quote))?.answer;
 if(!content?.includes(evidence.quote))fail('Quote must occur in the selected answer or artifact.',400);
}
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
 app.get('/api/feedback/reviewer-code',async req=>({code:reviewerCode(req.ownerId)}));
 app.get('/api/feedback/packets/:id/grants',async req=>{const {id}=req.params as {id:string};required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);return {grants:store.list<FeedbackGrant>(req.ownerId,'feedback-grants').filter(g=>g.packetId===id)};});
 app.post('/api/feedback/packets/:id/grants',async req=>{
  const input=z.object({consent:z.literal(true),reviewerCode:z.string().regex(/^[a-fA-F0-9]{64}$/).transform(v=>v.toLowerCase()),expiresInHours:z.number().int().min(1).max(168)}).strict().parse(req.body),{id}=req.params as {id:string};
  const p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);
  if(p.status!=='local'||!p.consent||!p.snapshot)fail('Packet consent was revoked.',409);
  if(input.reviewerCode===reviewerCode(req.ownerId))fail('Choose another reviewer.',400);
  const all=store.list<FeedbackGrant>(req.ownerId,'feedback-grants'),active=all.filter(activeGrant);
  if(all.length>=200||active.length>=20||active.filter(g=>g.packetId===id).length>=5)fail('Reviewer grant limit reached.',409);
  const grantId=randomUUID(),g=feedbackGrantSchema.parse({id:grantId,packetId:id,reviewerCode:input.reviewerCode,createdAt:now(),expiresAt:new Date(Date.now()+input.expiresInHours*3600000).toISOString(),reference:Buffer.from(JSON.stringify({v:1,issuer:req.ownerId,packet:id,grant:grantId})).toString('base64url')});
  return store.transaction(()=>{store.put(req.ownerId,'feedback-grants',g.id,g);audit(p,'grant-created');store.put(req.ownerId,'feedback-packets',id,p);return g;});
 });
 app.delete('/api/feedback/packets/:id/grants/:grantId',async req=>{
  const {id,grantId}=req.params as {id:string;grantId:string},p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id),g=required<FeedbackGrant>(store,req.ownerId,'feedback-grants',grantId);
  if(g.packetId!==id)fail('Record not found.');
  if(!g.revokedAt)store.transaction(()=>{store.put(req.ownerId,'feedback-grants',g.id,{...g,revokedAt:now()});audit(p,'grant-revoked');store.put(req.ownerId,'feedback-packets',id,p);});return {ok:true};
 });
 app.get('/api/feedback/review/:issuer/:packet/:grant',async req=>{const a=reviewerAccess(store,req.ownerId,req.params);audit(a.packet,'reviewer-accessed');store.put(a.issuer,'feedback-packets',a.packet.id,a.packet);return reviewerView(a.packet,a.grant);});
 app.post('/api/feedback/review/:issuer/:packet/:grant/comments',async req=>{
  const a=reviewerAccess(store,req.ownerId,req.params),input=z.object({consent:z.literal(true),requestId:z.uuid(),dimension:z.enum(feedbackDimensions),comment:z.string().trim().min(1).max(4000),displayName:z.string().trim().min(1).max(120),evidence:feedbackEvidenceSchema.optional()}).strict().parse(req.body);
  const source=`Authenticated reviewer: ${input.displayName}`,prior=a.packet.comments.find(c=>c.reviewerGrantId===a.grant.id&&c.requestId===input.requestId);
  if(prior){if(prior.source!==source||prior.comment!==input.comment||prior.dimension!==input.dimension||JSON.stringify(prior.evidence)!==JSON.stringify(input.evidence))fail('This request ID already has different comment content.',409);return reviewerView(a.packet,a.grant);}
  validateEvidence(a.packet,input.evidence);
  if(a.packet.comments.filter(c=>c.reviewerGrantId===a.grant.id&&Date.parse(c.createdAt)>Date.now()-60_000).length>=5)fail('Wait before adding more reviewer notes.',429);
  if(a.packet.comments.length>=100)fail('Comment limit reached.',409);
  a.packet.comments.push({id:randomUUID(),source,disclosure:'Submitted by the authenticated designated reviewer with explicit consent. Display name is self-reported; feedback is an unverified opinion.',dimension:input.dimension,evidence:input.evidence,comment:input.comment,createdAt:now(),reported:false,reviewerGrantId:a.grant.id,requestId:input.requestId});
  audit(a.packet,'reviewer-commented');store.put(a.issuer,'feedback-packets',a.packet.id,a.packet);return reviewerView(a.packet,a.grant);
 });
 app.post('/api/feedback/packets',async req=>{
  const input=z.object({consent:z.literal(true),kind:z.enum(['report','artifact']),sourceId:z.string().min(1).max(100),excerpts:z.array(z.object({turnId:z.string().min(1).max(100),quote:z.string().trim().min(1).max(18000)}).strict()).min(1).max(10).optional(),turnIds:z.array(z.string().min(1).max(100)).min(1).max(10).optional()}).strict().parse(req.body);
  if(store.list(req.ownerId,'feedback-packets').length>=200)fail('Packet limit reached.',409);
  let snapshot:NonNullable<FeedbackPacket['snapshot']>;
  if(input.kind==='report'){
   const interview=required<Interview>(store,req.ownerId,'interviews',input.sourceId);
   if(interview.status!=='completed')fail('Complete the interview before preparing a packet.',409);
   if(!input.turnIds||new Set(input.turnIds).size!==input.turnIds.length)fail('Select unique answer IDs explicitly.',400);
   if(input.excerpts&&(new Set(input.excerpts.map(e=>e.turnId)).size!==input.excerpts.length||input.excerpts.some(e=>!input.turnIds!.includes(e.turnId))))fail('Excerpts must select unique included answers.',400);
   snapshot={title:'Selected interview answers',items:input.turnIds!.map(id=>{const t=interview.turns.find(t=>t.id===id);if(!t?.answer)fail('Selected answer not found.',404);const correction=store.list<{turnId:string;interviewId:string;text:string}>(req.ownerId,'corrections').find(c=>c.interviewId===interview.id&&c.turnId===t!.id);const answer=correction?.text??t!.answer!,excerpt=input.excerpts?.find(e=>e.turnId===id);if(excerpt&&!answer.includes(excerpt.quote))fail('Excerpt must occur in the selected answer.',400);return {id:t!.id,question:t!.question,answer:excerpt?.quote??answer};})};
  }else{
   if(input.turnIds||input.excerpts)fail('Answer selection does not apply to artifacts.',400);
   const a=required<ArtifactRevision>(store,req.ownerId,'artifacts',input.sourceId);
   snapshot={title:'Selected artifact revision',items:[],artifact:{kind:a.kind,revision:a.revision,contentHash:a.contentHash,content:JSON.stringify(a.content)}};
  }
  const packet:FeedbackPacket={id:randomUUID(),kind:input.kind,sourceId:input.sourceId,consent:true,status:'local',createdAt:now(),snapshot,comments:[],audit:[{action:'created',at:now()}]};
  return store.put(req.ownerId,'feedback-packets',packet.id,feedbackStateSchema.shape.packets.element.parse(packet));
 });
 app.post('/api/feedback/packets/:id/revoke',async req=>{const id=(req.params as {id:string}).id,p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);return store.transaction(()=>{clearPacketGrants(store,req.ownerId,id);return store.put(req.ownerId,'feedback-packets',id,{...p,consent:false,status:'revoked',snapshot:null,comments:[],audit:[...p.audit.slice(-499),{action:'revoked',at:now()}]});});});
 app.delete('/api/feedback/packets/:id',async req=>{const {id}=req.params as {id:string};store.transaction(()=>{clearPacketGrants(store,req.ownerId,id);store.delete(req.ownerId,'feedback-packets',id);});return {ok:true};});
 app.post('/api/feedback/packets/:id/comments',async req=>{
  const input=z.object({consent:z.literal(true),source:z.string().trim().min(1).max(200),disclosure:z.string().trim().min(1).max(1000),dimension:z.enum(feedbackDimensions),comment:z.string().trim().min(1).max(4000),evidence:feedbackEvidenceSchema.optional()}).strict().parse(req.body);
  const id=(req.params as {id:string}).id,p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id);
  if(p.status!=='local'||!p.consent)fail('Packet consent was revoked.',409);if(p.comments.length>=100)fail('Comment limit reached.',409);
  validateEvidence(p,input.evidence);
  const {consent,...comment}=input;p.comments.push({...comment,id:randomUUID(),createdAt:now(),reported:false});p.audit=[...p.audit.slice(-499),{action:'comment-imported',at:now()}];return store.put(req.ownerId,'feedback-packets',id,p);
 });
 app.post('/api/feedback/packets/:id/comments/:commentId/report',async req=>{
  const {reason}=z.object({reason:z.string().trim().min(1).max(1000)}).strict().parse(req.body),{id,commentId}=req.params as {id:string;commentId:string};const p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id),c=p.comments.find(c=>c.id===commentId);if(!c)fail('Comment not found.');c!.reported=true;c!.reportReason=reason;return store.transaction(()=>{if(c!.reviewerGrantId){const g=store.get<FeedbackGrant>(req.ownerId,'feedback-grants',c!.reviewerGrantId);if(g&&!g.revokedAt){store.put(req.ownerId,'feedback-grants',g.id,{...g,revokedAt:now()});audit(p,'grant-revoked');}}audit(p,'reported');return store.put(req.ownerId,'feedback-packets',id,p);});
 });
 app.put('/api/feedback/packets/:id/comments/:commentId/feedback',async req=>{
  const input=z.object({usefulness:z.enum(['useful','not-useful','unsure']),disputed:z.boolean(),reason:z.string().trim().min(1).max(1000).optional()}).strict().parse(req.body),{id,commentId}=req.params as {id:string;commentId:string};
  const p=required<FeedbackPacket>(store,req.ownerId,'feedback-packets',id),comment=p.comments.find(c=>c.id===commentId);if(!comment)fail('Comment not found.');comment!.candidateFeedback=input;return store.put(req.ownerId,'feedback-packets',id,p);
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
