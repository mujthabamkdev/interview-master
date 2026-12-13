import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';

// Run after npm run check. All data, inference, and readiness are local fixtures.
const port = Number(process.env.NEXT_TEN_BROWSER_PORT || 4362);
const base = `http://127.0.0.1:${port}`;
const output = process.env.NEXT_TEN_BROWSER_OUTPUT || '/private/tmp/interview-master-next-ten';
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/huru-browser-server.ts'], {
  env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test', HURU_BROWSER_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser, page, headers, fixture, listError = false, heldList, holdList = false, staleSource = false;
server.stdout.on('data', b => logs += b); server.stderr.on('data', b => logs += b);
const checks = [], external = [], errors = [], mutations = [], reads = [];
const wait = async fn => { let last; for (let i=0;i<120;i++) { try { return await fn(); } catch(e) { last=e; await new Promise(r=>setTimeout(r,100)); } } throw last; };
const button = name => page.getByRole('button', { name, exact: true });
const filterNames = { 'Search saved interviews':'historyQuery', 'Saved role':'historyRole', 'Saved target':'historyTarget', 'Round':'historyRound', 'From date (UTC)':'historyFrom', 'Through date (UTC)':'historyTo', 'Participation':'historyMode', 'Assessment state':'historyAssessment' };
const label = name => page.locator(`[name="${filterNames[name]}"]`);
const api = async path => { const r=await page.request.get(base+path,{headers}); assert.equal(r.status(),200,await r.text()); return r.json(); };
const noOverflow = async name => assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' horizontal overflow');
const emptyDiagnostic = () => ({ goalFingerprint: 'fixture-goal', checks: [], due: [], sessions: [] });
let samples, profile;
const assessment = { status:'assessed', score:33, confidence:'high', strengths:['Names a retry key'], improvements:['Explain the failure assertion.'], evidence:[{quote:'I persist a retry key',observation:'Names the owned retry boundary.'}], nextExercise:'Write the failure assertion.',rubricVersion:'interview-v1' };
const saved = (id, options={}) => ({ ...structuredClone(samples[0]), id, round:'technical', mode:'learn', liveVoice:false, participationMode:'guided', createdAt:'2026-12-01T00:00:00.000Z', profileSnapshot:{...profile,role:'Frozen Backend Engineer',company:'Frozen Company'}, targetPacket:{packet:{name:'Frozen target',overrides:{role:'Frozen Backend Engineer',company:'Frozen Company'}}}, turns:[{id:id+':answer',question:'How would you prevent duplicate requests?',answer:'I persist a retry key before applying the side effect.',at:'2026-12-01T00:00:00.000Z',assessment}, {id:id+':followup',question:'Which failure would you assert?',answer:'I assert the side effect happens once.',at:'2026-12-01T00:00:00.000Z',assessment:{...assessment,evidence:[{quote:'side effect happens once',observation:'Observable assertion'}]}}], ...options });
const load = async (interviews=[], tasks=[], diagnostic=emptyDiagnostic(), path='/today') => {
  fixture={interviews,tasks,diagnostic}; listError=false; staleSource=false;
  await page.goto(base+'/#'+path); await page.reload();
  await wait(async()=>assert.equal(await page.locator('.history-row').count(), path==='/interviews'?interviews.filter(x=>x.status==='completed').length:0));
  await page.locator('nav').first().waitFor();
  if(path==='/today') await page.locator('.today-recommendation').waitFor();
};
try {
  await mkdir(output,{recursive:true}); await wait(()=>assert.ok(logs.includes('HURU_BROWSER_READY'),logs));
  browser=await chromium.launch({channel:'chrome',headless:true});
  page=await browser.newPage({viewport:{width:1280,height:900},reducedMotion:'reduce'}); page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url()), path=url.pathname;
    if(url.origin!==base){external.push(url.href);return route.abort();}
    if(path==='/runtime-config.js')return route.fulfill({contentType:'text/javascript',body:'window.__INTERVIEW_API_BASE__="";'});
    if(path.startsWith('/api/')) {
      if(req.method()==='GET')reads.push(path); else mutations.push({path,method:req.method(),data:req.postData()});
    }
    if(path==='/api/native-labs')return route.fulfill({json:{ready:false,exercises:{},message:'Local fixture: no runner'}});
    if(path==='/api/speech')return route.fulfill({json:{ready:false,destination:'companion',message:'No hardware in local fixture'}});
    if(fixture && req.method()==='GET') {
      if(path==='/api/interviews') {
        if(holdList)await new Promise(resolve=>heldList=resolve);
        return route.fulfill(listError?{status:503,json:{message:'Synthetic saved rounds outage'}}:{json:fixture.interviews});
      }
      if(path.startsWith('/api/interviews/')) {
        const source=fixture.interviews.find(x=>x.id===decodeURIComponent(path.split('/').at(-1)));
        if(staleSource||!source)return route.fulfill({status:404,json:{message:'Saved source no longer available'}});
        return route.fulfill({json:source});
      }
      if(path==='/api/tasks')return route.fulfill({json:fixture.tasks});
      if(path==='/api/diagnostics')return route.fulfill({json:fixture.diagnostic});
      if(path==='/api/learning-plan') { const response=await route.fetch();const plan=await response.json(); delete plan.decisions;return route.fulfill({response,json:plan}); }
    }
    if(fixture && path==='/api/retrieval' && req.method()==='POST')return route.fulfill({json:{id:'new-independent-check',purpose:'retrieval',competencyId:'backend.idempotency.v1',question:'New independent fixture question?',status:'awaiting_answer',requiresIndependent:true,createdAt:new Date().toISOString()}});
    if(fixture && path==='/api/coach' && req.method()==='POST')return route.fulfill({json:{reply:'Synthetic correction discussion.',tasks:[]}});
    return route.continue();
  });
  await page.routeWebSocket('**/*',socket=>{external.push('websocket:'+socket.url());socket.close();});
  await page.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new Error('Hardware forbidden in local fixture');};});
  await page.goto(base); await button('Unlock local workspace').click();
  await wait(async()=>assert.ok(await page.evaluate(()=>sessionStorage.getItem('im-access-token'))));
  headers={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
  samples=await api('/api/interviews');profile=await api('/api/profile');

  const primary=saved('history-primary',{recap:{turnId:'history-primary:answer',quote:'before applying the side effect',strength:'Saved recap strength',gap:'DIFFERENT RECAP GAP',example:'Hypothetical recap example'}}), other=saved('history-other',{round:'hr',profileSnapshot:{...profile,role:'Other saved role',company:'Other Company'},targetPacket:undefined,liveVoice:true,participationMode:'live',createdAt:'2026-11-01T00:00:00.000Z',turns:[]});
  await load([primary,other],[],emptyDiagnostic(),'/interviews');
  assert.equal(await page.locator('.history-row').count(),2);
  await label('Search saved interviews').fill('Frozen target');
  await page.getByRole('group', { name: 'Saved role', exact: true }).getByRole('button', { name: 'Frozen Backend Engineer', exact: true }).click();
  await page.getByRole('group', { name: 'Saved target', exact: true }).getByRole('button', { name: 'Frozen Company · Frozen target', exact: true }).click();
  await page.getByRole('group', { name: 'Round', exact: true }).getByRole('button', { name: 'Technical interview', exact: true }).click();
  await label('From date (UTC)').fill('2026-12-01'); await label('Through date (UTC)').fill('2026-12-01');
  await page.getByRole('group', { name: 'Participation', exact: true }).getByRole('button', { name: 'Guided voice', exact: true }).click();
  await page.getByRole('group', { name: 'Assessment state', exact: true }).getByRole('button', { name: 'Assessed', exact: true }).click();
  assert.equal(await page.locator('.history-row').count(),1); assert.match(await page.locator('.history-row').innerText(),/Frozen Backend Engineer/);
  assert.match(page.url(),/hq=Frozen/); assert.match(page.url(),/hassessment=assessed/);
  await page.locator('.history-row').focus(); await page.locator('.history-row').evaluate(el=>el.scrollIntoView({block:'center'}));
  const scroll=await page.evaluate(()=>scrollY);
  const mutationCount=mutations.length;
  await page.keyboard.press('Enter'); await button('Back to results').waitFor();
  assert.equal(await page.locator('.history-row').count(),0); assert.equal(await label('Search saved interviews').count(),0);
  const answers=page.getByRole('region',{name:'Saved answer results'}).getByRole('button');
  await answers.first().click(); await wait(async()=>assert.match(page.url(),/answer=history-primary/));
  const answerUrl=page.url(); await page.reload(); await button('Back to results').waitFor();
  await wait(async()=>assert.equal(await page.evaluate(()=>document.activeElement?.id),'report-turn-history-primary:answer'));
  assert.equal(page.url(),answerUrl);
  await button('Back to results').click(); await page.locator('#history-result-history-primary').waitFor();
  await wait(async()=>assert.equal(await page.evaluate(()=>document.activeElement?.id),'history-result-history-primary'));
  assert.equal(await label('Search saved interviews').inputValue(),'Frozen target');
  assert.ok(Math.abs(await page.evaluate(()=>scrollY)-scroll)<10,'Back to results restores scroll');
  await page.locator('.history-row').click(); await button('Back to results').waitFor(); await page.goBack();
  await wait(async()=>assert.equal(await page.evaluate(()=>document.activeElement?.id),'history-result-history-primary'));
  assert.equal(await page.getByRole('group',{name:'Saved role',exact:true}).getByRole('button',{name:'Frozen Backend Engineer',exact:true}).getAttribute('aria-pressed'),'true');
  assert.equal(mutations.length,mutationCount,'navigation/reload must not assess or create tasks');
  await label('Search saved interviews').fill('No such frozen target');
  await page.getByRole('heading',{name:'No matching saved rounds',exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'No sessions yet',exact:true}).count(),0);
  await button('Clear filters').click(); assert.equal(await page.locator('.history-row').count(),2);
  await page.goto(base+'/#/interviews?hfrom=2026-02-30&hto=broken&hmode=malformed&hassessment=bad');
  const participation=page.getByRole('group',{name:'Participation',exact:true});
  await participation.waitFor(); assert.equal(await participation.getByRole('button',{name:'All participation',exact:true}).getAttribute('aria-pressed'),'true'); assert.equal(await label('From date (UTC)').inputValue(),'');
  assert.equal(await page.locator('.history-row').count(),2);
  for(const width of [320,390]) { await page.setViewportSize({width,height:900}); await page.addStyleTag({content:'html { font-size:200% !important; }'});await noOverflow('history '+width);await page.screenshot({path:`${output}/history-${width}.png`,fullPage:true}); }
  checks.push('U07 combined frozen snapshot filters; no results/clear/malformed URL; focused report hides results; answer reload; Back and Back to results preserve filters/focus/scroll; navigation is read-only; 320/390px with 200% root text.');

  await page.setViewportSize({width:1280,height:900});
  // Refresh failures preserve loaded rows; retry exposes loading separately from empty.
  listError=true; await button('Today').click();
  // Trigger refresh via stale recommendation recovery.
  staleSource=true; await button('Practise this correction').click(); await button('Refresh Today').waitFor();
  await button('Refresh Today').click();
  await button('Interviews').click(); await button('Retry saved rounds').waitFor();
  assert.equal(await page.locator('.history-row').count(),2); assert.equal(await page.getByRole('heading',{name:'No sessions yet',exact:true}).count(),0);
  listError=false;holdList=true;await button('Retry saved rounds').click();
  await page.getByText('Loading saved rounds…',{exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'No sessions yet',exact:true}).count(),0);holdList=false;heldList();
  await wait(async()=>assert.equal(await page.getByText('Loading saved rounds…',{exact:true}).count(),0));
  await load([],[],emptyDiagnostic(),'/interviews');await page.getByRole('heading',{name:'No sessions yet',exact:true}).waitFor();
  checks.push('U07 saved-load failure preserves loaded work; retry/loading and genuine empty state are distinct.');

  const task={id:'saved-task',title:'Practise the saved cancellation task',skill:'Technical reasoning',instruction:'Explain cancellation and one test.',durationMinutes:15,completed:false,answer:'My retained task draft'};
  const check={id:'due-source-check',competencyId:'backend.idempotency.v1',goalFingerprint:'fixture-goal',status:'assessed',purpose:'retrieval',question:'Source already answered question',answer:'PRIVATE OLD ANSWER',hint:'PRIVATE OLD HINT',createdAt:'2026-11-01T00:00:00Z'};
  const due={goalFingerprint:'fixture-goal',checks:[check],due:[{checkId:check.id,competencyId:check.competencyId}],sessions:[]};
  const active=saved('active-round',{status:'active',mode:'exam',round:'hr',turns:[{id:'current-question',question:'Frozen round current question?',at:'2026-12-01T00:00:00Z'}]});
  await load([active,primary],[task],due);let before=mutations.length;
  assert.match(await page.locator('.today-recommendation').innerText(),/Continue Recruiter & HR screen/);
  assert.match(await page.locator('.today-recommendation').innerText(),/Frozen target · Frozen Backend Engineer · Frozen Company/);
  assert.equal(await page.locator('.today-recommendation blockquote').count(),0);
  assert.equal(await button('Open independent check').count(),0);assert.equal(await button('Practise this correction').count(),0);assert.equal(await button('Open practice').count(),0);
  staleSource=true;await button('Continue round').click();await button('Refresh Today').waitFor();
  assert.match(await page.locator('.home-interview-launch').innerText(),/Saved source no longer available/); assert.equal(mutations.length,before);
  assert.equal(await page.locator('.interview-modal').count(),0);
  checks.push('U08 strict active round wins, names frozen role/target, suppresses learning recommendations; stale source GET 404 leaves work and offers recovery without writes.');
  await load([{...active,textDrill:{targetVersion:'fixture-target-v1',questionCount:1},draft:'Retained frozen round draft'}]);before=mutations.length;await button('Continue round').click();await page.locator('#answer').waitFor();assert.equal(await page.locator('#answer').inputValue(),'Retained frozen round draft');assert.match(page.url(),/interview\/active-round/);assert.equal(mutations.slice(before).filter(x=>x.path==='/api/interviews'||x.path.endsWith('/turn')).length,0);
  checks.push('U08 Continue round opens the same saved question and retained draft without creating an interview.');

  await load([primary],[task],due);before=mutations.length;
  await button('Open independent check').waitFor();assert.doesNotMatch(await page.locator('.today-recommendation').innerText(),/PRIVATE OLD/);assert.equal(mutations.length,before);
  const beforeReads=reads.length;await button('Open independent check').click();await page.locator('#recall-check').waitFor();
  assert.match(await page.locator('#recall-check').innerText(),/New independent fixture question/);
  assert.ok(reads.slice(beforeReads).includes('/api/diagnostics'),'due identity revalidated before launch');
  const retrieval=mutations.slice(before).filter(x=>x.path==='/api/retrieval');assert.equal(retrieval.length,1);assert.equal(JSON.parse(retrieval[0].data).competencyId,check.competencyId);
  assert.doesNotMatch(await page.locator('#recall-check').innerText(),/PRIVATE OLD/);
  checks.push('U08 exact due-source ID is revalidated; explicit action creates one matching independent retrieval and reveals no historical answer/hint.');
  await load([primary],[task],due);before=mutations.length;fixture.diagnostic={...due,due:[{checkId:'different-source-check',competencyId:check.competencyId}]};await button('Open independent check').click();await button('Refresh Today').waitFor();assert.match(await page.locator('.home-interview-launch').innerText(),/no longer due/);assert.equal(mutations.length,before);
  checks.push('U08 changed due-source ID blocks retrieval creation with visible recovery.');

  await load([primary],[task]);before=mutations.length;
  await button('Practise this correction').waitFor();
  assert.match(await page.locator('.today-recommendation').innerText(),/Explain the failure assertion/);
  const correctionUrl=page.url();
  fixture.interviews=[structuredClone(primary)];
  fixture.interviews[0].turns[0].assessment.improvements=['Explain the changed failure boundary.'];
  await button('Practise this correction').click();await button('Refresh Today').waitFor();
  assert.match(await page.locator('.home-interview-launch').innerText(),/feedback has changed/i);
  assert.equal(page.url(),correctionUrl,'changed correction stays on Today');
  assert.equal(mutations.length,before,'same quote with changed finding cannot create or send correction work');
  checks.push('U08 changed correction finding with the same source turn and quote blocks navigation and coach writes, with visible recovery.');

  await load([primary],[task]);before=mutations.length;
  await button('Practise this correction').waitFor();assert.match(await page.locator('.today-recommendation').innerText(),/I persist a retry key/);assert.match(await page.locator('.today-recommendation').innerText(),/Explain the failure assertion/);assert.equal(mutations.length,before);
  await button('Practise this correction').click();await wait(async()=>assert.match(page.url(),/learning/));assert.ok(reads.includes('/api/interviews/history-primary'));
  const prepared=await page.locator('#coach-message').inputValue();assert.match(prepared,/Explain the failure assertion/);assert.match(prepared,/I persist a retry key/);assert.doesNotMatch(prepared,/DIFFERENT RECAP GAP/);
  await button('Send to tutor').click();await wait(()=>assert.equal(mutations.slice(before).filter(x=>x.path==='/api/coach').length,1));
  const sent=JSON.parse(mutations.slice(before).find(x=>x.path==='/api/coach').data).message;assert.equal(sent,prepared);
  checks.push('U08 grounded correction presents exact answer quote and finding, opens source-linked correction only on action.');

  await load([other],[{...task,id:'completed-task',completed:true},task]);before=mutations.length;
  await button('Open practice').waitFor();assert.match(await page.locator('.today-recommendation').innerText(),/saved cancellation task/);assert.equal(mutations.length,before);
  await button('Open practice').click();await wait(async()=>assert.match(page.url(),/task=saved-task/));
  assert.match(await page.getByRole('textbox',{name:'Your answer and reasoning',exact:true}).inputValue(),/retained task draft/);assert.equal(mutations.length,before);
  checks.push('U08 queued unfinished task skips completed work, opens the same saved task and retained draft without creation.');

  await load([]);before=mutations.length;await button('Check where to start').waitFor();await button('Start an interview').waitFor();assert.match(await page.locator('.today-recommendation').innerText(),/Find your next useful challenge/);assert.equal(mutations.length,before);
  for(const width of [320,390]) { await page.setViewportSize({width,height:900});await page.addStyleTag({content:'html {font-size:200% !important;}'});await noOverflow('Today '+width);await page.screenshot({path:`${output}/today-${width}.png`,fullPage:true}); }
  await button('Start an interview').click();await page.locator('.interview-modal').waitFor();assert.equal(mutations.length,before);
  checks.push('U08 diagnostic fallback has explicit interview/diagnostic actions; render and setup create nothing; 320/390px with 200% root text.');

  await page.goto(base+'/#/learning/library');await button('Build a question set / target packet').click();
  const disclosure=page.getByText('Question coverage and review limits',{exact:true});await disclosure.click();
  const coverageText=await page.locator('.question-coverage').innerText();
  assert.match(coverageText,/51 original prompts · 0 domain-reviewed prompts/);
  assert.match(coverageText,/difficulty not calibrated/);
  assert.match(coverageText,/can leave insufficient unseen material/);
  assert.match(coverageText,/variant equivalence is unvalidated/);
  await noOverflow('coverage disclosure');await page.screenshot({path:`${output}/coverage-390.png`,fullPage:true});
  checks.push('Coverage disclosure lists inventory, domain-review limits, unseen-material shortage and uncalibrated difficulty.');
  assert.deepEqual(external,[]);assert.deepEqual(errors,[]);
  await writeFile(output+'/result.json',JSON.stringify({checks,external,errors,limitations:['Synthetic local Chromium only. Enlarged root text is not a full browser zoom/assistive-technology test. Physical devices and real providers not evaluated.']},null,2));console.log(checks.join('\n'));
} catch(error) { if(page){await writeFile(output+'/failure.txt',await page.locator('body').innerText());await page.screenshot({path:output+'/failure.png',fullPage:true});}throw error; }
finally { await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(r=>setTimeout(r,3000))]); }
