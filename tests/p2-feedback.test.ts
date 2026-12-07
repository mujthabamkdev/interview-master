import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { VaultStore } from '../server/store.js';
import { registerFeedbackRoutes, exportFeedbackState, importFeedbackState } from '../server/p2-feedback.js';
import { feedbackStateSchema } from '../shared/feedback-contract.js';

async function fixture(){
 const store=new VaultStore(':memory:',Buffer.alloc(32,42)),app=Fastify();
 app.addHook('onRequest',async req=>{req.ownerId=String(req.headers['x-test-owner']??'a');});
 registerFeedbackRoutes(app,store);
 const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,payload?:unknown,owner='a')=>app.inject({method,url,headers:{'x-test-owner':owner},...(payload===undefined?{}:{payload})});
 return {store,call,close:async()=>{await app.close();store.close();}};
}
const reflection={consent:true,unexpectedTopics:'Cache invalidation',difficultMoments:'Explaining tradeoffs',goals:'Practice explaining cache expiry choices.'};

test('minimal packet is owner isolated and revocation removes selected content and comments',async()=>{
 const f=await fixture();try{
 f.store.put('a','interviews','i',{id:'i',status:'completed',profileSnapshot:{resumeText:'PRIVATE RESUME'},turns:[{id:'one',question:'Selected question',answer:'Selected answer',assessment:{private:'no'}},{id:'two',question:'PRIVATE QUESTION',answer:'PRIVATE ANSWER'}]});
 const created=await f.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:'i',turnIds:['one']});assert.equal(created.statusCode,200);const p=created.json();
 assert.deepEqual(p.snapshot.items,[{id:'one',question:'Selected question',answer:'Selected answer'}]);assert.doesNotMatch(created.body,/PRIVATE|profileSnapshot|assessment/);
 assert.equal((await f.call('POST',`/api/feedback/packets/${p.id}/revoke`,{},'b')).statusCode,404);
 assert.equal((await f.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:'i',turnIds:['one']},'b')).statusCode,404);
 assert.equal((await f.call('POST',`/api/feedback/packets/${p.id}/comments`,{consent:true,source:'Peer, imported by candidate',disclosure:'Unverified opinion',dimension:'reasoning',comment:'Explain a tradeoff.'})).statusCode,200);
 const withComment=exportFeedbackState(f.store,'a').packets[0]!;
 await f.call('POST',`/api/feedback/packets/${p.id}/comments/${withComment.comments[0]!.id}/report`,{reason:'Unhelpful language'});
 assert.equal(exportFeedbackState(f.store,'a').packets[0]!.comments[0]!.reported,true);
 const revoked=(await f.call('POST',`/api/feedback/packets/${p.id}/revoke`,{})).json();assert.equal(revoked.snapshot,null);assert.deepEqual(revoked.comments,[]);
 assert.equal((await f.call('POST',`/api/feedback/packets/${p.id}/comments`,{consent:true,source:'Peer',disclosure:'Opinion',dimension:'reasoning',comment:'More'})).statusCode,409);
 assert.deepEqual((await f.call('GET','/api/feedback',undefined,'b')).json(),{packets:[],reflections:[]});
 await f.call('DELETE',`/api/feedback/packets/${p.id}`);assert.deepEqual(exportFeedbackState(f.store,'a').packets,[]);
 }finally{await f.close();}
});

test('reflections require consent, remain correctable and create only explicitly accepted unassessed practice',async()=>{
 const f=await fixture();try{
 const noConsent=await f.call('POST','/api/feedback/reflections',{...reflection,consent:false});assert.notEqual(noConsent.statusCode,200);
 const r=(await f.call('POST','/api/feedback/reflections',reflection)).json();
 assert.equal((await f.call('PUT',`/api/feedback/reflections/${r.id}`,reflection,'b')).statusCode,404);
 assert.equal((await f.call('POST',`/api/feedback/reflections/${r.id}/accept`,{consent:true})).statusCode,409);
 const proposal=(await f.call('POST',`/api/feedback/reflections/${r.id}/propose`,{})).json();assert.equal(proposal.proposal.instruction,reflection.goals);assert.deepEqual(f.store.list('a','tasks'),[]);
 const accepted=(await f.call('POST',`/api/feedback/reflections/${r.id}/accept`,{consent:true})).json();assert.equal(accepted.task.completed,false);assert.equal(accepted.task.instruction,reflection.goals);assert.equal(f.store.get('a','profile','main'),undefined);assert.deepEqual(f.store.list('a','learner-observations'),[]);
 await f.call('POST',`/api/feedback/reflections/${r.id}/accept`,{consent:true});assert.equal(f.store.list('a','tasks').length,1);
 const corrected=(await f.call('PUT',`/api/feedback/reflections/${r.id}`,{...reflection,goals:'A corrected goal'})).json();assert.equal(corrected.proposal,undefined);
 await f.call('DELETE',`/api/feedback/reflections/${r.id}`);assert.deepEqual(exportFeedbackState(f.store,'a').reflections,[]);
 }finally{await f.close();}
});

test('backup roundtrip retains reflections but never reactivates consented packets',async()=>{
 const f=await fixture();try{
 const r=(await f.call('POST','/api/feedback/reflections',reflection)).json();
 f.store.put('a','artifacts','artifact',{kind:'text',revision:1,contentHash:'hash',content:{text:'selected'},checks:[],private:'exclude'});
 const response=await f.call('POST','/api/feedback/packets',{consent:true,kind:'artifact',sourceId:'artifact'});assert.equal(response.statusCode,200);assert.doesNotMatch(response.body,/private|exclude|checks/);
 const backup=feedbackStateSchema.parse(exportFeedbackState(f.store,'a'));importFeedbackState(f.store,'b',backup);
 const restored=exportFeedbackState(f.store,'b');assert.equal(restored.reflections[0]!.id,r.id);assert.equal(restored.packets[0]!.status,'revoked');assert.equal(restored.packets[0]!.snapshot,null);
 importFeedbackState(f.store,'b',backup);assert.equal(exportFeedbackState(f.store,'b').packets.length,1);
 }finally{await f.close();}
});

test('new selected packets use the saved candidate transcript correction',async()=>{
 const f=await fixture();try{
 f.store.put('a','interviews','corrected-interview',{id:'corrected-interview',status:'completed',turns:[{id:'turn',question:'Explain the decision.',answer:'ORIGINAL inaccurate transcription'}]});
 f.store.put('a','corrections','correction',{id:'correction',interviewId:'corrected-interview',turnId:'turn',text:'My corrected explanation.'});
 f.store.put('b','corrections','foreign',{id:'foreign',interviewId:'corrected-interview',turnId:'turn',text:'FOREIGN correction'});
 const response=await f.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:'corrected-interview',turnIds:['turn']});
 assert.equal(response.statusCode,200);assert.equal(response.json().snapshot.items[0].answer,'My corrected explanation.');assert.doesNotMatch(response.body,/ORIGINAL|FOREIGN/);
 assert.equal(f.store.get<any>('a','interviews','corrected-interview').turns[0].answer,'ORIGINAL inaccurate transcription');
 }finally{await f.close();}
});

test('reproposing an accepted reflection reuses its task while an edited goal permits a new proposal',async()=>{
 const f=await fixture();try{
 const r=(await f.call('POST','/api/feedback/reflections',reflection)).json();
 const propose=()=>f.call('POST',`/api/feedback/reflections/${r.id}/propose`,{});
 const accept=()=>f.call('POST',`/api/feedback/reflections/${r.id}/accept`,{consent:true});
 assert.equal((await propose()).statusCode,200);
 const first=(await accept()).json();assert.ok(first.task.id);
 for(let retry=0;retry<2;retry++){
  const proposed=await propose();assert.equal(proposed.statusCode,200);assert.equal(proposed.json().proposal.status,'accepted');assert.equal(proposed.json().proposal.taskId,first.task.id);
  const accepted=await accept();assert.equal(accepted.statusCode,200);assert.equal(accepted.json().task.id,first.task.id);
 }
 assert.equal(f.store.list('a','tasks').length,1);
 const edited=await f.call('PUT',`/api/feedback/reflections/${r.id}`,{...reflection,goals:'Practice a different goal.'});assert.equal(edited.statusCode,200);assert.equal(edited.json().proposal,undefined);
 const next=await propose();assert.equal(next.json().proposal.status,'proposed');assert.equal(next.json().proposal.instruction,'Practice a different goal.');
 const second=(await accept()).json();assert.notEqual(second.task.id,first.task.id);assert.equal(second.task.instruction,'Practice a different goal.');assert.equal(f.store.list('a','tasks').length,2);
 }finally{await f.close();}
});

async function selectedPacket(f:Awaited<ReturnType<typeof fixture>>,id='review-source'){
 f.store.put('a','interviews',id,{id,status:'completed',profileSnapshot:{resumeText:'PRIVATE'},turns:[{id:'selected',question:'Selected?',answer:'Selected answer'},{id:'hidden',question:'PRIVATE',answer:'PRIVATE'}]});
 return (await f.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:id,turnIds:['selected']})).json();
}
async function grantTo(f:Awaited<ReturnType<typeof fixture>>,packetId:string,owner='b'){
 const {code}= (await f.call('GET','/api/feedback/reviewer-code',undefined,owner)).json();
 const response=await f.call('POST',`/api/feedback/packets/${packetId}/grants`,{consent:true,reviewerCode:code,expiresInHours:1});assert.equal(response.statusCode,200);return response.json();
}
const reviewPath=(g:{packetId:string;id:string})=>`/api/feedback/review/a/${g.packetId}/${g.id}`;
const reviewComment={consent:true,requestId:'e3090d32-e85b-4d55-bbb8-76cf10677c86',dimension:'communication',comment:'Explain the decision more clearly.',displayName:'A peer'};

test('reviewer grants bind authenticated recipients and expose only selected snapshot and their comments',async()=>{
 const f=await fixture();try{
 const p=await selectedPacket(f),g=await grantTo(f,p.id),other=await grantTo(f,p.id,'c'),url=reviewPath(g);
 const {code}= (await f.call('GET','/api/feedback/reviewer-code',undefined,'b')).json();assert.match(code,/^[a-f0-9]{64}$/);
 assert.deepEqual(JSON.parse(Buffer.from(g.reference,'base64url').toString()),{v:1,issuer:'a',packet:p.id,grant:g.id});
 assert.equal((await f.call('GET',url,undefined,'a')).statusCode,404);assert.equal((await f.call('GET',url,undefined,'c')).statusCode,404);
 assert.equal((await f.call('GET',`/api/feedback/packets/${p.id}/grants`,undefined,'b')).statusCode,404);
 await f.call('POST',`/api/feedback/packets/${p.id}/comments`,{consent:true,source:'Private imported peer',disclosure:'Private disclosure',dimension:'reasoning',comment:'PRIVATE imported comment'});
 assert.equal((await f.call('POST',reviewPath(other)+'/comments',{...reviewComment,comment:'PRIVATE other reviewer'},'c')).statusCode,200);
 const posted=await f.call('POST',url+'/comments',reviewComment,'b');assert.equal(posted.statusCode,200);
 const view=posted.json();assert.deepEqual(Object.keys(view).sort(),['comments','expiresAt','snapshot']);assert.equal(view.comments.length,1);assert.deepEqual(Object.keys(view.comments[0]).sort(),['comment','createdAt','dimension','disclosure','id','reported','source']);assert.deepEqual(view.snapshot.items,[{question:'Selected?',answer:'Selected answer'}]);assert.match(view.comments[0].source,/A peer/);assert.match(view.comments[0].disclosure,/self-reported/);assert.doesNotMatch(posted.body,/PRIVATE|sourceId|reviewerCode|reference|audit|requestId|reviewerGrantId|reportReason/);
 assert.equal((await f.call('POST',url+'/comments',reviewComment,'b')).json().comments.length,1);
 assert.equal((await f.call('POST',url+'/comments',{...reviewComment,comment:'Changed retry'},'b')).statusCode,409);
 assert.equal((await f.call('POST',url+'/comments',{...reviewComment,source:'Forged provenance'},'b')).statusCode>=400,true);
 assert.equal((await f.call('POST',url+'/comments',{...reviewComment,consent:false},'b')).statusCode>=400,true);
 assert.equal(exportFeedbackState(f.store,'a').packets[0]!.comments.length,3);
 assert.deepEqual((await f.call('GET','/api/feedback',undefined,'b')).json(),{packets:[],reflections:[]});
 }finally{await f.close();}
});

test('grants expire, revoke on reports, and disappear with deleted or revoked packets and restore',async()=>{
 const f=await fixture();try{
 const p=await selectedPacket(f),g=await grantTo(f,p.id),url=reviewPath(g);
 f.store.put('a','feedback-grants',g.id,{...g,expiresAt:new Date(Date.now()-1).toISOString()});assert.equal((await f.call('GET',url,undefined,'b')).statusCode,404);
 f.store.put('a','feedback-grants',g.id,g);const posted=(await f.call('POST',url+'/comments',reviewComment,'b')).json();
 await f.call('POST',`/api/feedback/packets/${p.id}/comments/${posted.comments[0].id}/report`,{reason:'Abusive feedback'});
 assert.ok(f.store.get<any>('a','feedback-grants',g.id).revokedAt);assert.equal((await f.call('GET',url,undefined,'b')).statusCode,404);assert.equal((await f.call('POST',url+'/comments',reviewComment,'b')).statusCode,404);
 const second=await grantTo(f,p.id);assert.equal((await f.call('DELETE',`/api/feedback/packets/${p.id}/grants/${second.id}`,undefined,'b')).statusCode,404);
 assert.equal((await f.call('DELETE',`/api/feedback/packets/${p.id}/grants/${second.id}`)).statusCode,200);assert.equal((await f.call('GET',reviewPath(second),undefined,'b')).statusCode,404);
 const backup=exportFeedbackState(f.store,'a');assert.doesNotMatch(JSON.stringify(backup),/reviewerCode|reference|expiresAt/);importFeedbackState(f.store,'restored',backup);assert.deepEqual(f.store.list('restored','feedback-grants'),[]);assert.equal((await f.call('GET',`/api/feedback/review/restored/${p.id}/${g.id}`,undefined,'b')).statusCode,404);
 await f.call('POST',`/api/feedback/packets/${p.id}/revoke`,{});assert.deepEqual(f.store.list('a','feedback-grants'),[]);assert.equal((await f.call('GET',url,undefined,'b')).statusCode,404);
 const next=await selectedPacket(f,'next'),nextGrant=await grantTo(f,next.id);await f.call('DELETE',`/api/feedback/packets/${next.id}`);assert.deepEqual(f.store.list('a','feedback-grants'),[]);assert.equal((await f.call('GET',reviewPath(nextGrant),undefined,'b')).statusCode,404);
 }finally{await f.close();}
});

test('grant consent, lifetime, self-review, and bounded active and total counts are enforced',async()=>{
 const f=await fixture();try{
 const p=await selectedPacket(f),url=`/api/feedback/packets/${p.id}/grants`,self=(await f.call('GET','/api/feedback/reviewer-code')).json().code,peer=(await f.call('GET','/api/feedback/reviewer-code',undefined,'b')).json().code;
 assert.equal((await f.call('POST',url,{consent:true,reviewerCode:self,expiresInHours:1})).statusCode,400);
 for(const payload of [{consent:false,reviewerCode:peer,expiresInHours:1},{consent:true,reviewerCode:peer,expiresInHours:169},{consent:true,reviewerCode:peer,expiresInHours:1.5},{consent:true,reviewerCode:'bearer-secret',expiresInHours:1}])assert.ok((await f.call('POST',url,payload)).statusCode>=400);
 const grants=[];for(let i=0;i<5;i++)grants.push(await grantTo(f,p.id));assert.equal((await f.call('POST',url,{consent:true,reviewerCode:peer,expiresInHours:1})).statusCode,409);
 assert.equal((await f.call('GET',url)).json().grants.length,5);
 const template=grants[0];for(let i=5;i<20;i++)f.store.put('a','feedback-grants',`extra-${i}`,{...template,id:`extra-${i}`,packetId:'another'});
 const next=await selectedPacket(f,'count-next');assert.equal((await f.call('POST',`/api/feedback/packets/${next.id}/grants`,{consent:true,reviewerCode:peer,expiresInHours:1})).statusCode,409);
 for(let i=0;i<200;i++)f.store.put('a','feedback-grants',`total-${i}`,{...template,id:`total-${i}`,revokedAt:new Date().toISOString()});
 for(const g of f.store.list<any>('a','feedback-grants'))if(!g.revokedAt)f.store.put('a','feedback-grants',g.id,{...g,revokedAt:new Date().toISOString()});
 assert.equal((await f.call('POST',`/api/feedback/packets/${next.id}/grants`,{consent:true,reviewerCode:peer,expiresInHours:1})).statusCode,409);
 }finally{await f.close();}
});

test('excerpt scope, quote notes, candidate usefulness and per-grant write limits',async()=>{
 const f=await fixture();try{
 const source=await selectedPacket(f);
 const response=await f.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:source.sourceId,turnIds:['selected'],excerpts:[{turnId:'selected',quote:'answer'}]});
 assert.equal(response.statusCode,200);const p=response.json();assert.equal(p.snapshot.items[0].answer,'answer');
 const g=await grantTo(f,p.id),url=reviewPath(g);
 const invalid=await f.call('POST',url+'/comments',{...reviewComment,evidence:{itemId:'selected',quote:'Selected'}},'b');assert.equal(invalid.statusCode,400);
 const posted=await f.call('POST',url+'/comments',{...reviewComment,evidence:{itemId:'selected',quote:'answer'}},'b');assert.equal(posted.statusCode,200);
 const id=posted.json().comments[0].id;
 const feedbackUrl=`/api/feedback/packets/${p.id}/comments/${id}/feedback`;
 assert.equal((await f.call('PUT',feedbackUrl,{usefulness:'useful',disputed:true},'b')).statusCode,404);
 assert.equal((await f.call('PUT',feedbackUrl,{usefulness:'useful',disputed:true})).json().comments[0].candidateFeedback.disputed,true);
 for(let i=0;i<4;i++)assert.equal((await f.call('POST',url+'/comments',{...reviewComment,requestId:`00000000-0000-4000-8000-00000000000${i}`},'b')).statusCode,200);
 assert.equal((await f.call('POST',url+'/comments',{...reviewComment,requestId:'00000000-0000-4000-8000-000000000009'},'b')).statusCode,429);
 }finally{await f.close();}
});
