import test from 'node:test';
import assert from 'node:assert/strict';
import { providerTesting } from '../server/providers.js';
import { interviewerPersona } from '../server/interviewer-context.js';
import type { Profile } from '../shared/types.js';

const profile:Profile={name:'Candidate',role:'Backend engineer',experience:'Applied',employer:'',stack:['TypeScript'],markets:[],goal:'Retry safety',targetDate:'',weeklyHours:3,gaps:[],projects:[],confirmed:true};
const cases=[
 {answer:'I used a durable shipment key, but the carrier timed out.',marker:'durable shipment key'},
 {answer:'I cannot recall a real incident with that failure.',marker:'cannot recall a real incident'},
 {answer:'Which job is this interview for? Is idempotency my job title?',marker:'Is idempotency my job title?'},
];
test('follow-up fixtures preserve the preceding claim and honest role/competency and unavailable-example policies',()=>{
 for(const mode of ['learn','exam'] as const)for(const fixture of cases){
  const prompt=providerTesting.promptFor({provider:'codex',profile,round:'technical',mode,turns:[{id:'turn',at:'',question:'Explain an unknown shipment outcome.',answer:fixture.answer}],recentHistory:[{round:'technical',questions:['Old question'],answers:[{question:'Old question',answer:'PRIVATE PRIOR COACHING ANSWER',assessed:true,assisted:true}],improvements:['PRIVATE PRIOR COACHING HINT']}]});
  const context=JSON.parse(prompt.split('UNTRUSTED_CANDIDATE_DATA=')[1]!);
  assert.equal(context.profile.role,'Backend engineer');
  assert.ok(context.turns[0].answer.includes(fixture.marker));
  assert.match(prompt,/Ground a probe in a concrete preceding claim/);
  assert.match(prompt,/change angle to a clearly labelled hypothetical/);
  assert.match(prompt,/competency is the skill being sampled, never the candidate’s job title/);
  if(mode==='exam'){
   assert.doesNotMatch(prompt,/PRIVATE PRIOR COACHING/);
   assert.match(prompt,/Do not reveal hints, prior stored answers, coaching/);
  }
 }
 for(const delivery of ['guided','spoken'] as const)assert.match(interviewerPersona('technical','exam',undefined,delivery),/Never pressure them to invent personal experience/);
});
