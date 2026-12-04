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
