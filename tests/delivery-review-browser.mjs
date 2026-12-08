import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir} from 'node:fs/promises';

// Actual local API and built UI; injected evaluator, in-memory vault, no providers or hardware.
const port=Number(process.env.DELIVERY_REVIEW_BROWSER_PORT||4364),base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['--import','tsx','tests/text-drill-browser-server.ts'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',TEXT_DRILL_BROWSER_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let logs='',browser,page,headers,failRefresh=false;
server.stdout.on('data',chunk=>logs+=chunk);server.stderr.on('data',chunk=>logs+=chunk);
const wait=async fn=>{let last;for(let i=0;i<150;i++){try{return await fn();}catch(error){last=error;await new Promise(resolve=>setTimeout(resolve,100));}}throw last;};
const api=async(path,method='GET',data)=>{const response=await page.request.fetch(base+path,{method,headers,data});assert.equal(response.status(),200,await response.text());return response.json();};
const button=name=>page.getByRole('button',{name,exact:true});
const errors=[],external=[],media=[],posts=[];
try{
  await wait(async()=>assert.ok(logs.includes('TEXT_DRILL_BROWSER_READY'),logs.slice(-2000)));
  browser=await chromium.launch({channel:'chrome',headless:true});page=await browser.newPage({viewport:{width:320,height:850},serviceWorkers:'block'});page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==base){external.push(url.href);return route.abort();}
    if(url.pathname==='/runtime-config.js')return route.fulfill({contentType:'text/javascript',body:'window.__INTERVIEW_API_BASE__="";'});
    if(url.pathname==='/api/speech'&&req.method()==='GET')return route.fulfill({json:{ready:false,destination:'companion',message:'Text fixture.'}});
    if(/\/speech\/|\/live-voice/.test(url.pathname)){media.push(url.pathname);return route.abort();}
    if(url.pathname==='/api/practice/delivery'&&req.method()==='POST')posts.push(req.postDataJSON());
    if(failRefresh&&req.method()==='GET'&&/^\/api\/(practice$|interviews\/|tasks$|learning-plan$|diagnostics$|learner-evidence$)/.test(url.pathname))return route.fulfill({status:503,json:{error:'Synthetic refresh outage.'}});
    return route.continue();
  });
  await page.routeWebSocket('**/*',socket=>{external.push(socket.url());socket.close();});
  await page.addInitScript(()=>{window.__qaMedia=0;navigator.mediaDevices.getUserMedia=async()=>{window.__qaMedia++;throw new Error('Hardware forbidden.');};speechSynthesis.speak=()=>{window.__qaMedia++;throw new Error('Playback forbidden.');};});
  await page.goto(base);await button('Unlock local workspace').click();
  await wait(async()=>assert.ok(await page.evaluate(()=>sessionStorage.getItem('im-access-token'))));
  headers={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
  const profile=await api('/api/profile');await api('/api/profile','PUT',{...profile,name:'Delivery QA',role:'Backend Engineer',confirmed:true,targetDate:'2027-06-01',weeklyHours:5});
  const round=await api('/api/interviews','POST',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,textDrill:{questionCount:1}}),path=`/api/interviews/${round.id}`,turnId=round.turns[0].id;
  await api(path+'/turn','POST',{turnId,answer:'We restored the service.'});await api(path+'/complete','POST',{});await api(path+'/recap','POST');
  await page.goto(base+'/#/interviews/report/'+round.id);await page.reload();
  await page.getByRole('heading',{name:'Technical interview report',exact:true}).waitFor();
  const delivery=page.locator('.delivery-details');await delivery.locator('summary').click();
  assert.equal(await page.getByRole('region',{name:'Transcript quality review'}).count(),0);assert.equal(posts.length,0);
  await button('Review transcript for structure coaching').click();
  const review=page.getByRole('region',{name:'Transcript quality review'});await review.waitFor();assert.match(await review.innerText(),/We restored the service/);
  const confirm=page.getByRole('checkbox',{name:'This transcript accurately represents my answers.',exact:true});
  assert.equal(await confirm.isChecked(),false);assert.equal(await button('Review answer structure').isDisabled(),true);assert.equal(posts.length,0);
  await button('Leave delivery coaching off').click();assert.equal(await review.count(),0);assert.equal(posts.length,0);
  await button('Review transcript for structure coaching').click();await confirm.check();
  // A correction in another tab makes this exact-source confirmation stale.
  await api('/api/practice/corrections','PUT',{interviewId:round.id,turnId,text:'I restored the service.'});
  const stale=page.waitForResponse(response=>response.url()===base+'/api/practice/delivery'&&response.status()===409);await button('Review answer structure').click();await stale;
  await page.locator('.report-practice-error').filter({hasText:/transcript changed/}).waitFor();assert.equal(await review.count(),0);assert.equal(await delivery.locator('section[aria-label="Delivery observation definitions"]').count(),0);
  await button('Review transcript for structure coaching').click();await review.waitFor();assert.match(await review.innerText(),/I restored the service/);assert.equal(await confirm.isChecked(),false);
  // Reach confirmation using actual keyboard traversal.
  let reached=false;for(let i=0;i<100;i++){await page.keyboard.press('Tab');if(await confirm.evaluate(node=>node===document.activeElement)){reached=true;break;}}assert.ok(reached);await page.keyboard.press('Space');
  const accepted=page.waitForResponse(response=>response.url()===base+'/api/practice/delivery'&&response.status()===200);await button('Review answer structure').click();await accepted;
  await delivery.locator('section[aria-label="Delivery observation definitions"]').waitFor();
  assert.equal(posts.length,2);assert.equal(posts[1].consent,true);assert.equal(posts[1].recognitionQuality,'adequate');assert.notEqual(posts[0].sourceHash,posts[1].sourceHash);
  const before=await api(path);assert.equal(before.turns[0].assessment.status,'not_assessed');
  await button('Hide delivery observations').click();await delivery.locator('section[aria-label="Delivery observation definitions"]').waitFor({state:'hidden'});
  // Start with a scored report and saved recap, then save a correction during an outage.
  const outageRound=await api('/api/interviews','POST',{provider:'codex',round:'technical',mode:'learn',durationMinutes:10,textDrill:{questionCount:1}}),outagePath=`/api/interviews/${outageRound.id}`;
  await api(outagePath+'/turn','POST',{turnId:outageRound.turns[0].id,answer:'I compared the request identifier before updating state.'});await api(outagePath+'/complete','POST',{});await api(outagePath+'/recap','POST');
  await page.goto(base+'/#/interviews/report/'+outageRound.id);await page.reload();await page.getByRole('heading',{name:'Technical interview report',exact:true}).waitFor();
  await page.locator('app-round-report-visuals .score-value').waitFor();
  await page.getByText('Illustrative coaching example',{exact:true}).click();await page.locator('.quick-debrief').getByText('Release the older request last.',{exact:true}).waitFor();
  const transcript=page.locator('.report-transcript');await transcript.locator('summary').first().click();
  await transcript.getByText('Correct a transcription misunderstanding',{exact:true}).click();
  await page.getByRole('textbox',{name:'Corrected wording'}).fill('I verified recovery with a synthetic request.');
  failRefresh=true;
  const saved=page.waitForResponse(response=>response.url()===base+'/api/practice/corrections'&&response.request().method()==='PUT'&&response.status()===200);
  await button('Save transcript correction').click();await saved;
  await page.locator('.report-practice-error').filter({hasText:/Correction saved\. Some details could not be refreshed/}).waitFor();
  assert.match(await transcript.innerText(),/I verified recovery with a synthetic request/);assert.equal(await page.locator('.quick-debrief').getByText('Release the older request last.',{exact:true}).count(),0);
  assert.equal(await page.locator('app-round-report-visuals .score-value').count(),0);
  await page.locator('app-round-report-visuals').getByText('No round score',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await mkdir('output/qa/delivery-review',{recursive:true});await page.screenshot({path:'output/qa/delivery-review/correction-outage-320.png',fullPage:true});
  failRefresh=false;
  const corrected=await api(outagePath);assert.equal(corrected.turns[0].answer,'I verified recovery with a synthetic request.');assert.equal(corrected.turns[0].assessment.status,'not_assessed');assert.equal(corrected.recap,undefined);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(media,[]);assert.equal(await page.evaluate(()=>window.__qaMedia),0);
  console.log('PASS delivery review: explicit off/confirm, keyboard at 320px, current-source rejection, corrected source, hide, saved correction through refresh outage; no provider or hardware.');
}catch(error){console.error(logs.slice(-3000));throw error;}
finally{await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,3000))]);}
