// Fixture server used only by browser tests. It never invokes a real harness.
import { buildApp } from '../server/index.js';import { VaultStore } from '../server/store.js';
import type { ProviderStatus } from '../shared/types.js';
const store=new VaultStore(':memory:',Buffer.alloc(32,9));
const statuses:ProviderStatus[]=['codex','claude','opencode','antigravity'].map(id=>({id:id as ProviderStatus['id'],name:({codex:'Codex',claude:'Claude Code',opencode:'OpenCode',antigravity:'Antigravity'} as Record<string,string>)[id]!,installed:true,ready:id==='codex',message:'Browser test fixture; no real inference.',models:[]}));
const app=await buildApp({store,env:{NODE_ENV:'test'},providerStatuses:async()=>statuses,providerCheck:async id=>statuses.find(s=>s.id===id)!,generate:async input=>{const answer=input.turns.at(-1)?.answer??'';const done=input.turns.filter(t=>t.answer).length>=2;return {question:done?'':'What failure case would you test first?',done,assessment:{status:'assessed',score:82,confidence:'medium',strengths:['Names an observable cancellation boundary.'],improvements:['Demonstrate the failure with a test.'],evidence:[{quote:answer.slice(0,40),observation:'Specific candidate evidence in the test fixture.'}],nextExercise:'Write a test that proves the stale request cannot win.',rubricVersion:'interview-v1'}};}});
await app.listen({host:'127.0.0.1',port:Number(process.env.SMOKE_PORT||4321)});console.log('SMOKE_READY');
process.on('SIGTERM',()=>void app.close().then(()=>{store.close();process.exit();}));
