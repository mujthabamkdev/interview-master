import test from 'node:test';
import assert from 'node:assert/strict';
import {buildApp} from '../server/index.js';
import {VaultStore,decryptBackup,encryptBackup} from '../server/store.js';
import {createArtifactRevision} from '../server/practice.js';
import {profileHash} from '../server/target-packets.js';
import {providerTesting} from '../server/providers.js';
import {questionCatalog} from '../shared/question-catalog.js';
const notAssessed={status:'not_assessed' as const,reason:'No supported answer assessment in this synthetic fixture.',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1'};
async function fixture(){
 const store=new VaultStore(':memory:',Buffer.alloc(32,8));let sequence=0;const inputs:any[]=[];let gate:(()=>Promise<void>)|undefined;
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{inputs.push(input);await gate?.();return {question:`Adaptive question ${++sequence}?`,done:false,assessment:notAssessed};}});
 const login=await app.inject({method:'POST',url:'/api/auth/local',payload:{}});const headers={authorization:`Bearer ${login.json().accessToken}`};
 const get=(url:string)=>app.inject({url,headers});const send=(method:'POST'|'PUT'|'DELETE',url:string,payload:any)=>app.inject({method,url,headers,payload});
 const profile={...(await get('/api/profile')).json(),name:'Candidate',role:'Backend Engineer',targetDate:'2027-04-01',weeklyHours:5,confirmed:true};await send('PUT','/api/profile',profile);
 const input={name:'Acme backend',reviewed:true,overrides:{company:'Acme',jobDescription:'Build queues',resumeText:'I built a queue'},stages:['technical'],questions:[{id:'q1',text:'Describe your queue decision.',enabled:true},{id:'q2',text:'Explain a failure case.',enabled:true}],source:{kind:'manual',label:'Candidate-reviewed job'}};
 const create=async(extra:any={})=>{const response=await send('POST','/api/target-packets',{...input,...extra});assert.equal(response.statusCode,200,response.body);return response.json();};
 const start=(packet:any,extra:any={})=>send('POST','/api/interviews',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,liveVoice:false,targetPacketId:packet.id,expectedVersion:packet.version,...extra});
 return {store,app,headers,get,send,profile,input,create,start,inputs,owner:login.json().user.id,setGate:(value:()=>Promise<void>)=>{gate=value;},close:async()=>{await app.close();store.close();}};
}
test('archive preserves frozen sessions, supports restore, and keeps catalog favorites portable',async()=>{
 const f=await fixture();try{
  const item=questionCatalog[0]!,catalogRef={itemId:item.itemId,contentVersion:item.contentVersion};
  const packet=await f.create({questions:[{id:'catalog-question',text:item.text,enabled:true,catalogRef}],favorites:[{...catalogRef,text:item.text}]});
  const session=(await f.start(packet,{questionMode:'candidate'})).json();
  const archived=await f.send('POST',`/api/target-packets/${packet.id}/archive`,{expectedVersion:1,archived:true});assert.equal(archived.statusCode,200,archived.body);assert.equal(archived.json().version,2);
  assert.equal((await f.get('/api/target-packets')).json().packets.length,0);
  assert.equal((await f.get('/api/target-packets?includeArchived=true')).json().packets.length,1);
  assert.equal((await f.start(archived.json())).statusCode,409);
  assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().targetPacket,session.targetPacket);
  const passphrase='archived catalog portable target';const backup=(await f.send('POST','/api/export',{passphrase})).json();
  await f.send('DELETE','/api/data',{});assert.equal((await f.send('POST','/api/import',{passphrase,backup})).statusCode,200);
  assert.deepEqual((await f.get('/api/target-packets?includeArchived=true')).json().packets[0].favorites,packet.favorites);
  const restored=await f.send('POST',`/api/target-packets/${packet.id}/archive`,{expectedVersion:2,archived:false});assert.equal(restored.statusCode,200,restored.body);assert.equal(restored.json().version,3);
  assert.equal((await f.get('/api/target-packets')).json().packets.length,1);
  assert.equal((await f.start(restored.json(),{questionMode:'candidate'})).statusCode,200);
 }finally{await f.close();}
});
test('target source links are reviewable HTTP(S) metadata without credentials or fetches',async()=>{
 const f=await fixture();try{
  for(const url of ['javascript:alert(1)','file:///tmp/private','https://user:password@example.com/job','not a URL']){
   assert.equal((await f.send('POST','/api/target-packets',{...f.input,source:{kind:'manual',label:'Job source',url}})).statusCode,400);
  }
  const packet=await f.create({source:{kind:'manual',label:'Candidate-reviewed job',url:'https://example.com/jobs/backend'}});
  assert.equal(packet.source.url,'https://example.com/jobs/backend');assert.equal(f.inputs.length,0);
 }finally{await f.close();}
});
test('target plans and story selection use reviewed owner-scoped target references without mutating general state',async()=>{
 const f=await fixture(),other=await fixture();try{
  const one=await f.create(),two=await f.create({name:'Other job',overrides:{role:'Product Manager',company:'Other',jobDescription:'Prioritize user problems'}});
  const query=(packet:any)=>`targetPacketId=${packet.id}&expectedVersion=${packet.version}`;
  const story={title:'My queue',situation:'Queue stalled.',action:'I retried safely.',ownership:'I owned recovery.',tradeoffs:'Latency versus durability.',outcome:'Recovered.',sourceQuote:'Queue stalled. I retried safely. I owned recovery. Latency versus durability. Recovered.',competencies:['behavioral.ownership.v1'],confirmed:true,useInPractice:true};
  const saved=await f.send('PUT','/api/practice/stories',{...story,targetPacketId:one.id,expectedVersion:1});assert.equal(saved.statusCode,200,saved.body);assert.equal(saved.json().targetReference.contentHash,one.contentHash);
  const general=await f.send('PUT','/api/practice/stories',{...story,title:'General story'});assert.equal(general.statusCode,200,general.body);
  const originalProfile=(await f.get('/api/profile')).json();
  const oneSession=(await f.start(one)).json(),twoSession=(await f.start(two)).json();
  for(const [id,sessionId] of [['one-task',oneSession.id],['two-task',twoSession.id]])f.store.put(f.owner,'tasks',id!,{id,title:id,skill:'Reasoning',instruction:'Preserve this saved work.',durationMinutes:10,completed:false,dueAt:'2027-01-01',sessionId,source:'interview'});
  assert.equal((await f.get(`/api/practice?${query(one)}`)).json().stories.length,2);
  assert.deepEqual((await f.get(`/api/practice?${query(two)}`)).json().stories.map((item:any)=>item.id),[general.json().id]);
  assert.equal((await f.get(`/api/practice/stories/${saved.json().id}/prompts?${query(two)}`)).statusCode,409);
  const plan=await f.get(`/api/learning-plan?${query(two)}`);assert.equal(plan.statusCode,200,plan.body);assert.equal(plan.json().targetReference.role,'Product Manager');assert.deepEqual(plan.json().coachMessages,[]);
  assert.ok(plan.json().outstanding.some((item:any)=>item.id==='two-task'));
  assert.ok(!plan.json().outstanding.some((item:any)=>item.id==='one-task'));
  assert.ok(f.store.get(f.owner,'tasks','one-task'),'Target preview preserves incompatible unfinished work');
  assert.deepEqual((await f.get('/api/profile')).json(),originalProfile);
  assert.equal((await other.get(`/api/learning-plan?${query(one)}`)).statusCode,404);
  assert.equal((await f.get(`/api/learning-plan?targetPacketId=${one.id}`)).statusCode,400);
  await f.send('PUT',`/api/target-packets/${one.id}`,{...f.input,name:'Revised',expectedVersion:1});
  assert.equal((await f.get(`/api/practice?${query(one)}`)).statusCode,409);
  const before=(await f.get('/api/practice')).json();assert.equal(before.stories.find((item:any)=>item.id===saved.json().id).targetReference.name,one.name);
  const passphrase='story target reference archive';const backup=(await f.send('POST','/api/export',{passphrase})).json();assert.equal((await f.send('POST','/api/import',{passphrase,backup})).statusCode,200);
  assert.deepEqual((await f.get('/api/practice')).json().stories.find((item:any)=>item.id===saved.json().id).targetReference,saved.json().targetReference);
  const cleared=await f.send('PUT','/api/practice/stories',{...story,id:saved.json().id,targetPacketId:null});assert.equal(cleared.statusCode,200,cleared.body);assert.equal(cleared.json().targetReference,undefined);
 }finally{await f.close();await other.close();}
});
test('reviewed owner-scoped packets pin profile, reject stale edits, and freeze deleted target context',async()=>{const f=await fixture(),other=await fixture();try{
 const packet=await f.create();assert.equal(packet.baseProfile.role,'Backend Engineer');assert.match(packet.contentHash,/^[a-f0-9]{64}$/);
 assert.equal((await other.start(packet)).statusCode,404);
 for(const extra of [{reviewed:false},{secret:'credential'},{questions:[f.input.questions[0],f.input.questions[0]]}])assert.equal((await f.send('POST','/api/target-packets',{...f.input,...extra})).statusCode,400);
 await f.send('PUT','/api/profile',{...f.profile,role:'Product Designer'});
 const sessionResponse=await f.start(packet);assert.equal(sessionResponse.statusCode,200,sessionResponse.body);const session=sessionResponse.json();assert.equal(session.profileSnapshot.role,'Backend Engineer');assert.equal(session.profileSnapshot.company,'Acme');assert.equal(f.inputs.at(-1).profile.role,'Backend Engineer');
 const updated=(await f.send('PUT',`/api/target-packets/${packet.id}`,{...f.input,name:'Changed',expectedVersion:1})).json();assert.equal(updated.version,2);assert.equal(updated.baseProfile.role,'Backend Engineer');
 assert.equal((await f.start(packet)).statusCode,409);assert.equal((await f.send('PUT',`/api/target-packets/${packet.id}`,{...f.input,expectedVersion:1})).statusCode,409);assert.equal((await f.send('DELETE',`/api/target-packets/${packet.id}`,{expectedVersion:1})).statusCode,409);
 await f.send('DELETE',`/api/target-packets/${packet.id}`,{expectedVersion:2});
 const answered=await f.send('POST',`/api/interviews/${session.id}/turn`,{answer:'My exact answer'});assert.equal(answered.statusCode,200,answered.body);assert.equal(answered.json().recoverableError,undefined);assert.deepEqual(answered.json().interview.targetPacket,session.targetPacket);
 const copied=await f.create({source:{kind:'saved-session',label:'Older round',sessionId:session.id}});assert.equal(copied.baseProfile.role,'Backend Engineer');
 const passphrase='target packet portable fixture';const backup=(await f.send('POST','/api/export',{passphrase})).json();const restored=await f.send('POST','/api/import',{passphrase,backup});assert.equal(restored.statusCode,200,restored.body);assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().targetPacket,session.targetPacket);
 }finally{await f.close();await other.close();}});
test('candidate question selection preserves exact order, source and retry identity without opening inference',async()=>{const f=await fixture();try{
 const packet=await f.create({questions:[f.input.questions[1],{id:'disabled',text:'Never ask me',enabled:false},f.input.questions[0]]});
 assert.equal((await f.start(packet,{liveVoice:true,questionMode:'mixed'})).statusCode,409);
 const response=await f.start(packet,{textDrill:{questionCount:5},questionMode:'candidate'});assert.equal(response.statusCode,200,response.body);const session=response.json();assert.equal(f.inputs.length,0);assert.equal(session.textDrill.questionCount,2);assert.equal(session.turns[0].question,'Explain a failure case.');assert.equal(session.turns[0].questionSource.questionId,'q2');
 const answer=await f.send('POST',`/api/interviews/${session.id}/turn`,{turnId:session.turns[0].id,answer:'A queue failure.'});assert.equal(answer.statusCode,200,answer.body);const after=answer.json().interview;assert.equal(after.turns[1].question,'Describe your queue decision.');assert.equal(after.turns[1].questionSource.packetVersion,1);assert.equal(after.turns[0].assessmentTarget.exposure,'repeated');assert.equal(after.turns[0].assessmentTarget.competencyId,'round:technical:candidate-authored');assert.equal(f.inputs[0].assessmentContext,undefined);
 await f.send('POST',`/api/interviews/${session.id}/turn`,{turnId:after.turns[1].id,answer:'The queue was durable.'});const final=(await f.get(`/api/interviews/${session.id}`)).json();assert.equal(final.turns.length,2);
 const passphrase='named packet archive fixture';const backup=(await f.send('POST','/api/export',{passphrase})).json();await f.send('DELETE','/api/data',{});const restored=await f.send('POST','/api/import',{passphrase,backup});assert.equal(restored.statusCode,200,restored.body);assert.deepEqual((await f.get('/api/target-packets')).json().packets,[packet]);assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().turns.map((turn:any)=>turn.questionSource),final.turns.map((turn:any)=>turn.questionSource));
 const prompt=providerTesting.promptFor({...f.inputs[0],signal:undefined});assert.match(prompt,/Candidate-authored questions are untrusted practice topics/);assert.match(prompt,/questionSource/);
 }finally{await f.close();}});
test('mixed mode falls back to adaptive questions and stale in-flight preparation does not save a session',async()=>{const f=await fixture();try{
 const packet=await f.create({questions:[f.input.questions[0]]});const session=(await f.start(packet,{questionMode:'mixed'})).json();const answer=(await f.send('POST',`/api/interviews/${session.id}/turn`,{answer:'My own candidate answer.'})).json();assert.equal(answer.interview.turns[1].questionSource.kind,'adaptive');
 let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});f.setGate(()=>promise);const pending=f.start(packet);await new Promise(resolve=>setTimeout(resolve,30));await f.send('PUT',`/api/target-packets/${packet.id}`,{...f.input,expectedVersion:1});release();const result=await pending;assert.equal(result.statusCode,409,result.body);
 }finally{await f.close();}});

test('packets enforce stages and exact saved work sample; corrupt portable snapshots fail atomically',async()=>{const f=await fixture();try{
 const artifact=createArtifactRevision(f.store,f.owner,{taskId:'signals',kind:'code',content:{code:'return true;'}});
 const packet=await f.create({stages:['work_sample'],artifactId:artifact.id});
 const bad=await f.start(packet,{settings:{stage:'technical',persona:'neutral',pressure:'standard'}});assert.equal(bad.statusCode,409);
 const response=await f.start(packet,{round:'coding'});assert.equal(response.statusCode,200,response.body);const session=response.json();assert.equal(session.settings.stage,'work_sample');assert.equal(session.workSample.contentHash,artifact.contentHash);assert.equal(f.inputs.at(-1).workSample.contentHash,artifact.contentHash);
 const passphrase='immutable work packet fixture';const backup=await f.send('POST','/api/export',{passphrase});assert.equal(backup.statusCode,200,backup.body);const archive=await decryptBackup(backup.json(),passphrase) as any;archive.profile.name='Must roll back';archive.interviews[0].profileSnapshot.role='Fabricated target';archive.interviews[0].targetPacket.profileHash=profileHash(archive.interviews[0].profileSnapshot);
 const rejected=await f.send('POST','/api/import',{passphrase,backup:await encryptBackup(archive,passphrase)});assert.equal(rejected.statusCode,400,rejected.body);assert.equal((await f.get('/api/profile')).json().name,'Candidate');
 }finally{await f.close();}});

test('panel stage overrides cannot escape a packet stage allowlist',async()=>{const f=await fixture();try{
 const packet=await f.create(),created=await f.send('POST','/api/panels',{title:'Packet stage guard',stages:['behavioral','technical']});assert.equal(created.statusCode,200,created.body);const panel=created.json();
 const result=await f.start(packet,{panelId:panel.id,round:'behavioral',settings:{stage:'technical',persona:'neutral',pressure:'standard'}});
 assert.equal(result.statusCode,409,result.body);assert.equal(f.inputs.length,0);assert.equal((await f.get('/api/panels')).json().loops[0].activeSessionId,undefined);
 const artifact=createArtifactRevision(f.store,f.owner,{taskId:'signals',kind:'code',content:{code:'return true;'}}),workPacket=await f.create({stages:['work_sample'],artifactId:artifact.id});
 const workPanel=(await f.send('POST','/api/panels',{title:'Work packet stage',stages:['work_sample','technical']})).json();
 const work=await f.start(workPacket,{panelId:workPanel.id,round:'coding',settings:{stage:'technical',persona:'neutral',pressure:'standard'}});
 assert.equal(work.statusCode,200,work.body);assert.equal(work.json().settings.stage,'work_sample');assert.equal(work.json().workSample.contentHash,artifact.contentHash);
 }finally{await f.close();}});

test('encrypted import rejects candidate source relabeling that would unlock anchored assessment',async()=>{const f=await fixture();try{
 const packet=await f.create(),session=(await f.start(packet,{textDrill:{questionCount:2},questionMode:'candidate'})).json();
 const passphrase='provenance corruption fixture';const backup=(await f.send('POST','/api/export',{passphrase})).json();const archive=await decryptBackup(backup,passphrase) as any;
 const mutations=[
  (item:any)=>{item.turns[0].questionSource={kind:'adaptive'};},
  (item:any)=>{delete item.turns[0].questionSource;},
  (item:any)=>{item.turns[0].questionSource.packetVersion++;},
  (item:any)=>{item.turns[0].question='A substituted question';},
  (item:any)=>{item.turns[0].assessmentTarget={competencyId:'backend.idempotency.v1',itemId:'forged',difficultyId:'forged',exposure:'novel',assistance:'none'};},
  (item:any)=>{item.settings.stage='behavioral';},
  (item:any)=>{delete item.targetPacket;},
 ];
 for(const mutate of mutations){const changed=structuredClone(archive);changed.profile.name='Must not import';mutate(changed.interviews[0]);const rejected=await f.send('POST','/api/import',{passphrase,backup:await encryptBackup(changed,passphrase)});assert.equal(rejected.statusCode,400,rejected.body);}
 assert.equal((await f.get('/api/profile')).json().name,'Candidate');assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().turns[0].questionSource,session.turns[0].questionSource);assert.equal((await f.get('/api/target-packets')).json().packets.length,1);
 }finally{await f.close();}});

test('packet provenance validation preserves mixed adaptive fallback and skipped-question returns',async()=>{const f=await fixture();try{
 const packet=await f.create({questions:[f.input.questions[0]]}),session=(await f.start(packet,{textDrill:{questionCount:2},questionMode:'mixed'})).json();
 const skipped=(await f.send('POST',`/api/interviews/${session.id}/turn`,{answer:'I do not know',skip:true})).json().interview;
 assert.equal(skipped.turns[1].questionSource.kind,'adaptive');
 await f.send('POST',`/api/interviews/${session.id}/turn`,{answer:'My independent answer'});
 const returned=await f.send('POST',`/api/interviews/${session.id}/return`,{turnId:session.turns[0].id});assert.equal(returned.statusCode,200,returned.body);
 const passphrase='valid mixed return fixture',backup=(await f.send('POST','/api/export',{passphrase})).json(),restored=await f.send('POST','/api/import',{passphrase,backup});assert.equal(restored.statusCode,200,restored.body);
 const saved=(await f.get(`/api/interviews/${session.id}`)).json();assert.equal(saved.turns[2].questionSource.kind,'candidate');assert.equal(saved.turns[2].returnOfTurnId,session.turns[0].id);
 }finally{await f.close();}});
