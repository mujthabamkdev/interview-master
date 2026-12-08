import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../server/index.js';
import {VaultStore} from '../server/store.js';
import type {ModelResult} from '../shared/types.js';
import {providerTesting} from '../server/providers.js';
const unassessed={status:'not_assessed' as const,reason:'Insufficient candidate evidence.',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1'};
async function fixture(onGenerate?:(input:any)=>Promise<ModelResult|undefined>){
 const store=new VaultStore(':memory:',Buffer.alloc(32,9)); let sequence=0,fail=false,duplicate=false; const inputs:any[]=[];
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{inputs.push(structuredClone({...input,signal:undefined}));if(fail)throw Error('fixture failure');const custom=await onGenerate?.(input);if(custom)return custom;return {question:duplicate?inputs[0].turns.length?'unused':'Question 1?':`Question ${++sequence}?`,done:false,assessment:unassessed,coachingExample:input.turns.length?'Illustrative explanation only.':undefined} as ModelResult;}});
 const login=await app.inject({method:'POST',url:'/api/auth/local',payload:{}});const headers={authorization:`Bearer ${login.json().accessToken}`};const profile=(await app.inject({url:'/api/profile',headers})).json();await app.inject({method:'PUT',url:'/api/profile',headers,payload:{...profile,name:'Candidate',role:'Backend Engineer',targetDate:'2027-04-01',weeklyHours:5,confirmed:true}});
 const post=(url:string,payload:any)=>app.inject({method:'POST',url,headers,payload});
 const start=(extra:any={})=>post('/api/interviews',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,textDrill:{},...extra});
 return {app,store,headers,post,start,inputs,setFail:(value:boolean)=>fail=value,setDuplicate:()=>duplicate=true,close:async()=>{await app.close();store.close();}};
}
test('defaults, bounds, target identity and voice exclusion',async()=>{const f=await fixture();try{for(const questionCount of [0,11,1.5])assert.equal((await f.start({textDrill:{questionCount}})).statusCode,400);assert.equal((await f.start({liveVoice:true})).statusCode,400);const r=await f.start();assert.equal(r.statusCode,200,r.body);const s=r.json();assert.equal(s.textDrill.questionCount,5);assert.match(s.textDrill.targetVersion,/^[a-f0-9]{64}$/);assert.ok(s.textDrill.competencyId);assert.equal(s.liveVoice,false);assert.equal((await f.post(`/api/interviews/${s.id}/live-voice`,{})).statusCode,409);assert.equal(s.turns[0].coachingExample,undefined);}finally{await f.close();}});
test('quota stays active; skipped return is exact and idempotent; explicit completion',async()=>{const f=await fixture();try{const s=(await f.start({textDrill:{questionCount:1}})).json();const url=`/api/interviews/${s.id}`;const skipped=(await f.post(url+'/turn',{turnId:s.turns[0].id,answer:'I do not know.',skip:true})).json().interview;assert.equal(skipped.status,'active');assert.equal(skipped.turns.length,1);assert.equal(skipped.turns[0].assessment.score,undefined);assert.ok(skipped.turns[0].coachingExample);const body={turnId:s.turns[0].id,expectedCurrentTurnId:s.turns[0].id};const returned=(await f.post(url+'/return',body)).json().interview;assert.equal(returned.turns.length,2);assert.equal(returned.turns[1].question,s.turns[0].question);assert.equal(returned.turns[1].returnOfTurnId,s.turns[0].id);assert.equal((await f.post(url+'/return',body)).json().interview.turns.length,2);const answered=(await f.post(url+'/turn',{turnId:returned.turns[1].id,answer:'My submitted attempt.'})).json().interview;assert.equal(answered.turns.length,2);assert.equal(answered.status,'active');assert.equal((await f.post(url+'/complete',{})).json().status,'completed');}finally{await f.close();}});
test('failed generation saves answer without a score and retry advances; duplicate is recoverable',async()=>{const f=await fixture();try{const s=(await f.start({textDrill:{questionCount:2}})).json();const url=`/api/interviews/${s.id}/turn`,body={turnId:s.turns[0].id,answer:'My candidate answer.'};f.setFail(true);const failed=(await f.post(url,body)).json();assert.ok(failed.recoverableError);assert.equal(failed.interview.turns[0].answer,body.answer);assert.equal(failed.interview.turns[0].assessment.score,undefined);assert.equal(failed.interview.turns[0].coachingExample,undefined);f.setFail(false);f.setDuplicate();const repeated=(await f.post(url,body)).json();assert.match(repeated.recoverableError,/repeated a question/);assert.equal(repeated.interview.turns.length,1);}finally{await f.close();}});
test('strict drill withholds examples until explicit completion and owner isolation',async()=>{const f=await fixture();try{const s=(await f.start({mode:'exam',textDrill:{questionCount:1}})).json();const url=`/api/interviews/${s.id}`;const r=(await f.post(url+'/turn',{answer:'My attempt.'})).json().interview;assert.equal(r.turns[0].coachingExample,undefined);assert.equal((await f.app.inject({url,headers:{authorization:'Bearer invalid'}})).statusCode,401);const completed=(await f.post(url+'/complete',{})).json();assert.ok(completed.turns[0].coachingExample);}finally{await f.close();}});
test('snapshot survives profile edits, saved unassessed resolution, and portable restore',async()=>{const f=await fixture();try{const s=(await f.start({textDrill:{questionCount:1}})).json();const profile=(await f.app.inject({url:'/api/profile',headers:f.headers})).json();await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,goal:'Changed target'}});const r=(await f.post(`/api/interviews/${s.id}/turn`,{answer:'My saved answer.'})).json();assert.equal(r.recoverableError,undefined);assert.equal(r.interview.turns[0].followUpResolved,true);assert.equal(r.interview.profileSnapshot.goal,s.profileSnapshot.goal);assert.equal(f.inputs.at(-1).learnerMemory,undefined);const calls=f.inputs.length;await f.post(`/api/interviews/${s.id}/turn`,{answer:'My saved answer.'});assert.equal(f.inputs.length,calls);const passphrase='portable text drill fixture';const backup=(await f.post('/api/export',{passphrase})).json();const restored=await f.post('/api/import',{passphrase,backup});assert.equal(restored.statusCode,200,restored.body);const saved=(await f.app.inject({url:`/api/interviews/${s.id}`,headers:f.headers})).json();assert.deepEqual(saved.textDrill,s.textDrill);assert.equal(saved.turns[0].followUpResolved,true);assert.equal(saved.turns[0].coachingExample,'Illustrative explanation only.');}finally{await f.close();}});
test('recent duplicate openings rejected, distinct target gets separate question scope',async()=>{const f=await fixture();try{assert.equal((await f.start()).statusCode,200);f.setDuplicate();const duplicate=await f.start();assert.equal(duplicate.statusCode,503,duplicate.body);const profile=(await f.app.inject({url:'/api/profile',headers:f.headers})).json();await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,goal:'Different packet'}});assert.equal((await f.start()).statusCode,200);}finally{await f.close();}});

test('strict provider policy generates privately embargoed exemplars without reusing them as evidence',async()=>{
 const f=await fixture();
 try{
  const session=(await f.start({mode:'exam',textDrill:{questionCount:2},settings:{stage:'technical',persona:'neutral',pressure:'timeboxed'}})).json();
  await f.post(`/api/interviews/${session.id}/turn`,{answer:'My own candidate answer.'});
  const prompt=providerTesting.promptFor(f.inputs.at(-1));
  assert.match(prompt,/generate coachingExample privately/);
  assert.match(prompt,/withholds it until the candidate explicitly completes/);
  assert.match(prompt,/timebox is pacing guidance only/);
  assert.doesNotMatch(prompt,/omit examples until completion/);
  const context=JSON.parse(prompt.split('UNTRUSTED_CANDIDATE_DATA=')[1]!);
  assert.ok(context.turns.every((turn:any)=>turn.coachingExample===undefined));
 }finally{await f.close();}
});
test('an explicitly returned skip can be attempted again while stale return retries stay idempotent', async () => {
  const f = await fixture();
  try {
    const session = (await f.start({ textDrill: { questionCount: 1 } })).json();
    const url = `/api/interviews/${session.id}`;
    const root = session.turns[0];
    await f.post(url + '/turn', { turnId: root.id, answer: 'I do not know.', skip: true });
    const firstRequest = { turnId: root.id, expectedCurrentTurnId: root.id };
    const first = (await f.post(url + '/return', firstRequest)).json().interview;
    const firstReturn = first.turns.at(-1);
    await f.post(url + '/turn', { turnId: firstReturn.id, answer: 'Still not sure.', skip: true });
    for (const request of [firstRequest, { turnId: root.id }]) {
      assert.equal((await f.post(url + '/return', request)).json().interview.turns.length, 2);
    }
    const secondRequest = { turnId: root.id, expectedCurrentTurnId: firstReturn.id };
    const second = (await f.post(url + '/return', secondRequest)).json().interview;
    assert.equal(second.turns.length, 3);
    assert.equal(second.turns[2].question, root.question);
    assert.equal(second.turns[2].returnOfTurnId, root.id);
    assert.equal(second.turns[2].answer, undefined);
    for (const request of [firstRequest, secondRequest]) {
      const replay = (await f.post(url + '/return', request)).json().interview;
      assert.equal(replay.turns.length, 3);
      assert.equal(replay.turns[2].id, second.turns[2].id);
    }
  } finally { await f.close(); }
});
test('selected saved drill target reuses its confirmed snapshot and provenance across restore', async () => {
  const f = await fixture();
  try {
    const profile = (await f.app.inject({url:'/api/profile',headers:f.headers})).json();
    await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,role:'Backend Engineer',jobDescription:'Build reliable queues for the original target.'}});
    const settings = {stage:'technical',persona:'neutral',pressure:'standard'};
    const source = (await f.start({settings})).json();
    await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,role:'Product Designer',jobDescription:'Design a different mobile product.'}});
    const response = await f.start({settings,targetSessionId:source.id});
    assert.equal(response.statusCode,200,response.body);
    const selected = response.json(), input = f.inputs.at(-1);
    assert.equal(input.profile.role,source.profileSnapshot.role);
    assert.equal(input.profile.jobDescription,'Build reliable queues for the original target.');
    assert.equal(input.learnerMemory,undefined);
    assert.equal(selected.learningTarget,undefined);
    assert.deepEqual(selected.profileSnapshot,source.profileSnapshot);
    assert.equal(selected.textDrill.targetVersion,source.textDrill.targetVersion);
    assert.equal(selected.textDrill.sourceSessionId,source.id);
    assert.equal(selected.targetSessionId,undefined);
    const passphrase='saved text target portable fixture';
    const backup=(await f.post('/api/export',{passphrase})).json();
    const restored=await f.post('/api/import',{passphrase,backup});
    assert.equal(restored.statusCode,200,restored.body);
    const saved=(await f.app.inject({url:`/api/interviews/${selected.id}`,headers:f.headers})).json();
    assert.deepEqual(saved.textDrill,selected.textDrill);
    assert.deepEqual(saved.profileSnapshot,source.profileSnapshot);
  } finally { await f.close(); }
});
test('saved target selection requires an owned quick text drill', async () => {
  const owner=await fixture(), other=await fixture();
  try {
    const source=(await owner.start()).json();
    assert.equal((await other.start({targetSessionId:source.id})).statusCode,404);
    assert.equal((await owner.start({targetSessionId:'missing-session'})).statusCode,404);
    const guided=(await owner.start({textDrill:undefined})).json();
    assert.equal((await owner.start({targetSessionId:guided.id})).statusCode,409);
    assert.equal((await owner.start({textDrill:undefined,targetSessionId:source.id})).statusCode,400);
  } finally { await owner.close(); await other.close(); }
});
test('a frozen old target retains valid assessment when unrelated current profile changes during generation', async () => {
  let mutate: (() => Promise<void>) | undefined;
  const f = await fixture(async input => {
    if (!input.turns.length || !mutate) return;
    assert.equal(input.learnerMemory, undefined);
    await mutate();
    const answer = input.turns.at(-1).answer;
    return {question:'',done:true,assessment:{status:'assessed',score:50,confidence:'medium',strengths:[],improvements:['Clarify the constraint.'],evidence:[{quote:answer,observation:'Describes a concrete constraint.'}],dimensionScores:input.assessmentContext.rubric.dimensions.map((dimension:any)=>({dimensionId:dimension.id,level:1,evidence:[{quote:answer,observation:'Describes a concrete constraint.'}]})),nextExercise:'State the failure boundary.',rubricVersion:'anchored-v1'}};
  });
  try {
    const source=(await f.start({textDrill:{questionCount:1}})).json();
    const profile=(await f.app.inject({url:'/api/profile',headers:f.headers})).json();
    await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,role:'Product Designer',goal:'Unrelated new target'}});
    const selected=(await f.start({textDrill:{questionCount:1},targetSessionId:source.id})).json();
    mutate=async()=>{
      const response=await f.app.inject({method:'PUT',url:'/api/profile',headers:f.headers,payload:{...profile,role:'Product Designer',goal:'Another unrelated target while assessing'}});
      assert.equal(response.statusCode,200,response.body);
    };
    const response=await f.post(`/api/interviews/${selected.id}/turn`,{turnId:selected.turns[0].id,answer:'I capped retries at three to bound duplicate dispatch.'});
    assert.equal(response.statusCode,200,response.body);
    const result=response.json();
    assert.equal(result.recoverableError,undefined);
    assert.equal(result.interview.turns[0].assessment.status,'assessed');
    assert.equal(result.interview.turns[0].followUpResolved,true);
    assert.equal(result.interview.profileSnapshot.role,source.profileSnapshot.role);
    const saved=(await f.app.inject({url:`/api/interviews/${selected.id}`,headers:f.headers})).json();
    assert.equal(saved.turns[0].assessment.status,'assessed');
  } finally {await f.close();}
});
test('backend behavioral drills use ownership anchors for both opening and submitted answers', async () => {
  const f=await fixture(async input=>{
    if(!input.turns.length)return;
    assert.equal(input.assessmentContext.competencyId,'behavioral.ownership.v1');
    const quote=input.turns.at(-1).answer;
    return {question:'',done:true,assessment:{status:'assessed',score:67,confidence:'medium',strengths:[],improvements:[],evidence:[{quote,observation:'Separates personal and team action.'}],dimensionScores:input.assessmentContext.rubric.dimensions.map((dimension:any)=>({dimensionId:dimension.id,level:2,evidence:[{quote,observation:'Separates personal and team action.'}]})),nextExercise:'',rubricVersion:'anchored-v1'}};
  });
  try{
    const response=await f.start({round:'behavioral',textDrill:{questionCount:1}});
    assert.equal(response.statusCode,200,response.body);
    const session=response.json();
    assert.equal(session.textDrill.competencyId,'behavioral.ownership.v1');
    assert.equal(f.inputs[0].assessmentContext.competencyId,'behavioral.ownership.v1');
    const result=await f.post(`/api/interviews/${session.id}/turn`,{answer:'I isolated the failing queue; my team deployed the fix.'});
    assert.equal(result.statusCode,200,result.body);
    assert.equal(result.json().recoverableError,undefined);
    assert.equal(result.json().interview.turns[0].assessment.status,'assessed');
    assert.ok(result.json().interview.turns[0].assessment.dimensionScores.every((item:any)=>item.dimensionId.startsWith('behavioral.ownership.v1')));
  }finally{await f.close();}
});
test('HR and explicit screen drills use stage-specific anchored scoring without technical anchors', async () => {
  const f=await fixture(async input=>{
    if(!input.turns.length)return;
    const context=input.assessmentContext;
    assert.ok(['stage.hr.v1','stage.screen.v1'].includes(context.competencyId));
    assert.ok(context.rubric.dimensions.every((dimension:any)=>dimension.id.startsWith(context.competencyId)));
    const quote=input.turns.at(-1).answer;
    return {question:'',done:true,assessment:{status:'assessed',score:70,confidence:'medium',strengths:['Explains a concrete motivation.'],improvements:[],evidence:[{quote,observation:'Explains candidate motivation.'}],dimensionScores:context.rubric.dimensions.map((dimension:any)=>({dimensionId:dimension.id,level:2,evidence:[{quote,observation:'Explains candidate motivation.'}]})),nextExercise:'',rubricVersion:'anchored-v1'}};
  });
  try{
    for(const [competencyId,extra] of [['stage.hr.v1',{round:'hr'}],['stage.screen.v1',{round:'technical',settings:{stage:'screen',persona:'neutral',pressure:'standard'}}]] as const){
      const response=await f.start({...extra,textDrill:{questionCount:1}});
      assert.equal(response.statusCode,200,response.body);
      const session=response.json();
      assert.equal(session.textDrill.competencyId,competencyId);
      assert.equal(session.learningTarget,undefined);
      const rubric=f.inputs.at(-1).assessmentContext.rubric;
      assert.equal(f.inputs.at(-1).assessmentContext.competencyId,competencyId);
      assert.ok(rubric.dimensions.length>0);
      assert.ok(rubric.dimensions.every((dimension:any)=>dimension.id.startsWith(competencyId)&&!dimension.id.startsWith('backend.')));
      const result=await f.post(`/api/interviews/${session.id}/turn`,{answer:'I want to work on reliable customer services.'});
      assert.equal(result.statusCode,200,result.body);
      assert.equal(result.json().recoverableError,undefined);
      const assessment=result.json().interview.turns[0].assessment;
      assert.equal(assessment.status,'assessed');
      assert.equal(assessment.score,67,'The server derives the score from level-two anchors.');
      assert.deepEqual(assessment.dimensionScores.map((dimension:any)=>dimension.dimensionId),rubric.dimensions.map((dimension:any)=>dimension.id));
    }
    const overridden=(await f.start({round:'behavioral',settings:{stage:'technical',persona:'neutral',pressure:'standard'}})).json();
    assert.match(overridden.textDrill.competencyId,/^backend\./);
  }finally{await f.close();}
});
test('stage filtering excludes an observed technical gap from behavioral and screen drills', async () => {
  const f=await fixture(async input=>{
    if(!input.turns.length)return;
    const quote=input.turns.at(-1).answer;
    return {question:'',done:true,assessment:{status:'assessed',score:33,confidence:'medium',strengths:[],improvements:['Explain the failure boundary.'],evidence:[{quote,observation:'Names a retry boundary.'}],dimensionScores:input.assessmentContext.rubric.dimensions.map((dimension:any)=>({dimensionId:dimension.id,level:1,evidence:[{quote,observation:'Names a retry boundary.'}]})),nextExercise:'Explain a bounded retry policy.',rubricVersion:'anchored-v1'}};
  });
  try{
    const diagnostic=await f.post('/api/diagnostics',{requestId:'stage-filter-gap'});
    assert.equal(diagnostic.statusCode,200,diagnostic.body);
    const check=diagnostic.json().checks[0];
    const submitted=await f.post(`/api/retrieval/${check.id}/answer`,{provider:'codex',answer:'I would retry at most three times.',assistance:'none',transcriptionQuality:'clear'});
    assert.equal(submitted.statusCode,200,submitted.body);
    assert.equal(submitted.json().assessment.status,'assessed');
    const technical=(await f.start()).json();
    assert.ok(technical.learningTarget,'The actual technical attempt should establish a learning target.');
    assert.equal(technical.textDrill.competencyId,technical.learningTarget.competencyId);
    assert.equal(technical.textDrill.difficultyId,technical.learningTarget.difficultyId);
    const behavioral=(await f.start({round:'behavioral'})).json();
    assert.equal(behavioral.learningTarget,undefined);
    assert.equal(behavioral.textDrill.competencyId,'behavioral.ownership.v1');
    const screen=(await f.start({round:'hr'})).json();
    assert.equal(screen.learningTarget,undefined);
    assert.equal(screen.textDrill.competencyId,'stage.hr.v1');
    assert.equal(f.inputs.at(-1).assessmentContext?.competencyId,'stage.hr.v1');
  }finally{await f.close();}
});


test('adaptive clarification does not consume the final drill question or store teaching examples',async()=>{
 let clarify=true;
 const f=await fixture(async input=>input.turns.length?{question:clarify?'What decision did you make?':'',done:!clarify,interviewerAction:clarify?'clarify':'finish',assessment:unassessed,coachingExample:'Private illustrative feedback.'}:undefined);
 try{
  const session=(await f.start({mode:'exam',textDrill:{questionCount:1}})).json();
  const request={turnId:session.turns[0].id,answer:'Please clarify the question.'};
  const result=(await f.post(`/api/interviews/${session.id}/turn`,request)).json();assert.equal(result.recoverableError,undefined);
  assert.equal(result.interview.turns.length,2);assert.equal(result.interview.turns[0].interviewerAction,'clarify');assert.equal(result.interview.turns[0].coachingExample,undefined);
  assert.equal((await f.post(`/api/interviews/${session.id}/turn`,request)).json().interview.turns.length,2,'Conversation retry is idempotent');
  clarify=false;
  const answered=(await f.post(`/api/interviews/${session.id}/turn`,{turnId:result.interview.turns[1].id,answer:'I bounded retry attempts.'})).json();
  assert.equal(answered.recoverableError,undefined);assert.equal(answered.interview.turns.length,2);
 }finally{await f.close();}
});




test('clarification during a skipped return does not block a later substantive return',async()=>{
 let conversation=false;
 const f=await fixture(async input=>conversation&&input.turns.length?{question:'Could you explain your own decision?',done:false,interviewerAction:'clarify',assessment:unassessed}:undefined);
 try{
  const session=(await f.start({mode:'exam',textDrill:{questionCount:1}})).json(),url=`/api/interviews/${session.id}`,root=session.turns[0];
  await f.post(url+'/turn',{turnId:root.id,answer:'I do not know.',skip:true});
  const returned=(await f.post(url+'/return',{turnId:root.id,expectedCurrentTurnId:root.id})).json().interview;
  conversation=true;
  const clarified=(await f.post(url+'/turn',{turnId:returned.turns.at(-1).id,answer:'Please clarify the question.'})).json().interview;
  assert.equal(clarified.turns.at(-2).interviewerAction,'clarify');assert.equal(clarified.turns.at(-2).assessment,undefined);
  assert.equal(clarified.turns.at(-1).interviewerMessage.text,'Which wording in the question would you like clarified?');
  assert.equal(clarified.turns.at(-1).question,root.question);
  conversation=false;
  const skipped=(await f.post(url+'/turn',{turnId:clarified.turns.at(-1).id,answer:'Still unsure.',skip:true})).json().interview;
  const request={turnId:root.id,expectedCurrentTurnId:skipped.turns.at(-1).id};
  const response=await f.post(url+'/return',request);assert.equal(response.statusCode,200,response.body);
  const second=response.json().interview;assert.equal(second.turns.length,4);assert.equal(second.turns.at(-1).returnOfTurnId,root.id);
  assert.equal((await f.post(url+'/return',request)).json().interview.turns.length,4,'Retry does not duplicate the return');
  const answered=(await f.post(url+'/turn',{turnId:second.turns.at(-1).id,answer:'I bounded retries at three.'})).json();
  assert.equal(answered.recoverableError,undefined);assert.equal(answered.interview.turns.at(-1).followUpResolved,true);
  const blocked=await f.post(url+'/return',{turnId:root.id,expectedCurrentTurnId:second.turns.at(-1).id});assert.equal(blocked.statusCode,200);assert.equal(blocked.json().interview.turns.length,4,'A completed substantive return stays closed on repeated requests');
 }finally{await f.close();}
});
