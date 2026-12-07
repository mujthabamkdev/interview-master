import '@angular/compiler';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ExpansionComponent } from '../src/app/expansion.component.js';
const change={previousValue:'a',currentValue:'b',firstChange:false,isFirstChange:()=>false};
const deferred=()=>{let resolve!:(value:any)=>void;let reject!:(error:Error)=>void;const promise=new Promise<any>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};

test('workspace changes immediately clear loaded private material and drafts and refresh new owner',async()=>{
 const c=new ExpansionComponent();c.token='a';c.panels=[{id:'private'}] as any;c.feedback={packets:[{id:'private'}],reflections:[]} as any;c.communication={reviews:['private']};c.operations={private:true};c.sessions=[{id:'private'}];c.correctedTranscript='private';c.goals='private';c.reviewQuote='private';c.packetExcerpt='private';c.reviewConsent=true;c.packetConsent=true;
 let refreshes=0;c.refresh=async()=>{refreshes++;};c.token='b';c.ngOnChanges({token:change});
 assert.deepEqual(c.feedback,{packets:[],reflections:[]});assert.deepEqual(c.panels,[]);assert.equal(c.communication,undefined);assert.equal(c.operations,undefined);assert.deepEqual(c.sessions,[]);
 for(const field of ['correctedTranscript','goals','reviewQuote','packetExcerpt'] as const)assert.equal(c[field],'');assert.equal(c.reviewConsent,false);assert.equal(c.packetConsent,false);
 await Promise.resolve();assert.equal(refreshes,1);
});

test('stale request errors and completion never overwrite new owner messages or busy state',async()=>{
 const original=globalThis.fetch;
 try{
  for(const fail of [true,false]){
   const old=deferred(),fresh=deferred();const c=new ExpansionComponent();c.token='a';
   globalThis.fetch=async()=>await old.promise;
   const pending=c.loadReviewerCode();
   c.token='b';c.ngOnChanges({token:change});
   globalThis.fetch=async()=>await fresh.promise;
   await Promise.resolve();c.message='new owner';assert.equal(c.busy,true);
   if(fail)old.reject(new Error('PRIVATE OLD ERROR'));else old.resolve({ok:true,json:async()=>({code:'PRIVATE OLD CODE'})});
   await pending;assert.equal(c.message,'new owner');assert.equal(c.busy,true);assert.equal(c.reviewerCode,'');
   fresh.resolve({ok:true,json:async()=>({loops:[],packets:[],reflections:[],reviews:[]})});
   await new Promise(resolve=>setImmediate(resolve));assert.equal(c.busy,false);
  }
 }finally{globalThis.fetch=original;}
});

test('usefulness and dispute updates preserve independent judgment and explanation',()=>{
 const c=new ExpansionComponent();c.feedback={packets:[{id:'p',comments:[{id:'c',candidateFeedback:{usefulness:'useful',disputed:true,reason:'Needs context'}}]}],reflections:[]} as any;
 const bodies:any[]=[];c.act=async(_path,body)=>{bodies.push(body);return true;};
 c.rateFeedback('p','c','not-useful',undefined);assert.deepEqual(bodies[0],{usefulness:'not-useful',disputed:true,reason:'Needs context'});
 c.rateFeedback('p','c',undefined,false);assert.deepEqual(bodies[1],{usefulness:'useful',disputed:false,reason:'Needs context'});
});
