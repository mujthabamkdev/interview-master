import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { InjectOptions } from 'fastify';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';

test('review references never bypass hosted authentication, allowlist or recipient ownership',async()=>{
 const store=new VaultStore(':memory:',Buffer.alloc(32,73));
 const identities:Record<string,{id:string;email:string;emailConfirmed:boolean;provider:string}>={
  candidate:{id:'candidate',email:'candidate@example.test',emailConfirmed:true,provider:'github'},
  reviewer:{id:'reviewer',email:'reviewer@example.test',emailConfirmed:true,provider:'github'},
  stranger:{id:'stranger',email:'stranger@example.test',emailConfirmed:true,provider:'github'},
  denied:{id:'denied',email:'denied@example.test',emailConfirmed:true,provider:'github'},
 };
 const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test',INTERVIEW_REMOTE_MODE:'1',SUPABASE_URL:'https://example.supabase.co',SUPABASE_ANON_KEY:'sb_publishable_test',INTERVIEW_ALLOWED_ORIGINS:'https://practice.example',INTERVIEW_ALLOWED_EMAILS:'candidate@example.test,reviewer@example.test,stranger@example.test'},verifySupabaseToken:async token=>identities[token],generate:async()=>{throw Error('No inference authorized.');}});
 const call=(who:string,method:'GET'|'POST'|'DELETE',url:string,payload?:InjectOptions['payload'])=>app.inject({method,url,headers:{host:'api.example',origin:'https://practice.example',...(who?{authorization:'Bearer '+who}:{})},...(payload===undefined?{}:{payload})});
 try{
  // An artifact authored by the candidate is the only content selected for this fixture.
  const code=(await call('reviewer','GET','/api/feedback/reviewer-code')).json().code;
  const candidateCode=(await call('candidate','GET','/api/feedback/reviewer-code')).json().code;
  assert.notEqual(code,candidateCode);
  assert.equal((await call('','GET','/api/feedback/reviewer-code')).statusCode,401);
  assert.equal((await call('denied','GET','/api/feedback/reviewer-code')).statusCode,403);
  // Resolve the server owner only to seed this in-memory artifact; production auth stays intact.
  const {createHmac}=await import('node:crypto');
  const secret=store.get<string>('_system','auth','remoteOwnerKey')!;
  const owner=createHmac('sha256',Buffer.from(secret,'base64')).update('candidate').digest('hex');
  store.put(owner,'artifacts','selected',{kind:'text',revision:1,contentHash:'synthetic-hash',content:{text:'SELECTED MATERIAL'}});
  store.put(owner,'profile','main',{private:'PRIVATE PROFILE'});
  const packetResponse=await call('candidate','POST','/api/feedback/packets',{consent:true,kind:'artifact',sourceId:'selected'});assert.equal(packetResponse.statusCode,200,packetResponse.body);const packet=packetResponse.json();
  const grantResponse=await call('candidate','POST',`/api/feedback/packets/${packet.id}/grants`,{consent:true,reviewerCode:code,expiresInHours:1});assert.equal(grantResponse.statusCode,200,grantResponse.body);const grant=grantResponse.json();
  const ref=JSON.parse(Buffer.from(grant.reference,'base64url').toString());
  const path=`/api/feedback/review/${ref.issuer}/${ref.packet}/${ref.grant}`;
  for(const who of ['', 'bad-token', 'denied', 'stranger', 'candidate']){
   const denied=await call(who,'GET',path);assert.equal(denied.statusCode,!who||who==='bad-token'?401:who==='denied'?403:404,denied.body);assert.doesNotMatch(denied.body,/SELECTED MATERIAL|PRIVATE PROFILE/);
  }
  const view=await call('reviewer','GET',path);assert.equal(view.statusCode,200,view.body);assert.match(view.body,/SELECTED MATERIAL/);assert.doesNotMatch(view.body,/PRIVATE PROFILE|sourceId|reviewerCode|audit|reference/);assert.equal(view.headers['cache-control'],'no-store');
  const comment={consent:true,requestId:randomUUID(),dimension:'reasoning',comment:'Explain one boundary.',displayName:'Synthetic peer'};
  const submitted=await call('reviewer','POST',path+'/comments',comment);assert.equal(submitted.statusCode,200,submitted.body);assert.equal(submitted.json().comments.length,1);
  assert.equal((await call('stranger','POST',path+'/comments',comment)).statusCode,404);
  assert.equal((await call('reviewer','GET',`/api/feedback/packets/${packet.id}/grants`)).statusCode,404);
  assert.equal((await call('candidate','DELETE','/api/data')).statusCode,200);
  assert.equal((await call('reviewer','GET',path)).statusCode,404);
  assert.equal((await call('reviewer','POST',path+'/comments',{...comment,requestId:randomUUID()})).statusCode,404);
 }finally{await app.close();store.close();}
});
