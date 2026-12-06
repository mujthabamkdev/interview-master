// Deliberate real inference check. Uses synthetic data and an in-memory vault only.
// Excluded from npm test because it uses the configured provider's quota.
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { ProviderId } from '../shared/types.js';

const provider=(process.argv[2]||'codex') as ProviderId;
assert.ok(['codex','claude','opencode','antigravity'].includes(provider),'Choose a supported provider.');
const store=new VaultStore(':memory:',Buffer.alloc(32,42));
const app=await buildApp({store,env:{NODE_ENV:'test'},staticRoot:false});
try {
  const login=await app.inject({method:'POST',url:'/api/auth/local',payload:{}});
  assert.equal(login.statusCode,200);
  const headers={authorization:`Bearer ${login.json().accessToken}`};
  const request=async(method:'GET'|'POST'|'PUT',url:string,payload?:unknown)=>{
    const response=await app.inject({method,url,headers,...(payload===undefined?{}:{payload:payload as any})});
    assert.equal(response.statusCode,200,`${url}: ${response.body}`);
    return response.json();
  };
  const blank=await request('GET','/api/profile');
  await request('PUT','/api/profile',{...blank,name:'Synthetic Test Candidate',role:'Backend Engineer',experience:'3 years',stack:['TypeScript','Node.js'],goal:'Explain request retries and idempotency',weeklyHours:3,gaps:['idempotency'],projects:['Notification delivery service'],targetDate:'2027-04-01',confirmed:true});
  console.log('Generating a real interview opening with synthetic data…');
  const session=await request('POST','/api/interviews',{provider,round:'technical',mode:'learn',durationMinutes:30});
  console.log(JSON.stringify({stage:'opening',question:session.turns[0].question}));
  const answer='In my notification service, I attach an idempotency key to each logical operation and store the key and response atomically with the mutation. Retries reuse the same key. A unique constraint prevents concurrent duplicate effects. I would test a lost response after commit and two simultaneous requests with the same key. I have not yet decided how long to retain keys.';
  const turn=await request('POST',`/api/interviews/${session.id}/turn`,{answer,elapsedSeconds:90});
  assert.equal(turn.recoverableError,undefined,turn.recoverableError);
  console.log(JSON.stringify({stage:'followup',question:turn.interview.turns.at(-1).question,assessment:turn.interview.turns[0].assessment}));
  const report=await request('POST',`/api/interviews/${session.id}/complete`,{elapsedSeconds:90});
  assert.equal(report.status,'completed');
  console.log(JSON.stringify({stage:'report',status:report.assessment.status,score:report.assessment.score}));
  const coach=await request('POST','/api/coach',{provider,message:'Review my completed interview. I am unsure how long to retain idempotency keys. Teach me the trade-offs, then adapt my next task to this gap. Return no profile suggestions unless copying exact facts I gave you.'});
  assert.ok(coach.tasks.length>0);
  assert.equal(coach.messages.length,2);
  console.log(JSON.stringify({stage:'tutor',reply:coach.reply,tasks:coach.tasks.map((task:any)=>({title:task.title,skill:task.skill}))}));
  console.log('Live AI API flow passed: generated opening, contextual follow-up, saved report, tutor reply, persisted tasks. Synthetic in-memory vault discarded.');
} catch(error) {
  console.error(error instanceof Error?error.message:'Live provider verification failed.');
  process.exitCode=1;
} finally {await app.close();store.close();}
