import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../server/index.js';
import {VaultStore} from '../server/store.js';
import {questionCatalog} from '../shared/question-catalog.js';
import {exportPracticeState,importPracticeState} from '../server/practice.js';
import {importTargetPackets} from '../server/target-packets.js';
const items=questionCatalog.filter(item=>item.competencyId==='backend.idempotency.v1');
const refs=items.map(({itemId,contentVersion})=>({itemId,contentVersion}));
async function fixture(){
 const store=new VaultStore(':memory:',Buffer.alloc(32,43));let calls=0,gate:(()=>Promise<void>)|undefined;
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{calls++;await gate?.();const answer=input.turns.at(-1)?.answer;if(!answer)return {question:items[0]!.text,done:false,assessment:{status:'not_assessed',reason:'No answer.',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'anchored-v1'}};const evidence=[{quote:answer,observation:'Exact fixture evidence.'}];const rubric=input.assessmentContext?.rubric as {version:string;dimensions:{id:string}[]}|undefined;return {question:'',done:true,evaluator:{evaluator:'codex:fixture',modelVersion:'fixture-v1'},assessment:{status:'assessed',score:80,confidence:'high',strengths:['Specific answer.'],improvements:[],evidence,nextExercise:'',rubricVersion:rubric?.version??'interview-v1',dimensionScores:rubric?.dimensions.map(item=>({dimensionId:item.id,level:3,evidence}))}};}});
 const login=await app.inject({method:'POST',url:'/api/auth/local',payload:{}}),owner=login.json().user.id,headers={authorization:'Bearer '+login.json().accessToken};
 const call=(method:'GET'|'POST'|'PUT'|'DELETE',url:string,payload?:unknown)=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 const profile=(await call('GET','/api/profile')).json();await call('PUT','/api/profile',{...profile,name:'Exposure QA',role:'Backend engineer',goal:'Retry safely',confirmed:true,weeklyHours:5,targetDate:'2027-05-01'});
 const view=()=>call('POST','/api/practice/catalog-exposure',{items:refs});
 const recall=async(id:string)=>{const r=await call('POST','/api/retrieval',{requestId:id,competencyId:'backend.idempotency.v1'});assert.equal(r.statusCode,200,r.body);return r.json();};
 const answer=(id:string)=>call('POST',`/api/retrieval/${id}/answer`,{provider:'codex',answer:'I persist the key and reconcile uncertain remote outcomes.',assistance:'none',transcriptionQuality:'clear'});
 return {app,store,owner,call,view,recall,answer,calls:()=>calls,setGate:(value:()=>Promise<void>)=>gate=value,close:async()=>{await app.close();store.close();}};
}
test('catalog reveal is authenticated, atomic, bounded, idempotent, and distinguishes viewing from attempts',async()=>{
 const f=await fixture(),other=await fixture();try{
  assert.equal((await f.app.inject({method:'POST',url:'/api/practice/catalog-exposure',payload:{items:refs}})).statusCode,401);
  for(const items of [[],Array(101).fill(refs[0]),[refs[0],{itemId:'missing',contentVersion:'missing'}]])assert.notEqual((await f.call('POST','/api/practice/catalog-exposure',{items})).statusCode,200);
  assert.equal(f.store.list(f.owner,'catalog-exposures').length,0);
  const viewed=await f.view();assert.equal(viewed.statusCode,200,viewed.body);assert.deepEqual(viewed.json().items,items);
  await f.view();assert.equal(f.store.list(f.owner,'catalog-exposures').length,items.length);assert.equal(f.calls(),0);
  const history=(await f.call('GET','/api/practice/catalog-history')).json();assert.deepEqual(history.viewedIds,refs.map(ref=>ref.itemId));assert.deepEqual(history.attemptedIds,[]);
  assert.deepEqual((await other.call('GET','/api/practice/catalog-history')).json(),{viewedIds:[],attemptedIds:[]});
  const check=await f.recall('after-browse');assert.equal(check.exposure,'repeated-item');await f.answer(check.id);
  assert.equal((await f.call('GET','/api/practice/catalog-history')).json().attemptedIds.length,1);
 }finally{await f.close();await other.close();}
});
test('catalog exposure survives encrypted backup and old backups cannot erase known exposure',async()=>{
 const f=await fixture();try{
  await f.view();const passphrase='catalog exposure portable fixture',backup=(await f.call('POST','/api/export',{passphrase})).json();
  await f.call('DELETE','/api/data',{});assert.equal(f.store.list(f.owner,'catalog-exposures').length,0);
  const imported=await f.call('POST','/api/import',{passphrase,backup});assert.equal(imported.statusCode,200,imported.body);
  const legacy=exportPracticeState(f.store,f.owner) as any;delete legacy.catalogExposures;importPracticeState(f.store,f.owner,legacy);
  assert.equal(f.store.list(f.owner,'catalog-exposures').length,items.length);assert.equal((await f.recall('after-restore')).exposure,'repeated-item');
 }finally{await f.close();}
});
test('catalog browsing after recall creation or during evaluation cannot retain novel evidence',async()=>{
 const f=await fixture();try{
  const check=await f.recall('before-browse');assert.equal(check.exposure,'unseen-bank-item');
  let release!:()=>void,entered!:()=>void;const started=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);f.setGate(async()=>{entered();await gate;});
  const pending=f.answer(check.id);await started;await f.view();release();const result=await pending;
  assert.equal(result.statusCode,200,result.body);assert.equal(result.json().exposure,'repeated-item');
  assert.ok(f.store.list<any>(f.owner,'learner-attempts').every(item=>item.exposure!=='novel'));
 }finally{await f.close();}
});
test('an adaptive interview question previously revealed by catalog remains repeated',async()=>{
 const f=await fixture();try{
  await f.view();const start=await f.call('POST','/api/interviews',{provider:'codex',round:'technical',mode:'exam',durationMinutes:10,textDrill:{questionCount:1}});assert.equal(start.statusCode,200,start.body);const interview=start.json();
  const answer=await f.call('POST',`/api/interviews/${interview.id}/turn`,{turnId:interview.turns[0].id,answer:'I persist an idempotency key and reconcile unknown outcomes.'});assert.equal(answer.statusCode,200,answer.body);
  const complete=await f.call('POST',`/api/interviews/${interview.id}/complete`,{});assert.equal(complete.statusCode,200,complete.body);assert.equal(complete.json().turns[0].assessmentTarget.exposure,'repeated');
 }finally{await f.close();}
});
test('saved, edited, archived, deleted, and legacy imported packet prompts retain exposure',async()=>{
 const f=await fixture();try{
  const input={name:'Previously reviewed question set',reviewed:true,overrides:{},stages:['technical'],source:{kind:'manual',label:'My reviewed prompts'},questions:[{id:'authored-copy',text:items[0]!.text,enabled:false}],favorites:items.slice(1).map(item=>({itemId:item.itemId,contentVersion:item.contentVersion,text:item.text}))};
  const saved=await f.call('POST','/api/target-packets',input);assert.equal(saved.statusCode,200,saved.body);const packet=saved.json();
  assert.equal((await f.recall('after-save')).exposure,'repeated-item');assert.equal((await f.call('GET','/api/practice/catalog-history')).json().viewedIds.length,items.length);
  const changed=await f.call('PUT',`/api/target-packets/${packet.id}`,{...input,questions:[],favorites:[],expectedVersion:1});assert.equal(changed.statusCode,200,changed.body);
  const archived=await f.call('POST',`/api/target-packets/${packet.id}/archive`,{expectedVersion:2,archived:true});assert.equal(archived.statusCode,200,archived.body);
  assert.equal((await f.call('DELETE',`/api/target-packets/${packet.id}`,{expectedVersion:3})).statusCode,200);
  assert.equal((await f.recall('after-delete')).exposure,'repeated-item');
  // Old archives contain packet text but no dedicated exposure collection.
  await f.call('DELETE','/api/data',{});await f.call('PUT','/api/profile',packet.baseProfile);importTargetPackets(f.store,f.owner,[packet]);
  assert.equal(f.store.list(f.owner,'catalog-exposures').length,items.length);
  assert.equal((await f.recall('after-legacy-import')).exposure,'repeated-item');
 }finally{await f.close();}
});
