import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { createOperationsMonitor, registerOperationsRoutes } from '../server/operations.js';

test('operations record bounded metadata, unknown usage and owner isolation without private strings',async()=>{
  const monitor=createOperationsMonitor();
  const secret='PRIVATE-SOURCE-TOKEN';
  await monitor.run(secret,secret,secret,secret,async()=>({answer:secret,usage:{inputTokens:12,outputTokens:7}}));
  await monitor.run(secret,'coaching','codex',undefined,async()=>({reply:secret}));
  await assert.rejects(monitor.run(secret,'assessment','codex',undefined,async()=>{throw new Error(secret);}));
  const snapshot=monitor.snapshot(secret);
  assert.ok(!JSON.stringify(snapshot).includes(secret));
  assert.equal(snapshot.buckets.reduce((n,row)=>n+row.inputTokens,0),12);
  assert.equal(snapshot.buckets.reduce((n,row)=>n+row.usageUnknown,0),2);
  assert.deepEqual(monitor.snapshot('other-owner').buckets,[]);
  snapshot.buckets[0]!.requests=999;
  assert.equal(monitor.snapshot(secret).buckets[0]!.requests,1);
});

test('capacity rejects extra work and timeout aborts while keeping an ignored-abort slot occupied',async()=>{
  const monitor=createOperationsMonitor({maxConcurrent:1,timeoutMs:15});
  let finish!:()=>void, observedSignal:AbortSignal|undefined, extraCalls=0;
  const running=monitor.run('owner','interview-turn','codex',undefined,async signal=>{observedSignal=signal;await new Promise<void>(resolve=>{finish=resolve;});return {};});
  await Promise.resolve();
  await assert.rejects(monitor.run('owner','coaching','codex',undefined,async()=>{extraCalls++;return {};}),{code:'BUSY'});
  await assert.rejects(running,{code:'TIMEOUT'});
  assert.equal(observedSignal?.aborted,true);assert.equal(extraCalls,0);
  assert.equal(monitor.snapshot('owner').active,1);
  await assert.rejects(monitor.run('owner','coaching','codex',undefined,async()=>({})),{code:'BUSY'});
  finish();await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(monitor.snapshot('owner').active,0);
  assert.ok(monitor.snapshot('owner').alerts.includes('operation-timeout'));
  await monitor.run('owner','coaching','codex',undefined,async()=>({}));
});

test('external cancellation aborts the provider and finite owner retention evicts inactive records',async()=>{
  const monitor=createOperationsMonitor({maxOwners:1});
  const abort=new AbortController();let providerSignal:AbortSignal|undefined;
  const pending=monitor.run('first','interview-opening','codex',undefined,async signal=>{
    providerSignal=signal;await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));return {};
  },abort.signal);
  await Promise.resolve();abort.abort();await assert.rejects(pending,{code:'CANCELLED'});
  assert.equal(providerSignal?.aborted,true);
  await new Promise<void>(resolve=>setImmediate(resolve));
  await monitor.run('second','coaching','codex',undefined,async()=>({usage:{inputTokens:-1,outputTokens:3}}));
  assert.deepEqual(monitor.snapshot('first').buckets,[]);
  assert.equal(monitor.snapshot('second').buckets[0]!.usageUnknown,1);
  monitor.clear('second');assert.deepEqual(monitor.snapshot('second').buckets,[]);
});

test('operations endpoint requires an authenticated owner and exposes only that owner',async()=>{
  const monitor=createOperationsMonitor();await monitor.run('a','coaching','codex',undefined,async()=>({}));
  const app=Fastify();app.decorateRequest('ownerId','');
  app.addHook('onRequest',async request=>{if(request.headers.authorization==='Bearer fixture-b')request.ownerId='b';});
  await registerOperationsRoutes(app,monitor);
  try{
    assert.equal((await app.inject('/api/operations')).statusCode,401);
    const response=await app.inject({url:'/api/operations',headers:{authorization:'Bearer fixture-b'}});
    assert.equal(response.statusCode,200);assert.deepEqual(response.json().buckets,[]);
  }finally{await app.close();}
});

test('semantic event counters are owner scoped and never double count inference usage',async()=>{
  const monitor=createOperationsMonitor({maxOwners:1});
  await monitor.run('owner','assessment','codex',undefined,async()=>({usage:{inputTokens:9,outputTokens:4}}));
  for(let i=0;i<5;i++)assert.equal(monitor.note('owner','plan-changed'),true);
  for(let i=0;i<3;i++){monitor.note('owner','failed-assessment');monitor.note('owner','media-failed');}
  const report=monitor.snapshot('owner');
  assert.deepEqual(report.events,{failedAssessments:3,planChanges:5,mediaFailures:3});
  assert.equal(report.buckets[0]!.requests,1);assert.equal(report.buckets[0]!.inputTokens,9);
  assert.ok(report.alerts.includes('repeated-assessment-failure'));
  assert.ok(report.alerts.includes('frequent-plan-change'));
  assert.ok(report.alerts.includes('repeated-media-failure'));
  assert.equal(monitor.note('owner','PRIVATE-PAYLOAD' as 'plan-changed'),false);
  assert.ok(!JSON.stringify(monitor.snapshot('owner')).includes('PRIVATE-PAYLOAD'));
  monitor.note('second','failed-assessment');
  assert.deepEqual(monitor.snapshot('owner').events,{failedAssessments:0,planChanges:0,mediaFailures:0});
  monitor.clear('second');assert.deepEqual(monitor.snapshot('second').events,{failedAssessments:0,planChanges:0,mediaFailures:0});
});

test('operational counters expire after a fixed local lifetime',async()=>{
 const monitor=createOperationsMonitor({retentionMs:5});
 monitor.note('owner','plan-changed');assert.equal(monitor.snapshot('owner').events.planChanges,1);
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(monitor.snapshot('owner').events.planChanges,0);assert.equal(monitor.snapshot('owner').expiresAt,null);
});

test('journey counters accept only bounded authenticated enum signals and never interview content',async()=>{
 const monitor=createOperationsMonitor();const app=Fastify();app.decorateRequest('ownerId','');
 app.addHook('onRequest',async req=>{if(req.headers.authorization==='Bearer quality-a')req.ownerId='a';else if(req.headers.authorization==='Bearer quality-b')req.ownerId='b';});
 await registerOperationsRoutes(app,monitor);
 const signal=(payload:unknown,authorization='Bearer quality-a')=>app.inject({method:'POST',url:'/api/operations/events',headers:{authorization},payload});
 try{
  assert.equal((await signal({event:'first-question'},'')).statusCode,401);
  const secret='PRIVATE ANSWER RESUME TOKEN';
  for(const payload of [{event:secret},{event:'first-question',answer:secret},{event:'first-question',resume:secret},{event:'first-question',elapsedSeconds:2},{event:'usefulness'},{event:['first-question']},{}]){
   const response=await signal(payload);assert.equal(response.statusCode,400,response.body);assert.ok(!response.body.includes(secret));
  }
  const events=['setup-completed','first-question','session-completed','session-resumed','speech-permission-failed','transcription-failed','answer-retry','correction-started','retest-attempt'];
  for(const event of events)assert.equal((await signal({event})).statusCode,200);
  await signal({event:'session-resumed'});const report=monitor.snapshot('a');
  assert.equal(report.journey['session-resumed'],2);for(const event of events.filter(value=>value!=='session-resumed'))assert.equal(report.journey[event as keyof typeof report.journey],1);
  assert.deepEqual(report.buckets,[]);assert.deepEqual(report.events,{failedAssessments:0,planChanges:0,mediaFailures:0});assert.equal(Object.values(monitor.snapshot('b').journey).reduce((a,b)=>a+b,0),0);
  report.journey['first-question']=100;assert.equal(monitor.snapshot('a').journey['first-question'],1);
  monitor.clear('a');assert.equal(Object.values(monitor.snapshot('a').journey).reduce((a,b)=>a+b,0),0);assert.equal(monitor.snapshot('a').expiresAt,null);
 }finally{await app.close();}
});

test('journey signals share fixed operational expiry and never extend retention',async()=>{
 const monitor=createOperationsMonitor({retentionMs:30});monitor.note('a','first-question');const expiresAt=monitor.snapshot('a').expiresAt;
 monitor.note('a','session-resumed');assert.equal(monitor.snapshot('a').expiresAt,expiresAt);
 await new Promise(resolve=>setTimeout(resolve,45));assert.equal(monitor.snapshot('a').journey['first-question'],0);assert.equal(monitor.snapshot('a').expiresAt,null);
 monitor.note('a','first-question');assert.equal(monitor.snapshot('a').journey['first-question'],1);monitor.clear('a');
});
