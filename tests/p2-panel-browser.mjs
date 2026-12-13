import { piperVoices, nativeVoices } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chromium} from 'playwright';
const openDetails=async(scope,label)=>{const summary=scope.locator('summary').filter({hasText:label});if(!await summary.evaluate(element=>element.parentElement.open))await summary.click();};

// Real Angular/API integration with a disposable vault and deterministic inference.
// Microphone permission is denied by the fixture; no audio device or provider is used.
const port=Number(process.env.P2_PANEL_PORT||4576),base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['--import','tsx','tests/p1-workbench-browser-server.ts'],{env:{...process.env,P1_WORKBENCH_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let browser,logs='';server.stdout.on('data',data=>logs+=data);server.stderr.on('data',data=>logs+=data);
try{
 for(let i=0;;i++){try{assert.equal((await fetch(base+'/api/health')).status,200);break;}catch(error){if(i===100)throw error;await new Promise(resolve=>setTimeout(resolve,100));}}
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050}});page.setDefaultTimeout(12000);
 const errors=[],outside=[],openings=[],turns=[];let microphonePermissionRequests=0;page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==base){outside.push(route.request().url());return route.abort();}return route.fallback();});
 await page.route('**/api/speech',route=>route.fulfill({json:{ready:true,destination:'companion',playback:'piper',voices:piperVoices,defaultVoiceId:'lessac',capabilities:{native:{state:'unavailable',reason:'Synthetic'},transcription:{state:'ready',reason:'Synthetic'},playback:{state:'ready',engine:'piper',reason:'Synthetic'}}}}));
 await page.route('**/api/interviews',async route=>{if(route.request().method()==='POST')openings.push(route.request().postDataJSON());return route.continue();});
 await page.route('**/api/interviews/*/turn',async route=>{turns.push(route.request().postDataJSON());return route.continue();});
 await page.exposeFunction('recordPanelMicrophonePermissionRequest',()=>{microphonePermissionRequests++;});
 await page.addInitScript(()=>{Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{await window.recordPanelMicrophonePermissionRequest();throw new DOMException('Permission denied by deterministic fixture.','NotAllowedError');}});});
 await page.goto(base);await page.getByRole('button',{name:'Unlock local workspace',exact:true}).click();await page.getByRole('button',{name:'Open profile',exact:true}).click();
 await page.locator('input[name=name]').fill('Continuous Panel Candidate');await page.locator('input[name=role]').fill('Backend engineer');await page.locator('input[name=target]').fill('2027-06-01');await page.locator('input[name=hours]').fill('5');await page.getByRole('button',{name:'Save profile',exact:true}).click();await page.getByRole('heading',{name:'Ready for your next interview?',exact:true}).waitFor();
 const headers={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
 const get=async path=>{const response=await page.request.get(base+path,{headers});assert.equal(response.status(),200,await response.text());return response.json();};
 const nav=async()=>{await page.locator('.sidebar nav').getByRole('button',{name:'Today',exact:true}).click();await page.locator('.sidebar nav').getByRole('button',{name:'Interviews',exact:true}).click();await page.getByRole('navigation',{name:'Interview sections'}).getByRole('button',{name:'Panel interviews',exact:true}).click();await page.locator('app-expansion .expansion[data-area=interviews]').getByText('Saved work refreshed.',{exact:true}).waitFor();await page.locator('app-expansion .expansion[data-area=interviews]').getByRole('heading',{name:'Panel rehearsal',exact:true}).waitFor();};
 await nav();const expansion=page.locator('app-expansion .expansion[data-area=interviews]');
 await expansion.getByLabel('Panel title',{exact:true}).fill('Continuous browser panel');await expansion.getByRole('button',{name:'Create four-stage rehearsal',exact:true}).click();
 const panel=expansion.locator('article.saved-work').filter({has:page.getByRole('heading',{name:'Continuous browser panel — In progress',exact:true})});
 await panel.getByText('Completed 0 / 4 stages',{exact:true}).waitFor();
 const panelId=(await get('/api/panels')).loops[0].id;
 const start=async(stage,checkOptions=false)=>{
  await panel.getByRole('button',{name:'Prepare '+stage,exact:true}).click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Start interview',exact:true}).isDisabled(),false,'Panel interview can start before microphone permission is requested.');
  if(checkOptions){
   await page.getByRole('button',{name:'Interview options',exact:true}).click();await page.getByRole('heading',{name:'Choose your practice',exact:true}).waitFor();
   await page.locator('.advanced-setup > summary').click();
   assert.equal(await page.locator('.interviewer-settings').getByRole('group',{name:'Interview stage',exact:true}).getByRole('button',{name:stage==='Screening'?'Recruiter screen':stage==='Behavioral'?'Behavioral':stage==='Technical'?'Technical':'Work sample discussion',exact:true}).getAttribute('aria-pressed'),'true','Panel stage is preselected in Interview options.');
   assert.equal(await page.getByRole('group',{name:'Practice mode',exact:true}).locator('input[type=radio]').count(),2,'Only guided and strict practice choices are exposed.');
   await page.getByRole('button',{name:'Continue',exact:true}).click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();
  }
  const microphoneRequestsBeforeStart=microphonePermissionRequests;
  await page.getByRole('button',{name:'Start interview',exact:true}).click();await page.locator('#answer').waitFor({state:'visible'});await page.locator('.speech-error[role=alert]').waitFor();
  assert.equal(await page.locator('#answer').isEnabled(),true,'A microphone permission error leaves the typed answer field enabled.');
  assert.equal(await page.locator('.answer-mode-tabs').count(),0,'Voice-first room has no separate answer-mode selector.');
  assert.equal(microphonePermissionRequests,microphoneRequestsBeforeStart+1,'Each automatic voice start makes one local permission request, denied before any capture.');
  const bound=(await get('/api/panels/'+panelId)).activeSessionId;assert.ok(bound);assert.equal(new URL(page.url()).pathname,'/interview/'+bound);
  return bound;
 };
 const finish=async(id,answer)=>{
  await page.locator('#answer').fill(answer);
  const submitted=page.waitForResponse(response=>response.url()===base+'/api/interviews/'+id+'/turn'&&response.request().method()==='POST');
  await page.getByRole('button',{name:'Send typed answer',exact:true}).click();const response=await submitted;assert.equal(response.status(),200,await response.text());
  await page.getByRole('button',{name:'End interview',exact:true}).click();await page.getByRole('dialog',{name:'End this interview?',exact:true}).waitFor();await page.getByRole('button',{name:'Save session',exact:true}).click();await page.getByRole('heading',{name:'Round complete',exact:true}).waitFor();
  await page.getByRole('button',{name:'Back to interviews',exact:true}).click();await page.waitForURL('**/interviews/report/'+id);await page.locator('.transcript-card').waitFor();
  assert.equal((await get('/api/interviews/'+id)).status,'completed');
 };
 const handoff=async(id,count)=>{
  await nav();await panel.getByRole('group',{name:'Completed session',exact:true}).locator('button.select-card-btn').first().click();
  await panel.getByRole('group',{name:'Fatigue (your report, 0–10)',exact:true}).getByRole('button',{name:count===1?'8':'2',exact:true}).click();await panel.getByLabel('Time management reflection',{exact:true}).fill('I reserved time for stage '+count+'.');
  await panel.getByRole('button',{name:'Save handoff',exact:true}).click();
  if(count<4)await panel.getByText('Completed '+count+' / 4 stages',{exact:true}).waitFor();
  const current=await get('/api/panels/'+panelId);assert.equal(current.completedStages.length,count);assert.equal(current.activeSessionId,undefined);assert.equal(current.completedStages[count-1].sessionId,id);return current;
 };

 const screening=await start('Screening',true);
 assert.equal(openings[0].panelId,panelId);const first=await get('/api/interviews/'+screening);assert.equal(first.settings.stage,'screen');assert.equal(first.settings.pressure,'timeboxed');
 await finish(screening,'I explain the ownership boundary and reserve time for clarification.');
 await nav();await panel.getByRole('button',{name:'Open completed Screening',exact:true}).click();await page.waitForURL('**/interviews/report/'+screening);
 await handoff(screening,1);await openDetails(panel,'Screening handoff');await panel.getByText('I reserved time for stage 1.',{exact:true}).waitFor();

 const behavioral=await start('Behavioral');assert.notEqual(behavioral,screening);
 await page.locator('#answer').fill('Preserved behavioral-stage draft.');
 const paused=page.waitForResponse(response=>response.url()===base+'/api/interviews/'+behavioral+'/save-progress'&&response.request().method()==='POST');
 await page.getByRole('button',{name:'Pause interview',exact:true}).click();assert.equal((await paused).status(),200);assert.equal(new URL(page.url()).pathname,'/interview/'+behavioral,'Pause saves inline without leaving the panel stage.');await page.getByRole('button',{name:'Resume interview',exact:true}).waitFor();
 await page.reload();await page.locator('#answer').waitFor({state:'visible'});assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.','The paused bound-stage draft survives reload.');
 const openingsBeforeResume=openings.length;
 await page.goBack();await page.waitForFunction(()=>document.querySelector('.pause-button')?.textContent?.includes('Resume interview'));assert.equal(new URL(page.url()).pathname,'/interview/'+behavioral,'Browser Back first saves the round and leaves its draft in the room.');assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.');
 const microphoneRequestsBeforeResume=microphonePermissionRequests;await page.getByRole('button',{name:'Resume interview',exact:true}).click();await page.locator('#answer').waitFor({state:'visible'});await page.locator('.speech-error[role=alert]').waitFor();assert.equal(microphonePermissionRequests,microphoneRequestsBeforeResume+1,'Explicit resume makes one denied local permission request.');assert.equal(new URL(page.url()).pathname,'/interview/'+behavioral);assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.');assert.equal(openings.length,openingsBeforeResume,'Resuming the bound stage does not create another interview.');
 await page.reload();await page.locator('#answer').waitFor({state:'visible'});assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.','The bound stage and its saved draft survive reload.');
 await finish(behavioral,'I owned the rollout decision and explained its tradeoff.');await handoff(behavioral,2);
 const technical=await start('Technical');await finish(technical,'I use a bounded queue and verify the retry boundary.');await handoff(technical,3);
 const workSample=await start('Work sample');await finish(workSample,'I explain the saved revision boundary before changing the implementation.');await handoff(workSample,4);
 const completed=expansion.locator('article.saved-work').filter({has:page.getByRole('heading',{name:'Continuous browser panel — Completed',exact:true})});
 await completed.getByText('Completed 4 / 4 stages',{exact:true}).waitFor();await completed.locator('.panel-debrief').waitFor();
 const record=await get('/api/panels/'+panelId);assert.equal(record.status,'completed');assert.equal(record.debrief.reflections.length,4);assert.ok(record.debrief.issues.some(issue=>issue.includes('candidate reported high fatigue')));assert.equal(new Set(record.completedStages.map(stage=>stage.sessionId)).size,4);
 assert.equal(openings.length,4);assert.equal(turns.length,4);assert.equal(microphonePermissionRequests,7,'Four stage starts, two restored rooms and one explicit resume request permission exactly once each.');assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
 console.log('P2 live panel browser passed: four bound voice-first stages, permission-denied typed recovery, source report reopening, explicit handoffs, next-stage start, inline pause/resume, paused browser-Back draft recovery without duplicate opening, and final debrief. Deterministic local fixture only; no real microphone or model-quality claim.');
}catch(error){console.error(logs.slice(-2000));throw error;}
finally{await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);}
