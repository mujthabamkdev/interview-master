import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { normalizePracticeLanguage, practiceLanguagePreflight, PRACTICE_LANGUAGE_COVERAGE } from '../shared/practice-language.js';
import { registerSpeechRoutes } from '../server/speech.js';

test('normalizes legacy/default and English locales without losing valid unsupported locales', () => {
  for (const value of [undefined, null, '', ' English ']) assert.equal(normalizePracticeLanguage(value), 'en');
  assert.equal(normalizePracticeLanguage('EN-gb'), 'en-GB');
  assert.equal(normalizePracticeLanguage('zh-hant-tw'), 'zh-Hant-TW');
  for (const value of ['en', 'en-GB', 'en-US', 'en-MY']) assert.equal(practiceLanguagePreflight(value).supported, true);
  for (const value of ['fr', 'ms-MY', 'und', 'mul']) {
    const result = practiceLanguagePreflight(value);
    assert.equal(result.supported, false);
    assert.equal(result.stages.evaluation, false);
    assert.deepEqual(result.alternative, { language: 'en', mode: 'text' });
  }
});

test('rejects malformed or mixed selections rather than silently defaulting', () => {
  for (const value of [42, {}, ['en'], 'en_US', 'en,fr', 'English and Malay', 'en--GB']) {
    assert.throws(() => normalizePracticeLanguage(value));
    assert.equal(practiceLanguagePreflight(value).supported, false);
  }
  assert.match(PRACTICE_LANGUAGE_COVERAGE.limits, /Technical terms and code/);
  assert.match(PRACTICE_LANGUAGE_COVERAGE.limits, /code-switch.*unverified/);
  assert.match(PRACTICE_LANGUAGE_COVERAGE.evaluation, /No.*calibration/);
});

test('speech rejects unsupported language before engine checks or audio processing', async () => {
  const app = Fastify();
  let checks = 0;
  await registerSpeechRoutes(app, async () => { checks++; throw new Error('Must not check engine'); });
  try {
    for (const language of ['fr-FR', 'en,ms', 42]) {
      for (const [url, payload] of [['/api/speech/transcribe', { base64: 'YWJj', language }], ['/api/speech/synthesize', { text: 'Hello', language }]] as const) {
        const response = await app.inject({ method: 'POST', url, payload });
        assert.equal(response.statusCode, 400);
        assert.equal(response.json().code, 'UNSUPPORTED_PRACTICE_LANGUAGE');
      }
    }
    assert.equal(checks, 0);
  } finally { await app.close(); }
});

// Execute the component's actual capture methods with local media/speech doubles.
// Selecting class members avoids bootstrapping Angular or loading a provider/browser service.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
const appSource=ts.createSourceFile('app.component.ts',readFileSync(new URL('../src/app/app.component.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const appClass=appSource.statements.find(ts.isClassDeclaration)!;
const captureMembers=new Set(['profileLanguage','interviewLanguage','requireVoiceLanguage','startRecallVoice','toggleRecallMicrophone','startTutorVoice','toggleTutorMicrophone','startIntroductionVoice','toggleIntroductionMicrophone','startSpokenInterview','resumeSpokenInterview','toggleCallMicrophone','toggleNativeThinkingTime','toggleSpeech','toggleLocalSpeech','toggleCoachDictation','synthesizeSpokenText','transcribeSpokenClip','speechZone','spokenLoop','recallSpokenLoop','tutorSpokenLoop','introductionSpokenLoop']);
const captureSource=`class CaptureFixture {${appClass.members.filter(member=>member.name&&captureMembers.has(member.name.getText(appSource))).map(member=>member.getText(appSource)).join('\n')}}`;
class LocalLoop {
  starts=0;resumes=0;pauses=0;
  constructor(readonly options:any){}
  stop(){} async settle(){} async start(){this.starts++;} async resume(){this.resumes++;} async takeThinkingTime(){this.pauses++;}
}
const CaptureFixture=new Function('practiceLanguagePreflight','LocalSpokenInterview','inject','NgZone',ts.transpileModule(captureSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText+';return CaptureFixture;')(practiceLanguagePreflight,LocalLoop,()=>({run:(fn:()=>unknown)=>fn()}),{});
function captureFixture(language='fr-FR') {
  const fixture:any=new CaptureFixture();
  return Object.assign(fixture,{backendProfile:{language,confirmed:false},activeInterviews:[],sessionId:'saved',sessionStage:'live',accessToken:'local-fixture',
    recallCanRecord:true,activeCheck:{id:'check',question:'Question'},recallVoiceState:{active:false,phase:'off'},recallVoiceGeneration:0,checkAnswer:'',
    tutorVoiceState:{active:false,phase:'off'},tutorVoiceGeneration:0,coachInput:'',view:'Learning',learningTab:'tutor',selectedProviderReady:true,
    introductionVoiceState:{active:false,phase:'off'},introductionVoiceGeneration:0,introductionInput:'',
    spokenState:{active:false,phase:'off'},spokenStartGeneration:0,speechGeneration:0,coachSpeechGeneration:0,liveCallState:{phase:'off'},
    readbackVoice:{stop(){}},voicePreview:{stop(){}},stopTutorVoice(){},stopCoachDictation(){},stopIntroductionVoice(){},stopDebriefSpeech(){},stopSpeechInputForPlayback(){},
    applySpeechStatus(){},requireSpeechReady(){},errorText:(error:Error)=>error.message,request:async()=>({ready:true}),dictationPreviewPending:Promise.resolve(),
    localSpeechReady:true,localSpeechDestination:'companion',selectedCharacterVoice:{engine:'piper',id:'local-english'},localVoiceReady:true,
    speechZone:{run:(fn:()=>unknown)=>fn(),runOutsideAngular:(fn:()=>unknown)=>fn()}});
}

test('unsupported current language blocks every non-interview start/resume before capture or requests',async()=>{
  for(const [method,errorField] of [['startRecallVoice','recallVoiceError'],['startTutorVoice','tutorVoiceError'],['startIntroductionVoice','introductionVoiceError'],['toggleCoachDictation','coachSpeechError']] as const){
    const app=captureFixture();let requests=0;app.request=async()=>{requests++;throw new Error('Unexpected speech request');};
    await app[method]();assert.match(app[errorField],/fr-FR practice is unsupported/,method);assert.equal(requests,0,method);
  }
  for(const [method,state,loop,errorField] of [['toggleRecallMicrophone','recallVoiceState','recallSpokenLoop','recallVoiceError'],['toggleTutorMicrophone','tutorVoiceState','tutorSpokenLoop','tutorVoiceError'],['toggleIntroductionMicrophone','introductionVoiceState','introductionSpokenLoop','introductionVoiceError']] as const){
    const app=captureFixture();app[state]={active:true,phase:'paused'};await app[method]();assert.equal(app[loop].resumes,0,method);assert.match(app[errorField],/unsupported/);
    app[state].phase='listening';await app[method]();assert.equal(app[loop].pauses,1,'Stopping existing capture remains available');
  }
});

test('saved round language takes precedence over later profile changes, including legacy snapshot and default',async()=>{
  const app=captureFixture('fr-FR');
  app.activeInterviews=[{id:'saved',practiceLanguage:{locale:'en-GB'},profileSnapshot:{language:'fr'}}];assert.equal(app.interviewLanguage.language,'en-GB');
  app.backendProfile.language='ms';assert.equal(app.interviewLanguage.supported,true);
  app.activeInterviews=[{id:'saved',profileSnapshot:{language:'en-MY'}}];assert.equal(app.interviewLanguage.language,'en-MY');
  app.activeInterviews=[];app.lastSession={id:'saved',practiceLanguage:{locale:'en-US'},profileSnapshot:{language:'fr'}};assert.equal(app.interviewLanguage.language,'en-US');
  app.lastSession={id:'saved',profileSnapshot:{}};assert.equal(app.interviewLanguage.language,'en');
  app.backendProfile.language='en';app.activeInterviews=[{id:'saved',practiceLanguage:{locale:'fr-FR'},profileSnapshot:{language:'en'}}];
  for(const method of ['startSpokenInterview','resumeSpokenInterview','toggleSpeech','toggleLocalSpeech']){await app[method]();assert.match(app.speechError,/fr-FR practice is unsupported/,method);}
  assert.equal(app.spokenLoop.starts,0);assert.equal(app.spokenLoop.resumes,0);
});

test('language restrictions never block stopping existing dictation or muting a native call',async()=>{
  const app=captureFixture();app.activeInterviews=[{id:'saved',profileSnapshot:{language:'fr'}}];let stops=0;
  app.audioRecorder={state:'recording',stop(){stops++;}};await app.toggleSpeech();await app.toggleLocalSpeech();assert.equal(stops,2);
  app.coachDictating=true;app.stopCoachDictation=()=>stops++;await app.toggleCoachDictation();assert.equal(stops,3);
  app.liveCallState={phase:'connected',muted:false};app.liveCall={toggleMute(){stops++;}};await app.toggleCallMicrophone();assert.equal(stops,4);
  app.liveCallState.muted=true;await app.toggleCallMicrophone();assert.equal(stops,4,'Unsupported native unmute is blocked');
});

test('locale change while speech readiness is pending blocks microphone acquisition',async()=>{
  const app=captureFixture('en');app.sessionStage='closed';app.request=async()=>{app.backendProfile.language='fr';return {ready:true};};
  const priorNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');let acquisitions=0;
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{acquisitions++;throw new Error('Hardware forbidden');}}}});
  try{await app.startTutorVoice();assert.equal(acquisitions,0);assert.match(app.tutorVoiceError,/fr practice is unsupported/);}
  finally{if(priorNavigator)Object.defineProperty(globalThis,'navigator',priorNavigator);else Reflect.deleteProperty(globalThis,'navigator');}
});

test('speech callbacks send the effective profile or frozen round locale without invoking engines',async()=>{
  const app=captureFixture('en-MY'),requests:any[]=[];app.activeInterviews=[{id:'saved',practiceLanguage:{locale:'en-GB'},profileSnapshot:{language:'fr'}}];
  app.request=async(path:string,init:RequestInit)=>{requests.push({path,body:JSON.parse(String(init.body))});return path.endsWith('transcribe')?{text:'local fixture'}:new Blob();};
  const priorReader=Object.getOwnPropertyDescriptor(globalThis,'FileReader');
  Object.defineProperty(globalThis,'FileReader',{configurable:true,value:class {result='data:audio/webm;base64,YWJj';onload?:()=>void;readAsDataURL(){this.onload?.();}}});
  try{
    const signal=new AbortController().signal;
    await app.tutorSpokenLoop.options.transcribe(new Blob(['abc']),signal);await app.recallSpokenLoop.options.synthesize('Question',signal);
    app.backendProfile.language='fr';await app.spokenLoop.options.transcribe(new Blob(['abc']),signal);await app.spokenLoop.options.synthesize('Question',signal);
    assert.deepEqual(requests.map(item=>item.body.language),['en-MY','en-MY','en-GB','en-GB']);
    await assert.rejects(app.tutorSpokenLoop.options.transcribe(new Blob(['abc']),signal),/fr practice is unsupported/);assert.equal(requests.length,4);
    app.selectedCharacterVoice={engine:'browser'};await assert.rejects(app.synthesizeSpokenText('Question',signal),/unsupported/,'Browser voice also observes the locale guard');
  }finally{if(priorReader)Object.defineProperty(globalThis,'FileReader',priorReader);else Reflect.deleteProperty(globalThis,'FileReader');}
});

test('guided saved round still acquires capture with its frozen English locale after profile changes',async()=>{
  const app=captureFixture('fr');app.activeInterviews=[{id:'saved',practiceLanguage:{locale:'en-GB'},profileSnapshot:{language:'en'}}];
  const priorNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');let acquisitions=0,stops=0;
  const stream={getTracks:()=>[{stop(){stops++;}}]};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{acquisitions++;return stream;}}}});
  try{await app.startSpokenInterview();assert.equal(acquisitions,1);assert.equal(app.spokenLoop.starts,1);assert.equal(stops,0);assert.equal(app.speechError,'');}
  finally{if(priorNavigator)Object.defineProperty(globalThis,'navigator',priorNavigator);else Reflect.deleteProperty(globalThis,'navigator');}
});

test('late microphone grant is stopped if the current practice locale becomes unsupported',async()=>{
  const app=captureFixture('en');app.sessionStage='closed';
  const priorNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');let stops=0;
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia:async()=>{app.backendProfile.language='fr';return {getTracks:()=>[{stop(){stops++;}}]};}}}});
  try{await app.startTutorVoice();assert.equal(stops,1);assert.equal(app.tutorSpokenLoop.starts,0);assert.match(app.tutorVoiceError,/fr practice is unsupported/);}
  finally{if(priorNavigator)Object.defineProperty(globalThis,'navigator',priorNavigator);else Reflect.deleteProperty(globalThis,'navigator');}
});
