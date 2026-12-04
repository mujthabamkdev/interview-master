import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { providerTesting, type CoachingResult } from '../server/providers.js';
import { curriculum } from '../shared/curriculum.js';
import { createHash } from 'node:crypto';
import { defaultProfile } from '../shared/seed.js';
import { createArtifactRevision, recordArtifactCheck } from '../server/practice.js';

const result:CoachingResult={reply:'Review the saved reasoning.',teachingAction:'explain',planDecision:'append',profileSuggestions:{},tasks:[]};
const task={id:'saved-prerequisite',title:'Retry boundary',skill:'Retries',instruction:'Identify one failure boundary.',durationMinutes:15,completed:false,dueAt:'2026-12-04',source:'coach' as const};
function deferred<T>() { let resolve!:(value:T)=>void; const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve}; }

// Deterministic integration matrix v1: contract validation and state transitions;
// these cases do not claim to measure live model teaching quality.
for(const mutation of ['artifact','check','story'] as const)test(`P1 actions v1: reject tutor output after ${mutation} evidence changes`,async()=>{
 const entered=deferred<void>(),finish=deferred<CoachingResult>();
 const store=new VaultStore(':memory:',Buffer.alloc(32,39));
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},coach:async()=>{entered.resolve();return finish.promise;}});
 try {
  const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();
  const owner=login.user.id,headers={authorization:`Bearer ${login.accessToken}`};
  const artifact=createArtifactRevision(store,owner,{taskId:'debounce',kind:'code',content:{code:'return 1;'}});
  const pending=app.inject({method:'POST',url:'/api/coach',headers,payload:{provider:'codex',message:'Review my work.',requestId:`stale-${mutation}`}}).then(value=>value);
  await entered.promise;
  if(mutation==='artifact')createArtifactRevision(store,owner,{taskId:'debounce',kind:'code',content:{code:'return 2;'}});
  else if(mutation==='check'){
   const tests=curriculum.find(item=>item.id==='debounce')!.tests!;
   const testVersion='browser-'+createHash('sha256').update(tests).digest('hex').slice(0,20);
   recordArtifactCheck(store,owner,artifact.id,{testVersion,environment:'browser-reported',results:[{name:'Current revision check',passed:false}]});
  } else {
   const saved=await app.inject({method:'PUT',url:'/api/practice/stories',headers,payload:{title:'Ownership',situation:'An outage',action:'I restored service',ownership:'I owned recovery',tradeoffs:'',competencies:['behavioral.ownership.v1'],sourceQuote:'An outage. I restored service. I owned recovery.',confirmed:true}});
   assert.equal(saved.statusCode,200,saved.body);
  }
  finish.resolve({...result,tasks:[{title:'Stale task',skill:'Retries',instruction:'Old work.',durationMinutes:15}]});
  const rejected=await pending;
  assert.equal(rejected.statusCode,409,rejected.body);
  assert.equal(store.get(owner,'coach-requests',`stale-${mutation}`),undefined);
  assert.equal(store.list(owner,'tasks').length,0);
  assert.equal(store.get(owner,'coach','main'),undefined);
  assert.ok(store.get(owner,'artifacts',artifact.id),'Candidate work survives rejection.');
 } finally { finish.resolve(result);await app.close();store.close(); }
});

test('P1 actions v1: provider and API agree prerequisites are saved task IDs',async()=>{
 const proposed={title:'Harder retry drill',skill:'Retries',instruction:'Test reconciliation after a timeout.',durationMinutes:20,competencyId:'backend.api.v1',prerequisiteIds:[task.id]};
 const profile={...defaultProfile,role:'Backend Engineer'};
 // Select an actual supported competency, independently of its spelling.
 const {selectRolePacks}=await import('../shared/role-packs.js');
 proposed.competencyId=selectRolePacks(profile)[0]!.competencies[0]!.id;
 const response={...result,tasks:[proposed]};
 const input={provider:'codex' as const,profile,message:'Add a harder task.',messages:[],interviews:[],tasks:[task]};
 assert.deepEqual(providerTesting.validateCoachingResult(response,input).tasks,[proposed]);
 assert.throws(()=>providerTesting.validateCoachingResult({...response,tasks:[{...proposed,prerequisiteIds:[proposed.competencyId]}]},input),{code:'INVALID_RESPONSE'});
 const store=new VaultStore(':memory:',Buffer.alloc(32,40));
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},coach:async input=>({...response,planDecision:input.message==='Replace my plan.'?'replace':'append'})});
 try {
  const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id,headers={authorization:`Bearer ${login.accessToken}`};
  store.put(owner,'profile','main',profile);store.put(owner,'tasks',task.id,task);
  const saved=await app.inject({method:'POST',url:'/api/coach',headers,payload:{provider:'codex',message:'Add a harder task.'}});
  assert.equal(saved.statusCode,200,saved.body);
  const plan=(await app.inject({url:'/api/learning-plan',headers})).json();
  assert.ok(plan.backlog.some((item:{title:string})=>item.title===proposed.title));
  const replaced=await app.inject({method:'POST',url:'/api/coach',headers,payload:{provider:'codex',message:'Replace my plan.'}});
  assert.equal(replaced.statusCode,503,replaced.body);
  assert.deepEqual(store.get(owner,'tasks',task.id),task,'Rejected replacement retains the prerequisite.');
  assert.equal(store.list(owner,'tasks').length,2,'Rejected replacement adds no partial tasks.');
 }finally {await app.close();store.close();}
});

for(const action of ['repeat','wait'] as const)test(`P1 actions v1: ${action} stays unassessed and rejects teaching payloads`,()=>{
 const response={question:action==='wait'?'Take your time.':'Explain your retry boundary.',done:false,interviewerAction:action,assessment:{status:'not_assessed' as const,strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'Candidate requested interview control.'}};
 assert.equal(providerTesting.validateResult(response,'Please '+action).assessment.status,'not_assessed');
 assert.throws(()=>providerTesting.validateResult({...response,assessment:{...response.assessment,nextExercise:'Use a durable idempotency key.'}},'Please '+action),{code:'UNSUPPORTED_ASSESSMENT'});
 assert.throws(()=>providerTesting.validateResult({...response,assessment:{...response.assessment,status:'assessed',score:90,confidence:'high',evidence:[{quote:'Please '+action,observation:'A request is not evidence of competence.'}]}},'Please '+action),{code:'UNSUPPORTED_ASSESSMENT'});
});
