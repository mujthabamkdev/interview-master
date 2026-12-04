import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {chromium} from 'playwright';
const openDetails=async(scope,label)=>{const summary=scope.locator('summary').filter({hasText:label});if(!await summary.evaluate(element=>element.parentElement.open))await summary.click();};

// Real Angular/API integration with a disposable vault and deterministic inference.
// Speech readiness is mocked only to check the selected mode; no microphone is opened.
const port=Number(process.env.P2_PANEL_PORT||4576),base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['--import','tsx','tests/p1-workbench-browser-server.ts'],{env:{...process.env,P1_WORKBENCH_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let browser,logs='';server.stdout.on('data',data=>logs+=data);server.stderr.on('data',data=>logs+=data);
try{
 for(let i=0;;i++){try{assert.equal((await fetch(base+'/api/health')).status,200);break;}catch(error){if(i===100)throw error;await new Promise(resolve=>setTimeout(resolve,100));}}
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050}});page.setDefaultTimeout(12000);
 const errors=[],outside=[],openings=[],turns=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{if(new URL(route.request().url()).origin!==base){outside.push(route.request().url());return route.abort();}return route.fallback();});
 await page.route('**/api/speech',route=>route.fulfill({json:{ready:true,destination:'companion',message:'Deterministic readiness; recording is not exercised.'}}));
 await page.route('**/api/interviews',async route=>{if(route.request().method()==='POST')openings.push(route.request().postDataJSON());return route.continue();});
 await page.route('**/api/interviews/*/turn',async route=>{turns.push(route.request().postDataJSON());return route.continue();});
 await page.addInitScript(()=>{window.panelMicrophoneRequests=0;Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:async()=>{window.panelMicrophoneRequests++;throw new Error('This fixture must not open a real microphone.');}});});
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
 const start=async(stage,speak=false)=>{
  await panel.getByRole('button',{name:'Prepare '+stage,exact:true}).click();await page.getByRole('dialog',{name:'Check your setup',exact:true}).waitFor();await page.getByRole('button',{name:'Back to choices',exact:true}).click();await page.getByRole('dialog',{name:'Choose your practice',exact:true}).waitFor();
  await page.getByRole('radio',{name:speak?'Speak automatically':'Type & review',exact:false}).check();
  await page.getByRole('button',{name:'Check my setup',exact:true}).click();await page.getByRole('button',{name:'Begin AI interview',exact:true}).click();await page.locator('#answer').waitFor({state:speak?'attached':'visible'});
  const bound=(await get('/api/panels/'+panelId)).activeSessionId;assert.ok(bound);assert.equal(new URL(page.url()).hash,'#/interview/'+bound);
  return bound;
 };
 const finish=async(id,answer)=>{
  await page.locator('#answer').fill(answer);
  const submitted=page.waitForResponse(response=>response.url()===base+'/api/interviews/'+id+'/turn'&&response.request().method()==='POST');
  await page.getByRole('button',{name:'Send answer',exact:true}).click();const response=await submitted;assert.equal(response.status(),200,await response.text());
  await page.getByRole('button',{name:'End round',exact:true}).click();await page.getByRole('heading',{name:'Round complete',exact:true}).waitFor();
  await page.getByRole('button',{name:'Back to interviews',exact:true}).click();await page.waitForURL('**/#/interviews/report/'+id);await page.locator('.transcript-card').waitFor();
  assert.equal((await get('/api/interviews/'+id)).status,'completed');
 };
 const handoff=async(id,count)=>{
  await nav();await panel.getByRole('combobox',{name:'Completed session',exact:true}).selectOption(id);
  await panel.getByLabel('Fatigue (your report, 0–10)',{exact:true}).fill(count===1?'8':'2');await panel.getByLabel('Time management reflection',{exact:true}).fill('I reserved time for stage '+count+'.');
  await panel.getByRole('button',{name:'Save handoff',exact:true}).click();
  if(count<4)await panel.getByText('Completed '+count+' / 4 stages',{exact:true}).waitFor();
  const current=await get('/api/panels/'+panelId);assert.equal(current.completedStages.length,count);assert.equal(current.activeSessionId,undefined);assert.equal(current.completedStages[count-1].sessionId,id);return current;
 };

 const screening=await start('Screening',true);
 assert.equal(await page.getByRole('group',{name:'Answer method'}).getByRole('button',{name:'Speak automatically',exact:true}).getAttribute('aria-pressed'),'true','Starting a bound panel interview preserves the selected Speak answer mode.');
 await page.getByRole('button',{name:'Start local spoken mode',exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.panelMicrophoneRequests),0,'Choosing Speak does not open microphone capture.');
 await page.getByRole('group',{name:'Answer method'}).getByRole('button',{name:'Type & review',exact:true}).click();
 assert.equal(openings[0].panelId,panelId);const first=await get('/api/interviews/'+screening);assert.equal(first.settings.stage,'screen');assert.equal(first.settings.pressure,'timeboxed');
 await finish(screening,'I explain the ownership boundary and reserve time for clarification.');
 await nav();await panel.getByRole('button',{name:'Open completed Screening',exact:true}).click();await page.waitForURL('**/#/interviews/report/'+screening);
 await handoff(screening,1);await openDetails(panel,'Screening handoff');await panel.getByText('I reserved time for stage 1.',{exact:true}).waitFor();

 const behavioral=await start('Behavioral');assert.notEqual(behavioral,screening);
 await page.locator('#answer').fill('Preserved behavioral-stage draft.');
 const paused=page.waitForResponse(response=>response.url()===base+'/api/interviews/'+behavioral+'/save-progress'&&response.request().method()==='POST');
 await page.getByRole('button',{name:'Pause & save',exact:true}).click();assert.equal((await paused).status(),200);await page.locator('.app-shell').waitFor();assert.equal(new URL(page.url()).hash,'#/interviews/panels','Pausing a panel stage returns to its workspace, not a new setup.');await nav();
 const openingsBeforeResume=openings.length;
 await panel.getByRole('button',{name:'Resume Behavioral',exact:true}).click();await page.getByRole('group',{name:'Answer method'}).getByRole('button',{name:'Type & review',exact:true}).click();await page.locator('#answer').waitFor();assert.equal(new URL(page.url()).hash,'#/interview/'+behavioral);assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.');assert.equal(openings.length,openingsBeforeResume,'Resuming the bound stage does not create another interview.');
 await page.reload();await page.getByRole('group',{name:'Answer method'}).getByRole('button',{name:'Type & review',exact:true}).click();await page.locator('#answer').waitFor();assert.equal(await page.locator('#answer').inputValue(),'Preserved behavioral-stage draft.','The bound stage and its saved draft survive reload.');
 await finish(behavioral,'I owned the rollout decision and explained its tradeoff.');await handoff(behavioral,2);
 const technical=await start('Technical');await finish(technical,'I use a bounded queue and verify the retry boundary.');await handoff(technical,3);
 const workSample=await start('Work sample');await finish(workSample,'I explain the saved revision boundary before changing the implementation.');await handoff(workSample,4);
 const completed=expansion.locator('article.saved-work').filter({has:page.getByRole('heading',{name:'Continuous browser panel — Completed',exact:true})});
 await completed.getByText('Completed 4 / 4 stages',{exact:true}).waitFor();await completed.locator('.panel-debrief').waitFor();
 const record=await get('/api/panels/'+panelId);assert.equal(record.status,'completed');assert.equal(record.debrief.reflections.length,4);assert.ok(record.debrief.issues.some(issue=>issue.includes('candidate reported high fatigue')));assert.equal(new Set(record.completedStages.map(stage=>stage.sessionId)).size,4);
 assert.equal(openings.length,4);assert.equal(turns.length,4);assert.equal(await page.evaluate(()=>window.panelMicrophoneRequests),0);assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
 console.log('P2 live panel browser passed: four bound stages, selected Speak preserved without capture, source report reopening, explicit handoffs, next-stage start, draft pause/resume/reload without duplicate opening, and final debrief. Deterministic local fixture only; no real microphone or model-quality claim.');
}catch(error){console.error(logs.slice(-2000));throw error;}
finally{await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);}
