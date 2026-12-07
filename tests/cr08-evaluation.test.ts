import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCR08 } from '../scripts/cr08-evaluation.js';
const hash='a'.repeat(64);
const plan={registeredAt:'2026-01-01T00:00:00Z',rubricHash:hash,heldOutSetHash:hash,modelIdentityHash:hash,analysisHash:hash,subgroups:['declared'],minPerSubgroup:2,minPerArm:2,agreementTolerance:5,minAgreement:0.8,minSupportRate:0.8,minUncertaintyAccuracy:0.8,maxAttrition:0.1,minLearningGain:1,delayedMinHours:24,delayedMaxHours:72,practiceMinutes:20};
function fixture(){return {version:'cr08-evidence-v1',plan:{...plan},calibration:Array.from({length:100},(_,i)=>({caseId:`case-${i}`,subgroup:'declared',responseHash:hash,modelIdentityHash:hash,rubricHash:hash,heldOutSetHash:hash,collectedAt:'2026-02-01T00:00:00Z',heldOut:true,blinded:true,humanReviewerIds:['r1','r2'],humanScores:[80,80],modelScore:80,evidenceSupported:true,shouldAbstain:i%2===0,modelAbstained:i%2===0,adjudicated:false})),outcomes:Array.from({length:400},(_,i)=>({participantId:`p-${i}`,arm:i<200?'loop':'generic-chat',subgroup:'declared',collectedAt:'2026-02-01T00:00:00Z',consent:true,withdrawn:false,modelIdentityHash:hash,rubricHash:hash,practiceMinutes:20,randomized:true,baseline:0,immediate:i<200?100:0,delayed:i<200?100:0,delayedHours:48,heldOut:true,unassisted:true,blindedHumanReview:true,independentEvaluator:true}))};}
test('missing evidence and schema failures withhold claims without echoing private input',()=>{
 const report=evaluateCR08({version:'cr08-evidence-v1',plan,calibration:[],outcomes:[]});assert.equal(report.calibrationReady,false);assert.equal(report.learningReady,false);assert.equal(report.claims,'withheld');
 assert.throws(()=>evaluateCR08({private:'PRIVATE ANSWER'}),error=>error instanceof Error&&!error.message.includes('PRIVATE ANSWER'));
});
test('synthetic adequate metadata clears readiness only; source provenance and claims remain withheld',()=>{
 const report=evaluateCR08(fixture());assert.equal(report.calibrationReady,true);assert.equal(report.learningReady,true);assert.equal(report.provenanceVerified,false);assert.equal(report.claims,'withheld');
});
test('ratings fail closed on unblinding, disagreement, evidence errors, and undeclared groups',()=>{
 for(const mutate of [(f:ReturnType<typeof fixture>)=>{f.calibration[0]!.blinded=false;},(f:ReturnType<typeof fixture>)=>{f.calibration[0]!.humanScores=[0,100];},(f:ReturnType<typeof fixture>)=>{f.calibration.forEach(row=>row.evidenceSupported=false);},(f:ReturnType<typeof fixture>)=>{f.plan.subgroups.push('missing');},(f:ReturnType<typeof fixture>)=>{f.plan.registeredAt='2026-03-01T00:00:00Z';}]){const f=fixture();mutate(f);assert.equal(evaluateCR08(f).calibrationReady,false);}
});
test('independent delayed outcomes, consent, matched time and novel unassisted items are required',()=>{
 for(const mutate of [(f:ReturnType<typeof fixture>)=>{f.outcomes.forEach(row=>row.delayed=0);},(f:ReturnType<typeof fixture>)=>{f.outcomes[0]!.consent=false;},(f:ReturnType<typeof fixture>)=>{f.outcomes[0]!.practiceMinutes=21;},(f:ReturnType<typeof fixture>)=>{f.outcomes[0]!.heldOut=false;},(f:ReturnType<typeof fixture>)=>{f.outcomes[0]!.unassisted=false;},(f:ReturnType<typeof fixture>)=>{f.outcomes.forEach(row=>row.delayedHours=1);}]){const f=fixture();mutate(f);assert.equal(evaluateCR08(f).learningReady,false);}
});

test('calibration cannot be reused after model, rubric or held-out identity changes',()=>{
 for(const field of ['modelIdentityHash','rubricHash','heldOutSetHash'] as const){const f=fixture();f.plan[field]='b'.repeat(64);assert.equal(evaluateCR08(f).calibrationReady,false);}
});
