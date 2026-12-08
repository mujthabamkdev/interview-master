import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const path='src/app/app.component.ts';
const source=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);
const component=source.statements.find(ts.isClassDeclaration)!;
function method(name:string,args='') {
  const member=component.members.find(item=>item.name?.getText(source)===name) as ts.MethodDeclaration;
  return vm.runInNewContext(ts.transpile(`(async function(${args}) ${member.body!.getText(source)})`,{target:ts.ScriptTarget.ES2022}),{
    AbortController, document:{activeElement:null}, navigator:{userActivation:{hasBeenActive:false}},
    setTimeout:()=>0,setInterval:()=>0,clearInterval:()=>{},
  });
}
const start=method('startSession','typingRecovery=false');
const resume=method('resumeInterview','raw');
const open=method('openSession','round');
function fixture(overrides:Record<string,unknown>={}) {
  const state:any={
    sessionBusy:false,sessionStage:'prepare',sessionStartGeneration:0,accessToken:'fixture',
    useNativeVoice:true,quickTextDrill:false,questionMode:'adaptive',beginBlocker:'',nativeCandidatePauseMs:6000,
    selectedRound:{duration:10},interviewSettings:{},harness:'fixture',panelId:'',qualityJourney:undefined,
    rehearsal:{discard(){}},roundType:()=> 'technical',roundForType:()=>({}),routeToken:()=> '#/today',
    typeForRound:()=> 'technical',nativeVoiceEligible:true,errorText:(error:Error)=>error.message,
    ...overrides,
  };
  return new Proxy(state,{get:(target,key)=>key in target?target[key]:()=>{}});
}
test('only native starts send the selected pause; text, guided and typing recovery omit it',async()=>{
  for(const overrides of [{},{useNativeVoice:false},{useNativeVoice:false,quickTextDrill:true,textDrillQuestionCount:5},{sessionError:'Voice failed',selectedProviderReady:true}]) {
    let payload:any;
    const recovery=!!overrides.sessionError;
    const state=fixture({...overrides,selectedPacket:null,selectedPacketId:'',packetDraft:null,selectedWorkSampleId:'',request:async(_url:string,options:any)=>{payload=JSON.parse(options.body);throw new Error('Captured locally');}});
    await start.call(state,recovery);
    assert.ok(payload);
    assert.equal(payload.nativeCandidatePauseMs,overrides.useNativeVoice===false||recovery?undefined:6000);
    assert.equal(Object.hasOwn(payload,'nativeCandidatePauseMs'),!(overrides.useNativeVoice===false||recovery));
  }
});
test('resume restores each saved preset and defaults legacy rounds, replacing previous preference',async()=>{
  for(const saved of [undefined,1440,3000,6000]) {
    const state=fixture();
    await resume.call(state,{id:'round',liveVoice:true,round:'technical',turns:[],nativeCandidatePauseMs:saved});
    assert.equal(state.nativeCandidatePauseMs,saved??1440);
  }
});
test('opening a new round resets a previous longer pause',async()=>{
  const state=fixture();
  await open.call(state,{id:'technical',duration:10});
  assert.equal(state.nativeCandidatePauseMs,1440);
});
test('native setup alone advertises pause selection, freezes startup and shows a read-only room value',()=>{
  const html=readFileSync('src/app/app.component.html','utf8');
  const section=html.match(/<section \*ngIf="useNativeVoice"[^>]*aria-label="Live voice pause preference">([\s\S]*?)<\/section>/)![1];
  assert.match(section,/\[disabled\]="sessionBusy"/);
  for(const value of [1440,3000,6000])assert.ok(section.includes(`[ngValue]="${value}"`));
  assert.match(section,/Incomplete answers may wait longer/);
  assert.match(section,/Thinking time remains available/);
  assert.match(html,/<div \*ngIf="useNativeVoice"><dt>Pause before interviewer responds<\/dt>/);
  assert.match(html,/<p \*ngIf="sessionLiveVoice" class="field-note">Pause before interviewer responds: {{ nativeCandidatePauseLabel }}/);
  assert.equal((html.match(/\[\(ngModel\)\]="nativeCandidatePauseMs"/g)||[]).length,1);
});
