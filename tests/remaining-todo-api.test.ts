import test from 'node:test';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore, decryptBackup, encryptBackup } from '../server/store.js';
import { buildLearningPlan } from '../server/learning.js';
import { buildPracticeCalendar } from '../shared/practice-calendar.js';
import type { LearningTask, Profile } from '../shared/types.js';

async function fixture() {
 const store=new VaultStore(':memory:',Buffer.alloc(32,39));const inputs:any[]=[];
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{inputs.push(input);return {question:'Explain one owned retry boundary.',done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'Synthetic fixture'}};}});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();
 const headers={authorization:`Bearer ${login.accessToken}`};
 const get=(url:string)=>app.inject({url,headers});
 const send=(method:'PUT'|'POST'|'DELETE',url:string,payload:any)=>app.inject({method,url,headers,payload});
 const profile={...(await get('/api/profile')).json(),name:'Private Candidate',role:'Backend Engineer',targetDate:'2027-06-01',weeklyHours:5,confirmed:true};
 const save=async(extra:any={})=>{const response=await send('PUT','/api/profile',{...profile,...extra});assert.equal(response.statusCode,200,response.body);return response.json();};
 const start=(extra:any={})=>send('POST','/api/interviews',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,liveVoice:false,...extra});
 return {get,send,profile,save,start,inputs,store,owner:login.user.id,close:async()=>{await app.close();store.close();}};
}

test('F09 profile normalizes practice language; unsupported modes reject before inference and keep saved rounds frozen',async()=>{
 const f=await fixture();try{
  assert.equal((await f.save({language:' English '})).language,'en');
  assert.equal((await f.save({language:'en-gb'})).language,'en-GB');
  const response=await f.start();assert.equal(response.statusCode,200,response.body);const session=response.json();
  assert.equal(session.practiceLanguage.locale,'en-GB');assert.ok(session.practiceLanguage.coverageVersion);
  assert.equal(f.inputs.length,1);
  await f.save({language:'fr-FR'});const before=f.inputs.length;
  for(const mode of [{liveVoice:false},{liveVoice:true},{textDrill:{questionCount:1}}]){
   const rejected=await f.start(mode);assert.equal(rejected.statusCode,409,rejected.body);assert.match(rejected.body,/unsupported|English/i);
  }
  assert.equal(f.inputs.length,before,'unsupported practice must not call the injected evaluator');
  assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().practiceLanguage,session.practiceLanguage);
  assert.equal((await f.get(`/api/interviews/${session.id}`)).json().profileSnapshot.language,'en-GB');
  assert.equal((await f.send('PUT','/api/profile',{...f.profile,language:'en,fr'})).statusCode,400);
 }finally{await f.close();}
});

test('F09 frozen packet language gates practice independently of edited profile language',async()=>{
 const f=await fixture();try{
  await f.save({language:'fr'});
  const created=await f.send('POST','/api/target-packets',{name:'French target',reviewed:true,overrides:{role:'Backend Engineer'},stages:['technical'],questions:[],source:{kind:'manual',label:'Reviewed local fixture'}});
  assert.equal(created.statusCode,200,created.body);const packet=created.json();await f.save({language:'en'});
  const rejected=await f.start({targetPacketId:packet.id,expectedVersion:packet.version});assert.equal(rejected.statusCode,409,rejected.body);assert.equal(f.inputs.length,0);
  assert.equal((await f.get('/api/target-packets')).json().packets[0].baseProfile.language,'fr');
 }finally{await f.close();}
});

test('F09 legacy unsupported rounds cannot switch to native voice or mutate frozen state',async()=>{
 const f=await fixture();try{
  await f.save({language:'en'});const started=await f.start();assert.equal(started.statusCode,200,started.body);
  const session=started.json();delete session.practiceLanguage;session.profileSnapshot.language='fr';
  for(const liveVoice of [false,true]){
   const legacy={...session,liveVoice};f.store.put(f.owner,'interviews',session.id,legacy);
   const response=await f.send('POST',`/api/interviews/${session.id}/live-voice`,{});
   assert.equal(response.statusCode,409,response.body);assert.equal(response.json().code,'UNSUPPORTED_PRACTICE_LANGUAGE');
   assert.deepEqual(f.store.get(f.owner,'interviews',session.id),legacy);
  }
 }finally{await f.close();}
});

test('F10 profile timezone validation rejects invalid zones atomically',async()=>{
 const f=await fixture();try{
  const saved=await f.save({language:'en',timeZone:'Asia/Kuala_Lumpur'});assert.equal(saved.timeZone,'Asia/Kuala_Lumpur');
  for(const timeZone of ['Mars/Olympus','UTC\r\nSUMMARY:leak','+08:00'])assert.equal((await f.send('PUT','/api/profile',{...saved,timeZone})).statusCode,400);
  assert.deepEqual((await f.get('/api/profile')).json(),saved);assert.equal(f.inputs.length,0);
 }finally{await f.close();}
});

test('F10 local scheduling spans midnight, DST, study days and legacy UTC without mutating task evidence',()=>{
 const profile={role:'Backend Engineer',experience:'',stack:[],markets:[],goal:'',targetDate:'2027-12-31',weeklyHours:5,confirmed:true,dailyMinutes:30} as unknown as Profile;
 const tasks=[{id:'safe-task',title:'PRIVATE CV ANSWER',skill:'Technical reasoning',instruction:'PRIVATE JOB DESCRIPTION',durationMinutes:20,completed:false,dueAt:'2026-12-07',answer:'PRIVATE RETAINED DRAFT'},{id:'done-task',title:'Completed work',skill:'Technical reasoning',instruction:'Keep evidence',durationMinutes:10,completed:true,dueAt:'2026-12-06'}] as LearningTask[];
 const original=structuredClone(tasks),now=new Date('2026-12-07T16:30:00Z');
 assert.equal(buildLearningPlan(profile,[],tasks,now).calendar[0]!.date,'2026-12-07');
 assert.equal(buildLearningPlan({...profile,timeZone:'Asia/Kuala_Lumpur'},[],tasks,now).calendar[0]!.date,'2026-12-08');
 const dst=buildLearningPlan({...profile,timeZone:'America/New_York',studyDays:[0]},[],tasks,new Date('2027-03-14T04:30:00Z'));
 assert.equal(dst.calendar[0]!.date,'2027-03-14');assert.equal(dst.schedulingTimezone,'America/New_York');
 assert.deepEqual(tasks,original);
 const ics=buildPracticeCalendar(dst.calendar,{generatedAt:now});assert.match(ics,/DTSTART;VALUE=DATE:20270314\r\n/);assert.match(ics,/DTEND;VALUE=DATE:20270315\r\n/);assert.doesNotMatch(ics,/PRIVATE CV|PRIVATE JOB|PRIVATE RETAINED|Completed work|VALARM|ATTENDEE|ORGANIZER/);
 assert.match(buildPracticeCalendar(dst.calendar,{generatedAt:now,reminder:true}),/BEGIN:VALARM\r\n/);
});

const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
test('F11 approved verbatim resume revisions attach only to their owner and target; frozen sessions survive library deletion and encrypted roundtrip',async()=>{
 const f=await fixture(),other=await fixture();try{
  const resume='I built a queue.\nI owned recovery.\nI measured retry outcomes.';
  await f.save({language:'en',resumeText:resume});await other.save({language:'en'});
  const input={name:'Resume target',reviewed:true,overrides:{role:'Backend Engineer',resumeText:resume},stages:['technical'],questions:[],source:{kind:'manual',label:'Reviewed source'}};
  const create=await f.send('POST','/api/target-packets',input);assert.equal(create.statusCode,200,create.body);const packet=create.json();
  const baseResponse=await f.send('POST','/api/resume-revisions/bases',{expectedSourceHash:sha(resume)});assert.equal(baseResponse.statusCode,200,baseResponse.body);const base=baseResponse.json();
  const segments=[{start:17,end:34},{start:0,end:16}];const expected='I owned recovery.\nI built a queue.';
  const proposalInput={baseId:base.id,targetPacketId:packet.id,expectedVersion:1,segments};
  assert.equal((await other.send('POST','/api/resume-revisions/proposals',proposalInput)).statusCode,404);
  const proposed=await f.send('POST','/api/resume-revisions/proposals',proposalInput);assert.equal(proposed.statusCode,200,proposed.body);const proposal=proposed.json();assert.equal(proposal.text,expected);
  assert.equal((await f.get(`/api/resume-revisions/proposals/${proposal.id}/export`)).statusCode,404);
  assert.equal((await other.send('POST',`/api/resume-revisions/proposals/${proposal.id}/approve`,{consent:true})).statusCode,404);
  const attachedInput={...input,resumeRevisionId:proposal.id,overrides:{...input.overrides,resumeText:expected},expectedVersion:1};
  assert.equal((await f.send('PUT',`/api/target-packets/${packet.id}`,attachedInput)).statusCode,404);
  const approved=await f.send('POST',`/api/resume-revisions/proposals/${proposal.id}/approve`,{consent:true});assert.equal(approved.statusCode,200,approved.body);
  assert.equal((await f.get(`/api/resume-revisions/proposals/${proposal.id}/export`)).body,expected);
  assert.equal((await other.get(`/api/resume-revisions/proposals/${proposal.id}/export`)).statusCode,404);
  const attached=await f.send('PUT',`/api/target-packets/${packet.id}`,attachedInput);assert.equal(attached.statusCode,200,attached.body);const target=attached.json();assert.equal(target.resumeRevision.base.text,resume);assert.deepEqual(target.resumeRevision.proposal,approved.json());
  assert.equal((await f.send('PUT',`/api/target-packets/${packet.id}`,{...attachedInput,expectedVersion:2,overrides:{...attachedInput.overrides,resumeText:'Invented achievement'}})).statusCode,409);
  const started=await f.start({targetPacketId:target.id,expectedVersion:2});assert.equal(started.statusCode,200,started.body);const session=started.json();assert.equal(session.profileSnapshot.resumeText,expected);assert.equal(f.inputs.at(-1).profile.resumeText,expected);
  const passphrase='local resume provenance roundtrip';const backup=(await f.send('POST','/api/export',{passphrase})).json();const archive=await decryptBackup(backup,passphrase) as any;
  assert.deepEqual(archive.resumeRevisions,{bases:[base],proposals:[approved.json()]});
  const tampered=structuredClone(archive);tampered.profile.name='MUST ROLL BACK';tampered.resumeRevisions.proposals[0].text='Invented achievement';
  const rejected=await f.send('POST','/api/import',{passphrase,backup:await encryptBackup(tampered,passphrase)});assert.equal(rejected.statusCode,400,rejected.body);assert.equal((await f.get('/api/profile')).json().name,'Private Candidate');
  assert.equal((await f.send('DELETE',`/api/resume-revisions/proposals/${proposal.id}`,{})).statusCode,409);
  await f.save({language:'en',resumeText:'A later separately reviewed CV.'});
  assert.equal((await f.send('DELETE',`/api/target-packets/${packet.id}`,{expectedVersion:2})).statusCode,200);
  assert.equal((await f.send('DELETE',`/api/resume-revisions/proposals/${proposal.id}`,{})).statusCode,200);
  assert.equal((await f.send('DELETE',`/api/resume-revisions/bases/${base.id}`,{})).statusCode,200);
  const report=(await f.get(`/api/interviews/${session.id}`)).json();assert.equal(report.profileSnapshot.resumeText,expected);assert.deepEqual(report.targetPacket,session.targetPacket);
  assert.equal((await f.send('DELETE','/api/data',{})).statusCode,200);const restored=await f.send('POST','/api/import',{passphrase,backup});assert.equal(restored.statusCode,200,restored.body);
  assert.deepEqual((await f.get('/api/resume-revisions')).json(),archive.resumeRevisions);assert.deepEqual((await f.get(`/api/interviews/${session.id}`)).json().targetPacket,session.targetPacket);
 }finally{await f.close();await other.close();}
});

test('F11 approved résumé whitespace stays exact through attachment and frozen interview snapshots',async()=>{
 const f=await fixture();try{
  const resume='  Owned recovery.  \nBuilt a queue.\n';
  await f.save({language:'en',resumeText:resume});
  const input={name:'Whitespace provenance',reviewed:true,overrides:{role:'Backend Engineer'},stages:['technical'],questions:[],source:{kind:'manual',label:'Reviewed source'}};
  const packet=(await f.send('POST','/api/target-packets',input)).json();
  const base=(await f.send('POST','/api/resume-revisions/bases',{expectedSourceHash:sha(resume)})).json();
  const proposed=await f.send('POST','/api/resume-revisions/proposals',{baseId:base.id,targetPacketId:packet.id,expectedVersion:1,segments:[{start:0,end:resume.length}]});
  assert.equal(proposed.statusCode,200,proposed.body);const proposal=proposed.json();
  assert.equal(proposal.text,resume);
  assert.equal((await f.send('POST',`/api/resume-revisions/proposals/${proposal.id}/approve`,{consent:true})).statusCode,200);
  const attached=await f.send('PUT',`/api/target-packets/${packet.id}`,{...input,expectedVersion:1,resumeRevisionId:proposal.id,overrides:{...input.overrides,resumeText:resume}});
  assert.equal(attached.statusCode,200,attached.body);
  assert.equal(attached.json().overrides.resumeText,resume);
  assert.equal((await f.get('/api/target-packets')).json().packets[0].resumeRevision.proposal.text,resume);
  const started=await f.start({targetPacketId:packet.id,expectedVersion:2});
  assert.equal(started.statusCode,200,started.body);assert.equal(started.json().profileSnapshot.resumeText,resume);
  assert.equal(started.json().targetPacket.packet.overrides.resumeText,resume);
 }finally{await f.close();}
});

test('F07 delivery metrics are ephemeral transcript observations; correction changes provenance and deletion preserves technical evidence',async()=>{
 const f=await fixture(),other=await fixture();try{
  await f.save({language:'en'});const started=await f.start();assert.equal(started.statusCode,200,started.body);const session=started.json();
  session.status='completed';session.turns[0].answer='Um maybe I persisted the retry key.';session.turns[0].assessment={status:'assessed',score:71,confidence:'high',strengths:['Owned boundary'],improvements:[],evidence:[{quote:'I persisted the retry key',observation:'Owned boundary'}],nextExercise:'Check a failure',rubricVersion:'interview-v1'};
  f.store.put(f.owner,'interviews',session.id,session);const original=structuredClone(session);
  assert.equal((await other.get(`/api/practice/delivery/${session.id}/source`)).statusCode,404);
  const requestDelivery=async()=>{const source=(await f.get(`/api/practice/delivery/${session.id}/source`)).json();return f.send('POST','/api/practice/delivery',{interviewId:session.id,sourceHash:source.sourceHash,recognitionQuality:'adequate',consent:true});};
  const first=await requestDelivery();assert.equal(first.statusCode,200,first.body);const review=first.json();assert.match(review.metrics.sourceHash,/^[a-f0-9]{64}$/);assert.equal(review.metrics.transcriptStructure.fillers.value,1);
  assert.equal(review.metrics.timingCoverage.status,'unavailable');assert.deepEqual(review.metrics.sourceSegmentIds,[]);
  for(const metric of Object.values(review.metrics.acoustic) as any[])assert.equal(metric.value,null);
  assert.equal(f.store.get<any>(f.owner,'delivery',review.id).metrics,undefined);assert.deepEqual(f.store.get(f.owner,'interviews',session.id),original);
  const corrected=await f.send('PUT','/api/practice/corrections',{interviewId:session.id,turnId:session.turns[0].id,text:'I persisted a unique retry key before applying the effect.'});assert.equal(corrected.statusCode,200,corrected.body);
  const revised=(await requestDelivery()).json();assert.notEqual(revised.metrics.sourceHash,review.metrics.sourceHash);assert.equal(revised.metrics.transcriptStructure.fillers.value,0);
  const storedBefore=structuredClone(f.store.get(f.owner,'interviews',session.id));
  for(const id of [review.id,revised.id])assert.equal((await f.send('DELETE',`/api/practice/delivery/${id}`,{})).statusCode,200);
  assert.equal((await f.get('/api/practice')).json().delivery.length,0);assert.deepEqual(f.store.get(f.owner,'interviews',session.id),storedBefore);assert.equal(f.store.get<any>(f.owner,'interviews',session.id).turns[0].assessment.score,71);
  const current=(await f.get(`/api/interviews/${session.id}`)).json();assert.equal(current.turns[0].originalAssessment.score,71);assert.equal(current.turns[0].assessment.score,undefined,'corrected transcript does not reuse the prior technical score');
 }finally{await f.close();await other.close();}
});
