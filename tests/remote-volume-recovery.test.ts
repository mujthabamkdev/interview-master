import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../server/index.js';
import { VaultStore, parseVaultKey } from '../server/store.js';
import { defaultProfile } from '../shared/seed.js';

// Local remote-mode encrypted-volume simulation only. This does not exercise
// Oracle, a real identity provider, network transport, or operational recovery.
test('stopped encrypted volume restores independently with separately recovered key and hosted owner binding',async()=>{
  const root=await mkdtemp(join(tmpdir(),'remote-volume-recovery-'));
  const sourceVolume=join(root,'source-volume'),restoredVolume=join(root,'restored-volume'),keyPath=join(root,'separate-key-store','vault-key');
  const sessions:{app:FastifyInstance;store:VaultStore}[]=[];
  let providerCalls=0;
  const env={NODE_ENV:'test',INTERVIEW_REMOTE_MODE:'1',SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test',INTERVIEW_ALLOWED_ORIGINS:'https://practice.example',INTERVIEW_ALLOWED_EMAILS:'a@example.test,b@example.test'};
  const boot=async(volume:string,key:Buffer)=>{
    const store=new VaultStore(join(volume,'vault.sqlite'),key);
    try{
      const app=await buildApp({store,staticRoot:false,env,verifySupabaseToken:async token=>{const identity=token==='userA-long-auth-session-token'?'userA':token;return identity==='userA'||identity==='userB'?{id:identity,email:identity==='userA'?'a@example.test':'b@example.test',emailConfirmed:true,provider:'github'}:undefined;},generate:async()=>{providerCalls++;throw new Error('Provider invocation forbidden in volume simulation.');}});
      const session={store,app};sessions.push(session);return session;
    }catch(error){store.close();throw error;}
  };
  const stop=async(session:{app:FastifyInstance;store:VaultStore})=>{await session.app.close();session.store.close();sessions.splice(sessions.indexOf(session),1);};
  const call=(app:FastifyInstance,who:string,method:'GET'|'POST'|'PUT'|'DELETE',url:string,payload?:InjectOptions['payload'])=>app.inject({method,url,headers:{host:'api.example',origin:'https://practice.example',authorization:'Bearer '+who},...(payload===undefined?{}:{payload})});
  const volumeHashes=async(volume:string)=>Object.fromEntries(await Promise.all((await readdir(volume)).sort().map(async name=>[name,createHash('sha256').update(await readFile(join(volume,name))).digest('hex')])));
  try{
    await mkdir(sourceVolume);await mkdir(join(root,'separate-key-store'));
    const originalKey=randomBytes(32);await writeFile(keyPath,originalKey.toString('hex'),{mode:0o600});
    const source=await boot(sourceVolume,originalKey);
    assert.equal((await call(source.app,'unknown','GET','/api/profile')).statusCode,401);
    assert.equal((await call(source.app,'userA','POST','/api/auth/local',{})).statusCode,404);
    assert.equal((await call(source.app,'userA','POST','/api/auth/github',{accessToken:'unrecognized-token-long-enough'})).statusCode,401);
    const login=await call(source.app,'userA','POST','/api/auth/github',{accessToken:'userA-long-auth-session-token'});assert.equal(login.statusCode,200,login.body);assert.equal(login.json().user.id,'userA');
    const profile={...defaultProfile,name:'SYNTHETIC_PRIVATE_RECOVERY_NAME',role:'Engineer',goal:'SYNTHETIC_PRIVATE_RECOVERY_GOAL',targetDate:'2027-01-01',weeklyHours:5,confirmed:true};
    assert.equal((await call(source.app,'userA','PUT','/api/profile',profile)).statusCode,200);
    const reflectionResponse=await call(source.app,'userA','POST','/api/feedback/reflections',{consent:true,unexpectedTopics:'Synthetic cache topic',difficultMoments:'Synthetic explanation pause',goals:'SYNTHETIC_PRIVATE_REFLECTION'});assert.equal(reflectionResponse.statusCode,200,reflectionResponse.body);const reflection=reflectionResponse.json();
    await call(source.app,'userA','POST',`/api/feedback/reflections/${reflection.id}/propose`,{});
    const accepted=await call(source.app,'userA','POST',`/api/feedback/reflections/${reflection.id}/accept`,{consent:true});assert.equal(accepted.statusCode,200,accepted.body);
    const artifactResponse=await call(source.app,'userA','POST','/api/practice/artifacts',{taskId:accepted.json().task.id,kind:'text',content:{text:'SYNTHETIC_PRIVATE_RECOVERY_ARTIFACT'}});assert.equal(artifactResponse.statusCode,200,artifactResponse.body);const artifact=artifactResponse.json();
    const packetResponse=await call(source.app,'userA','POST','/api/feedback/packets',{consent:true,kind:'artifact',sourceId:artifact.id});assert.equal(packetResponse.statusCode,200,packetResponse.body);const packet=packetResponse.json();
    const panelResponse=await call(source.app,'userA','POST','/api/panels',{title:'Synthetic recovery panel',stages:['screen','technical']});assert.equal(panelResponse.statusCode,200);
    const reviewerCode=(await call(source.app,'userA','GET','/api/feedback/reviewer-code')).json().code;
    const expectedFeedback=(await call(source.app,'userA','GET','/api/feedback')).json();
    await stop(source);originalKey.fill(0); // No open SQLite writer exists at copy time.
    const sourceHashes=await volumeHashes(sourceVolume);
    await cp(sourceVolume,restoredVolume,{recursive:true,errorOnExist:true,force:false});
    assert.deepEqual(await volumeHashes(sourceVolume),sourceHashes);assert.deepEqual(await volumeHashes(restoredVolume),sourceHashes);
    const recoveredKey=parseVaultKey(await readFile(keyPath,'utf8'));
    const names=await readdir(restoredVolume);assert.ok(names.every(name=>/^vault\.sqlite(?:-wal|-shm)?$/.test(name)));
    for(const name of names){const bytes=await readFile(join(restoredVolume,name));assert.equal(bytes.includes(recoveredKey),false);assert.equal(bytes.includes(Buffer.from(recoveredKey.toString('hex'))),false);assert.equal(bytes.includes(Buffer.from('SYNTHETIC_PRIVATE_')),false);}
    const restored=await boot(restoredVolume,recoveredKey);
    assert.equal((await call(restored.app,'unknown','GET','/api/feedback')).statusCode,401);
    assert.equal((await call(restored.app,'userA','GET','/api/feedback/reviewer-code')).json().code,reviewerCode,'persisted owner HMAC secret must preserve identity binding');
    assert.equal((await call(restored.app,'userA','GET','/api/profile')).json().name,profile.name);
    assert.deepEqual((await call(restored.app,'userA','GET','/api/feedback')).json(),expectedFeedback);
    assert.equal((await call(restored.app,'userA','GET','/api/practice')).json().artifacts[0].content.text,'SYNTHETIC_PRIVATE_RECOVERY_ARTIFACT');
    assert.equal((await call(restored.app,'userA','GET','/api/panels')).json().loops[0].id,panelResponse.json().id);
    assert.deepEqual((await call(restored.app,'userB','GET','/api/feedback')).json(),{packets:[],reflections:[]});
    assert.deepEqual((await call(restored.app,'userB','GET','/api/practice')).json().artifacts,[]);
    assert.equal((await call(restored.app,'userB','GET',`/api/panels/${panelResponse.json().id}`)).statusCode,404);
    assert.equal((await call(restored.app,'userB','POST',`/api/feedback/packets/${packet.id}/revoke`,{})).statusCode,404);
    await stop(restored);
    const restarted=await boot(restoredVolume,parseVaultKey(await readFile(keyPath,'utf8')));
    assert.deepEqual((await call(restarted.app,'userA','GET','/api/feedback')).json(),expectedFeedback);
    assert.equal((await call(restarted.app,'userA','DELETE','/api/data')).statusCode,200);
    assert.deepEqual((await call(restarted.app,'userA','GET','/api/feedback')).json(),{packets:[],reflections:[]});
    await stop(restarted);assert.deepEqual(await volumeHashes(sourceVolume),sourceHashes,'clone writes and account deletion cannot mutate source');
    const wrongKeyVolume=join(root,'wrong-key-volume');await cp(sourceVolume,wrongKeyVolume,{recursive:true});
    await assert.rejects(boot(wrongKeyVolume,Buffer.alloc(32,17)),error=>{assert.doesNotMatch(String(error),/SYNTHETIC_PRIVATE_/);return true;});
    const intact=await boot(sourceVolume,recoveredKey);
    assert.deepEqual((await call(intact.app,'userA','GET','/api/feedback')).json(),expectedFeedback);
    assert.equal((await call(intact.app,'userA','GET','/api/profile')).json().name,profile.name);
    await stop(intact);assert.deepEqual(await volumeHashes(sourceVolume),sourceHashes,'source restart/read leaves original encrypted records unchanged');
    recoveredKey.fill(0);assert.equal(providerCalls,0);
  }finally{
    for(const session of [...sessions])await stop(session);
    await rm(root,{recursive:true,force:true});
  }
});
