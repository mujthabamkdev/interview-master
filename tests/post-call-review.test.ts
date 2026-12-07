import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {VaultStore} from '../server/store.js';
import {registerPostCallReview,reviewSourceHash} from '../server/post-call-review.js';
import {defaultProfile} from '../shared/seed.js';
import type {Interview,ModelResult} from '../shared/types.js';
export const rubric={version:'anchored-v1' as const,dimensions:[{id:'ownership',label:'Ownership',anchors:[0,1,2,3].map(level=>({level:level as 0|1|2|3,description:`Ownership level ${level}`}))}]};
export function nativeFixture():Interview{return {id:'native',provider:'codex',round:'technical',mode:'learn',liveVoice:true,status:'completed',durationMinutes:30,createdAt:'2026-12-07',updatedAt:'2026-12-07',turns:[{id:'answer-1',question:'Explain your decision.',answer:'I cancelled stale requests.',at:'2026-12-07'}],integrity:[],profileSnapshot:defaultProfile,contentSnapshot:{version:'role-content-snapshot-v1',packs:[{id:'fixture',packVersion:'v1',reviewedAt:'2026-12-07',contentHash:'fixture',competencies:['one','two'].map(id=>({id,competencyVersion:'v1',rubricVersion:'anchored-v1',stage:'technical',contentHash:id,rubric}))}]}};}
const result=():ModelResult=>({question:'',done:true,evaluator:{evaluator:'fixture',modelVersion:'fixture-v1'},assessment:{status:'assessed',score:33,confidence:'high',strengths:[],improvements:[],evidence:[{quote:'cancelled stale requests',observation:'States an action.'}],dimensionScores:[{dimensionId:'ownership',level:1,evidence:[{quote:'cancelled stale requests',observation:'States an action.'}]}],nextExercise:'Explain why you chose cancellation.',rubricVersion:'anchored-v1'}});
async function harness(generate:()=>Promise<ModelResult>=async()=>result()){
 const store=new VaultStore(':memory:',Buffer.alloc(32,2)),app=Fastify();let persisted=0,tasks=0;
 app.addHook('preHandler',async req=>{req.ownerId=String(req.headers['x-owner']??'owner');});
 store.put('owner','interviews','native',nativeFixture());
 registerPostCallReview(app,{store,get:(o,id)=>store.get<Interview>(o,'interviews',id),project:(_,i)=>i,generate,validate:v=>v as ModelResult['assessment'],persist:()=>persisted++,tasks:()=>tasks++});
 return {app,store,counts:()=>({persisted,tasks}),close:async()=>{await app.close();store.close();}};
}
test('explicit frozen focus reviews once, persists coverage and coalesces reload',async()=>{const h=await harness();try{const url='/api/interviews/native/review';const r=await h.app.inject({method:'POST',url,payload:{requestId:'first',competencyId:'one'}});assert.equal(r.json().postCallReview.status,'complete',r.body);assert.equal(r.json().postCallReview.groups[0].candidateTurnIds[0],'answer-1');assert.equal(r.json().turns[0].assessmentTarget.competencyId,'one');await h.app.inject({method:'POST',url,payload:{requestId:'retry',competencyId:'one'}});assert.deepEqual(h.counts(),{persisted:1,tasks:1});assert.equal((await h.app.inject({url,headers:{'x-owner':'other'}})).statusCode,404);}finally{await h.close();}});
test('invalid quote and ambiguous rubric fail without persistence, safe retry works',async()=>{let bad=true;const h=await harness(async()=>{const r=result();if(bad)r.assessment.dimensionScores![0]!.evidence[0]!.quote='invented';return r;});try{const url='/api/interviews/native/review';assert.equal((await h.app.inject({method:'POST',url,payload:{requestId:'ambiguous'}})).json().postCallReview.status,'failed');assert.equal((await h.app.inject({method:'POST',url,payload:{requestId:'bad',competencyId:'one'}})).json().postCallReview.status,'failed');assert.deepEqual(h.counts(),{persisted:0,tasks:0});bad=false;assert.equal((await h.app.inject({method:'POST',url,payload:{requestId:'good',competencyId:'one'}})).json().postCallReview.status,'complete');}finally{await h.close();}});
test('cancelled and changed or deleted sources reject late results',async()=>{for(const action of ['cancel','change','delete']){let finish!:(r:ModelResult)=>void,started!:()=>void;const ready=new Promise<void>(r=>started=r);const h=await harness(()=>{started();return new Promise(r=>finish=r);});try{const response=h.app.inject({method:'POST',url:'/api/interviews/native/review',payload:{requestId:action,competencyId:'one'}});await ready;if(action==='cancel')await h.app.inject({method:'POST',url:'/api/interviews/native/review/cancel',payload:{}});else if(action==='delete')h.store.delete('owner','interviews','native');else{const i=h.store.get<Interview>('owner','interviews','native')!;i.turns[0]!.answer='Corrected transcript.';h.store.put('owner','interviews','native',i);}finish(result());await response;assert.deepEqual(h.counts(),{persisted:0,tasks:0});if(action==='delete')assert.equal(h.store.get('owner','interviews','native'),undefined);}finally{await h.close();}}});
test('source identity changes with corrected wording',()=>{const i=nativeFixture(),old=reviewSourceHash(i);i.turns[0]!.answer='Correction';assert.notEqual(reviewSourceHash(i),old);});
test('active strict interview withholds review and restarted pending is retryable',async()=>{const h=await harness();try{const i=nativeFixture();i.mode='exam';i.status='active';h.store.put('owner','interviews',i.id,i);const response=await h.app.inject({method:'POST',url:'/api/interviews/native/review',payload:{requestId:'strict',competencyId:'one'}});assert.equal(response.statusCode,409);assert.deepEqual(h.counts(),{persisted:0,tasks:0});i.status='completed';const {initialPostCallReview}=await import('../server/post-call-review.js');i.postCallReview={...initialPostCallReview(i),status:'pending'};h.store.put('owner','interviews',i.id,i);const recovered=await h.app.inject({url:'/api/interviews/native/review'});assert.equal(recovered.json().postCallReview.status,'failed');assert.match(recovered.json().postCallReview.error,/restart/);assert.equal((await h.app.inject({method:'POST',url:'/api/interviews/native/review',payload:{requestId:'retry',competencyId:'one'}})).json().postCallReview.status,'complete');}finally{await h.close();}});
test('production routes append real evidence and a source-linked native correction task',async()=>{
 const {buildApp}=await import('../server/index.js');
 const store=new VaultStore(':memory:',Buffer.alloc(32,8));
 const app=await buildApp({store,env:{NODE_ENV:'test'},staticRoot:false,generate:async input=>{if(!input.turns.length)return {question:'Explain a technical decision.',done:false,assessment:{status:'not_assessed',reason:'Opening',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1'}};const r=result();const frozen=input.assessmentContext!.rubric as typeof rubric;r.assessment.dimensionScores=frozen.dimensions.map(d=>({dimensionId:d.id,level:1,evidence:[{quote:'cancelled stale requests',observation:'Names the action but not its trade-off.'}]}));return r;}});
 try{
  const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();const headers={authorization:`Bearer ${login.accessToken}`};
  const profile=(await app.inject({url:'/api/profile',headers})).json();await app.inject({method:'PUT',url:'/api/profile',headers,payload:{...profile,name:'Candidate',confirmed:true,role:'Backend Engineer',targetDate:'2027-04-01',weeklyHours:5}});
  const created=await app.inject({method:'POST',url:'/api/interviews',headers,payload:{provider:'codex',round:'technical',mode:'learn',durationMinutes:30,liveVoice:false}});assert.equal(created.statusCode,200,created.body);
  const i=created.json() as Interview;i.liveVoice=true;i.turns[0]!.answer='I cancelled stale requests.';store.put(login.user.id,'interviews',i.id,i);
  const typing=await app.inject({method:'POST',url:`/api/interviews/${i.id}/typing`,headers,payload:{}});assert.equal(typing.statusCode,200,typing.body);assert.equal(typing.json().liveVoice,false);assert.ok(typing.json().postCallReview);
  const completed=await app.inject({method:'POST',url:`/api/interviews/${i.id}/complete`,headers,payload:{}});assert.equal(completed.statusCode,200,completed.body);assert.ok(completed.json().postCallReview);assert.equal(completed.json().transcriptSaved,true);
  const target=i.contentSnapshot!.packs.flatMap(p=>p.competencies).find(c=>c.stage==='technical'&&c.rubric)!;
  const response=await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'real',competencyId:target.id}});assert.equal(response.json().postCallReview.status,'complete',response.body);
  const tasks=store.list<any>(login.user.id,'tasks').filter(t=>t.sessionId===i.id);assert.equal(tasks.length,1);assert.ok(tasks[0].targetObservationId);assert.ok(tasks[0].targetAttemptId);assert.equal(tasks[0].competencyId,target.id);
  await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'again',competencyId:target.id}});
  assert.equal(store.list<any>(login.user.id,'learner-attempts').filter(a=>a.sourceIds.includes(i.id)&&a.evaluation.status==='assessed').length,1);
  const correctionText='I cancelled stale requests. I retained the current state.';
  const correction=(await app.inject({method:'PUT',url:'/api/practice/corrections',headers,payload:{interviewId:i.id,turnId:i.turns[0]!.id,text:correctionText}})).json();
  const corrected=await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'corrected',competencyId:target.id}});assert.equal(corrected.json().postCallReview.status,'complete',corrected.body);
  const updatedTask=store.get<any>(login.user.id,'tasks',tasks[0].id)!;
  assert.notEqual(updatedTask.targetObservationId,tasks[0].targetObservationId);
  assert.equal(store.list<any>(login.user.id,'learner-observations').find(o=>o.id===updatedTask.targetObservationId).candidateResponse,correctionText);
  const savedArtifact=await app.inject({method:'POST',url:'/api/practice/artifacts',headers,payload:{taskId:updatedTask.id,kind:'text',content:{text:'Saved revision before the next transcript correction.'}}});assert.equal(savedArtifact.statusCode,200,savedArtifact.body);
  store.put(login.user.id,'tasks',updatedTask.id,{...updatedTask,answer:'Preserve my existing answer.',completed:true});
  const secondText='I cancelled stale requests. I also invalidated earlier responses.';
  const secondCorrection=(await app.inject({method:'PUT',url:'/api/practice/corrections',headers,payload:{interviewId:i.id,turnId:i.turns[0]!.id,text:secondText}})).json();assert.equal(secondCorrection.id,correction.id);
  const invalidated=(await app.inject({url:`/api/interviews/${i.id}`,headers})).json();assert.equal(invalidated.turns[0].answer,secondText);assert.equal(invalidated.turns[0].assessment.status,'not_assessed');assert.equal(invalidated.postCallReview.status,'superseded');assert.equal(invalidated.turns[0].originalAnswer,'I cancelled stale requests.');
  const reviewedAgain=await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'second-correction',competencyId:target.id}});assert.equal(reviewedAgain.json().postCallReview.status,'complete',reviewedAgain.body);
  const currentTask=store.list<any>(login.user.id,'tasks').find(t=>t.sessionId===i.id&&t.id!==updatedTask.id)!;assert.ok(currentTask);assert.notEqual(currentTask.targetObservationId,updatedTask.targetObservationId);assert.equal(store.get<any>(login.user.id,'tasks',updatedTask.id)!.answer,'Preserve my existing answer.');assert.equal(store.get<any>(login.user.id,'tasks',updatedTask.id)!.targetObservationId,updatedTask.targetObservationId);
  await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'second-correction-duplicate',competencyId:target.id}});assert.equal(store.list<any>(login.user.id,'tasks').filter(t=>t.sessionId===i.id).length,2);
  const evidenceCount=store.list(login.user.id,'learner-observations').length;
  await app.inject({method:'PUT',url:'/api/practice/corrections',headers,payload:{interviewId:i.id,turnId:i.turns[0]!.id,text:'I cancelled stale requests.'}});
  const afterCorrectionCount=store.list(login.user.id,'learner-observations').length;assert.ok(afterCorrectionCount>evidenceCount);
  const repeatCompletion=await app.inject({method:'POST',url:`/api/interviews/${i.id}/complete`,headers,payload:{}});assert.equal(repeatCompletion.json().postCallReview.status,'superseded');assert.equal(store.list(login.user.id,'learner-observations').length,afterCorrectionCount,'Repeated completion cannot restore stale assessment');
  const backToOriginal=await app.inject({method:'POST',url:`/api/interviews/${i.id}/review`,headers,payload:{requestId:'return-to-original-wording',competencyId:target.id}});assert.equal(backToOriginal.json().postCallReview.status,'complete',backToOriginal.body);assert.equal(backToOriginal.json().turns[0].answer,'I cancelled stale requests.');assert.equal(store.list<any>(login.user.id,'tasks').filter(t=>t.sessionId===i.id).length,3);
  const latestObservations=store.list<any>(login.user.id,'learner-observations'),supersededIds=new Set(latestObservations.flatMap(o=>o.supersedesObservationIds??[]));
  const latestObservation=latestObservations.find(o=>o.sourceIds.includes(i.id)&&o.candidateResponse==='I cancelled stale requests.'&&o.evaluation.status==='assessed'&&!supersededIds.has(o.id))!;assert.ok(latestObservation);
  assert.ok(store.list<any>(login.user.id,'tasks').some(t=>t.sessionId===i.id&&t.targetObservationId===latestObservation.id),'Reverted wording links the latest assessed evidence, never its superseded earlier match');
  const passphrase='post call corrected backup phrase';const backup=(await app.inject({method:'POST',url:'/api/export',headers,payload:{passphrase}})).json();
  const imported=await app.inject({method:'POST',url:'/api/import',headers,payload:{passphrase,backup}});assert.equal(imported.statusCode,200,imported.body);
  const restored=(await app.inject({url:`/api/interviews/${i.id}`,headers})).json();assert.equal(restored.postCallReview.status,'complete');assert.equal(restored.turns[0].correctionId,correction.id);assert.equal(restored.turns[0].assessment.status,'assessed');
  const artifact=await app.inject({method:'POST',url:'/api/practice/artifacts',headers,payload:{taskId:currentTask.id,kind:'text',content:{text:'I cancelled stale requests because an outdated response could overwrite newer state.'}}});assert.equal(artifact.statusCode,200,artifact.body);
 }finally{await app.close();store.close();}
});
test('nested evidence transactions roll back atomically and inner rollback preserves outer work',()=>{const store=new VaultStore(':memory:',Buffer.alloc(32,4));try{assert.throws(()=>store.transaction(()=>{store.put('owner','test','outer',{ok:true});store.transaction(()=>store.put('owner','test','inner',{ok:true}));throw new Error('fail');}));assert.equal(store.list('owner','test').length,0);store.transaction(()=>{store.put('owner','test','outer',{ok:true});assert.throws(()=>store.transaction(()=>{store.put('owner','test','inner',{ok:true});throw new Error('inner failure');}));});assert.ok(store.get('owner','test','outer'));assert.equal(store.get('owner','test','inner'),undefined);}finally{store.close();}});
test('deleting a pending review returns only 404, including when the evaluator rejects',async()=>{
 for(const rejects of [false,true]){
  let settle!:(value:ModelResult)=>void,fail!:(error:Error)=>void,started!:()=>void;
  const ready=new Promise<void>(resolve=>started=resolve);
  const h=await harness(()=>{started();return new Promise((resolve,reject)=>{settle=resolve;fail=reject;});});
  try{
   const pending=h.app.inject({method:'POST',url:'/api/interviews/native/review',payload:{requestId:'delete-private',competencyId:'one'}});
   await ready;h.store.delete('owner','interviews','native');
   if(rejects)fail(new Error('Private evaluator details'));else settle(result());
   const response=await pending;assert.equal(response.statusCode,404,response.body);
   assert.equal(response.json().message,'Interview not found.');
   assert.equal(response.body.includes('cancelled stale requests'),false);
   assert.equal(response.body.includes('assessment'),false);
   assert.equal(response.body.includes('Private evaluator details'),false);
   assert.deepEqual(h.counts(),{persisted:0,tasks:0});
   assert.equal(h.store.get('owner','interviews','native'),undefined);
  }finally{await h.close();}
 }
});
test('project review automatically uses the saved technical stage rubric',async()=>{
 const h=await harness();
 try{
  const i=nativeFixture();i.round='project';i.settings={stage:'technical',persona:'neutral',pressure:'standard'};
  i.contentSnapshot!.packs[0]!.competencies=i.contentSnapshot!.packs[0]!.competencies.slice(0,1);
  h.store.put('owner','interviews',i.id,i);
  const response=await h.app.inject({method:'POST',url:'/api/interviews/native/review',payload:{requestId:'project-technical'}});
  assert.equal(response.statusCode,200,response.body);
  assert.equal(response.json().postCallReview.status,'complete',response.body);
  assert.equal(response.json().postCallReview.competencyId,'one');
  assert.equal(response.json().turns[0].assessmentTarget.competencyId,'one');
  assert.deepEqual(h.counts(),{persisted:1,tasks:1});
 }finally{await h.close();}
});
