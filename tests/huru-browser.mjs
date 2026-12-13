import { nativeVoices } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';

// Run npm run build:web first. Synthetic device/evaluator behavior; no provider/hardware calls.
const port=Number(process.env.HURU_BROWSER_PORT||4353),base=`http://127.0.0.1:${port}`,output='output/qa/huru';
const server=spawn(process.execPath,['--import','tsx','tests/huru-browser-server.ts'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',HURU_BROWSER_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let logs='',browser,page,headers;
server.stdout.on('data',c=>logs+=c);server.stderr.on('data',c=>logs+=c);
const wait=async fn=>{let error;for(let i=0;i<120;i++){try{return await fn();}catch(e){error=e;await new Promise(r=>setTimeout(r,100));}}throw error;};
const button=name=>page.getByRole('button',{name,exact:true});
const api=async(path,method='GET',data)=>{const r=await page.request.fetch(base+path,{method,headers,data});assert.equal(r.status(),200,await r.text());return r.json();};
const body=()=>page.locator('body').innerText();
const overflow=async label=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label+' horizontal overflow');
let nativeState='unsupported',transcription='ready',playback='ready',capabilities=true;
const external=[],audio=[],native=[],errors=[];
const open=async()=>{await page.goto(base+'/#/today');await button('Start an interview').click();await page.locator('.interview-modal').waitFor();};
const choose=async value=>{if(await button('Interview options').isVisible())await button('Interview options').click();await page.locator(`input[name="interview-format"][value="${value}"]`).check();await button('Continue').click();};
const review=()=>page.getByRole('region',{name:'Saved call review'});
try {
 await mkdir(output,{recursive:true});
 await wait(async()=>assert.ok(logs.includes('HURU_BROWSER_READY'),logs.slice(-2000)));
 browser=await chromium.launch({channel:'chrome',headless:true});
 page=await browser.newPage({viewport:{width:320,height:850}});page.setDefaultTimeout(12000);
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!==base){external.push(u.href);return route.abort();}
  if(u.pathname==='/runtime-config.js')return route.fulfill({contentType:'text/javascript',body:'window.__INTERVIEW_API_BASE__ = "";'});
  if(u.pathname==='/api/speech'&&route.request().method()==='GET') {
   const service=state=>({state,reason:`Synthetic service ${state}`,destination:'companion',languages:['en']});
   return route.fulfill({json:{ready:transcription==='ready',destination:'companion',playback:'browser',liveVoice:nativeState==='ready'?'ready':nativeState==='warming'?'warming':'unavailable',message:'Synthetic local readiness',...(capabilities?{capabilities:{version:'voice-capabilities-v1',native:{...service(nativeState),voices:nativeVoices,defaultVoiceId:'NATF1'},transcription:service(transcription),playback:{...service(playback),engine:'browser'}}}:{})}});
  }
  if(u.pathname==='/api/native-labs')return route.fulfill({json:{ready:false,exercises:{},message:'No runner in fixture'}});
  if(u.pathname.includes('live-voice')){native.push(u.pathname);return route.abort();}
  if(/\/speech\//.test(u.pathname)){audio.push(u.pathname);return route.abort();}
  return route.continue();
 });
 await page.routeWebSocket('**/*',socket=>{external.push('websocket:'+socket.url());socket.close();});
 await page.addInitScript(()=>{
  window.__qa={requests:[],tracks:[],held:[],delay:false,denied:false,tones:0,spoken:0};
  navigator.mediaDevices.getUserMedia=async constraints=>{
   const qa=window.__qa;qa.requests.push(constraints);
   if(qa.denied)throw new DOMException('Synthetic denial','NotAllowedError');
   const track={kind:constraints.audio?'audio':'video',stopped:false,stop(){this.stopped=true;}};qa.tracks.push(track);
   const stream={getTracks:()=>[track],getAudioTracks:()=>constraints.audio?[track]:[],getVideoTracks:()=>constraints.video?[track]:[]};
   if(qa.delay)return new Promise(resolve=>qa.held.push(()=>resolve(stream)));
   return stream;
  };
  window.MediaRecorder=class {constructor(stream){this.stream=stream;} static isTypeSupported(){return true;}};
  window.AudioContext=class {state='running';currentTime=0;destination={};resume(){return Promise.resolve();}close(){return Promise.resolve();}createGain(){return {gain:{value:0},connect(){}};}createOscillator(){return {frequency:{value:0},connect(){},start(){window.__qa.tones++;},stop(){this.onended?.();}};}};
  window.AudioWorkletNode=class {};
  speechSynthesis.getVoices=()=>[{name:'Ava (Enhanced)',voiceURI:'fixture-enhanced-ava',lang:'en-US',localService:true}];
  speechSynthesis.speak=()=>{window.__qa.spoken++;throw new Error('Unrequested synthesis');};
  window.SpeechRecognition=window.webkitSpeechRecognition=class {constructor(){throw new Error('Browser recognition forbidden');}};
 });
 await page.goto(base);await button('Unlock local workspace').click();
 await wait(async()=>assert.ok(await page.evaluate(()=>sessionStorage.getItem('im-access-token'))));
 headers={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
 await open();
 // Unsupported, warming, busy and ready remain distinct; legacy/unknown capability fails closed.
 for(const state of ['unsupported','warming','busy','ready']){
  nativeState=state;await button('Refresh service readiness').click();
  await choose('live');
  assert.equal(await button('Start interview').isVisible(),['warming','ready'].includes(state),state+' native eligibility');
  await button('Interview options').click();
  assert.match(await page.locator('label').filter({has:page.locator('input[value="live"]')}).innerText(),({ready:/Ready/,warming:/Warming/,unsupported:/supported Mac/,busy:/another call/})[state]);
  await button('Continue').click();
 }
 capabilities=false;await button('Refresh service readiness').click();await wait(async()=>assert.equal(await button('Start interview').isVisible(),false));capabilities=true;
 nativeState='unsupported';transcription='unavailable';await button('Refresh service readiness').click();await choose('guided');assert.equal(await button('Start interview').isVisible(),false);
 transcription='ready';playback='unavailable';await button('Refresh service readiness').click();assert.equal(await button('Start interview').isVisible(),false);
 playback='ready';await button('Refresh service readiness').click();await wait(async()=>assert.equal(await button('Start interview').isEnabled(),true));
 assert.deepEqual(await page.evaluate(()=>window.__qa.requests),[],'Service checks never request devices');
 assert.equal(await button('Check camera').count(),0,'Camera requires explicit selection');
 await page.locator('.device-checks summary').click();await button('Check microphone').focus();await page.keyboard.press('Enter');
 await wait(async()=>assert.match(await body(),/Microphone permission granted/));
 assert.ok(await page.evaluate(()=>window.__qa.tracks.every(t=>t.stopped)),'Preflight stops microphone tracks');
 await page.evaluate(()=>window.__qa.denied=true);await button('Check microphone').click();await wait(async()=>assert.match(await body(),/Chrome\/Edge.*Firefox.*Safari/));await page.evaluate(()=>window.__qa.denied=false);
 await button('Play speaker tone').click();await button('I heard the tone').click();assert.match(await body(),/You confirmed hearing the tone/);assert.equal(await page.evaluate(()=>window.__qa.tones),1);
 await page.getByRole('checkbox',{name:'Include an optional camera permission check'}).check();await button('Check camera').click();await wait(async()=>assert.match(await body(),/Camera permission and a video track/));assert.ok(await page.evaluate(()=>window.__qa.tracks.every(t=>t.stopped)));
 await overflow('320px preflight');await page.screenshot({path:output+'/preflight-320.png',fullPage:true});
 // Late microphone resolution after switching to intentional text must stop tracks and not update UI.
 await page.evaluate(()=>window.__qa.delay=true);await button('Check microphone').click();await button('Type instead · Quick text drill').click();await page.evaluate(()=>{window.__qa.held.splice(0).forEach(resolve=>resolve());window.__qa.delay=false;});
 await wait(async()=>assert.ok(await page.evaluate(()=>window.__qa.tracks.every(t=>t.stopped))));
 if(await button('Continue').isVisible())await button('Continue').click();
 assert.equal(await button('Check microphone').count(),0);assert.equal(await button('Play speaker tone').count(),0);
 const requests=await page.evaluate(()=>window.__qa.requests.length);
 await button('Start text drill').click();await page.locator('#answer').waitFor();assert.equal(await page.evaluate(()=>window.__qa.requests.length),requests);assert.equal(await page.evaluate(()=>window.__qa.spoken),0);
 await page.locator('#answer').fill('I use a stable retry key and verify duplicate requests.');await button('Send answer').click();await button('Finish text drill').click();await page.getByRole('heading',{name:'Round complete',exact:true}).waitFor();
 assert.deepEqual(native,[],'Unsupported capabilities never enter native startup');assert.deepEqual(audio,[],'Text and preflight never send audio');
 // Real server review routes over a saved native transcript. Transport/audio capture is explicitly synthetic.
 await page.goto(base+'/#/interviews/report/huru-strict');await review().waitFor();await page.getByRole('group',{name:'Review focus',exact:true}).getByRole('button',{name:'Retry and idempotency',exact:true}).click();await button('Review saved transcript').click();await wait(async()=>assert.equal((await api('/api/interviews/huru-strict/review')).postCallReview.status,'pending'));await button('Cancel assessment').click();await wait(async()=>assert.match(await review().innerText(),/Assessment: cancelled/));await api('/qa/control','POST',{release:true});
 await page.goto(base+'/#/interviews/report/huru-native');await review().waitFor();assert.match(await review().innerText(),/no recording saved/);
 await page.getByRole('group',{name:'Review focus',exact:true}).getByRole('button',{name:'Retry and idempotency',exact:true}).click();await button('Review saved transcript').click();await wait(async()=>assert.equal((await api('/api/interviews/huru-native/review')).postCallReview.status,'pending'));
 await button('Refresh review status').click();await wait(async()=>assert.match(await review().innerText(),/Assessment: pending/));
 await page.screenshot({path:output+'/review-pending-320.png',fullPage:true});
 await api('/qa/control','POST',{mode:'fail',release:true});await wait(async()=>assert.equal((await api('/api/interviews/huru-native/review')).postCallReview.status,'failed'));await button('Refresh review status').click();await wait(async()=>assert.match(await review().innerText(),/Assessment: failed/));assert.match(await review().innerText(),/SYNTHETIC_REVIEW_OUTAGE/);
 await api('/qa/control','POST',{mode:'hold'});await button('Retry assessment').click();await wait(async()=>assert.equal((await api('/api/interviews/huru-native/review')).postCallReview.status,'pending'));
 await button('Cancel assessment').click();await wait(async()=>assert.match(await review().innerText(),/Assessment: cancelled/));
 await api('/qa/control','POST',{mode:'complete',release:true});await wait(async()=>assert.equal(await button('Retry assessment').isEnabled(),true));await button('Retry assessment').click();await wait(async()=>assert.match(await review().innerText(),/assessment complete/));
 await page.getByText('Assessment coverage and source turns',{exact:true}).click();const coverage=await review().innerText();assert.match(coverage,/huru-native:main/);assert.match(coverage,/huru-native:followup/);assert.match(coverage,/Excluded huru-native:missing: Missing candidate transcript/);
 const saved=await api('/api/interviews/huru-native');assert.equal(saved.postCallReview.groups.filter(g=>g.status==='assessed').length,2);assert.equal(saved.turns[2].assessment,undefined);
 for(const turn of saved.turns.filter(t=>t.assessment?.status==='assessed'))for(const e of turn.assessment.evidence)assert.ok(turn.answer.includes(e.quote));
 await button('Open targeted correction').first().waitFor();
 await overflow('320px review');await page.screenshot({path:output+'/review-complete-320.png',fullPage:true});
 const counts=await api('/qa/counts');assert.equal(counts.tasks.filter(t=>t.sessionId==='huru-native'&&t.targetObservationId).length,2,'Supported low scores create source-linked correction tasks');assert.equal(counts.observations.filter(o=>o.sourceIds.includes('huru-native')).length,2,'One observation per supported answer');await page.reload();await review().waitFor();assert.match(await review().innerText(),/assessment complete/);await button('Refresh review status').click();assert.equal((await api('/qa/counts')).calls,counts.calls,'Reload/status does not evaluate twice');await api('/api/interviews/huru-native/review','POST',{requestId:'duplicate-complete'});const repeated=await api('/qa/counts');assert.equal(repeated.calls,counts.calls,'Completed review is idempotent');assert.equal(repeated.tasks.length,counts.tasks.length,'No duplicate practice task');assert.equal(repeated.observations.length,counts.observations.length,'No duplicate learner observation');
 await page.setViewportSize({width:390,height:850});await overflow('390px review');await button('Open targeted correction').first().focus();assert.equal(await button('Open targeted correction').first().evaluate(e=>e===document.activeElement),true);await page.keyboard.press('Enter');await wait(async()=>assert.match(await body(),/Targeted correction/));await page.screenshot({path:output+'/correction-390.png',fullPage:true});
 assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
 await writeFile(output+'/evidence.json',JSON.stringify({result:'pass',externalRequests:external,audioRequests:audio,nativeStartupRequests:native,evaluatorCalls:counts.calls,coverage:saved.postCallReview.groups,deviceEvidence:'Mocked getUserMedia, MediaRecorder and AudioContext; no physical hardware checked.',limitations:['Native transport connection/reconnection timers are covered by existing live-call tests, not this saved-transcript fixture.','Speech quality and physical microphone/speaker quality are not tested.']},null,2));
 console.log('Huru browser passed: capability fail-closed and readiness states; guided dependencies; explicit preflight and late cleanup; intentional text without audio; native saved transcript pending/fail/retry/cancel/complete; exact evidence, coverage, linked correction, reload idempotency; 320/390px and keyboard action. Synthetic devices/evaluator; zero external requests.');
} catch(error){await page?.screenshot({path:output+'/failure.png',fullPage:true}).catch(()=>{});console.error(error);console.error('Page:',(await page?.locator('body').innerText().catch(()=>'')??'').slice(-6500));console.error('Fixture:',logs.slice(-2000));process.exitCode=1;}
finally {await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(r=>setTimeout(r,2000))]);}
