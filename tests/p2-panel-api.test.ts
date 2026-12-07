import test from 'node:test';
import assert from 'node:assert/strict';
import type { InjectOptions } from 'fastify';
import { buildApp } from '../server/index.js';
import { VaultStore, decryptBackup } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';
import type { ModelResult } from '../shared/types.js';

test('panel openings bind atomically, resume without inference, hand off in order and survive backup',async()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,72));let calls=0;const inputs:any[]=[];
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{
  calls++;inputs.push(input);
  return {question:'Explain your next decision.',done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'test',reason:'Opening question.'}} satisfies ModelResult;
 }});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id,headers={authorization:'Bearer '+login.accessToken};
 const call=(method:'GET'|'POST'|'PUT',url:string,payload?:InjectOptions['payload'])=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 try{
  const profile={...defaultProfile,name:'Panel candidate',role:'Engineer',goal:'Explain systems',confirmed:true};store.put(owner,'profile','main',profile);
  const panel=(await call('POST','/api/panels',{title:'Two-stage panel',stages:['screen','technical']})).json();
  const opening={provider:'codex',round:'hr',mode:'exam',durationMinutes:5,panelId:panel.id,settings:{stage:'technical',persona:'probing',pressure:'relaxed'}};
  const response=await call('POST','/api/interviews',opening);assert.equal(response.statusCode,200,response.body);const first=response.json();assert.equal(first.panelId,panel.id);assert.equal(first.settings.stage,'screen');assert.equal(first.settings.pressure,'timeboxed');assert.equal(calls,1);
  assert.equal((await call('GET',`/api/panels/${panel.id}`)).json().activeSessionId,first.id);
  await call('POST',`/api/interviews/${first.id}/save-progress`,{draft:'A saved draft',elapsedSeconds:45});
  const resumed=await call('POST','/api/interviews',opening);assert.equal(resumed.statusCode,200,resumed.body);assert.equal(resumed.json().id,first.id);assert.equal(resumed.json().draft,'A saved draft');assert.equal(calls,1);
  assert.equal((await call('POST',`/api/panels/${panel.id}/advance`,{sessionId:first.id,fatigue:2,timeManagement:'Enough time'})).statusCode,409);
  await call('POST',`/api/interviews/${first.id}/complete`,{elapsedSeconds:370});
  assert.equal((await call('POST','/api/interviews',opening)).json().status,'completed');assert.equal(calls,1);
  const advanced=await call('POST',`/api/panels/${panel.id}/advance`,{sessionId:first.id,fatigue:8,timeManagement:'PRIVATE REFLECTION not sent to the next interviewer'});assert.equal(advanced.statusCode,200,advanced.body);
  assert.equal((await call('POST','/api/interviews',opening)).statusCode,409);assert.equal(calls,1);
  const secondResponse=await call('POST','/api/interviews',{...opening,round:'technical'});assert.equal(secondResponse.statusCode,200,secondResponse.body);const second=secondResponse.json();assert.notEqual(second.id,first.id);assert.equal(calls,2);
  assert.match(inputs[1].panelHandoff,/candidateReportedFatigue.*8/);assert.doesNotMatch(inputs[1].panelHandoff,/PRIVATE REFLECTION|A saved draft|Explain your next decision/);
  const followup=await call('POST',`/api/interviews/${second.id}/turn`,{answer:'I would measure the failure rate first.'});
  assert.equal(followup.statusCode,200,followup.body);assert.equal(calls,3);
  assert.equal(inputs[2].panelHandoff,inputs[1].panelHandoff,'Prior-stage continuity survives every follow-up.');
  assert.doesNotMatch(inputs[2].panelHandoff,/PRIVATE REFLECTION|A saved draft|Explain your next decision/);
  await call('POST',`/api/interviews/${second.id}/complete`,{elapsedSeconds:200});
  const archiveResponse=await call('POST','/api/export',{passphrase:'synthetic restore passphrase'});assert.equal(archiveResponse.statusCode,200,archiveResponse.body);
  const archive=await decryptBackup(archiveResponse.json(),'synthetic restore passphrase') as any;assert.equal(archive.interviews.find((i:any)=>i.id===second.id).panelId,panel.id);assert.equal(archive.panels.loops[0].activeSessionId,second.id);
  const completed=await call('POST',`/api/panels/${panel.id}/advance`,{sessionId:second.id,fatigue:3,timeManagement:'Enough time'});assert.equal(completed.statusCode,200,completed.body);assert.equal(completed.json().status,'completed');assert.match(completed.body,/candidate reported high fatigue|elapsed time exceeded/);
  assert.equal((await call('POST','/api/interviews',{...opening,round:'technical'})).statusCode,409);assert.equal(calls,3);
 }finally{await app.close();store.close();}
});
