// Disposable browser review fixture; production validation, no external inference.
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { providerTesting } from '../server/providers.js';
import type { Assessment, Interview, ProviderStatus } from '../shared/types.js';

globalThis.fetch=async()=>{throw new Error('External fetch forbidden in MC06–07 fixture.');};
const store=new VaultStore(':memory:',Buffer.alloc(32,69));
const status:ProviderStatus={id:'codex',name:'Codex',installed:true,ready:true,models:[],message:'Deterministic browser review fixture.'};
const app=await buildApp({store,env:{NODE_ENV:'test'},providerStatuses:async()=>[status],providerCheck:async()=>status,
  coach:async input=>providerTesting.validateCoachingResult({reply:'Review the grounded suggestions before saving your profile.',profileSuggestions:input.message.includes('frontend')?{role:'Frontend engineer',goal:'frontend engineering',targetDate:'2027-08-01',stack:['Rust'],employer:'Invented employer'}:{role:'backend role',stack:['Rust']},tasks:[]},input),
  generate:async input=>{
    const answer=input.turns.at(-1)?.answer,rubric=input.assessmentContext?.rubric as {version:string;dimensions:{id:string}[]}|undefined;
    const evidence=answer?[{quote:answer,observation:'The boundary still needs a supporting check.'}]:[];
    const assessment:Assessment=answer?{status:'assessed',score:33,confidence:'high',strengths:[],improvements:['Explain the recovery boundary.'],evidence,nextExercise:'Write one recovery assertion.',rubricVersion:rubric?.version??'interview-v1',...(rubric?{dimensionScores:rubric.dimensions.map(item=>({dimensionId:item.id,level:1 as const,evidence}))}:{})}:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'Opening only.'};
    return {question:'Explain and verify the retry recovery boundary.',done:false,assessment,evaluator:{evaluator:'browser-fixture-v1',modelVersion:'fixture-resolved-v1'}};
  }});
const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json(),owner=login.user.id;
const headers={authorization:`Bearer ${login.accessToken}`};
const call=async(url:string,method:'GET'|'POST'|'PUT'='GET',payload?:unknown)=>{const result=await app.inject({url,method,headers,...(payload===undefined?{}:{payload})});assert.equal(result.statusCode,200,result.body);return result.json();};
const original=await call('/api/profile');
const profile=await call('/api/profile','PUT',{...original,name:'Browser Review Candidate',role:'Backend engineer',goal:'backend engineering',employer:'Preserved employer',experience:'3 years',stack:['TypeScript'],projects:['Preserved project'],targetDate:'2027-06-01',weeklyHours:5,confirmed:true});
const interview=await call('/api/interviews','POST',{provider:'codex',round:'technical',mode:'exam',durationMinutes:10,textDrill:{questionCount:1}});
await call(`/api/interviews/${interview.id}/turn`,'POST',{answer:'I retry without checking the earlier outcome.'});
await call(`/api/interviews/${interview.id}/complete`,'POST',{});
// Unrelated high scores are activity, never three comparable independent answers.
for(const [index,question]of ['Explain TLS handshakes.','Explain garbage collection.','Explain SQL indexes.'].entries()){
  const answer=`Legacy answer ${index}.`,at=`2026-11-0${index+1}T00:00:00.000Z`;
  const saved:Interview={id:`legacy-unrelated-${index}`,provider:'codex',round:'technical',mode:'exam',durationMinutes:10,createdAt:at,updatedAt:at,status:'completed',integrity:[],profileSnapshot:profile,turns:[{id:`legacy-turn-${index}`,question,answer,at,assessment:{status:'assessed',score:20+index*35,confidence:'high',strengths:[],improvements:[],evidence:[{quote:answer,observation:'Synthetic activity only.'}],nextExercise:'',rubricVersion:'legacy-v1'}}]};
  store.put(owner,'interviews',saved.id,saved);
}
await app.listen({host:'127.0.0.1',port:Number(process.env.MC0607_BROWSER_PORT||4349)});
console.log('MC0607_BROWSER_READY');
process.on('SIGTERM',()=>void app.close().then(()=>{store.close();process.exit();}));
