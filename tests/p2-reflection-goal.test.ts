import test from 'node:test';
import assert from 'node:assert/strict';
import type { InjectOptions } from 'fastify';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';

test('only a reviewed current reflection can replace the goal while preserving confirmed facts',async()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,74));
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'}});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id,headers={authorization:'Bearer '+login.accessToken};
 const call=(method:'GET'|'POST'|'PUT',url:string,payload?:InjectOptions['payload'])=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 try{
  const profile={...defaultProfile,name:'Candidate',role:'Engineer',targetDate:'2027-06-01',weeklyHours:5,confirmed:true,goal:'Current goal',projects:['My confirmed project']};store.put(owner,'profile','main',profile);
  const reflectionInput={consent:true,unexpectedTopics:'',difficultMoments:'Explaining a failure',goals:'Practise a clear failure analysis.'};
  const reflection=(await call('POST','/api/feedback/reflections',reflectionInput)).json();const path=`/api/feedback/reflections/${reflection.id}/apply-goal`;
  assert.equal((await app.inject({method:'POST',url:path,payload:{}})).statusCode,401);
  assert.equal(store.get<any>(owner,'profile','main').goal,'Current goal','Saving a memory never changes goals.');
  const reviewed={consent:true,reflectionUpdatedAt:reflection.updatedAt,reflectionGoal:reflection.goals,expectedGoal:'Current goal'};
  assert.equal((await call('POST',path,{...reviewed,consent:false})).statusCode,400);
  assert.equal((await call('POST',path,{...reviewed,goal:'Injected goal'})).statusCode,400);
  assert.equal((await call('POST',path,{...reviewed,expectedGoal:'Old goal'})).statusCode,409);
  assert.equal((await call('POST',path,{...reviewed,reflectionGoal:'A goal that was not reviewed'})).statusCode,409);
  assert.equal((await call('POST',path,{...reviewed,reflectionUpdatedAt:'2000-01-01T00:00:00.000Z'})).statusCode,409);
  const applied=await call('POST',path,reviewed);assert.equal(applied.statusCode,200,applied.body);assert.deepEqual(applied.json().profile,{...profile,goal:reflectionInput.goals});
  assert.equal((await call('POST',path,reviewed)).statusCode,409,'Stale review cannot overwrite a later goal.');
  assert.equal(store.list(owner,'tasks').length,0);assert.equal(store.list(owner,'learner-observations').length,0);
  const changed=await call('PUT',`/api/feedback/reflections/${reflection.id}`,{...reflectionInput,goals:'A corrected goal'});assert.equal(changed.statusCode,200);
  assert.equal((await call('POST',path,{...reviewed,expectedGoal:reflectionInput.goals})).statusCode,409);
 }finally{await app.close();store.close();}
});
