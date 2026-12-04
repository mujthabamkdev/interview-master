import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { exportPanelState, importPanelState } from '../server/panel-loops.js';
import type { Interview } from '../shared/types.js';

async function fixture() {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 54));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async () => { throw new Error('Panels must not call providers.'); } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` }, owner = login.user.id as string;
  const profile = (await app.inject({url:'/api/profile',headers})).json();
  const seed = (id: string, stage: 'screen'|'technical', status: 'active'|'completed' = 'completed', targetOwner = owner) => {
    const assessment = { status: 'assessed' as const, strengths: [], improvements: [], evidence: [{quote:'durable key',observation:'Names the retry boundary'},{quote:'invented',observation:'Must be omitted'}], dimensionScores:[{dimensionId:'clarity',level:2 as const,evidence:[{quote:'durable key',observation:'Concrete detail'}]}], nextExercise:'Probe failure',rubricVersion:'fixture-v1' };
    store.put<Interview>(targetOwner, 'interviews', id, {id, provider:'codex',round:stage==='screen'?'hr':'technical',mode:'exam',settings:{stage,persona:'neutral',pressure:'standard'},durationMinutes:10,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status,turns:[{id:`turn-${id}`,question:'Explain retries',answer:'I persist a durable key.',at:new Date().toISOString(),assessment}],integrity:[],profileSnapshot:profile});
  };
  const call = (method: 'GET'|'POST'|'PUT',url:string,payload?:unknown) => app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
  return {app,store,owner,seed,call,close:async()=>{await app.close();store.close();}};
}
test('panels chain completed stages with cited handoffs and a cross-stage debrief without providers',async()=>{
  const f=await fixture();try{
    f.seed('screen','screen');f.seed('technical','technical');
    const created=await f.call('POST','/api/panels',{title:'Practice loop',stages:['screen','technical']});assert.equal(created.statusCode,200,created.body);const id=created.json().id;
    const advance=(sessionId:string)=>f.call('POST',`/api/panels/${id}/advance`,{sessionId,fatigue:8,timeManagement:'I reserved time to summarize.'});
    assert.equal((await advance('technical')).statusCode,409);
    const first=(await advance('screen')).json();assert.equal(first.status,'active');assert.equal(first.handoffs[0].nextStage,'technical');assert.equal(first.debrief,undefined);
    assert.equal((await advance('screen')).statusCode,409);
    const final=(await advance('technical')).json();assert.equal(final.status,'completed');assert.equal(final.debrief.patterns[0].dimensionId,'clarity');assert.equal(final.debrief.reflections.length,2);assert.ok(final.debrief.evidence.every((item:{quote:string})=>item.quote==='durable key'));assert.match(final.debrief.limitations,/candidate reports/);assert.equal(final.debrief.issues.length,2);
    const correction=await f.call('PUT','/api/practice/corrections',{interviewId:'screen',turnId:'turn-screen',text:'My corrected wording.'});assert.equal(correction.statusCode,200,correction.body);
    const refreshed=(await f.call('GET',`/api/panels/${id}`)).json();assert.equal(refreshed.debrief.patterns.length,0);assert.ok(refreshed.debrief.evidence.every((item:{sessionId:string})=>item.sessionId==='technical'));
    assert.equal((await f.app.inject({url:`/api/panels/${id}`})).statusCode,401);
    const backup=exportPanelState(f.store,f.owner);importPanelState(f.store,f.owner,backup);assert.equal((await f.call('GET','/api/panels')).json().loops.length,1);
    assert.throws(()=>importPanelState(f.store,'another-owner',backup),/completed interviews/);
    assert.equal((await advance('technical')).statusCode,409);
  }finally{await f.close();}
});
test('panel boundaries reject active, foreign, malformed and oversized records',async()=>{
 const f=await fixture();try{
   assert.equal((await f.app.inject({url:'/api/panels'})).statusCode,401);
   for(const stages of [['screen','screen'],['screen'],['unknown','technical']]) assert.equal((await f.call('POST','/api/panels',{title:'Loop',stages})).statusCode,400);
   const panel=(await f.call('POST','/api/panels',{title:'Loop',stages:['screen','technical']})).json();
   f.seed('active','screen','active');
   assert.equal((await f.call('POST','/api/panels',{title:'x'.repeat(161),stages:['screen','technical']})).statusCode,400);f.seed('foreign','screen','completed','other');
   for(const sessionId of ['active','foreign','missing']) assert.equal((await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId,fatigue:1,timeManagement:'Enough time'})).statusCode,409);
   assert.equal((await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId:'active',fatigue:11,timeManagement:'x'})).statusCode,400);
   assert.equal((await f.call('POST','/api/panels',{title:'Loop',stages:['screen','technical'],ownerId:'other'})).statusCode,400);
   assert.throws(()=>importPanelState(f.store,f.owner,{loops:[{...panel,handoffs:[]}]}));
 }finally{await f.close();}
});

test('panels reject mixed role contexts without changing progress',async()=>{
 const f=await fixture();try{
 f.seed('first','screen');f.seed('different','technical');
 const source=f.store.get<Interview>(f.owner,'interviews','different')!;source.profileSnapshot.goal='Different goal';f.store.put(f.owner,'interviews',source.id,source);
 const panel=(await f.call('POST','/api/panels',{title:'Loop',stages:['screen','technical']})).json();
 const advance=(sessionId:string)=>f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId,fatigue:0,timeManagement:'Enough time'});
 assert.equal((await advance('first')).statusCode,200);assert.equal((await advance('different')).statusCode,409);assert.equal((await f.call('GET',`/api/panels/${panel.id}`)).json().completedStages.length,1);
 }finally{await f.close();}
});
