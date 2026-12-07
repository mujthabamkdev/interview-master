import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const port=Number(process.env.MC0607_BROWSER_PORT||4349),base=`http://127.0.0.1:${port}`,output='/private/tmp/mc06-08-review';
const server=spawn(process.execPath,['--import','tsx','tests/mc06-07-browser-server.ts'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',MC0607_BROWSER_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let logs='',browser,page,headers;server.stdout.on('data',value=>logs+=value);server.stderr.on('data',value=>logs+=value);
const wait=async fn=>{let error;for(let i=0;i<150;i++){try{return await fn();}catch(e){error=e;await new Promise(resolve=>setTimeout(resolve,100));}}throw error;};
const button=name=>page.getByRole('button',{name,exact:true});
const nav=name=>page.locator('.sidebar nav').getByRole('button',{name,exact:true}).click();
const api=async path=>{const response=await page.request.get(base+path,{headers});assert.equal(response.status(),200,await response.text());return response.json();};
const snapshot=async name=>{
  const dismiss=page.getByRole('button',{name:'Dismiss notification',exact:true});if(await dismiss.count())await dismiss.click();
  const mobile=page.viewportSize().width<=400;
  if(mobile){const section=page.locator(name.includes('suggestions')?'.coach-suggestions':'.skill-signals');await section.scrollIntoViewIfNeeded();await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));}
  await page.screenshot({path:`${output}/${name}.png`,fullPage:!mobile});
};
const tutor=async()=>{await nav('Learning');await button('Ask tutor').click();if(!await page.locator('#coach-message').count())await page.locator('.coach-panel').getByRole('button',{name:'Voice isn’t working',exact:true}).click();};
const ask=async message=>{await page.locator('#coach-message').fill(message);const response=page.waitForResponse(r=>r.url()===base+'/api/coach'&&r.request().method()==='POST');await button('Send to tutor').click();const result=await response;assert.equal(result.status(),200,await result.text());return result.json();};
try{
  await mkdir(output,{recursive:true});
  await wait(async()=>{if(server.exitCode!==null)throw new Error(logs);assert.equal((await fetch(base+'/api/health')).status,200);});
  browser=await chromium.launch({channel:'chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(15000);
  const errors=[],external=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base){external.push(url.href);return route.abort();}if(url.pathname==='/runtime-config.js')return route.fulfill({contentType:'text/javascript',body:'window.__INTERVIEW_API_BASE__="";'});if(url.pathname==='/api/speech')return route.fulfill({json:{ready:false,destination:'companion',message:'Fixture: no media.'}});return route.continue();});
  await page.routeWebSocket('**/*',socket=>{external.push(socket.url());socket.close();});
  await page.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new Error('Hardware forbidden.');};speechSynthesis.speak=()=>{throw new Error('Speech forbidden.');};});
  await page.goto(base);await button('Unlock local workspace').click();await wait(async()=>assert.ok(await page.evaluate(()=>sessionStorage.getItem('im-access-token'))));
  headers={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
  const original=await api('/api/profile');
  const count=page.locator('.home-progress-stats article').filter({hasText:'Independent competencies'}).locator('strong');
  await snapshot('mc07-home-before');assert.equal(await count.innerText(),'0','A weak assessment must not count as independent competency support.');
  await nav('Progress');await page.locator('.progress-detail > summary').click();
  const patterns=page.locator('.skill-signals');await patterns.waitFor();
  assert.equal(await patterns.getByText('Improving',{exact:true}).count(),0,'Unrelated high scores cannot imply improving ability.');
  assert.equal(await patterns.locator('article').count(),4);
  assert.equal(await patterns.getByText(/0 independent answers/).count(),3);
  assert.equal(await patterns.getByText(/1 independent answers/).count(),1,'One weak independent response is activity, while competency support remains zero.');
  assert.equal(await patterns.getByText('backend.idempotency.v1',{exact:true}).count(),0,'Use a competency title in candidate progress.');
  await snapshot('mc07-progress-desktop');await page.setViewportSize({width:320,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await snapshot('mc07-progress-mobile');await page.setViewportSize({width:1440,height:1000});
  await tutor();
  const negated=await ask('I have never used Rust. I do not want a backend role.');assert.deepEqual(negated.profileSuggestions,{});assert.deepEqual(await api('/api/profile'),original);assert.equal(await page.locator('.coach-suggestions').count(),0);
  const changed='I am targeting a Frontend engineer role. I want to prepare for frontend engineering. My target date is 2027-08-01.';
  const proposed=await ask(changed);assert.equal(proposed.profileSuggestions.role,'Frontend engineer');assert.equal(proposed.profileSuggestions.stack,undefined);assert.equal(proposed.profileSuggestions.employer,undefined);
  const suggestions=page.locator('.coach-suggestions');await suggestions.waitFor();assert.ok((await suggestions.innerText()).includes('Your statement:'));assert.ok((await suggestions.innerText()).includes('2027-08-01'));assert.deepEqual(await api('/api/profile'),original);
  await snapshot('mc06-suggestions-desktop');await page.setViewportSize({width:320,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await snapshot('mc06-suggestions-mobile');await page.setViewportSize({width:1440,height:1000});
  await page.reload();await tutor();await suggestions.waitFor();assert.ok((await suggestions.innerText()).includes('frontend engineering'));assert.deepEqual(await api('/api/profile'),original);
  await button('Apply suggestions to profile draft').click();await page.getByRole('heading',{name:'Your profile',exact:true}).waitFor();assert.equal(await page.getByLabel('Role you want',{exact:true}).inputValue(),'Frontend engineer');assert.deepEqual(await api('/api/profile'),original,'Applying suggestions must leave saved confirmed facts intact.');
  await snapshot('mc06-profile-draft');const saved=page.waitForResponse(r=>r.url()===base+'/api/profile'&&r.request().method()==='PUT');await button('Save profile').click();const result=await (await saved).json();assert.equal(result.confirmed,true);assert.equal(result.role,'Frontend engineer');assert.equal(result.goal,'frontend engineering');assert.equal(result.targetDate,'2027-08-01');assert.equal(result.employer,original.employer);assert.deepEqual(result.projects,original.projects);assert.deepEqual(result.stack,original.stack);
  await tutor();assert.equal(await page.locator('.coach-suggestions').count(),0,'Confirmation clears stale citations.');
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log('MC06–07 browser passed: grounded cited suggestions, explicit confirmation, preserved facts; no false competency count or unrelated trend; desktop and 320px reflow.');
}catch(error){await page?.screenshot({path:`${output}/mc06-07-browser-failure.png`,fullPage:true}).catch(()=>{});console.error(logs.slice(-2000));throw error;}
finally{await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);}
