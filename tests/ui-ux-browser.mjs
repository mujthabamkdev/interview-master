import { piperVoices, nativeVoices } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, writeFile} from 'node:fs/promises';

// Synthetic in-memory fixture only; no real inference or hardware capture.
const port=Number(process.env.UI_UX_PORT||4352), base='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['--import','tsx','tests/browser-server.ts'],{env:{...process.env,SMOKE_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let logs='',browser,page;
server.stdout.on('data',data=>logs+=data);server.stderr.on('data',data=>logs+=data);
const errors=[],external=[],observations=[],contrastIssues=[],openings=[];
const wait=async(fn,timeout=14000)=>{const start=Date.now();let last;while(Date.now()-start<timeout){try{return await fn();}catch(error){last=error;await new Promise(resolve=>setTimeout(resolve,80));}}throw last||new Error('Timed out');};
const button=(name)=>page.getByRole('button',{name,exact:true});
const checkService=async()=>{const details=page.locator('.service-connection-details');if(!await details.evaluate(element=>element.open))await details.locator(':scope > summary').click();await button('Check connection').click();};
const settings=async(name)=>{if(await button('Open navigation').isVisible()){await button('Open navigation').click();await page.locator('.sidebar').getByRole('button',{name:'Settings',exact:true}).click();}else await page.locator('.sidebar').getByRole('button',{name:'Settings',exact:true}).click();await page.locator('.settings-tabs').getByRole('button',{name,exact:true}).click();};
const capture=async(name)=>{
 await page.evaluate(async()=>{
  // A live room can keep animating; screenshot settling must not wait for it forever.
  await Promise.race([
   (async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const transitions=document.getAnimations({subtree:true}).filter(animation=>animation.playState==='running'&&typeof animation.transitionProperty==='string'&&Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.allSettled(transitions.map(animation=>animation.finished));
   })(),
   new Promise(resolve=>setTimeout(resolve,1000)),
  ]);
 });
 await page.screenshot({path:'output/simple-experience/existing-ux/'+name+'.png',fullPage:true});
 const result=await page.evaluate(()=>{
  const rgba=value=>{const m=value.match(/rgba?\(([^)]+)\)/);if(!m)return [0,0,0,1];const parts=m[1].split(/[, /]+/).filter(Boolean).map(Number);return [parts[0],parts[1],parts[2],parts[3]??1];};
  const composite=(top,bottom)=>{const a=top[3],out=a+bottom[3]*(1-a);return out?[0,1,2].map(i=>(top[i]*a+bottom[i]*bottom[3]*(1-a))/out).concat(out):[0,0,0,0];};
  const luminance=color=>{const c=color.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4});return .2126*c[0]+.7152*c[1]+.0722*c[2]};
  const contrast=(a,b)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05)};
  const issues=[];
  const nodes=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  let node;
  while((node=nodes.nextNode())){
   if(!node.nodeValue.trim())continue;
   const parent=node.parentElement;
   if(!parent||parent.closest('script,style,svg,[aria-hidden="true"],:disabled'))continue;
   const range=document.createRange();
   range.selectNodeContents(node);
   const rects=[...range.getClientRects()];
   const rect=rects.find(rect=>rect.width&&rect.height&&rect.right>0&&rect.left<innerWidth&&rect.bottom>0&&rect.top<innerHeight);
   if(!rect)continue;
   const chain=[];
   for(let el=parent;el;el=el.parentElement){
    const style=getComputedStyle(el);
    if(style.visibility==='hidden'||style.display==='none')break;
    chain.push({el,style});
   }
   if(!chain.length)continue;
   let bg=[255,255,255,1];
   const layers=document.elementsFromPoint(Math.max(0,Math.min(innerWidth-1,rect.left+rect.width/2)),Math.max(0,Math.min(innerHeight-1,rect.top+rect.height/2)));
   if(!layers.length||(!parent.contains(layers[0])&&!layers[0].contains(parent)))continue;
   for(const layer of layers.reverse()){
    const color=rgba(getComputedStyle(layer).backgroundColor);
    if(color[3])bg=composite(color,bg);
   }
   const style=chain[0].style;
   let fg=rgba(style.color);
   let opacity=1;
   for(let current=parent;current;current=current.parentElement)opacity*=Number(getComputedStyle(current).opacity||1);
   if(!opacity)continue;
   fg[3]*=opacity;
   fg=composite(fg,bg);
   const ratio=contrast(fg,bg);
   const fontSize=parseFloat(style.fontSize)||16;
   const large=fontSize>=24||(fontSize>=18.67&&Number(style.fontWeight)>=700);
   if(ratio<(large?3:4.5)){
    const text=node.nodeValue.trim().replace(/\s+/g,' ');
    issues.push({text:text.slice(0,100),selector:parent.tagName.toLowerCase()+(parent.classList.length?'.'+[...parent.classList].join('.'):''),foreground:style.color,background:`rgb(${bg[0].toFixed(0)} ${bg[1].toFixed(0)} ${bg[2].toFixed(0)})`,ratio:Number(ratio.toFixed(2)),fontSize:style.fontSize,backgroundResolution:'hit-tested layers from back to front; gradients and background images are not sampled'});
   }
  }
  return {metrics:{width:innerWidth,height:innerHeight,pageHeight:document.documentElement.scrollHeight,overflow:document.documentElement.scrollWidth>innerWidth+1,visibleControls:[...document.querySelectorAll('input,select,textarea')].filter(el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden').length},issues};
 });
 assert.equal(result.metrics.overflow,false,name+': no horizontal overflow');
 contrastIssues.push(...result.issues.map(issue=>({view:name,...issue})));
 observations.push({name,...result.metrics});
};
const token=()=>page.evaluate(()=>sessionStorage.getItem('im-access-token'));
const api=async(path)=>{const response=await page.request.get(base+path,{headers:{Authorization:'Bearer '+await token()}});assert.equal(response.status(),200,path);return response.json();};
try {
 await wait(async()=>assert.equal((await fetch(base+'/api/health')).status,200));
 browser=await chromium.launch({channel:'chrome',headless:true});page=await browser.newPage({viewport:{width:1440,height:1000},timezoneId:'Asia/Kuala_Lumpur'});page.setDefaultTimeout(14000);
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{if(new URL(route.request().url()).origin===base)return route.continue();external.push(route.request().url());return route.abort();});
 await page.route(base+'/api/interviews',async route=>{if(route.request().method()==='POST')openings.push(route.request().postDataJSON());return route.fallback();});
 await page.route(base+'/api/speech',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ready:false,destination:'companion',playback:'piper',voices:piperVoices,defaultVoiceId:'lessac',capabilities:{native:{state:'unavailable',reason:'Synthetic guided fixture'},transcription:{state:'ready',reason:'Synthetic local readiness'},playback:{state:'ready',engine:'piper',reason:'Synthetic local readiness'}}})}));
 await page.addInitScript(()=>{window.__mediaRequests=0;navigator.mediaDevices.getUserMedia=async()=>{window.__mediaRequests++;throw new Error('Hardware capture disabled in UI fixture');};});
 await mkdir('output/simple-experience/existing-ux',{recursive:true});
 await page.goto(base);await button('Unlock local workspace').click();await page.locator('.sidebar .settings-link').click();await page.getByRole('heading',{name:'Your profile',exact:true}).waitFor();
 assert.equal(await page.locator('.staged-profile input,.staged-profile select,.staged-profile textarea').count(),4,'Only four required profile values are initially exposed');
 assert.equal(await page.locator('.sidebar nav button').count(),4,'Four primary destinations');
 await capture('profile-desktop');
 await page.locator('input[name=name]').fill('Redesign Candidate');await page.locator('input[name=role]').fill('Product engineer');await page.locator('input[name=hours]').fill('5');
 await page.locator('input[name=target]').fill('2027-01-20');await page.locator('[data-im-control=calendar-toggle]').click();await page.getByRole('dialog',{name:'Interview date calendar'}).waitFor();
 await page.locator('.im-calendar [data-date="2027-01-20"]').focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('Enter');assert.equal(await page.locator('input[name=target]').inputValue(),'2027-01-21','Calendar keyboard selection preserves a date-only value in Kuala Lumpur');
 await button('Experience, CV & practice schedule').click();await page.locator('input[name=experience]').fill('Three years building web products');
 const companyGroup=page.getByRole('group',{name:'Company type',exact:true});
 const productBtn=companyGroup.getByRole('button',{name:'Product company',exact:true});await productBtn.click();assert.equal(await productBtn.getAttribute('aria-pressed'),'true','Button selection updates company type');
 const bankBtn=companyGroup.getByRole('button',{name:'Bank',exact:true});await bankBtn.click();assert.equal(await bankBtn.getAttribute('aria-pressed'),'true','Button selection supports switching company type');
 for(const day of await page.locator('.day-choices button[aria-pressed="true"]').all())await day.click();
 await page.getByRole('button',{name:'Monday',exact:true}).click();await page.getByRole('button',{name:'Wednesday',exact:true}).click();
 await page.locator('.settings-tabs').getByRole('button',{name:'AI & voice',exact:true}).click();await checkService();await page.locator('.connection-status').getByText('Connected',{exact:true}).waitFor();assert.equal(await page.locator('.connections-page .auth-panel').count(),0,'Signed-in account status card is omitted');await capture('ai-voice-settings');
 await button('Guided voice').click();await page.locator('#voice-provider').waitFor();await capture('guided-settings');
 await page.setViewportSize({width:320,height:850});await capture('guided-settings-mobile');
 await button('Live voice').click();await capture('live-settings-mobile');await page.setViewportSize({width:1440,height:1000});await button('Interview AI').click();
 await page.locator('.settings-tabs').getByRole('button',{name:'Your profile',exact:true}).click();assert.equal(await page.locator('input[name=name]').inputValue(),'Redesign Candidate','Refresh during provider setup retains unsaved profile');assert.equal(await bankBtn.getAttribute('aria-pressed'),'true');
 await button('Save profile').click();await page.getByRole('heading',{name:'Ready for your next interview?',exact:true}).waitFor();
 assert.equal(new URL(page.url()).pathname,'/today');
 const profile=await api('/api/profile');assert.deepEqual(profile.studyDays,[1,3]);assert.equal(profile.targetDate,'2027-01-21');assert.equal(profile.confirmed,true);
 await settings('Your profile');await page.getByRole('button',{name:'Friday',exact:true}).click();await page.locator('.settings-tabs').getByRole('button',{name:'AI & voice',exact:true}).click();await checkService();await page.locator('.settings-tabs').getByRole('button',{name:'Your profile',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Friday',exact:true}).getAttribute('aria-pressed'),'true','A day-only profile edit survives connection refresh');await button('Save profile').click();await page.getByRole('heading',{name:'Ready for your next interview?',exact:true}).waitFor();
 await capture('today-desktop');
 // Feature destinations remain visible and support direct URLs, reload and browser history.
 await page.locator('.sidebar nav').getByRole('button',{name:'Interviews',exact:true}).click();
 const interviewNav=page.getByRole('navigation',{name:'Interview sections'});
 const assertInterviewNavRow=async()=>{
  const boxes=await Promise.all(['Sessions','Practice rounds','Panel interviews'].map(name=>interviewNav.getByRole('button',{name,exact:true}).boundingBox()));
  const width=page.viewportSize().width;
  for(const box of boxes)assert.ok(box&&box.width>0&&box.height>=44&&box.x>=0&&box.x+box.width<=width+1,'Interview destinations remain visible, viewport-contained and at least 44px high');
  for(let index=1;index<boxes.length;index++){
   const previous=boxes[index-1],current=boxes[index];
   assert.ok(current.y>=previous.y-1&&(current.y>=previous.y+previous.height-1||current.x>=previous.x+previous.width-1),'Interview destinations keep reading order without overlapping');
  }
  if(width>=768)assert.ok(boxes.every(box=>Math.abs(box.y-boxes[0].y)<=1),'Desktop interview destinations share one horizontal row');
 };
 await assertInterviewNavRow();
 assert.equal(await interviewNav.getByRole('button',{name:'Sessions',exact:true}).getAttribute('aria-current'),'page');
 await page.getByRole('heading',{name:'Previous sessions',exact:true}).waitFor();
 assert.equal(await page.locator('.round-card').count(),0,'Sessions has its own focused view');
 await interviewNav.getByRole('button',{name:'Practice rounds',exact:true}).click();await page.locator('.round-card').first().waitFor();assert.equal(new URL(page.url()).pathname,'/interviews/rounds');
 await interviewNav.getByRole('button',{name:'Panel interviews',exact:true}).click();await page.getByRole('heading',{name:'Panel rehearsal',exact:true}).waitFor();assert.equal(new URL(page.url()).pathname,'/interviews/panels');
 await page.reload();await page.getByRole('heading',{name:'Panel rehearsal',exact:true}).waitFor();assert.equal(await interviewNav.getByRole('button',{name:'Panel interviews',exact:true}).getAttribute('aria-current'),'page');
 await page.goBack();await page.locator('.round-card').first().waitFor();assert.equal(new URL(page.url()).pathname,'/interviews/rounds');await page.goForward();await page.getByRole('heading',{name:'Panel rehearsal',exact:true}).waitFor();
 for(const width of [390,320]){await page.setViewportSize({width,height:844});await capture('panels-'+width);await assertInterviewNavRow();for(const name of ['Sessions','Practice rounds','Panel interviews'])assert.equal(await interviewNav.getByRole('button',{name,exact:true}).isVisible(),true);}
 await page.setViewportSize({width:1440,height:1000});
 await page.locator('.sidebar nav').getByRole('button',{name:'Learning',exact:true}).click();await button('Interview toolkit').click();await page.getByRole('heading',{name:'Progress overview',exact:true}).waitFor();assert.equal(await page.locator('.toolkit-tools').getAttribute('open'),null,'Toolkit opens on progress rather than entry forms');assert.equal(await page.locator('.story-form').count(),0,'Manual story entry is not shown on the overview');
 await button('Update with the AI tutor').click();await page.locator('#coach-message').waitFor();assert.match(await page.locator('#coach-message').inputValue(),/update my interview preparation/i);await button('Interview toolkit').click();await page.getByRole('heading',{name:'Progress overview',exact:true}).waitFor();await page.locator('.toolkit-tools > summary').click();
 const toolNav=page.getByRole('navigation',{name:'Interview tools'});
 for(const [name,tool,heading] of [['Stories','stories','Your behavioral story bank'],['Communication','communication','English communication rehearsal'],['Reflections','reflection','After your real interview'],['Review requests','shared','Review shared material']]){
  await toolNav.getByRole('button',{name:new RegExp('^'+name)}).click();await page.getByRole('heading',{name:heading,exact:true}).waitFor();assert.equal(new URL(page.url()).pathname + new URL(page.url()).search,'/learning/toolkit?tool='+tool);assert.equal(await toolNav.getByRole('button',{name:new RegExp('^'+name)}).getAttribute('aria-current'),'page');
 }
 await page.reload();await page.getByRole('heading',{name:'Review shared material',exact:true}).waitFor();await page.goBack();await page.getByRole('heading',{name:'After your real interview',exact:true}).waitFor();await page.goForward();await page.getByRole('heading',{name:'Review shared material',exact:true}).waitFor();
 // Unsaved form drafts survive visiting the story bank and another toolkit destination.
 for(const [name,label,draft] of [['Reflections','My next goal','Reflection draft to keep'],['Communication','Reviewed transcript','Communication draft to keep'],['Review requests','Review reference','Review-reference draft to keep']]){
  await toolNav.getByRole('button',{name:new RegExp('^'+name)}).click();
  if(name==='Communication'){const turns=page.getByRole('group',{name:'Answered turn',exact:true}).locator('button');if(await turns.count())await turns.first().click();}
  const field=page.getByLabel(label,{exact:true});
  await field.fill(draft);await toolNav.getByRole('button',{name:/^Stories\b/}).click();await page.getByRole('heading',{name:'Your behavioral story bank',exact:true}).waitFor();await toolNav.getByRole('button',{name:new RegExp('^'+name)}).click();assert.equal(await field.inputValue(),draft,name+' draft survives the story bank');
 }
 for(const width of [390,320]){await page.setViewportSize({width,height:844});await capture('toolkit-'+width);for(const name of ['Stories','Communication','Reflections','Review requests'])assert.equal(await toolNav.getByRole('button',{name:new RegExp('^'+name)}).isVisible(),true);}
 await page.setViewportSize({width:1440,height:1000});
 await page.locator('.sidebar nav').getByRole('button',{name:'Learning',exact:true}).click();await page.getByRole('button',{name:'My practice',exact:true}).click();assert.equal(await page.locator('.coach-panel').count(),0,'Tutor does not displace practice');
 await button('Ask tutor').click();await page.locator('#coach-message').fill('Keep this tutor draft while I browse.');await button('Library').click();assert.equal(await page.locator('.coach-panel').count(),0);await page.locator('.curriculum-card').first().waitFor();await capture('library-desktop');
 await button('Ask tutor').click();assert.equal(await page.locator('#coach-message').inputValue(),'Keep this tutor draft while I browse.');
 await page.goBack();await wait(()=>assert.equal(new URL(page.url()).pathname,'/learning/library'));await page.reload();await button('Library').waitFor();await page.locator('.curriculum-card').first().waitFor();
 await page.locator('.curriculum-card').first().click();await page.locator('.exercise-workbench').waitFor();assert.ok(new URL(page.url()).pathname === '/learning/practice' && new URL(page.url()).search.startsWith('?task='));await page.locator('.explanation-label textarea').fill('A draft that remains while I ask for help.');await button('Ask tutor').click();await button('My practice').click();assert.equal(await page.locator('.explanation-label textarea').inputValue(),'A draft that remains while I ask for help.');
 await button('Close exercise').click();assert.equal(await page.locator('.exercise-workbench').count(),0);await page.goBack();await page.locator('.exercise-workbench').waitFor();assert.equal(await page.locator('.explanation-label textarea').inputValue(),'A draft that remains while I ask for help.');await page.goForward();await wait(async()=>assert.equal(await page.locator('.exercise-workbench').count(),0,'Forward to the queue closes the editor without losing the cached draft'));
 await page.locator('.sidebar nav').getByRole('button',{name:'Today',exact:true}).click();await button('Start an interview').click();await page.route('**/api/speech',r=>r.fulfill({json:{ready:true,destination:'companion',playback:'piper',voices:piperVoices,defaultVoiceId:'lessac',capabilities:{native:{state:'unavailable',reason:'Synthetic'},transcription:{state:'ready',reason:'Synthetic'},playback:{state:'ready',engine:'piper',reason:'Synthetic'}}}}));await page.getByRole('button',{name:'Refresh service readiness',exact:true}).click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();
 await page.getByRole('radio',{name:/^Guided voice/}).check();await page.locator('.readiness-summary').getByText(/Guided voice ready/).waitFor();assert.equal(await page.locator('.readiness-summary').getByText(/Guided voice ready/).count(),1,'Synthetic guided voice readiness is shown.');assert.equal(await button('Start interview').isDisabled(),false,'Ready guided dependencies and an eligible fixture voice allow starting.');assert.equal(await page.evaluate(()=>window.__mediaRequests),0,'Setup never requests a device implicitly');
 // A stopped but installed local engine should warm only after Start, then open once.
 let warmRequests=0, polls=0, attempts=0;
 const localSpeech=route=>route.fulfill({json:{ready:true,destination:'companion',playback:'piper',voices:piperVoices,capabilities:{native:{state:!warmRequests?'unavailable':warmRequests===1||++polls<2?'warming':'ready',voices:nativeVoices,defaultVoiceId:'NATF1'},transcription:{state:'ready'},playback:{state:'ready'}}}});
 const warm=route=>{warmRequests++;return route.fulfill({status:202,json:{ok:true}});};
 const nativeStart=route=>{if(route.request().method()!=='POST')return route.fallback();assert.equal(route.request().postDataJSON().liveVoice,true);attempts++;return route.fulfill({status:503,json:{error:'Synthetic call stopped'}});};
 await page.route(base+'/api/speech',localSpeech);await page.route(base+'/api/speech/live-voice/retry',warm);await page.route(base+'/api/interviews',nativeStart);
 await button('Refresh service readiness').click();await page.getByText('Starts on demand on this Mac').waitFor();
 await page.getByRole('radio',{name:/^Live voice/}).check();assert.equal(warmRequests,0);
 await button('Start interview').click();await wait(()=>assert.equal(warmRequests,1));await button('Cancel startup').click();
 await button('Start interview').waitFor();assert.equal(attempts,0,'Cancelling a warm-up creates no interview');
 await button('Start interview').click();await button('Cancel startup').waitFor();await page.locator('.setup-footer [role=alert]').waitFor();
 assert.equal(warmRequests,2);assert.equal(attempts,1);assert.equal(await page.evaluate(()=>window.__mediaRequests),0);
 await page.unroute(base+'/api/speech',localSpeech);await page.unroute(base+'/api/speech/live-voice/retry',warm);await page.unroute(base+'/api/interviews',nativeStart);
 await button('Switch to guided voice').click();await button('Change voice').click();await page.locator('#voice-provider').waitFor();await button('Return to interview setup').click();
 await page.locator('#settings-provider').getByRole('button',{name:/Claude Code/}).click();await page.locator('.setup-footer').getByRole('button',{name:'AI settings'}).waitFor();await page.locator('#settings-provider').getByRole('button',{name:/Codex/}).click();
 const target=page.locator('.setup-target');
 assert.equal(await target.evaluate(el=>el.open),false,'Optional target settings start collapsed');
 await target.locator(':scope > summary').click();
 await button('Create packet').click();
 await target.locator('.question-coverage > summary').waitFor();
 assert.equal(await button('Show matching questions').isEnabled(),true,'The on-demand catalog has results');
 await button('Cancel packet edit').click();
 assert.equal(await target.evaluate(el=>el.open),true,'Cancelling a draft keeps the target controls available');
 await target.locator(':scope > summary').click();
 await button('Interview options').click();await page.getByRole('heading',{name:'Choose your practice',exact:true}).waitFor();assert.equal(await page.getByRole('radio',{name:/Guided practice/}).isChecked(),true,'First round recommends guided practice');assert.equal(await page.getByRole('group',{name:'Answer method'}).count(),0,'There is no answer-mode choice in voice-first setup.');
 const round=page.locator('.round-select');await round.getByRole('button',{name:/Leading an engineering team/}).click();await page.getByRole('radio',{name:/Strict mock/}).check();await page.locator('.advanced-setup > summary').click();
 const stage=page.locator('.interviewer-settings').getByRole('group',{name:'Interview stage',exact:true});assert.equal(await stage.getByRole('button',{name:'Behavioral',exact:true}).getAttribute('aria-pressed'),'true');await stage.getByRole('button',{name:'Work sample discussion',exact:true}).click();assert.equal(await page.locator('.interviewer-settings').getByRole('group',{name:'Attach saved work sample',exact:true}).count(),1,'Advanced options expose the saved work sample attachment when that stage is selected.');assert.equal(await page.locator('.interviewer-settings').getByText(/Save a code, diagram or written artifact/).count(),1,'Work sample setup explains how to create an attachable revision.');await stage.getByRole('button',{name:'Behavioral',exact:true}).click();await page.locator('.interviewer-settings').getByRole('group',{name:'Time pressure',exact:true}).getByRole('button',{name:'Timeboxed',exact:true}).click();
 assert.equal(await page.locator('.harness-select select').count(),0,'Provider choice is only in Settings');await button('Continue').click();await button('AI settings').click();await page.locator('#settings-provider').getByRole('button',{name:/Claude Code/}).click();await button('Return to interview setup').click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();assert.equal(await button('Start interview').count(),0,'An unready AI gives an actionable repair instead of a disabled Start.');assert.equal(await button('AI settings').isEnabled(),true);await button('AI settings').click();
 await page.locator('#settings-provider').getByRole('button',{name:/Codex/}).click();await button('Check selected AI').click();await page.locator('.provider-result').getByText('Codex · CLI available',{exact:true}).waitFor();const providerSetup=page.locator('.provider-setup');await providerSetup.locator('summary').click();const setupGuidance=await providerSetup.innerText();assert.match(setupGuidance,/does not send a model request or validate credentials, model access, or quota/i,'Provider readiness is clearly scoped to local availability');assert.match(setupGuidance,/Antigravity IDE sign-in is separate from Codex CLI sign-in/i,'Separate provider sign-ins are explicit');await button('Return to interview setup').click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();assert.equal(await button('Start interview').isDisabled(),false,'Provider repair returns to the saved setup.');
 await button('Interview options').click();await page.getByRole('heading',{name:'Choose your practice',exact:true}).waitFor();assert.equal(await round.getByRole('button',{name:/Leading an engineering team/}).getAttribute('aria-pressed'),'true','Setup repair retains the selected round.');assert.equal(await page.getByRole('radio',{name:/Strict mock/}).isChecked(),true,'Setup repair retains strict mode.');await page.locator('.advanced-setup > summary').click();await page.getByRole('radio',{name:/Guided practice/}).check();await page.locator('.interviewer-settings').getByRole('group',{name:'Time pressure',exact:true}).getByRole('button',{name:'Relaxed',exact:true}).click();
 await button('Continue').click();await page.getByRole('heading',{name:'Check your setup',exact:true}).waitFor();await capture('setup-desktop');
 const desktopStart=await button('Start interview').boundingBox();
 assert.ok(desktopStart && desktopStart.y >= 0 && desktopStart.y + desktopStart.height <= 1000, 'Start is visible before optional checks');
 await page.setViewportSize({width:390,height:844});await capture('setup-mobile');const startBox=await button('Start interview').boundingBox();assert.ok(startBox&&startBox.y>=0&&startBox.y+startBox.height<=844,'Setup primary action stays in the mobile viewport');await page.setViewportSize({width:1440,height:1000});assert.equal(await page.evaluate(()=>window.__mediaRequests),0,'Local readiness checks never request microphone access');await button('Start interview').click();await page.locator('#answer').waitFor({state:'visible'});await page.locator('.speech-error[role=alert]').waitFor();
 assert.equal(await page.locator('.app-shell').count(),0,'Interview has its own page');assert.ok(new URL(page.url()).pathname.startsWith('/interview/'));const interviewId=new URL(page.url()).pathname.split('/').at(-1);const started=await api('/api/interviews/'+interviewId);assert.equal(started.mode,'learn');assert.equal(started.settings.stage,'behavioral','Round options retain their stage binding');assert.equal(started.settings.pressure,'relaxed','Advanced options retain time pressure');assert.equal(openings.length,1,'Exactly one interview is created');assert.equal(openings[0].provider,'codex');
 assert.equal(await page.locator('.answer-mode-tabs').count(),0,'Interview does not present a mode selector');await page.locator('#answer').fill('Saved draft with my actual decision and its trade-off.');await capture('interview-desktop');
 for(const width of [390,320]){await page.setViewportSize({width,height:844});await capture('interview-'+width);for(const name of ['Send typed answer','Pause interview','End interview']){const box=await button(name).boundingBox();assert.ok(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=844,name+' remains in viewport at '+width+': '+JSON.stringify({box,dock:await page.locator('.interview-dock').evaluate(el=>({rect:el.getBoundingClientRect().toJSON(),clientHeight:el.clientHeight,scrollHeight:el.scrollHeight,scrollTop:el.scrollTop,overflow:getComputedStyle(el).overflow})),viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollY})),buttonCount:await page.getByRole('button',{name,exact:true}).count()}));assert.ok(box.height>=44,name+' has a 44px comfort target');}}
 await page.setViewportSize({width:1440,height:1000});const draft='Saved draft with my actual decision and its trade-off.';const paused=page.waitForResponse(response=>response.url()===base+'/api/interviews/'+interviewId+'/save-progress'&&response.request().method()==='POST');await button('Pause interview').click();assert.equal((await paused).status(),200);assert.equal(new URL(page.url()).pathname,'/interview/'+interviewId,'Pause saves in the interview room.');await button('Resume interview').waitFor();
 await page.reload();await page.locator('#answer').waitFor({state:'visible'});assert.equal(await page.locator('#answer').inputValue(),draft,'The saved typed draft survives reload.');
 await page.goBack();await button('Resume interview').waitFor();assert.equal(new URL(page.url()).pathname,'/interview/'+interviewId,'Browser Back saves the draft and keeps the active interview available for explicit resume.');await button('Resume interview').waitFor();assert.equal(await page.locator('#answer').inputValue(),draft);
 await button('Resume interview').click();await page.locator('#answer').waitFor({state:'visible'});await page.locator('.speech-error[role=alert]').waitFor();assert.equal(await page.locator('#answer').inputValue(),draft,'Resume preserves the saved typed draft.');await page.reload();await page.locator('#answer').waitFor({state:'visible'});assert.equal(await page.locator('#answer').inputValue(),draft,'Reloading the restored room keeps the draft.');assert.equal(openings.length,1,'Resume and reload do not create duplicate interviews.');
 await page.locator('#answer').fill('I cancelled stale requests and verified the latest response won.');await button('Send typed answer').click();await page.getByRole('heading',{name:'What failure case would you test first?',exact:true}).waitFor();await button('End interview').click();await page.getByRole('dialog',{name:'End this interview?',exact:true}).waitFor();await button('Save session').click();await page.getByRole('heading',{name:'Round complete',exact:true}).waitFor();
 const report=page.locator('.debrief-content');
 await report.getByRole('heading',{name:'Work on next',exact:true}).waitFor();
 const quote=await report.locator('.priority-correction q').innerText();
 assert.ok(quote.length);
 const dashboard=report.getByRole('region',{name:'Round results at a glance'});
 await dashboard.waitFor();
 assert.equal(await report.locator('.round-score').count(),1);
 assert.ok((await report.locator('.priority-correction').boundingBox()).y < (await dashboard.boundingBox()).y, 'Supported correction leads the saved score and answer dashboard');
 assert.equal(await report.locator('.report-transcript').evaluate(el=>el.open),false);
 await capture('report-desktop');
 await dashboard.locator('.answer-chart button').first().click();
 await report.locator('.report-transcript[open] .selected-evidence:focus').waitFor();
 assert.equal(await report.getByRole('button',{name:'Your answers',exact:true}).getAttribute('aria-current'),'location');
 await report.locator('.priority-correction').getByRole('button',{name:'Practise this correction',exact:true}).click();if(!await page.locator('#coach-message').count())await button('Voice isn’t working').click();await page.locator('#coach-message').waitFor();assert.ok((await page.locator('#coach-message').inputValue()).includes(quote),'Redo uses the exact saved source quote');await button('Return to source report').click();await page.locator('.transcript-card').waitFor();assert.ok(new URL(page.url()).pathname.includes('/interviews/report/'));await page.reload();await page.locator('.transcript-card').waitFor();await page.getByText('More report tools',{exact:true}).click();await page.locator('app-expansion[data-area],app-expansion .expansion[data-area=report]').first().waitFor();
  const savedReport=page.locator('.transcript-card');
  const example='Make the older request finish last. Check that the screen still shows the newer result.';
  await savedReport.locator('.debrief-example > summary').click();
  await savedReport.getByRole('button',{name:'Get example answer',exact:true}).click();
  await savedReport.getByText(example,{exact:true}).waitFor();
  await savedReport.getByText('Say how you would verify the fix.',{exact:true}).waitFor();
  await page.reload();
  await savedReport.locator('.debrief-example > summary').click();
  await savedReport.getByText(example,{exact:true}).waitFor();
  await page.setViewportSize({width:320,height:760});
  await capture('report-320');
  await savedReport.getByRole('button',{name:'Review / correct transcript',exact:true}).click();
  await savedReport.locator('.transcript-correction[open] textarea').waitFor();
  await page.setViewportSize({width:1440,height:960});
 await page.locator('.sidebar nav').getByRole('button',{name:'Progress',exact:true}).click();await page.getByRole('heading',{name:'Competency evidence',exact:true}).waitFor();const evidenceOrder=await page.evaluate(()=>({evidence:document.querySelector('.evidence-overview').getBoundingClientRect().top,activity:document.querySelector('.metric-grid').getBoundingClientRect().top}));assert.ok(evidenceOrder.evidence<evidenceOrder.activity);
 await settings('Privacy & backups');await page.getByRole('heading',{name:'Back up your data',exact:true}).waitFor();await capture('privacy-settings');assert.equal(await page.locator('.measurement-settings').getAttribute('open'),null,'Optional tracking starts collapsed');await button('Delete my data and sign out').waitFor();await page.locator('.settings-tabs').getByRole('button',{name:'Troubleshooting',exact:true}).click();await page.locator('.expansion[data-area=diagnostics]').waitFor();
 for(const width of [390,320]){await page.setViewportSize({width,height:844});await page.locator('.settings-tabs').getByRole('button',{name:'Your profile',exact:true}).click();await capture('profile-'+width);await page.locator('[data-im-control=calendar-toggle]').click();const popup=await page.locator('.im-calendar').boundingBox();assert.ok(popup&&popup.x>=0&&popup.x+popup.width<=width+1,'Calendar fits '+width);await page.keyboard.press('Escape');}
 // Local sign-out must clear the exact provider session even if its lazy bundle fails.
 await page.setViewportSize({width:1440,height:1000});
 await page.route(base+'/api/config',async route=>{const response=await route.fetch();const config=await response.json();config.supabase={url:'https://ui-fixture.supabase.invalid',anonKey:'sb_publishable_fixture'};await route.fulfill({json:config});});
 await settings('AI & voice');await checkService();await page.locator('.connection-status').getByText('Connected',{exact:true}).waitFor();assert.equal(await page.locator('.connections-page .auth-panel').count(),0,'Signed-in account status card is omitted');
 await page.evaluate(()=>{sessionStorage.setItem('sb-ui-fixture-auth-token','synthetic-session');sessionStorage.setItem('sb-ui-fixture-auth-token-code-verifier','synthetic-verifier');sessionStorage.setItem('sb-ui-fixture-auth-token-flow-abc-code-verifier','synthetic-flow');sessionStorage.setItem('unrelated-fixture-preference','keep');});
 let blockedAuthChunks=0;await page.route('**/chunk-*.js',route=>{blockedAuthChunks++;return route.abort('failed');});await button('Sign out of local workspace').click();await page.getByRole('heading',{name:'Sign in to continue',exact:true}).waitFor();await wait(()=>assert.ok(blockedAuthChunks>0,'The uncached optional authentication bundle failed to load'));
 assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('sb-ui-fixture-auth-token'))),false,'Sign-out clears provider session and verifier keys even when its bundle fails');assert.equal(await page.evaluate(()=>sessionStorage.getItem('unrelated-fixture-preference')),'keep','Other storage is untouched');assert.equal(await token(),null);
 assert.equal(await page.evaluate(()=>window.__mediaRequests),0,'No hardware request was made');assert.deepEqual(external,[],'No external requests');assert.deepEqual(errors,[],'No runtime errors');
 await writeFile('output/simple-experience/existing-ux/verification.json',JSON.stringify({passed:true,viewports:[1440,390,320],timezone:'Asia/Kuala_Lumpur',observations,runtimeErrors:errors,externalRequests:external,scope:'Local synthetic browser evidence; not candidate usability, screen-reader or physical-device conformance.'},null,2));
 assert.deepEqual(contrastIssues,[],'Visible text meets the audited size-dependent contrast threshold');
 console.log('UI/UX browser passed: staged profile, dropdown/calendar keyboard, settings draft recovery, tabs/history/deep links, provider repair and voice-first options, typed fallback, mobile dock, pause/resume/reload, evidence-to-redo-to-report, Progress, privacy and visible-text contrast.');
} catch(error){console.error(error);console.error('Fixture:',logs.slice(-1800));if(page){console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-6000));await page.screenshot({path:'output/simple-experience/existing-ux/failure.png',fullPage:true}).catch(()=>{});}process.exitCode=1;}
finally{await browser?.close();server.kill('SIGTERM');await Promise.race([once(server,'exit'),new Promise(resolve=>setTimeout(resolve,2000))]);}
