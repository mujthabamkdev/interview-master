import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { ProviderError } from '../server/providers.js';
import { defaultProfile } from '../shared/seed.js';
import type { Interview, ModelResult } from '../shared/types.js';
const unassessed={status:'not_assessed' as const,strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'test',reason:'Candidate requested another moment.'};
async function fixture(){
 let action:'wait'|'repeat'|'fail'='wait';
 const store=new VaultStore(':memory:',Buffer.alloc(32,54));
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async():Promise<ModelResult>=>{if(action==='fail')throw new ProviderError('MODEL_FAILED','Synthetic provider failure');return {question:'Explain the choice.',done:false,interviewerAction:action,assessment:unassessed};},coach:async()=>({reply:'Try this practice.',profileSuggestions:{},tasks:[{title:'Explain a choice',skill:'Reasoning',instruction:'Explain one choice.',durationMinutes:10}],planDecision:'append'})});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id as string,headers={authorization:`Bearer ${login.accessToken}`};
 const profile={...defaultProfile,name:'PRIVATE candidate',role:'Engineer',goal:'PRIVATE goal',targetDate:'2027-04-01',weeklyHours:5,confirmed:true};store.put(owner,'profile','main',profile);
 const call=(method:'GET'|'POST'|'DELETE',url:string,payload?:unknown)=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 const seed=(id:string)=>{const interview:Interview={id,provider:'codex',round:'technical',mode:'learn',durationMinutes:10,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status:'active',turns:[{id:'turn',question:'Explain the choice.',at:new Date().toISOString()}],integrity:[],profileSnapshot:profile};store.put(owner,'interviews',id,interview);};
 return {app,store,owner,call,seed,setAction:(value:typeof action)=>{action=value;},close:async()=>{await app.close();store.close();}};
}

test('operations API authenticates, scopes metadata, and does not count normal wait/repeat as failed assessments',async()=>{
 const f=await fixture();try{
 assert.equal((await f.app.inject({url:'/api/operations'})).statusCode,401);
 for(const action of ['wait','repeat'] as const){f.setAction(action);f.seed(action);const response=await f.call('POST',`/api/interviews/${action}/turn`,{answer:'PRIVATE candidate answer'});assert.equal(response.statusCode,200,response.body);}
 const response=await f.call('GET','/api/operations'),state=response.json();assert.equal(state.events.failedAssessments,0);assert.equal(state.buckets[0].succeeded,2);assert.equal(state.buckets[0].failed,0);assert.doesNotMatch(response.body,/PRIVATE|candidate answer|Engineer/);
 // A client-supplied owner selector cannot redirect the authenticated snapshot.
 const scoped=(await f.call('GET','/api/operations?ownerId=foreign')).json();assert.equal(scoped.buckets[0].succeeded,2);
 }finally{await f.close();}
});

test('operations records a mocked provider failure and plan change, then owner deletion clears counters',async()=>{
 const f=await fixture();try{
 f.setAction('fail');f.seed('failure');const failed=await f.call('POST','/api/interviews/failure/turn',{answer:'PRIVATE answer'});assert.equal(failed.statusCode,200);assert.match(failed.json().recoverableError,/Synthetic provider failure/);assert.equal(failed.json().interview.turns[0].assessment.status,'not_assessed');
 const state=(await f.call('GET','/api/operations')).json();assert.equal(state.events.failedAssessments,1);assert.equal(state.buckets[0].failed,1);
 const coach=await f.call('POST','/api/coach',{provider:'codex',message:'Give me practice.'});assert.equal(coach.statusCode,200,coach.body);assert.equal((await f.call('GET','/api/operations')).json().events.planChanges,1);
 assert.equal((await f.call('DELETE','/api/data')).statusCode,200);const cleared=(await f.call('GET','/api/operations')).json();assert.deepEqual(cleared.events,{failedAssessments:0,planChanges:0,mediaFailures:0});assert.deepEqual(cleared.buckets,[]);
 }finally{await f.close();}
});
