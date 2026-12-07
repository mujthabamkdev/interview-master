import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore, decryptBackup, encryptBackup } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';
import type { Interview } from '../shared/types.js';

async function fixture(){
 const store=new VaultStore(':memory:',Buffer.alloc(32,53));
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'}});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();
 const headers={authorization:`Bearer ${login.accessToken}`};
 const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,payload?:unknown)=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 return {store,app,call,owner:login.user.id as string,close:async()=>{await app.close();store.close();}};
}
function completed(id='interview'):Interview{return {id,provider:'codex',round:'technical',mode:'learn',durationMinutes:10,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'completed',turns:[{id:'turn',question:'Explain a cache tradeoff.',answer:'I chose expiry to bound stale results.',at:new Date().toISOString()}],integrity:[],profileSnapshot:{...defaultProfile}};}
const review={interviewId:'interview',turnId:'turn',language:'en',correctedTranscript:'I chose expiry to bound stale results.',vocabulary:'expiry',clarity:'unsure',consent:true};
const passphrase='local recovery phrase for P2';

test('communication requires explicit consent and an owned completed answered source without changing technical evidence',async()=>{
 const f=await fixture();try{
 const interview=completed();f.store.put(f.owner,'interviews',interview.id,interview);
 f.store.put('another-owner','interviews','private',{...completed('private')});
 assert.equal((await f.app.inject({url:'/api/communication'})).statusCode,401);
 for(const payload of [{...review,consent:false},{...review,language:'fr'},{...review,correctedTranscript:' '},{...review,clarity:'fluent'}])assert.equal((await f.call('POST','/api/communication',payload)).statusCode,400);
 assert.equal((await f.call('POST','/api/communication',{...review,interviewId:'private'})).statusCode,404);
 f.store.put(f.owner,'interviews','active',{...completed('active'),status:'active'});
 assert.equal((await f.call('POST','/api/communication',{...review,interviewId:'active'})).statusCode,404);
 assert.equal((await f.call('POST','/api/communication',{...review,turnId:'missing'})).statusCode,404);
 const created=await f.call('POST','/api/communication',review);assert.equal(created.statusCode,200);assert.equal(created.json().clarity,'unsure');assert.equal(created.json().consent,undefined);
 assert.deepEqual(f.store.get(f.owner,'interviews',interview.id),interview);assert.deepEqual(f.store.list(f.owner,'learner-observations'),[]);
 const state=(await f.call('GET','/api/communication')).json();assert.equal(state.reviews.length,1);assert.match(state.coverage.unsupported,/unverified/);assert.match(state.coverage.languages[0].evaluation,/not been evaluated/);
 await f.call('DELETE',`/api/communication/${created.json().id}`);assert.deepEqual((await f.call('GET','/api/communication')).json().reviews,[]);
 }finally{await f.close();}
});

test('encrypted export/import restores P2 modules with packet consent revoked and source-linked communication intact',async()=>{
 const source=await fixture(),target=await fixture();try{
 source.store.put(source.owner,'interviews','interview',completed());
 assert.equal((await source.call('POST','/api/communication',review)).statusCode,200);
 const reflection=await source.call('POST','/api/feedback/reflections',{consent:true,unexpectedTopics:'Cache expiry',difficultMoments:'Explaining the tradeoff',goals:'Practice explaining stale reads.'});assert.equal(reflection.statusCode,200);
 const packet=await source.call('POST','/api/feedback/packets',{consent:true,kind:'report',sourceId:'interview',turnIds:['turn']});assert.equal(packet.statusCode,200);
 const panel=await source.call('POST','/api/panels',{title:'My practice loop',stages:['technical','behavioral']});assert.equal(panel.statusCode,200);
 const exported=await source.call('POST','/api/export',{passphrase});assert.equal(exported.statusCode,200);assert.doesNotMatch(exported.body,/stale reads|cache tradeoff|expiry/);
 const archive=await decryptBackup(exported.json(),passphrase) as any;assert.equal(archive.communication.reviews.length,1);assert.equal(archive.feedback.reflections.length,1);assert.equal(archive.panels.loops.length,1);
 const imported=await target.call('POST','/api/import',{passphrase,backup:exported.json()});assert.equal(imported.statusCode,200,imported.body);
 const communication=(await target.call('GET','/api/communication')).json();assert.equal(communication.reviews[0].correctedTranscript,review.correctedTranscript);
 const feedback=(await target.call('GET','/api/feedback')).json();assert.equal(feedback.reflections[0].id,reflection.json().id);assert.equal(feedback.packets[0].status,'revoked');assert.equal(feedback.packets[0].snapshot,null);
 assert.equal((await target.call('GET','/api/panels')).json().loops[0].id,panel.json().id);
 // The entire restore rolls back when a source-linked communication record is invalid.
 archive.profile.name='Should roll back';archive.communication.reviews[0].interviewId='missing';
 const malformed=await target.call('POST','/api/import',{passphrase,backup:await encryptBackup(archive,passphrase)});assert.notEqual(malformed.statusCode,200);
 assert.notEqual((await target.call('GET','/api/profile')).json().name,'Should roll back');
 }finally{await source.close();await target.close();}
});

test('older encrypted archives without P2 fields remain importable',async()=>{
 const f=await fixture();try{
 const archive={version:1,profile:{...defaultProfile,name:'Older archive candidate'},interviews:[completed()],tasks:[]};
 const response=await f.call('POST','/api/import',{passphrase,backup:await encryptBackup(archive,passphrase)});assert.equal(response.statusCode,200,response.body);
 assert.equal((await f.call('GET','/api/profile')).json().name,'Older archive candidate');assert.deepEqual((await f.call('GET','/api/feedback')).json(),{packets:[],reflections:[]});assert.deepEqual((await f.call('GET','/api/communication')).json().reviews,[]);assert.deepEqual((await f.call('GET','/api/panels')).json().loops,[]);
 }finally{await f.close();}
});

test('optional delivery review requires adequate recognition and exact transcript evidence',async()=>{
 const f=await fixture();try{
 f.store.put(f.owner,'interviews','interview',completed());
 const cue={kind:'organization',quote:'I chose expiry',note:'State the tradeoff after this decision.'};
 assert.equal((await f.call('POST','/api/communication',{...review,deliveryReview:{recognitionQuality:'uncertain',cues:[cue]}})).statusCode,400);
 assert.equal((await f.call('POST','/api/communication',{...review,deliveryReview:{recognitionQuality:'adequate',cues:[{...cue,quote:'fabricated'}]}})).statusCode,400);
 assert.equal((await f.call('POST','/api/communication',{...review,deliveryReview:{recognitionQuality:'adequate',cues:[cue]}})).statusCode,200);
 assert.deepEqual(f.store.list(f.owner,'learner-observations'),[]);
 }finally{await f.close();}
});
