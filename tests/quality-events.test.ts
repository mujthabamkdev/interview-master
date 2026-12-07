import assert from 'node:assert/strict';
import test from 'node:test';
import {createJourneyReporter} from '../src/app/quality-events';

test('journey reporter emits only a fixed enum and stops on failure without blocking practice',async()=>{
  const calls:{url:string;options:RequestInit}[]=[];
  let token='owner-a';
  const reporter=createJourneyReporter(()=>({api:'http://127.0.0.1',token}),async(url,options)=>{calls.push({url:String(url),options:options!});return new Response('',{status:503});});
  reporter.note('first-question');
  await new Promise(resolve=>setImmediate(resolve));
  reporter.note('answer-retry');
  assert.equal(calls.length,1);
  assert.deepEqual(JSON.parse(String(calls[0].options.body)),{event:'first-question'});
  assert.equal(calls[0].url,'http://127.0.0.1/api/operations/events');
  token='owner-b';reporter.note('session-resumed');
  assert.equal(calls.length,2);
  token='';reporter.note('session-completed');
  assert.equal(calls.length,2);
});

test('journey reporter rejects arbitrary content and stops noisy instrumentation',async()=>{
  const bodies:string[]=[];
  const reporter=createJourneyReporter(()=>({api:'',token:'owner'}),async(_url,options)=>{bodies.push(String(options!.body));return new Response();});
  reporter.note('private answer text' as never);
  for(let index=0;index<125;index++)reporter.note('correction-started');
  assert.equal(bodies.length,120);
  assert.ok(bodies.every(body=>body==='{"event":"correction-started"}'));
  await new Promise(resolve=>setImmediate(resolve));
});

test('instrumentation setup exceptions cannot change the practice outcome',()=>{
  const reporter=createJourneyReporter(()=>{throw new Error('Unavailable instrumentation');});
  assert.doesNotThrow(()=>reporter.note('first-question'));
});
