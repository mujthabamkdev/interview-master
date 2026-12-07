import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../server/index.js';
import {VaultStore} from '../server/store.js';
import {exportLearnerEvidence} from '../server/learner-evidence.js';

async function fixture(mode:'learn'|'exam'='learn'){
 const store=new VaultStore(':memory:',Buffer.alloc(32,51));let calls=0;
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{
  calls++;const answer=input.turns.at(-1)?.answer;
  if(!answer)return {question:'How do you reconcile an uncertain idempotent operation?',done:false,assessment:{status:'not_assessed',reason:'Opening question.',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1'}};
  const rubric=input.assessmentContext!.rubric as {version:string;dimensions:{id:string}[]},evidence=[{quote:answer,observation:'Exact supported synthetic answer.'}];
  return {question:'',done:true,evaluator:{evaluator:'fixture',modelVersion:'local-v1'},assessment:{status:'assessed',score:100,confidence:'high',strengths:['Supported decision.'],improvements:[],evidence,nextExercise:'Describe another uncertain remote outcome and reconcile it.',rubricVersion:rubric.version,dimensionScores:rubric.dimensions.map(item=>({dimensionId:item.id,level:3,evidence}))}};
 }});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id,headers={authorization:'Bearer '+login.accessToken};
 const call=(method:'GET'|'POST'|'PUT',url:string,payload?:unknown)=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 const profile=(await call('GET','/api/profile')).json();await call('PUT','/api/profile',{...profile,name:'Retry QA',role:'Backend Engineer',confirmed:true,targetDate:'2027-05-01',weeklyHours:5});
 const started=await call('POST','/api/interviews',{provider:'codex',round:'technical',mode,durationMinutes:10,textDrill:{questionCount:1,competencyId:'backend.idempotency.v1'}});assert.equal(started.statusCode,200,started.body);const interview=started.json(),turnId=interview.turns[0].id;
 const url=`/api/interviews/${interview.id}/answers/${turnId}/practice`;
 const answer=async()=>{const response=await call('POST',`/api/interviews/${interview.id}/turn`,{turnId,answer:'I persist the key and reconcile the remote operation before retrying.'});assert.equal(response.statusCode,200,response.body);};
 const complete=async()=>{await answer();const response=await call('POST',`/api/interviews/${interview.id}/complete`,{});assert.equal(response.statusCode,200,response.body);return response.json();};
 return {app,store,owner,call,url,interview,turnId,answer,complete,calls:()=>calls,close:async()=>{await app.close();store.close();}};
}
test('positive supported report answers produce idempotent source-linked retry tasks without inference or evidence',async()=>{
 const f=await fixture();try{
  await f.complete();const before=exportLearnerEvidence(f.store,f.owner),calls=f.calls();
  const response=await f.call('POST',f.url,{});assert.equal(response.statusCode,200,response.body);const task=response.json().task;
  assert.ok(task.targetObservationId);assert.ok(task.targetAttemptId);assert.equal(task.competencyId,'backend.idempotency.v1');
  assert.equal(before.observations.find(item=>item.id===task.targetObservationId)!.evaluation.status,'assessed');
  assert.equal((before.observations.find(item=>item.id===task.targetObservationId)!.evaluation as any).outcome,'demonstrated');
  f.store.put(f.owner,'tasks',task.id,{...task,completed:true,answer:'My existing saved retry.'});
  const repeated=await f.call('POST',f.url,{});assert.equal(repeated.statusCode,200,repeated.body);assert.equal(repeated.json().task.id,task.id);assert.equal(repeated.json().task.answer,'My existing saved retry.');
  assert.equal(f.calls(),calls);assert.deepEqual(exportLearnerEvidence(f.store,f.owner),before);
  assert.equal(f.store.list<any>(f.owner,'tasks').filter(item=>item.sessionId===f.interview.id).length,1);
 }finally{await f.close();}
});
test('report retry withholds active strict practice and rejects missing, foreign, corrected or superseded sources',async()=>{
 const f=await fixture('exam');try{
  assert.equal((await f.app.inject({method:'POST',url:f.url,payload:{}})).statusCode,401);
  assert.equal((await f.call('POST',f.url,{})).statusCode,409);await f.answer();assert.equal((await f.call('POST',f.url,{})).statusCode,409);
  assert.equal((await f.call('POST',`/api/interviews/${f.interview.id}/complete`,{})).statusCode,200);
  const raw=f.store.get<any>(f.owner,'interviews',f.interview.id);f.store.put('foreign-owner','interviews','foreign-interview',{...raw,id:'foreign-interview'});
  assert.equal((await f.call('POST',`/api/interviews/foreign-interview/answers/${f.turnId}/practice`,{})).statusCode,404);
  assert.equal((await f.call('POST',`/api/interviews/${f.interview.id}/answers/missing/practice`,{})).statusCode,409);
  const observations=f.store.list<any>(f.owner,'learner-observations'),current=observations.find(item=>item.sourceIds.includes(f.turnId)&&item.evaluation.status==='assessed');assert.ok(current);
  f.store.put(f.owner,'learner-observations','superseding-test',{...current,id:'superseding-test',candidateResponse:'A different source answer.',supersedesObservationIds:[current.id]});
  assert.equal((await f.call('POST',f.url,{})).statusCode,409);f.store.delete(f.owner,'learner-observations','superseding-test');
  const correction=await f.call('PUT','/api/practice/corrections',{interviewId:f.interview.id,turnId:f.turnId,text:'I need to correct my saved explanation.'});assert.equal(correction.statusCode,200,correction.body);
  assert.equal((await f.call('POST',f.url,{})).statusCode,409);
 }finally{await f.close();}
});
