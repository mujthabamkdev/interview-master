import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSpeechForPlayback, listLocalEnglishVoices, LocalSpokenInterview } from '../src/app/local-spoken-interview.js';

// Synthetic device clock: never opens a microphone, speech service or provider.
function device(){
 let time=0,id=0,monitor:(()=>void)|undefined,microphoneRequests=0;
 const saved=new Map<string,PropertyDescriptor|undefined>();
 const install=(key:string,value:unknown)=>{saved.set(key,Object.getOwnPropertyDescriptor(globalThis,key));Object.defineProperty(globalThis,key,{configurable:true,writable:true,value});};
 const timers=new Map<number,{at:number;run:()=>void}>();
 const recorders:Recorder[]=[];
 class Recorder {
  state='inactive';mimeType='audio/webm';ondataavailable?: (event:{data:Blob})=>void;onstop?:()=>void;
  constructor(){recorders.push(this);}
  start(){this.state='recording';this.chunk('header');}
  chunk(value:string){this.ondataavailable?.({data:new Blob([value])});}
  stop(){this.state='inactive';this.chunk('tail');this.onstop?.();}
 }
 class Context {state='running';createAnalyser(){return {fftSize:1024,getFloatTimeDomainData:(samples:Float32Array)=>samples.fill(.1)};}createMediaStreamSource(){return {connect(){}};}async close(){this.state='closed';}}
 const stream={getTracks:()=>[{stop(){}}],getAudioTracks:()=>[{addEventListener(){}}]};
 install('performance',{now:()=>time});install('navigator',{mediaDevices:{getUserMedia:async()=>{microphoneRequests++;return stream;}}});install('MediaRecorder',Recorder);install('SpeechSynthesisUtterance',class {voice:any;lang='';rate=1;pitch=1;constructor(public text:string){}});
 let utterance:any;install('window',{AudioContext:Context,speechSynthesis:{getVoices:()=>[{localService:true,lang:'en-US',name:'Basic English'},{localService:true,lang:'en-US',name:'Natural Enhanced English'}],cancel(){},speak:(value:any)=>{utterance=value;value.onend();}}});
 install('setTimeout',(run:()=>void,delay:number)=>{const key=++id;timers.set(key,{at:time+delay,run});return key;});install('clearTimeout',(key:number)=>timers.delete(key));
 install('setInterval',(run:()=>void)=>{monitor=run;return ++id;});install('clearInterval',()=>{monitor=undefined;});
 const flush=async()=>{for(let n=0;n<12;n++)await Promise.resolve();};
 return {recorders,stream,get microphoneRequests(){return microphoneRequests;},get utterance(){return utterance;},flush,advance:async(ms:number)=>{for(let n=0;n<ms;n+=50){time+=50;for(const [key,timer] of [...timers])if(timer.at<=time){timers.delete(key);timer.run();}monitor?.();await flush();}},restore:()=>{for(const [key,descriptor]of saved)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else Reflect.deleteProperty(globalThis,key);}};
}

test('first-click microphone stream is reused and a failed selected neural voice stops playback',async()=>{
  const d=device();let loop:LocalSpokenInterview|undefined;try{
  loop=new LocalSpokenInterview({synthesize:async()=>{throw new Error('Voice unavailable');},transcribe:async()=>'',draft(){},submit:async()=>({question:'',turnId:'',complete:true}),change(){}});
  await loop.start('Tell me about a project you owned.','turn','',3000,d.stream as unknown as MediaStream);
  await d.flush();
 assert.equal(d.microphoneRequests,0,'The browser grant from the Start interview click is reused.');
 assert.equal(d.utterance,undefined,'Even an enhanced natural browser voice cannot silently replace the selected neural voice.');
 assert.equal(loop.state.phase,'error');
 assert.match(loop.state.detail,/selected natural voice is unavailable/i);
 assert.equal(d.recorders.length,0,'A voice failure must not begin answer recording.');
 }finally{loop?.stop();d.restore();}
});

test('interrupting pending neural speech discards late audio and opens the microphone once', async () => {
  const d = device();
  let signal: AbortSignal | undefined;
  let resolveAudio!: (audio: Blob) => void;
  const loop = new LocalSpokenInterview({
    synthesize: (_text, current) => { signal = current; return new Promise(resolve => { resolveAudio = resolve; }); },
    transcribe: async () => '',
    submit: async () => ({ question: '', turnId: '', complete: true }),
    draft() {}, change() {},
  });
  try {
    await loop.start('Tell me about a project you owned.', 'turn');
    assert.equal(loop.state.phase, 'preparing');
    assert.equal(d.recorders.length, 0);
    loop.interrupt();
    assert.equal(signal?.aborted, true);
    await d.advance(250);
    resolveAudio(new Blob(['late audio'], { type: 'audio/wav' }));
    await d.flush();
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 1);
    assert.equal(d.utterance, undefined);
  } finally { loop.stop(); d.restore(); }
});

test('cumulative local previews stay display-only and final transcription waits for the in-flight snapshot',async()=>{
 const d=device();let loop:LocalSpokenInterview|undefined;try{
 const requests:{clip:Blob;signal:AbortSignal;resolve:(text:string)=>void}[]=[],drafts:string[]=[],clips:Blob[]=[],submissions:string[]=[];
 loop=new LocalSpokenInterview({transcribe:(clip,signal)=>new Promise(resolve=>requests.push({clip,signal,resolve})),draft:text=>drafts.push(text),clip:clip=>clips.push(clip),submit:async text=>{submissions.push(text);return {question:'',turnId:'done',complete:true};},change(){}});
 await loop.start('Question','turn');await d.advance(250);await d.advance(4950);assert.equal(requests.length,0);await d.advance(50);assert.equal(requests.length,1);
 d.recorders[0]!.chunk('more audio');await d.advance(6000);assert.equal(requests.length,1,'only one snapshot request may be in flight');
 requests[0]!.resolve('Provisional answer');await d.flush();assert.equal(loop.state.caption,'Provisional answer');assert.equal(loop.state.speaker,'candidate');assert.match(loop.state.detail,/Provisional/);assert.deepEqual(drafts,[]);assert.deepEqual(clips,[]);assert.deepEqual(submissions,[]);
 await d.advance(50);assert.equal(requests.length,2);assert.ok(requests[1]!.clip.size>requests[0]!.clip.size,'snapshots contain cumulative capture');
 const final=loop.takeThinkingTime();await d.flush();assert.equal(requests.length,2,'stopped clip must await preview completion');
 requests[1]!.resolve('Stale preview after stop');await d.flush();assert.equal(requests.length,3);assert.notEqual(loop.state.caption,'Stale preview after stop');
 requests[2]!.resolve('Final answer');await final;assert.deepEqual(drafts,['Final answer']);assert.equal(clips.length,1);assert.deepEqual(submissions,[]);assert.equal(loop.state.phase,'paused');
 }finally{loop?.stop();d.restore();}
});

test('stop aborts pending preview and suppresses late transcript and preview failures do not end listening',async()=>{
 const d=device();let loop:LocalSpokenInterview|undefined;try{
 let resolve!:(text:string)=>void,signal:AbortSignal|undefined,count=0;
 loop=new LocalSpokenInterview({transcribe:async(_clip,current)=>{count++;if(count===1)throw new Error('partial container unsupported');signal=current;return new Promise(done=>{resolve=done;});},draft(){assert.fail('preview must not draft');},submit:async()=>{assert.fail('preview must not submit');},change(){}});
 await loop.start('Question','turn');await d.advance(5250);assert.equal(loop.state.phase,'listening');assert.match(loop.state.detail,/snapshot/);
 await d.advance(5000);assert.equal(count,2);loop.stop();assert.equal(signal?.aborted,true);resolve('late sensitive text');await d.flush();assert.equal(loop.state.phase,'off');assert.equal(loop.state.caption,'');
 }finally{loop?.stop();d.restore();}
});

test('stop followed by settle waits for aborted preview callback teardown',async()=>{
 const d=device();let loop:LocalSpokenInterview|undefined;try{
 let resolve!:(text:string)=>void,signal:AbortSignal|undefined;
 loop=new LocalSpokenInterview({transcribe:(_clip,current)=>{signal=current;return new Promise(done=>{resolve=done;});},draft(){assert.fail('cancelled preview must not draft');},submit:async()=>{assert.fail('cancelled preview must not submit');},change(){}});
 await loop.start('Question','turn');await d.advance(5250);assert.ok(signal);
 loop.stop();assert.equal(signal!.aborted,true);
 let settled=false;const settling=loop.settle().then(()=>{settled=true;});await d.flush();assert.equal(settled,false,'settle must await callback teardown even after abort dispatch');
 resolve('Stale preview');await settling;assert.equal(settled,true);assert.equal(loop.state.caption,'');assert.equal(loop.state.phase,'off');
 }finally{loop?.stop();d.restore();}
});

test('formatSpeechForPlayback strips markdown symbols and listLocalEnglishVoices deduplicates and removes novelty voices',()=>{
  assert.equal(formatSpeechForPlayback('## Trade-offs\n- **Use** `debounce()` in [MDN](https://mdn.io)\n```js\nlet x=1;\n```'), 'Trade-offs Use debounce() in MDN a code snippet');
  const d=device();try{
    (window.speechSynthesis as any).getVoices=()=>[
      {localService:true,lang:'en-US',name:''},
      {localService:true,lang:'en-US',name:'Zarvox'},
      {localService:true,lang:'en-US',name:'Samantha'},
      {localService:true,lang:'en-US',name:'Samantha'},
      {localService:true,lang:'en-GB',name:'Daniel Enhanced'},
    ];
    assert.deepEqual(listLocalEnglishVoices(),[{name:'Daniel Enhanced',lang:'en-GB'},{name:'Samantha',lang:'en-US'}]);
  }finally{d.restore();}
});

test('spoken repeat request re-reads the current interviewer question without submitting a turn',async()=>{
  const d=device();let loop:LocalSpokenInterview|undefined;try{
    let submissions=0;
    loop=new LocalSpokenInterview({transcribe:async()=>'Could you please repeat the question?',draft(){assert.fail('repeat command must not mutate candidate draft');},submit:async()=>{submissions++;return {question:'',turnId:'t2',complete:true};},change(){}});
    await loop.start('Explain idempotent retries.','turn-1','',1500);
    await d.advance(300);await d.advance(2000);
    assert.equal(submissions,0);
    assert.equal(loop.state.phase,'listening');
    assert.equal(d.utterance.text,'Explain idempotent retries.');
  }finally{loop?.stop();d.restore();}
});
