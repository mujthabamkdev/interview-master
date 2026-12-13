import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { exportDiagnosticState, importDiagnosticState, type RecallCheck } from '../server/diagnostics.js';
import { rolePacks } from '../server/role-packs.js';
import { questionItemContractSchema } from '../shared/question-item-contract.js';
import type { GenerateTurnInput } from '../server/providers.js';

const competency=rolePacks.find(pack=>pack.id==='backend')!.competencies[0]!;
async function fixture(){
 const store=new VaultStore(':memory:',Buffer.alloc(32,82)),inputs:GenerateTurnInput[]=[];
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test'},generate:async input=>{
  inputs.push(structuredClone({...input,signal:undefined}));
  const answer=input.turns[0]!.answer!,rubric=input.assessmentContext!.rubric as typeof competency.rubric;
  const evidence=[{quote:answer,observation:'Exact answer evidence in an injected test evaluator.'}];
  return {question:'',done:true,evaluator:{evaluator:'fixture',modelVersion:'fixture-v1'},assessment:{status:'assessed',score:100,confidence:'high',strengths:[],improvements:[],evidence,dimensionScores:rubric.dimensions.map(dimension=>({dimensionId:dimension.id,level:2,evidence})),nextExercise:'Verify the boundary.',rubricVersion:'anchored-v1'}};
 }});
 const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();
 const headers={authorization:`Bearer ${login.accessToken}`},owner=login.user.id as string;
 const call=(method:'GET'|'POST'|'PUT',url:string,payload?:unknown)=>app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
 const current=(await call('GET','/api/profile')).json();
 const profile=await call('PUT','/api/profile',{...current,name:'Frozen item candidate',role:'Backend engineer',experience:'Applied engineer',goal:'Retry and idempotency',targetDate:'2027-05-01',weeklyHours:3,confirmed:true});
 assert.equal(profile.statusCode,200,profile.body);
 const create=async(requestId:string)=>{const response=await call('POST','/api/retrieval',{requestId,competencyId:competency.id});assert.equal(response.statusCode,200,response.body);return response.json();};
 const answer=async(id:string)=>{const response=await call('POST',`/api/retrieval/${id}/answer`,{provider:'codex',answer:'I persist the request key with a durable result and reconcile unknown outcomes.',assistance:'none',transcriptionQuality:'clear'});assert.equal(response.statusCode,200,response.body);return response.json();};
 return {store,app,call,owner,inputs,create,answer,close:async()=>{await app.close();store.close();}};
}
const assertWithheld=(check:any)=>{
 assert.equal(check.contentSnapshot.competency.questionItem,undefined);
 assert.equal(check.contentSnapshot.competency.rubric,undefined);
 assert.equal(check.contentSnapshot.competency.activeAttempt,undefined);
};

test('selected diagnostic item is frozen, private, and survives changed banks and encrypted restore',async()=>{
 const f=await fixture(),restored=await fixture();
 let index=-1,oldEvidence='';
 try{
  const check=await f.create('frozen-item');assertWithheld(check);
  const saved=f.store.get<RecallCheck>(f.owner,'recall-checks',check.id)!;
  const original=structuredClone(saved.contentSnapshot!.competency.questionItem!);
  assert.ok(original);index=original.promptIndex;
  assert.deepEqual(original,competency.questionItems![index]);
  assert.equal(saved.question,competency.questionPrompts[index]);
  assertWithheld((await f.call('GET','/api/diagnostics')).json().checks.find((item:any)=>item.id===check.id));
  assertWithheld(await f.create('frozen-item'));
  oldEvidence=competency.questionItems![index]!.expectedObservableEvidence[0]!;
  competency.questionItems![index]!.expectedObservableEvidence[0]='Changed catalog expectation must not rewrite the saved item.';
  const result=await f.answer(check.id);
  assert.equal(result.status,'assessed');
  assert.equal(result.contentSnapshot.competency.questionItem,undefined,'Private item anchors stay off candidate DTOs after assessment too');
  const context=f.inputs[0]!.assessmentContext!;
  assert.deepEqual(context.itemContract,original,'Evaluator gets the frozen original, not mutable current metadata');
  assert.deepEqual(context.rubric,saved.contentSnapshot!.competency.rubric,'Existing competency anchors still drive scoring');
  assert.equal(result.assessment.rubricVersion,'anchored-v1');
  assert.equal(result.assessment.score,67,'Server normalizes existing competency level 2 despite supplied aggregate 100');
  assert.deepEqual(f.store.get<RecallCheck>(f.owner,'recall-checks',check.id)!.contentSnapshot!.competency.questionItem,original);
  const passphrase='frozen item encrypted archive';
  const archive=await f.call('POST','/api/export',{passphrase});assert.equal(archive.statusCode,200,archive.body);
  const imported=await restored.call('POST','/api/import',{passphrase,backup:archive.json()});assert.equal(imported.statusCode,200,imported.body);
  assert.deepEqual(restored.store.get<RecallCheck>(restored.owner,'recall-checks',check.id)!.contentSnapshot,saved.contentSnapshot);
  const next=await f.create('changed-item');
  const newSaved=f.store.get<RecallCheck>(f.owner,'recall-checks',next.id)!;
  assert.notEqual(newSaved.contentSnapshot!.competency.contentHash,saved.contentSnapshot!.competency.contentHash);
 }finally{
  if(index>=0)competency.questionItems![index]!.expectedObservableEvidence[0]=oldEvidence;
  await f.close();await restored.close();
 }
});

test('legacy snapshots omit item contracts without retrofitting and invalid contracts fail import atomically',async()=>{
 const source=await fixture(),target=await fixture();
 try{
  const check=await source.create('legacy-item'),state=exportDiagnosticState(source.store,source.owner);
  delete state.checks[0]!.contentSnapshot!.competency.questionItem;
  importDiagnosticState(target.store,target.owner,state);
  assert.equal(target.store.get<RecallCheck>(target.owner,'recall-checks',check.id)!.contentSnapshot!.competency.questionItem,undefined);
  await target.answer(check.id);
  assert.equal(target.inputs[0]!.assessmentContext!.itemContract,undefined,'Do not infer legacy expectations from today’s bank');
  const before=exportDiagnosticState(target.store,target.owner);
  const malformed=exportDiagnosticState(source.store,source.owner);
  malformed.checks[0]!.contentSnapshot!.competency.questionItem!.review.reviewedAt='2026-12-07' as any;
  assert.throws(()=>importDiagnosticState(target.store,target.owner,malformed));
  assert.deepEqual(exportDiagnosticState(target.store,target.owner),before);
 }finally{await source.close();await target.close();}
});

test('frozen item schema rejects misleading validation and unbounded or malformed anchors',()=>{
 const original=structuredClone(competency.questionItems![0]!);
 assert.ok(questionItemContractSchema.safeParse(original).success);
 for(const mutate of [
  (item:any)=>item.review.status='reviewed',
  (item:any)=>item.difficultyCalibration='calibrated',
  (item:any)=>item.expectedObservableEvidence=['x'.repeat(2001)],
  (item:any)=>item.rubric.anchors[1].level=0,
  (item:any)=>item.provenance.sourceUrl='https://user:secret@example.com/',
  (item:any)=>item.extra='unrecognized',
 ]){const item=structuredClone(original);mutate(item);assert.equal(questionItemContractSchema.safeParse(item).success,false);}
});
