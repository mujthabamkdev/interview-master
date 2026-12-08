import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
const visibleHeading=async(scope,label)=>{await scope.getByRole('heading',{name:label,exact:true}).waitFor();};
const base='http://127.0.0.1:4577';const server=spawn(process.execPath,['--import','tsx','tests/p2-reviewer-browser-server.ts'],{stdio:['ignore','pipe','pipe']});let browser,logs='';server.stderr.on('data',data=>logs+=data);
try{
 for(let attempt=0;;attempt++){try{assert.equal((await fetch(base+'/api/health')).status,200);break;}catch(error){if(attempt>100)throw Error(String(error)+logs);await new Promise(resolve=>setTimeout(resolve,100));}}
 browser=await chromium.launch({headless:true});const errors=[];
 async function account(token){const context=await browser.newContext({viewport:{width:1280,height:900}});await context.addInitScript(value=>{sessionStorage.setItem('im-access-token',value);sessionStorage.setItem('im-auth-label',value);},token);await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));await page.goto(base);await page.locator('.sidebar nav').waitFor();return page;}
 const candidate=await account('candidate'),reviewer=await account('reviewer'),stranger=await account('stranger');
 async function nav(page,label){const menu=page.getByRole('button',{name:'Open navigation',exact:true});if(await menu.isVisible()&&await menu.getAttribute('aria-expanded')!=='true')await menu.click();await page.locator('.sidebar nav').getByRole('button',{name:label,exact:true}).click();}
 async function portal(page){await nav(page,'Learning');await page.getByRole('navigation',{name:'Learning activities'}).getByRole('button',{name:'Interview toolkit',exact:true}).click();await page.getByRole('heading',{name:'Progress overview',exact:true}).waitFor();await page.locator('.toolkit-tools > summary').click();await page.getByRole('navigation',{name:'Interview tools'}).getByRole('button',{name:/^Review requests\b/}).click();const section=page.locator('app-expansion .expansion[data-area=learning]');await section.getByText('Saved work refreshed.',{exact:true}).waitFor();await page.getByRole('navigation',{name:'Interview tools'}).getByRole('button',{name:/^Review requests\b/}).click();await visibleHeading(section,'Review shared material');return section;}
 const recipient=await portal(reviewer);await recipient.getByRole('button',{name:'Show my reviewer code',exact:true}).click();const code=await recipient.getByLabel('My reviewer code',{exact:true}).inputValue();assert.match(code,/^[a-f0-9]{64}$/);
  await nav(candidate,'Interviews');await candidate.locator('.history-row').first().click();
  await candidate.getByText('More report tools',{exact:true}).click();
  const owner=candidate.locator('app-expansion .expansion[data-area=report]');await owner.getByText('Saved work refreshed.',{exact:true}).waitFor();await visibleHeading(owner,'Coach or peer review');await owner.getByRole('combobox',{name:'Report',exact:true}).selectOption('fixture-report');await owner.getByLabel('Answer to include',{exact:true}).selectOption('selected-answer');await owner.getByLabel('I consent to creating this selected local packet.').check();await owner.getByRole('button',{name:'Create selected packet',exact:true}).click();await owner.getByRole('heading',{name:'Review packet — local',exact:true}).waitFor();
 await owner.getByLabel('I consent to creating this selected local packet.').check();await owner.getByRole('button',{name:'Create selected packet',exact:true}).click();await owner.getByRole('heading',{name:'Review packet — local',exact:true}).nth(1).waitFor();
 const packets=owner.locator('article.saved-work'),firstPacket=packets.nth(0),secondPacket=packets.nth(1);
 const packetNav=firstPacket.getByRole('navigation',{name:'Packet tools'});
 assert.equal(await packetNav.getByRole('button',{name:'Reviewer access',exact:true}).getAttribute('aria-current'),'page','Reviewer access is the initial packet destination');
 await packetNav.getByRole('button',{name:'Add feedback received elsewhere',exact:true}).click();await firstPacket.getByRole('heading',{name:'Add feedback received elsewhere',exact:true}).waitFor();
 assert.equal(await firstPacket.getByLabel('Recipient reviewer code',{exact:true}).count(),0,'Packet tools show the selected form');
 await firstPacket.getByLabel('Reviewer attribution',{exact:true}).fill('Review source draft');
 await packetNav.getByRole('button',{name:'Reviewer access',exact:true}).click();await visibleHeading(firstPacket,'Reviewer access');
 await packetNav.getByRole('button',{name:'Add feedback received elsewhere',exact:true}).click();assert.equal(await firstPacket.getByLabel('Reviewer attribution',{exact:true}).inputValue(),'Review source draft','Changing packet tools preserves the form draft');
 await packetNav.getByRole('button',{name:'Reviewer access',exact:true}).click();
 await visibleHeading(firstPacket,'Reviewer access');await visibleHeading(secondPacket,'Reviewer access');await secondPacket.getByLabel('Recipient reviewer code',{exact:true}).fill(code);await firstPacket.getByLabel('I consent to this reviewer accessing this selected packet until expiry.').check();assert.equal(await secondPacket.getByLabel('I consent to this reviewer accessing this selected packet until expiry.').isChecked(),false,'Consent remains specific to packet A');assert.equal(await secondPacket.getByRole('button',{name:'Grant reviewer access',exact:true}).isEnabled(),false,'Consent for packet A must not enable a grant for packet B');await firstPacket.getByLabel('I consent to this reviewer accessing this selected packet until expiry.').uncheck();
 await firstPacket.getByLabel('Recipient reviewer code',{exact:true}).fill(code);await firstPacket.getByLabel('Access duration in hours',{exact:true}).fill('24');assert.equal(await firstPacket.getByRole('button',{name:'Grant reviewer access',exact:true}).isEnabled(),false);await firstPacket.getByLabel('I consent to this reviewer accessing this selected packet until expiry.').check();await firstPacket.getByRole('button',{name:'Grant reviewer access',exact:true}).click();const reference=await firstPacket.getByLabel('Review reference',{exact:true}).inputValue();assert.ok(reference);
 await recipient.getByLabel('Review reference',{exact:true}).fill(reference);await recipient.getByRole('button',{name:'Load selected material',exact:true}).click();await recipient.getByRole('heading',{name:'Selected interview answers',exact:true}).waitFor();const material=recipient.locator('section.saved-work');await material.getByText('Selected retry question',{exact:true}).waitFor();assert.match(await material.innerText(),/Selected text <img/);for(const secret of ['PRIVATE CANDIDATE PROFILE','PRIVATE OTHER QUESTION','PRIVATE OTHER ANSWER','Private goal candidate'])assert.ok(!(await recipient.innerText()).includes(secret));assert.equal(await material.locator('img').count(),0);assert.equal(await reviewer.evaluate(()=>window.reviewerInjected),undefined);
 const unauthorized=await portal(stranger);await unauthorized.getByLabel('Review reference',{exact:true}).fill(reference);await unauthorized.getByRole('button',{name:'Load selected material',exact:true}).click();await unauthorized.getByText('Record not found.',{exact:true}).waitFor();assert.equal(await unauthorized.getByRole('heading',{name:'Selected interview answers',exact:true}).count(),0);
 await recipient.getByLabel('Reviewer display name',{exact:true}).fill('Fixture reviewer');await recipient.getByLabel('Rubric comment',{exact:true}).fill('Explain the retry boundary with one concrete failure.');await recipient.getByLabel('I consent to saving this attributed comment for the packet owner.').check();await recipient.getByRole('button',{name:'Submit rubric comment',exact:true}).click();await recipient.getByText('Attributed rubric comment saved.',{exact:true}).waitFor();
 await owner.getByRole('button',{name:'Refresh',exact:true}).click();await owner.getByText('Explain the retry boundary with one concrete failure.',{exact:true}).waitFor();await visibleHeading(firstPacket,'Reviewer access');await firstPacket.getByRole('button',{name:'Show reviewer access',exact:true}).click();await firstPacket.getByRole('button',{name:'Revoke reviewer access',exact:true}).click();await owner.getByText('Reviewer access revoked.',{exact:true}).waitFor();await visibleHeading(owner,'Coach or peer review');await owner.getByLabel('Material to share',{exact:true}).waitFor();
 await recipient.getByLabel('Rubric comment',{exact:true}).fill('This revoked comment must not be saved.');await recipient.getByLabel('I consent to saving this attributed comment for the packet owner.').check();await recipient.getByRole('button',{name:'Submit rubric comment',exact:true}).click();await recipient.getByText('Record not found.',{exact:true}).waitFor();assert.equal(await recipient.getByRole('heading',{name:'Selected interview answers',exact:true}).count(),0);await recipient.getByRole('button',{name:'Load selected material',exact:true}).click();await recipient.getByText('Record not found.',{exact:true}).waitFor();assert.equal(await recipient.getByRole('button',{name:'Submit rubric comment',exact:true}).count(),0);assert.deepEqual(errors,[]);
 // The owner remains on the report workspace after refresh/revocation; exercise exact saved artifact selection there.
 await owner.getByLabel('Material to share',{exact:true}).selectOption('artifact');
 const artifact1=await owner.getByLabel('Saved revision to include',{exact:true}).locator('option').filter({hasText:'Revision 1'}).getAttribute('value');
 const artifact2=await owner.getByLabel('Saved revision to include',{exact:true}).locator('option').filter({hasText:'Revision 2'}).getAttribute('value');
 await owner.getByLabel('Saved revision to include',{exact:true}).selectOption(artifact1);
 const preview=owner.locator('[aria-label="Selected revision preview"]');
 await preview.getByText('Saved revision preview',{exact:true}).waitFor();
 assert.match(await preview.innerText(),/SELECTED ARTIFACT/);assert.match(await preview.innerText(),/Content hash: [a-f0-9]{64}/);
 assert.doesNotMatch(await preview.innerText(),/PRIVATE NEWER REVISION|PRIVATE CHECK DETAILS/);
 await owner.getByLabel('I consent to creating this selected local packet.').check();
 await owner.getByLabel('Saved revision to include',{exact:true}).selectOption(artifact2);
 assert.equal(await owner.getByLabel('I consent to creating this selected local packet.').isChecked(),false);
 await owner.getByLabel('Saved revision to include',{exact:true}).selectOption(artifact1);
 await owner.getByLabel('I consent to creating this selected local packet.').check();
 await owner.getByLabel('Material to share',{exact:true}).selectOption('report');
 assert.equal(await owner.getByLabel('I consent to creating this selected local packet.').isChecked(),false);
 await owner.getByLabel('Material to share',{exact:true}).selectOption('artifact');
 await owner.getByLabel('Saved revision to include',{exact:true}).selectOption(artifact1);
 await owner.getByLabel('I consent to creating this selected local packet.').check();
 await owner.getByRole('button',{name:'Create selected packet',exact:true}).click();
 const artifactPacket=owner.locator('article.saved-work').filter({hasText:'Selected artifact revision'});
 await artifactPacket.waitFor();
 assert.match(await artifactPacket.innerText(),/SELECTED ARTIFACT/);
 await owner.getByLabel('Saved revision to include',{exact:true}).selectOption(artifact2);
 assert.match(await artifactPacket.innerText(),/SELECTED ARTIFACT/);assert.doesNotMatch(await artifactPacket.innerText(),/PRIVATE NEWER REVISION|PRIVATE CHECK DETAILS/);
 await artifactPacket.getByLabel('Recipient reviewer code',{exact:true}).fill(code);
 await artifactPacket.getByLabel('I consent to this reviewer accessing this selected packet until expiry.').check();
 await artifactPacket.getByRole('button',{name:'Grant reviewer access',exact:true}).click();
 const artifactReference=await artifactPacket.getByLabel('Review reference',{exact:true}).inputValue();
 await recipient.getByLabel('Review reference',{exact:true}).fill(artifactReference);
 await recipient.getByRole('button',{name:'Load selected material',exact:true}).click();
 await recipient.getByRole('heading',{name:'Selected artifact revision',exact:true}).waitFor();
 const shared=recipient.locator('[aria-label="Shared revision"]');
 assert.match(await shared.innerText(),/Revision 1.*Content hash: [a-f0-9]{64}/);
 assert.match(await shared.innerText(),/SELECTED ARTIFACT/);assert.equal(await shared.locator('img').count(),0);
 for(const secret of ['PRIVATE CANDIDATE PROFILE','PRIVATE OTHER ANSWER','PRIVATE NEWER REVISION','PRIVATE CHECK DETAILS'])assert.ok(!(await recipient.innerText()).includes(secret));
 await unauthorized.getByLabel('Review reference',{exact:true}).fill(artifactReference);await unauthorized.getByRole('button',{name:'Load selected material',exact:true}).click();await unauthorized.getByText('Record not found.',{exact:true}).waitFor();
 await artifactPacket.getByRole('button',{name:'Revoke and clear packet',exact:true}).click();
 await recipient.getByRole('button',{name:'Load selected material',exact:true}).click();await recipient.getByText('Record not found.',{exact:true}).waitFor();assert.equal(await recipient.getByRole('heading',{name:'Selected artifact revision',exact:true}).count(),0);
 assert.deepEqual(errors,[]);
 console.log('P2 cross-account reviewer browser passed: consent grant, selected-only escaped material, stranger denial, attributed comment, owner refresh, revocation and cleared recipient view. Mock accounts; no external requests or provider calls.');
}finally{await browser?.close();server.kill('SIGTERM');}
