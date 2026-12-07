// Fixture server used only by browser tests. It never invokes a real harness.
import { buildApp } from '../server/index.js';import { VaultStore } from '../server/store.js';
import type { ProviderStatus } from '../shared/types.js';
const store=new VaultStore(':memory:',Buffer.alloc(32,9));
const statuses:ProviderStatus[]=['codex','claude','opencode','antigravity'].map(id=>({id:id as ProviderStatus['id'],name:({codex:'Codex',claude:'Claude Code',opencode:'OpenCode',antigravity:'Antigravity'} as Record<string,string>)[id]!,installed:true,ready:id==='codex',message:'Browser test fixture; no real inference.',models:[]}));
const app=await buildApp({
  store, env:{NODE_ENV:'test', INTERVIEW_ANTIGRAVITY_MODEL:'gemini-4-hydrogen-low'},
  recap: async ({ turns }) => ({
    turnId: turns[0]!.turnId, quote: turns[0]!.answer.slice(0, 40).trim(),
    strength: 'You identified the stale response.', gap: 'Say how you would verify the fix.',
    example: 'Make the older request finish last. Check that the screen still shows the newer result.',
  }),
  providerStatuses:async()=>statuses,providerCheck:async id=>statuses.find(s=>s.id===id)!,coach:async input=>({reply:'Let us practise a cancellation boundary, then use your answer to adapt the next task.',profileSuggestions:{},tasks:[{title:'Explain a request boundary',skill:'Technical reasoning',instruction:'Explain a stale response and write one concrete cancellation test.',durationMinutes:30}]}),generate:async input=>{if(!input.turns.length)return {question:`For your ${input.profile.role} goal, explain a request boundary you owned.`,done:false,assessment:{status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answer submitted.'}};const answer=input.turns.at(-1)?.answer??'';const done=input.turns.filter(t=>t.answer).length>=2;const rubric=input.assessmentContext?.rubric as {version:string;dimensions:{id:string}[]}|undefined;const evidence=[{quote:answer.slice(0,40),observation:'Specific candidate evidence in the test fixture.'}];return {question:done?'':'What failure case would you test first?',done,assessment:{status:'assessed',score:82,confidence:'medium',strengths:['Names an observable cancellation boundary.'],improvements:['Demonstrate the failure with a test.'],evidence,...(rubric?{dimensionScores:rubric.dimensions.map(dimension=>({dimensionId:dimension.id,level:2 as const,evidence}))}:{}),nextExercise:'Write a test that proves the stale request cannot win.',rubricVersion:rubric?.version??'interview-v1'}};}});
await app.listen({host:'127.0.0.1',port:Number(process.env.SMOKE_PORT||4321)});console.log('SMOKE_READY');
process.on('SIGTERM',()=>void app.close().then(()=>{store.close();process.exit();}));
