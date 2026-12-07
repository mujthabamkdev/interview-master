import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLearningPlan } from '../server/learning.js';
import { defaultProfile } from '../shared/seed.js';
import type { Interview } from '../shared/types.js';
function session(score:number,mode:'learn'|'exam'='exam',provider:'codex'|'claude'='codex',question='Explain stable retry boundaries.',id=Math.random().toString()):Interview{return{id,provider,round:'technical',mode,durationMinutes:30,createdAt:'2026-01-01',updatedAt:'2026-01-01',status:'completed',integrity:[],profileSnapshot:defaultProfile,turns:[{id:'t',question,answer:'My evidence',at:'2026-01-01',assessment:{status:'assessed',score,strengths:[],improvements:[],evidence:[{quote:'My evidence',observation:'Specific'}],nextExercise:'Explain',rubricVersion:'v1'}}]};}
test('progress begins with no fabricated evidence',()=>{const p=buildLearningPlan(defaultProfile,[],[]);assert.equal(p.signals.length,0);assert.equal(p.independentInterviews,0);assert.equal(p.recommended.length,0);});
test('coached answers do not create independent improvement',()=>{const p=buildLearningPlan(defaultProfile,[session(20,'learn'),session(50,'learn'),session(90,'learn')],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');assert.equal(p.signals[0]?.independentAttempts,0);});
test('integrity events exclude an exam from independent trend',()=>{const s=session(90);s.integrity=[{type:'paste',at:'now'}];const p=buildLearningPlan(defaultProfile,[session(30),session(50),s],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
test('model/provider changes are not comparable trend evidence',()=>{const p=buildLearningPlan(defaultProfile,[session(20),session(40),session(80,'exam','claude')],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
test('different questions from one interview round never form a trend',()=>{const p=buildLearningPlan(defaultProfile,[session(20,'exam','codex','Explain HTTP caching.'),session(50,'exam','codex','Describe garbage collection.'),session(90,'exam','codex','Design a SQL index.')],[]);assert.equal(p.signals.length,3);assert.ok(p.signals.every(signal=>signal.trend==='insufficient_evidence'));});
test('multiple turns from one session do not establish retention',()=>{const one=session(60,'exam','codex','Explain stable retry boundaries.','one-session');one.turns=[60,63,61].map((score,index)=>({id:`t-${index}`,question:'Explain stable retry boundaries.',answer:'My evidence',at:`2026-01-0${index+1}`,assessment:{status:'assessed',score,strengths:[],improvements:[],evidence:[{quote:'My evidence',observation:'Specific'}],nextExercise:'Explain',rubricVersion:'v1'}}));const p=buildLearningPlan(defaultProfile,[one],[]);assert.equal(p.signals[0]?.attempts,1);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
test('the same prompt across independent exams remains repeated exposure',()=>{const p=buildLearningPlan(defaultProfile,[session(60),session(63),session(61)],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
function targeted(score:number,index:number):Interview {
 const result=session(score,'exam','codex',`Explain retry scenario ${index}.`,`session-${index}`);
 result.turns[0]!.assessment!.confidence='high';
 result.turns[0]!.assessmentTarget={competencyId:'api.retry.v1',itemId:`item-${index}`,difficultyId:'intermediate',assistance:'none',exposure:'novel'};
 result.turns[0]!.assessmentEvaluator={evaluator:'codex-adapter-v1',modelVersion:'resolved-2026-01'};
 return result;
}
test('novel competency items across distinct resolved independent assessments form a bounded trend',()=>{
 const p=buildLearningPlan(defaultProfile,[targeted(20,1),targeted(50,2),targeted(90,3)],[]);
 assert.equal(p.signals.length,1);assert.equal(p.signals[0]?.trend,'improving');assert.equal(p.signals[0]?.independentAttempts,3);
});
test('unresolved identities, assistance, repeated items, mismatched scorers and unsupported quotes cannot create trends',()=>{
 const mutations:((s:Interview)=>void)[]=[
 s=>{delete s.turns[0]!.assessmentEvaluator;},
 s=>{s.turns[0]!.assessmentEvaluator!.modelVersion='unresolved-default';},
 s=>{s.turns[0]!.assessmentEvaluator!.modelVersion='other-model';},
 s=>{s.turns[0]!.assessment!.rubricVersion='other-rubric';},
 s=>{s.turns[0]!.assessmentTarget!.exposure='repeated';},
 s=>{s.turns[0]!.assessmentTarget!.itemId='item-1';},
 s=>{s.turns[0]!.assessmentTarget!.assistance='hint';},
 s=>{s.turns[0]!.assessment!.evidence[0]!.quote='not in answer';},
 s=>{s.turns[0]!.assessmentTarget!.difficultyId='advanced';},
 ];
 for(const mutate of mutations){const third=targeted(90,3);mutate(third);const p=buildLearningPlan(defaultProfile,[targeted(20,1),targeted(50,2),third],[]);assert.ok(p.signals.every(signal=>signal.trend==='insufficient_evidence'));}
});
test('three novel comparable turns in one session remain insufficient evidence',()=>{
 const one=targeted(20,1);one.turns=[one.turns[0]!,targeted(50,2).turns[0]!,targeted(90,3).turns[0]!];
 const p=buildLearningPlan(defaultProfile,[one],[]);assert.equal(p.signals[0]?.attempts,1);assert.equal(p.signals[0]?.trend,'insufficient_evidence');
});

test('interview memory links only current quoted durable observation and attempt provenance',async()=>{
 const {buildLearnerMemory}=await import('../server/learning.js');
 const {VaultStore}=await import('../server/store.js');
 const {appendLearnerAttempt,appendLearnerObservation,exportLearnerEvidence}=await import('../server/learner-evidence.js');
 const store=new VaultStore(':memory:',Buffer.alloc(32,8));
 try{
  const interview=targeted(40,1),turn=interview.turns[0]!;
  const input={assessmentGroupId:interview.id,identity:{competencyId:turn.assessmentTarget!.competencyId,itemId:'item-1',difficultyId:'intermediate'},sourceKind:'candidate-answer' as const,sourceIds:[interview.id,turn.id],candidateResponse:turn.answer!,candidateQuote:'My evidence',assistance:'none' as const,exposure:'novel' as const,uncertainty:'none' as const,evaluation:{status:'assessed' as const,outcome:'not-demonstrated' as const,evaluator:'reviewer-v1',modelVersion:'resolved-2026',rubricVersion:'v1'}};
  const attempt=appendLearnerAttempt(store,'owner',{...input,idempotencyKey:'attempt'});
  const observation=appendLearnerObservation(store,'owner',{...input,idempotencyKey:'observation',attemptId:attempt.id});
  const backup=exportLearnerEvidence(store,'owner');
  const memory=()=>buildLearnerMemory(defaultProfile,[interview],16,[],backup).observations[0]!;
  assert.equal(memory().source.observationId,observation.id);assert.equal(memory().source.attemptId,attempt.id);assert.equal(memory().source.checkId,undefined);assert.equal(memory().competencyId,turn.assessmentTarget!.competencyId);
  backup.observations[0]!.candidateResponse='stale answer';assert.equal(memory().source.observationId,undefined);
  backup.observations[0]!.candidateResponse=turn.answer!;backup.attempts[0]!.sourceIds=['different'];assert.equal(memory().source.observationId,undefined);
  backup.attempts[0]!.sourceIds=input.sourceIds;
  backup.observations.push({...observation,id:'correction',supersedesObservationIds:[observation.id],candidateQuote:'different quote'});assert.equal(memory().source.observationId,undefined);
 }finally{store.close();}
});

test('uncertain spoken or low-confidence assessments retain activity without an independent trend',()=>{
 const variants:((turn:Interview['turns'][number])=>void)[]=[
  turn=>{turn.assessment!.confidence='medium';turn.answerStartElapsedSeconds=0;turn.answerEndElapsedSeconds=15;},
  turn=>{turn.answerStartElapsedSeconds=0;},
  turn=>{turn.answerEndElapsedSeconds=15;},
  turn=>{turn.assessment!.confidence='medium';},
  turn=>{turn.assessment!.confidence='low';},
  turn=>{delete turn.assessment!.confidence;},
 ];
 for(const mutate of variants){
  const interviews=[targeted(20,1),targeted(50,2),targeted(90,3)];
  for(const interview of interviews)mutate(interview.turns[0]!);
  const plan=buildLearningPlan(defaultProfile,interviews,[]);
  assert.equal(plan.signals[0]?.trend,'insufficient_evidence');
  assert.equal(plan.signals[0]?.independentAttempts,0);
  assert.equal(plan.signals[0]?.attempts,3);
  assert.equal(plan.signals[0]?.latestScore,90);
 }
});

test('a source gap resolves only for the latest compatible independent retest of its latest correction',async()=>{
 const {linkedRetestState,buildLearnerMemory}=await import('../server/learning.js');
 const interview=targeted(35,1),turn=interview.turns[0]!;turn.assessment!.improvements=['Reconcile before retrying.'];
 const evaluation={status:'assessed',outcome:'not-demonstrated',evaluator:'reviewer-v1',modelVersion:'model-v1',rubricVersion:'v1'};
 const record=(id:string,itemId:string,at:string)=>({id,idempotencyKey:id,payloadHash:'a'.repeat(64),assessmentGroupId:id,identity:{competencyId:turn.assessmentTarget!.competencyId,itemId,difficultyId:'intermediate'},sourceKind:'candidate-answer',sourceIds:[interview.id,turn.id],candidateResponse:turn.answer!,candidateQuote:'My evidence',assistance:'none',exposure:'novel',uncertainty:'none',evaluation:{...evaluation},at});
 const original={...record('original','item-1','2026-01-01'),version:'learner-observation-v1',attemptId:'baseline'};
 const baseline={...record('baseline','item-1','2026-01-01'),version:'learner-attempt-v1'};
 const correction={...record('correction','practice-item','2026-01-02'),version:'learner-attempt-v1',targetObservationId:'original',remediationType:'guided-practice',assistance:'hint'};
 const retest={...record('retest','unseen-item','2026-01-03'),version:'learner-attempt-v1',targetObservationId:'original',retestOfAttemptId:'correction',remediationType:'retest',evaluation:{...evaluation,outcome:'demonstrated'}};
 const observation=(attempt:any)=>({...attempt,id:`obs-${attempt.id}`,version:'learner-observation-v1',attemptId:attempt.id});
 const backup:any={version:'learner-evidence-backup-v1',attempts:[baseline,correction,retest],observations:[original,observation(correction),observation(retest)]};
 assert.equal(linkedRetestState(backup,'original')?.status,'resolved');
 assert.equal(buildLearnerMemory(defaultProfile,[interview],16,[],backup).unresolved.length,0);
 assert.equal(buildLearnerMemory(defaultProfile,[interview],16,[],backup).observations[0]?.retest?.retestAttemptId,'retest');
 for(const patch of [{assistance:'hint'},{exposure:'repeated'},{uncertainty:'high'},{evaluation:{...retest.evaluation,modelVersion:'unresolved'}},{identity:{...retest.identity,difficultyId:'advanced'}},{evaluation:{...retest.evaluation,rubricVersion:'other'}},{retestOfAttemptId:'baseline'}]){
  const altered={...retest,...patch};backup.attempts[2]=altered;backup.observations[2]=observation(altered);
  assert.equal(linkedRetestState(backup,'original')?.status,'open');
  assert.equal(buildLearnerMemory(defaultProfile,[interview],16,[],backup).unresolved.length,1);
 }
 backup.attempts[2]=retest;backup.observations[2]=observation(retest);
 // The code artifact was saved before text but reviewed afterward. The task
 // already chose the text correction using saved artifact chronology.
 const lateOldCode={...correction,id:'late-old-code',at:'2026-01-04'};
 backup.attempts.push(lateOldCode);backup.observations.push(observation(lateOldCode));
 const fingerprint=buildLearnerMemory(defaultProfile,[interview]).goalFingerprint;
 const checkBase={competencyId:turn.assessmentTarget!.competencyId,goalFingerprint:fingerprint,status:'assessed',assistance:'hint',transcriptionQuality:'clear',purpose:'practice',targetObservationId:'original',artifactTaskId:'original-task',artifactRevision:1};
 const reviews=[{...checkBase,id:'text-review',artifactKind:'text',createdAt:'2026-01-02',learnerAttemptId:'correction'},{...checkBase,id:'old-code-review',artifactKind:'code',createdAt:'2026-01-04',learnerAttemptId:'late-old-code'}];
 const canonicalTask={competencyId:turn.assessmentTarget!.competencyId,targetObservationId:'original',targetAttemptId:'correction'};
 const memory=buildLearnerMemory(defaultProfile,[interview],16,reviews,backup,[canonicalTask]);
 assert.equal(memory.observations[0]?.retest?.status,'resolved');
 assert.equal(memory.observations[0]?.retest?.correctionAttemptId,'correction');
 assert.equal(memory.unresolved.length,0);
 backup.attempts.pop();backup.observations.pop();
 const weak={...retest,id:'later-weak',at:'2026-01-04',evaluation};backup.attempts.push(weak);backup.observations.push(observation(weak));
 assert.equal(linkedRetestState(backup,'original')?.status,'open');
 const newerCorrection={...correction,id:'new-correction',at:'2026-01-05'};backup.attempts.push(newerCorrection);backup.observations.push(observation(newerCorrection));
 assert.deepEqual(linkedRetestState(backup,'original'),{status:'open',correctionAttemptId:'new-correction'});
});
