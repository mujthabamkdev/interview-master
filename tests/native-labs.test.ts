import test from 'node:test';
import assert from 'node:assert/strict';
import { dockerArguments } from '../server/native-labs.js';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';

test('native labs use stdin and container-only tmpfs with no host mounts or privileges',()=>{
 const args=dockerArguments('interview-lab-test','race');
 const pair=(flag:string,value:string)=>assert.deepEqual(args.slice(args.indexOf(flag),args.indexOf(flag)+2),[flag,value]);
 assert.ok(args.includes('--read-only'));assert.ok(args.includes('-i'));
 pair('--network','none');pair('--cap-drop','ALL');pair('--security-opt','no-new-privileges');pair('--pids-limit','64');pair('--memory','256m');pair('--cpus','1');pair('--user','1000:1000');
 assert.ok(args.includes('/opt/lab/work:rw,nosuid,nodev,size=1m,uid=1000,gid=1000,mode=0700'));
 assert.ok(args.includes('/tmp:rw,nosuid,nodev,size=64m'));
 assert.equal(args.at(-1),'race');
 assert.ok(!args.some(value=>['--mount','--volume','-v','--privileged'].includes(value)||value.includes('docker.sock')||value.includes('/Users/')||value.includes('type=bind')));
});

test('native lab APIs require local bearer authentication',async()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,9));
 const app=await buildApp({store,env:{NODE_ENV:'test'},staticRoot:false});
 try{
  assert.equal((await app.inject('/api/native-labs')).statusCode,401);
  assert.equal((await app.inject({method:'POST',url:'/api/native-labs/run',payload:{exerciseId:'signals',code:'export const x=1;'}})).statusCode,401);
 }finally{await app.close();store.close();}
});

test('native Angular and RxJS fixtures pass through the actual API container arguments',{skip:process.env.INTERVIEW_NATIVE_LABS_INTEGRATION!=='1',timeout:50000},async()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,10));
 const app=await buildApp({store,env:{NODE_ENV:'test'},staticRoot:false});
 try{
  const token=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json().accessToken;
  const headers={authorization:`Bearer ${token}`};
  const solutions={
   signals:"import { signal, computed } from '@angular/core';\nexport function createSearchState(){const query=signal('');const results=signal([]);const total=computed(()=>results().length);return {query,results,total};}",
   race:"import { switchMap, catchError, EMPTY } from 'rxjs';\nexport function createResults(filters$,request){return filters$.pipe(switchMap(query=>request(query).pipe(catchError(()=>EMPTY))));}"
  };
  for(const [exerciseId,code]of Object.entries(solutions)){
   const response=await app.inject({method:'POST',url:'/api/native-labs/run',headers,payload:{exerciseId,code}});
   assert.equal(response.statusCode,200,JSON.stringify(response.json()));
   const result=response.json();assert.equal(result.passed,true,JSON.stringify(result));assert.equal(result.results.length,2);assert.ok(result.results.every((item:{passed:boolean})=>item.passed));
  }
 }finally{await app.close();store.close();}
});
