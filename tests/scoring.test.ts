import test from 'node:test';import assert from 'node:assert/strict';
import { summarizeInterview } from '../server/scoring.js';import { defaultProfile } from '../shared/seed.js';import type { Interview,Assessment } from '../shared/types.js';
import { isConversationTurn, substantiveAnswerCount } from '../shared/interview-turns.js';
const a=(score:number,level:0|1|2|3):Assessment=>({status:'assessed',score,confidence:'medium',strengths:['Specific'],improvements:['Test'],evidence:[{quote:'I tested',observation:'Evidence'}],dimensionScores:[{dimensionId:'reasoning',label:'Reasoning',level,evidence:[{quote:'I tested',observation:'Evidence'}]}],nextExercise:'Write a test',rubricVersion:'anchored-v1'});
const s:Interview={id:'s',provider:'codex',round:'technical',mode:'exam',durationMinutes:30,createdAt:'now',updatedAt:'now',status:'completed',integrity:[],profileSnapshot:defaultProfile,learningTarget:{competencyId:'backend.idempotency.v1',title:'Idempotency',observationId:'o',sourceCheckId:'c',attemptId:'a',difficultyId:'d'},turns:[{id:'1',question:'q',answer:'I tested',at:'now',assessment:a(60,1)},{id:'2',question:'q2',answer:'I tested',at:'now',assessment:a(80,3)},{id:'3',question:'q3',answer:'pending',at:'now',assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'v1',reason:'Unavailable'}}]};
test('round summary combines anchored dimensions only within one target and reports unassessed coverage',()=>{const x=summarizeInterview(s);assert.equal(x.score,67);assert.match(x.reason!,/across 2 answers/);assert.match(x.reason!,/1 saved answer was not assessed/);});
test('unrelated answers are never combined into a competency score',()=>{const x=summarizeInterview({...s,learningTarget:undefined});assert.equal(x.status,'not_assessed');assert.equal(x.score,undefined);assert.match(x.reason!,/do not share one anchored competency rubric/);});
for(const mismatch of ['rubric-version','dimension-id','dimension-label','missing-dimensions'] as const){
 test(`a shared target cannot combine answers with ${mismatch}`,()=>{
  const session=structuredClone(s),assessment=session.turns[1]!.assessment!;
  if(mismatch==='rubric-version')assessment.rubricVersion='older-rubric';
  if(mismatch==='dimension-id')assessment.dimensionScores![0]!.dimensionId='different-reasoning';
  if(mismatch==='dimension-label')assessment.dimensionScores![0]!.label='Different meaning';
  if(mismatch==='missing-dimensions')delete assessment.dimensionScores;
  const summary=summarizeInterview(session);
  assert.equal(summary.status,'not_assessed');
  assert.equal(summary.score,undefined);
  assert.match(summary.reason!,/do not share one anchored competency rubric/);
 });
}
test('an unavailable evaluator never becomes a zero score',()=>{const x=summarizeInterview({...s,turns:[s.turns[2]!]});assert.equal(x.status,'not_assessed');assert.equal(x.score,undefined);});
test('conversation requests do not inflate incomplete answer coverage or the answer limit',()=>{
 const conversation:Interview['turns']=['repeat','wait','clarify','candidate_question'].map((action,index)=>({...s.turns[2]!,id:`control-${index}`,answer:'Could you repeat or clarify?',interviewerAction:action as Interview['turns'][number]['interviewerAction']}));
 const session={...s,turns:[s.turns[0]!,...conversation]};
 assert.equal(substantiveAnswerCount(session),1);
 assert.match(summarizeInterview(session).reason!,/0 saved answers were not assessed/);
 assert.equal(summarizeInterview({...s,turns:[...s.turns,...conversation]}).score,67);
 assert.match(summarizeInterview({...s,turns:[...s.turns,...conversation]}).reason!,/1 saved answer was not assessed/);
});
test('explicit skips retain question coverage even with a conversation action',()=>{
 const skipped={...s.turns[2]!,skipped:true,interviewerAction:'repeat' as const};
 assert.equal(isConversationTurn(skipped),false);
 const session={...s,turns:[s.turns[0]!,skipped]};
 assert.equal(substantiveAnswerCount(session),2);
 assert.match(summarizeInterview(session).reason!,/1 saved answer was not assessed/);
});
test('legacy scored conversation controls and unanswered questions cannot contribute report scores',()=>{
 const control={...s.turns[1]!,interviewerAction:'clarify' as const};
 const unanswered={...s.turns[1]!,answer:undefined};
 const summary=summarizeInterview({...s,turns:[s.turns[0]!,control,unanswered]});
 assert.equal(summary.score,60);
 assert.match(summary.reason!,/One answer has a supported assessment/);
 assert.match(summary.reason!,/0 saved answers were not assessed/);
});
