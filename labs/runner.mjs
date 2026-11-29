import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
const checks=[];
const check=async(name,run)=>{try{await run();checks.push({message:name,passed:true});}catch(error){checks.push({message:name,passed:false,detail:String(error.message).slice(0,400)});}};
try {
 const input=[];let bytes=0;
 for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>120000)throw new Error('Candidate source exceeds the input limit.');input.push(chunk);}
 if(bytes===0)throw new Error('Candidate source is required on stdin.');
 await writeFile('/opt/lab/work/candidate.ts',Buffer.concat(input),{mode:0o400});
 const candidate=await import('/opt/lab/work/candidate.ts');
 if(process.argv[2]==='signals'){
  await check('Initial filters and derived total',()=>{const state=candidate.createSearchState();assert.equal(typeof state.query,'function');assert.equal(typeof state.results,'function');assert.equal(typeof state.total,'function');assert.equal(state.query(),'');assert.equal(state.total(),0);});
  await check('Derived total reacts to result changes',()=>{const state=candidate.createSearchState();state.results.set([{id:1},{id:2}]);assert.equal(state.total(),2);state.results.set([]);assert.equal(state.total(),0);});
 }else if(process.argv[2]==='race'){
  const {Subject,Observable}=await import('rxjs');
  await check('Newer request cancels older response',async()=>{const input=new Subject();const events=[];let cancelled=false;const request=q=>new Observable(sub=>{const timer=setTimeout(()=>{sub.next(q);sub.complete();},q==='old'?60:10);return()=>{clearTimeout(timer);if(q==='old')cancelled=true;};});const subscription=candidate.createResults(input,request).subscribe(v=>events.push(v));input.next('old');input.next('new');await new Promise(r=>setTimeout(r,90));assert.deepEqual(events,['new']);assert.equal(cancelled,true);subscription.unsubscribe();});
  await check('Request errors do not terminate filter stream',async()=>{const input=new Subject();const events=[];const request=q=>new Observable(sub=>{if(q==='bad')sub.error(new Error('upstream'));else{sub.next(q);sub.complete();}});const subscription=candidate.createResults(input,request).subscribe(v=>events.push(v));input.next('bad');input.next('good');assert.ok(events.includes('good'));subscription.unsubscribe();});
 }else throw new Error('Unknown exercise');
 console.log(JSON.stringify({channel:'interview-master-native',passed:checks.length>0&&checks.every(c=>c.passed),results:checks}));
} catch(error){console.log(JSON.stringify({channel:'interview-master-native',passed:false,results:checks,error:String(error.message||error).slice(0,600)}));process.exitCode=1;}
