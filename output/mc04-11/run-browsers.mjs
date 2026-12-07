import {spawn} from 'node:child_process';
import {createWriteStream} from 'node:fs';
import {readdir,writeFile} from 'node:fs/promises';
const suites=(await readdir('tests')).filter(f=>f.endsWith('.mjs')&&f!=='native-call-browser.mjs').map(f=>'tests/'+f).concat('src/app/ui-controls/controls.browser.mjs');
const results=[];
let next=0;
async function worker(){while(next<suites.length){const file=suites[next++],name=file.split('/').at(-1).replace('.mjs','');const log=createWriteStream(`output/mc04-11/${name}.log`),start=Date.now();console.log('START',file);const child=spawn(process.execPath,[file],{env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,NODE_ENV:'test',AUTH_LOADING_PORT:'4437'},stdio:['ignore','pipe','pipe'],detached:true});child.stdout.pipe(log);child.stderr.pipe(log);let timedOut=false;const timer=setTimeout(()=>{timedOut=true;try{process.kill(-child.pid,'SIGTERM');}catch{}},180000);const code=await new Promise(resolve=>{child.on('error',e=>{log.write(String(e));resolve(-1)});child.on('exit',resolve)});clearTimeout(timer);log.end();results.push({file,code,timedOut,elapsedMs:Date.now()-start});await writeFile('output/mc04-11/browser-results.json',JSON.stringify(results,null,2)+'\n');console.log('END',file,code,timedOut?'TIMEOUT':'');}}
await Promise.all([worker(),worker(),worker()]);console.log(JSON.stringify(results));
