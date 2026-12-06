import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { exportPanelState, importPanelState, preparePanelInterview, bindPanelInterview } from '../server/panel-loops.js';
import type { PanelRecord } from '../shared/panel-contract.js';
import type { Interview } from '../shared/types.js';
import { selectRolePacks } from '../shared/role-packs.js';

async function fixture() {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 54));
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async () => { throw new Error('Panels must not call providers.'); } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const headers = { authorization: `Bearer ${login.accessToken}` }, owner = login.user.id as string;
  const profile = {...(await app.inject({url:'/api/profile',headers})).json(),role:'Backend Engineer'};
  const seed = (id: string, stage: 'screen'|'technical', status: 'active'|'completed' = 'completed', targetOwner = owner) => {
    const assessment = { status: 'assessed' as const, strengths: [], improvements: [], evidence: [{quote:'durable key',observation:'Names the retry boundary'},{quote:'invented',observation:'Must be omitted'}], dimensionScores:[{dimensionId:'backend.idempotency.v1.reasoning',level:2 as const,evidence:[{quote:'durable key',observation:'Concrete detail'}]}], nextExercise:'Probe failure',rubricVersion:'fixture-v1' };
    store.put<Interview>(targetOwner, 'interviews', id, {id, provider:'codex',round:stage==='screen'?'hr':'technical',mode:'exam',settings:{stage,persona:'neutral',pressure:'standard'},durationMinutes:10,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),status,turns:[{id:`turn-${id}`,question:'Explain retries',answer:'I persist a durable key.',at:new Date().toISOString(),assessment}],integrity:[],profileSnapshot:profile});
  };
  const call = (method: 'GET'|'POST'|'PUT',url:string,payload?:unknown) => app.inject({method,url,headers,...(payload===undefined?{}:{payload})});
  const opening=(id:string,stage:'screen'|'technical',targetOwner=owner):Interview=>{
    seed(id,stage,'active',targetOwner);
    const interview=store.get<Interview>(targetOwner,'interviews',id)!;
    store.delete(targetOwner,'interviews',id);
    interview.settings!.pressure='timeboxed';
    return interview;
  };
  return {app,store,owner,profile,seed,opening,call,close:async()=>{await app.close();store.close();}};
}
test('panels chain completed stages with cited handoffs and a cross-stage debrief without providers',async()=>{
  const f=await fixture();try{
    f.seed('screen','screen');f.seed('technical','technical');
    const created=await f.call('POST','/api/panels',{title:'Practice loop',stages:['screen','technical']});assert.equal(created.statusCode,200,created.body);const id=created.json().id;
    const advance=(sessionId:string)=>f.call('POST',`/api/panels/${id}/advance`,{sessionId,fatigue:8,timeManagement:'I reserved time to summarize.'});
    assert.equal((await advance('technical')).statusCode,409);
    const first=(await advance('screen')).json();assert.equal(first.status,'active');assert.equal(first.handoffs[0].nextStage,'technical');assert.equal(first.debrief,undefined);
    assert.equal((await advance('screen')).statusCode,409);
    const final=(await advance('technical')).json();assert.equal(final.status,'completed');assert.equal(final.debrief.patterns[0].dimensionId,'backend.idempotency.v1.reasoning');assert.equal(final.debrief.reflections.length,2);assert.ok(final.debrief.evidence.every((item:{quote:string})=>item.quote==='durable key'));assert.match(final.debrief.limitations,/candidate reports/);assert.equal(final.debrief.issues.length,2);
    const correction=await f.call('PUT','/api/practice/corrections',{interviewId:'screen',turnId:'turn-screen',text:'My corrected wording.'});assert.equal(correction.statusCode,200,correction.body);
    const refreshed=(await f.call('GET',`/api/panels/${id}`)).json();assert.equal(refreshed.debrief.patterns.length,0);assert.ok(refreshed.debrief.evidence.every((item:{sessionId:string})=>item.sessionId==='technical'));
    assert.equal((await f.app.inject({url:`/api/panels/${id}`})).statusCode,401);
    const backup=exportPanelState(f.store,f.owner);importPanelState(f.store,f.owner,backup);assert.equal((await f.call('GET','/api/panels')).json().loops.length,1);
    assert.throws(()=>importPanelState(f.store,'another-owner',backup),/completed interviews/);
    assert.equal((await advance('technical')).statusCode,409);
  }finally{await f.close();}
});

test('live panel binding atomically saves an opening, resumes drafts and completes its bound stages',async()=>{
 const f=await fixture();try{
 const panel=(await f.call('POST','/api/panels',{title:'Continuous loop',stages:['screen','technical']})).json();
 assert.equal(preparePanelInterview(f.store,f.owner,panel.id,f.profile).stage,'screen');
 const opening=f.opening('live-screen','screen');
 bindPanelInterview(f.store,f.owner,panel.id,opening);
 const persisted=f.store.get<Interview & {panelId:string}>(f.owner,'interviews',opening.id)!;
 assert.equal(persisted.panelId,panel.id);
 const bound=(await f.call('GET',`/api/panels/${panel.id}`)).json();
 assert.equal(bound.activeSessionId,opening.id);assert.deepEqual(bound.context,{role:f.profile.role,goal:f.profile.goal,company:f.profile.company??null});
 persisted.draft='Preserved candidate draft';persisted.elapsedSeconds=130;f.store.put(f.owner,'interviews',persisted.id,persisted);
 bindPanelInterview(f.store,f.owner,panel.id,opening);
 const resumed=preparePanelInterview(f.store,f.owner,panel.id,f.profile).existingSession!;
 assert.equal(resumed.draft,'Preserved candidate draft');assert.equal(resumed.elapsedSeconds,130);
 const advance=(sessionId:string)=>f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId,fatigue:7,timeManagement:'PRIVATE reflection that contains an answer solution.'});
 assert.equal((await advance(opening.id)).statusCode,409,'An active bound interview cannot advance.');
 f.seed('unrelated','screen');assert.equal((await advance('unrelated')).statusCode,409,'A matching but unbound interview cannot replace the bound stage.');
 persisted.status='completed';f.store.put(f.owner,'interviews',persisted.id,persisted);
 assert.equal(preparePanelInterview(f.store,f.owner,panel.id,f.profile).existingSession!.status,'completed','A completed bound session is returned until its reflection/handoff is accepted.');
 assert.equal((await advance(opening.id)).statusCode,200);
 const next=preparePanelInterview(f.store,f.owner,panel.id,f.profile);
 assert.equal(next.stage,'technical');assert.equal(next.existingSession,undefined);
 assert.match(next.handoffContext,/backend\.idempotency\.v1\.reasoning/);assert.doesNotMatch(next.handoffContext,/durable key|Explain retries|Concrete detail|PRIVATE|solution\./);
 assert.equal(JSON.parse(next.handoffContext).previousStages[0].candidateReportedFatigue,7);
 f.seed('unbound-technical','technical');assert.equal((await advance('unbound-technical')).statusCode,409,'A live panel cannot bypass binding for later stages.');
 const technical=f.opening('live-technical','technical');bindPanelInterview(f.store,f.owner,panel.id,technical);
 f.store.put(f.owner,'interviews',technical.id,{...f.store.get<Interview>(f.owner,'interviews',technical.id)!,status:'completed'});
 const finished=await advance(technical.id);assert.equal(finished.statusCode,200,finished.body);assert.equal(finished.json().status,'completed');assert.equal(finished.json().activeSessionId,undefined);assert.equal(finished.json().debrief.patterns[0].dimensionId,'backend.idempotency.v1.reasoning');
 assert.throws(()=>preparePanelInterview(f.store,f.owner,panel.id,f.profile),/already completed/);
 }finally{await f.close();}
});

test('live panel rejects foreign owners, conflicting/stale starts and changed context without saving an orphan',async()=>{
 const f=await fixture();try{
 const panel=(await f.call('POST','/api/panels',{title:'Binding boundaries',stages:['screen','technical']})).json();
 assert.throws(()=>preparePanelInterview(f.store,'foreign',panel.id,f.profile),/Panel not found/);
 const wrongStage=f.opening('wrong-stage','technical');assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,wrongStage),/expected timeboxed/);assert.equal(f.store.get(f.owner,'interviews',wrongStage.id),undefined);
 const wrongPressure=f.opening('wrong-pressure','screen');wrongPressure.settings!.pressure='standard';assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,wrongPressure),/expected timeboxed/);
 const otherPanel=f.opening('wrong-panel','screen') as Interview & {panelId:string};otherPanel.panelId='different-panel';assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,otherPanel),/different panel/);
 const opening=f.opening('first-opening','screen');const stale=f.opening('stale-opening','screen');
 bindPanelInterview(f.store,f.owner,panel.id,opening);
 assert.equal(preparePanelInterview(f.store,f.owner,panel.id,f.profile).existingSession!.id,opening.id,'Duplicate starts reuse the saved opening.');
 assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,stale),/already has an interview/);assert.equal(f.store.get(f.owner,'interviews',stale.id),undefined);
 for(const change of [{role:'Changed role'},{goal:'Changed goal'},{company:'Changed company'}])assert.throws(()=>preparePanelInterview(f.store,f.owner,panel.id,{...f.profile,...change}),/context or start a new panel/);
 f.store.put(f.owner,'interviews',opening.id,{...f.store.get<Interview>(f.owner,'interviews',opening.id)!,status:'completed'});
 assert.equal((await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId:opening.id,fatigue:0,timeManagement:'Enough time'})).statusCode,200);
 assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,stale),/expected timeboxed/,'An opening generated for the prior stage cannot bind after advancement.');
 assert.equal(f.store.get<PanelRecord>(f.owner,'panels',panel.id)!.completedStages.length,1);assert.equal(f.store.get(f.owner,'interviews',stale.id),undefined);
 const changed=f.opening('changed-context','technical');changed.profileSnapshot={...changed.profileSnapshot,goal:'Different goal'};assert.throws(()=>bindPanelInterview(f.store,f.owner,panel.id,changed),/context or start a new panel/);
 }finally{await f.close();}
});

test('panel imports retain only safe owner bindings and cannot roll back current progress',async()=>{
 const f=await fixture();try{
 const panel=(await f.call('POST','/api/panels',{title:'Restorable live panel',stages:['screen','technical']})).json();
 const opening=f.opening('restore-opening','screen');bindPanelInterview(f.store,f.owner,panel.id,opening);
 const backup=exportPanelState(f.store,f.owner);
 importPanelState(f.store,'empty-owner',backup);assert.equal(exportPanelState(f.store,'empty-owner').loops[0]!.activeSessionId,undefined,'A pointer alone cannot expose or resume another owner session.');
 f.store.put('restored-owner','interviews',opening.id,f.store.get(f.owner,'interviews',opening.id));
 importPanelState(f.store,'restored-owner',backup);assert.equal(preparePanelInterview(f.store,'restored-owner',panel.id,f.profile).existingSession!.id,opening.id,'A matching owner interview restored first retains the binding.');
 f.store.put(f.owner,'interviews',opening.id,{...f.store.get<Interview>(f.owner,'interviews',opening.id)!,status:'completed'});
 await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId:opening.id,fatigue:1,timeManagement:'Enough time'});
 importPanelState(f.store,f.owner,backup);assert.equal(exportPanelState(f.store,f.owner).loops[0]!.completedStages.length,1);assert.equal(exportPanelState(f.store,f.owner).loops[0]!.activeSessionId,undefined);
 // Archives created before live binding fields remain accepted.
 const {status:_status,handoffs:_handoffs,...legacy}=panel;
 importPanelState(f.store,'legacy-owner',{loops:[legacy]});assert.equal(exportPanelState(f.store,'legacy-owner').loops[0]!.context,undefined);
 }finally{await f.close();}
});

test('live panel handoff metadata drops corrected evidence without leaking candidate prose',async()=>{
 const f=await fixture();try{
 const panel=(await f.call('POST','/api/panels',{title:'Evidence continuity',stages:['screen','technical']})).json();
 const opening=f.opening('corrected-live','screen');bindPanelInterview(f.store,f.owner,panel.id,opening);
 f.store.put(f.owner,'interviews',opening.id,{...f.store.get<Interview>(f.owner,'interviews',opening.id)!,status:'completed'});
 await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId:opening.id,fatigue:0,timeManagement:'A private reflection'});
 assert.match(preparePanelInterview(f.store,f.owner,panel.id,f.profile).handoffContext,/backend\.idempotency\.v1\.reasoning/);
 const correction=await f.call('PUT','/api/practice/corrections',{interviewId:opening.id,turnId:opening.turns[0]!.id,text:'Corrected PRIVATE answer.'});assert.equal(correction.statusCode,200,correction.body);
 const handoff=preparePanelInterview(f.store,f.owner,panel.id,f.profile).handoffContext;
 assert.deepEqual(JSON.parse(handoff).previousStages[0].supportedDimensions,[]);assert.doesNotMatch(handoff,/PRIVATE|durable key|Names the retry boundary|private reflection/);assert.ok(handoff.length<=6000);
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


test('handoff retains exact authored strength and gap dimensions and drops invented or unrelated identifiers',async()=>{
 const f=await fixture();try{
 const panel=(await f.call('POST','/api/panels',{title:'Real rubric continuity',stages:['screen','technical']})).json();
 const opening=f.opening('real-rubric','screen');
 const competency=selectRolePacks(f.profile).flatMap(pack=>pack.competencies).find(item=>item.id==='backend.idempotency.v1')!;
 assert.ok(competency);
 const [strength,gap]=competency.rubric.dimensions;
 assert.ok(strength&&gap);
 const turn=opening.turns[0]!;
 turn.assessment!.rubricVersion='anchored-v1';
 turn.assessment!.dimensionScores=[
  {dimensionId:strength.id,level:3,evidence:[{quote:'durable key',observation:'Supported strength.'}]},
  {dimensionId:gap.id,level:0,evidence:[{quote:'durable key',observation:'Supported gap.'}]},
  {dimensionId:'backend.idempotency.v1.invented',level:3,evidence:[{quote:'durable key',observation:'Invented dimension.'}]},
  {dimensionId:'clarity',level:3,evidence:[{quote:'durable key',observation:'Legacy invented dimension.'}]},
  {dimensionId:'angular.change-detection.v1.reasoning',level:3,evidence:[{quote:'durable key',observation:'Unrelated rubric.'}]},
 ];
 bindPanelInterview(f.store,f.owner,panel.id,opening);
 f.store.put(f.owner,'interviews',opening.id,{...f.store.get<Interview>(f.owner,'interviews',opening.id)!,status:'completed'});
 const advanced=await f.call('POST',`/api/panels/${panel.id}/advance`,{sessionId:opening.id,fatigue:1,timeManagement:'PRIVATE reflection'});
 assert.equal(advanced.statusCode,200,advanced.body);
 let handoff=preparePanelInterview(f.store,f.owner,panel.id,f.profile).handoffContext;
 assert.deepEqual(JSON.parse(handoff).previousStages[0].supportedDimensions,[strength.id,gap.id]);
 assert.doesNotMatch(handoff,/invented|angular|PRIVATE|durable key|Supported strength|Supported gap/);
 // A current role-pack ID still cannot be invented for a different targeted competency.
 const saved=f.store.get<Interview>(f.owner,'interviews',opening.id)!;
 const other=selectRolePacks(f.profile).flatMap(pack=>pack.competencies).find(item=>item.id!==competency.id)!;
 saved.learningTarget={competencyId:other.id,title:other.title,observationId:'o',sourceCheckId:'c',attemptId:'a',difficultyId:'d'};
 f.store.put(f.owner,'interviews',saved.id,saved);
 handoff=preparePanelInterview(f.store,f.owner,panel.id,f.profile).handoffContext;
 assert.deepEqual(JSON.parse(handoff).previousStages[0].supportedDimensions,[]);
 }finally{await f.close();}
});
