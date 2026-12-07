// Local Huru acceptance fixture. No providers, cloud resources, or hardware.
import { createHash } from 'node:crypto';
import { selectRolePacks } from '../shared/role-packs.js';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import type { Assessment, Interview, ProviderId, ProviderStatus } from '../shared/types.js';

globalThis.fetch = async () => { throw new Error('External requests forbidden in Huru fixture.'); };
const store = new VaultStore(':memory:', Buffer.alloc(32, 71));
const statuses: ProviderStatus[] = (['codex','claude','opencode','antigravity'] as ProviderId[]).map(id => ({id,name:id,installed:true,ready:id==='codex',models:[],message:'Synthetic local Huru fixture; no inference.'}));
let mode = 'hold', calls = 0, questions = 0;
let release: (() => void) | undefined;
const unassessed: Assessment = {status:'not_assessed',strengths:[],improvements:[],evidence:[],nextExercise:'',rubricVersion:'interview-v1',reason:'No answer submitted.'};
const app = await buildApp({store,env:{NODE_ENV:'test'},providerStatuses:async()=>statuses,providerCheck:async id=>statuses.find(s=>s.id===id)!,generate:async input=>{
  if(input.assessmentContext?.purpose==='post-call-review-v1') {
    calls++;
    if(mode==='hold')await new Promise<void>(resolve=>{release=resolve;input.signal?.addEventListener('abort',()=>resolve(),{once:true});});
    if(mode==='fail')throw new Error('SYNTHETIC_REVIEW_OUTAGE');
    const answer=input.turns.at(-1)!.answer!;
    const evidence=[{quote:answer,observation:'Names the candidate-owned retry boundary.'}];
    const rubric=input.assessmentContext.rubric as {version:string;dimensions:{id:string}[]};
    return {question:'',done:true,evaluator:{evaluator:'fixture-v1',modelVersion:'fixture-v1'},assessment:{status:'assessed',score:33,confidence:'high',strengths:['Names a concrete retry key.'],improvements:['Explain the failure assertion.'],evidence,nextExercise:'Write the failure assertion for a duplicate request.',rubricVersion:rubric.version,dimensionScores:rubric.dimensions.map(d=>({dimensionId:d.id,level:1,evidence}))}};
  }
  return {question:`How would you verify request boundary ${++questions}?`,done:false,assessment:unassessed};
},coach:async()=>({reply:'Synthetic source-linked correction.',profileSuggestions:{},tasks:[]}),recap:async({turns})=>({turnId:turns[0]!.turnId,quote:turns[0]!.answer,strength:'Concrete boundary.',gap:'Failure assertion.',example:'Hypothetical example only.'})});
app.post('/qa/control',async req=>{const body=req.body as {mode?:string;release?:boolean};if(body.mode)mode=body.mode;if(body.release){release?.();release=undefined;}return {mode,calls};});
app.get('/qa/counts',async()=>({calls,mode,observations:store.list(login.user.id,'learner-observations'),tasks:store.list(login.user.id,'tasks')}));
const login=(await app.inject({method:'POST',url:'/api/auth/local',payload:{}})).json();
const headers={authorization:`Bearer ${login.accessToken}`};
const original=(await app.inject({method:'GET',url:'/api/profile',headers})).json();
const profile={...original,name:'Synthetic Huru Candidate',role:'Backend Engineer',stack:['TypeScript'],targetDate:'2027-06-01',weeklyHours:5,confirmed:true};
const profileSaved=await app.inject({method:'PUT',url:'/api/profile',headers,payload:profile});
if(profileSaved.statusCode!==200)throw new Error(profileSaved.body);
const contentSnapshot: Interview['contentSnapshot']={version:'role-content-snapshot-v1',packs:selectRolePacks(profile).map(pack=>({id:pack.id,packVersion:pack.version,reviewedAt:pack.reviewedAt,contentHash:createHash('sha256').update(JSON.stringify(pack)).digest('hex'),competencies:pack.competencies.map(c=>({id:c.id,competencyVersion:c.version,rubricVersion:c.rubric.version,stage:c.stage,contentHash:createHash('sha256').update(JSON.stringify(c)).digest('hex'),rubric:structuredClone(c.rubric)}))}))};
for(const id of ['huru-native','huru-strict']) {
  const at='2026-12-07T00:00:00.000Z';
  const interview: Interview={id,provider:'codex',round:'technical',mode:id==='huru-strict'?'exam':'learn',durationMinutes:5,createdAt:at,updatedAt:at,status:'completed',liveVoice:true,elapsedSeconds:48,profileSnapshot:profile,integrity:[],contentSnapshot,turns:[{id:`${id}:main`,question:'How would you prevent duplicate requests?',answer:'I persist a retry key before applying the side effect.',at,answeredAt:at},{id:`${id}:followup`,question:'Which failure would you assert?',answer:'I retry after a timeout and assert the side effect happens once.',interviewerAction:'probe',at,answeredAt:at},{id:`${id}:missing`,question:'What happens after cancellation?',at}]};
  store.put(login.user.id,'interviews',id,interview);
}
await app.listen({host:'127.0.0.1',port:Number(process.env.HURU_BROWSER_PORT||4353)});
console.log('HURU_BROWSER_READY');
process.on('SIGTERM',()=>void app.close().then(()=>{store.close();process.exit();}));
