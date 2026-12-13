// Run against the same local frontend build before and after CSS consolidation.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const phase=process.argv[2]||'after', output='/private/tmp/styleownership';
const port=4374, base=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,['--import','tsx','tests/huru-browser-server.ts'],{env:{PATH:process.env.PATH,HOME:process.env.HOME,NODE_ENV:'test',HURU_BROWSER_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let logs='', browser;server.stdout.on('data',c=>logs+=c);server.stderr.on('data',c=>logs+=c);
const results={}, external=[];
try {
 for(let i=0;i<150&&!logs.includes('HURU_BROWSER_READY');i++)await new Promise(r=>setTimeout(r,100));
 assert.match(logs,/HURU_BROWSER_READY/);
 browser=await chromium.launch({channel:'chrome',headless:true});
 for(const width of [1280,768,320])for(const reduced of [false,true]) {
  const page=await browser.newPage({viewport:{width,height:950},reducedMotion:reduced?'reduce':'no-preference'});
  await page.route('**/*',route=>{const u=new URL(route.request().url());if(u.origin!==base){external.push(u.href);return route.abort();}if(u.pathname==='/runtime-config.js')return route.fulfill({contentType:'text/javascript',body:'window.__INTERVIEW_API_BASE__="";'});return route.continue();});
  await page.routeWebSocket('**/*',s=>s.close());
  await page.addInitScript(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw Error('Devices forbidden');};speechSynthesis.speak=()=>{throw Error('Synthesis forbidden');};});
  const button=name=>page.getByRole('button',{name,exact:true});
  const capture=async label=>{
   await page.evaluate(()=>document.fonts.ready);
   // Freeze transitions only after their settled end state, preserving reduced-motion values.
   await page.waitForTimeout(250);
   const key=`${width}/${reduced}/${label}`;
   results[key]=await page.locator('button:visible, .button:visible, select:visible, input:visible, [role="dialog"]:visible, [role="listbox"]:visible').evaluateAll(nodes=>nodes.map(n=>{const s=getComputedStyle(n);return {tag:n.tagName,cls:n.className,text:(n.getAttribute('aria-label')||n.textContent||'').trim().slice(0,90),style:Object.fromEntries(['color','backgroundColor','borderColor','borderRadius','fontFamily','fontSize','fontWeight','lineHeight','padding','minHeight','outline','outlineOffset','boxShadow','opacity','transform','transitionDuration'].map(k=>[k,s[k]]))};}));
   const target=label==='calendar-dialog'?page.getByRole('dialog').locator('button:visible').first():page.locator('.button:visible').first();
   if(await target.count()){
    await target.hover();await page.waitForTimeout(250);results[key+'/hover']=await target.evaluate(n=>{const s=getComputedStyle(n);return [s.color,s.backgroundColor,s.borderColor,s.boxShadow];});
    await page.mouse.move(0,0);await page.keyboard.press('Tab');await target.focus();await page.waitForTimeout(250);results[key+'/focus']=await target.evaluate(n=>{const s=getComputedStyle(n);return [s.outline,s.outlineOffset,s.boxShadow];});
    await target.evaluate(n=>n.disabled=true);await page.waitForTimeout(250);results[key+'/disabled']=await target.evaluate(n=>{const s=getComputedStyle(n);return [s.color,s.backgroundColor,s.opacity,s.cursor,s.boxShadow];});await target.evaluate(n=>{n.disabled=false;n.blur();});
   }
  };
  await page.goto(base);await button('Unlock local workspace').click();await button('Start an interview').waitFor();
  if(width===320)await page.addStyleTag({content:'html { font-size: 125%; }'});
  await capture('today');await button('Start an interview').click();await page.locator('.interview-modal').waitFor();await capture('setup');
  await page.getByRole('radio',{ name: /^Quick text drill/ }).check();if(await button('Continue').isVisible())await button('Continue').click();await button('Start text drill').click();await page.locator('#answer').waitFor();await capture('live');await button('Finish text drill').click();await page.getByRole('heading',{name:'Round complete',exact:true}).waitFor();
  await page.goto(base+'/#/interviews/report/huru-native');await page.getByRole('region',{name:'Saved call review'}).waitFor();await capture('report');
  const reviewFocus = page.getByRole('group', { name: 'Review focus', exact: true }).getByRole('button').first(); await reviewFocus.click(); await capture('dropdown');
  await page.goto(base+'/#/settings');await page.getByRole('button',{name:'Open calendar',exact:true}).first().click();await page.getByRole('dialog').waitFor();await capture('calendar-dialog');await page.keyboard.press('Escape');
  await page.close();
 }
 await mkdir(output,{recursive:true});await writeFile(`${output}/${phase}.json`,JSON.stringify(results,null,2));
 if(phase==='after'){const before=JSON.parse(await readFile(`${output}/before.json`,'utf8'));assert.deepEqual(results,before,'Computed styles changed');await writeFile(`${output}/comparison.json`,JSON.stringify({equal:true,states:Object.keys(results).length,externalRequests:external},null,2));}
 assert.deepEqual(external,[]);console.log(`${phase}: ${Object.keys(results).length} style snapshots`);
} finally {await browser?.close();server.kill('SIGTERM');}
