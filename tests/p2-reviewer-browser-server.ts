// Disposable remote-auth fixture: no real accounts, provider calls, or persistent vault.
import {buildApp} from '../server/index.js';
import {createArtifactRevision,recordArtifactCheck} from '../server/practice.js';
import {VaultStore} from '../server/store.js';
import type {Interview,Profile} from '../shared/types.js';
const store=new VaultStore(':memory:',Buffer.alloc(32,67));
const identities=['candidate','reviewer','stranger'];
const app=await buildApp({store,env:{NODE_ENV:'test',INTERVIEW_DEPLOYMENT:'remote',INTERVIEW_ALLOWED_ORIGINS:'http://127.0.0.1:4577',SUPABASE_URL:'http://127.0.0.1:4577/mock-auth',SUPABASE_ANON_KEY:'sb_publishable_disposable_fixture',INTERVIEW_ALLOWED_EMAILS:identities.map(id=>id+'@fixture.invalid').join(',')},verifySupabaseToken:async token=>identities.includes(token)?{id:token,email:token+'@fixture.invalid',emailConfirmed:true,provider:'github',name:token}:undefined,generate:async()=>{throw Error('Provider calls forbidden in reviewer fixture');},coach:async()=>{throw Error('Provider calls forbidden in reviewer fixture');},providerStatuses:async()=>[]});
for(const identity of identities){
 const headers={authorization:'Bearer '+identity};const profile=(await app.inject({url:'/api/profile',headers})).json<Profile>();
 const response=await app.inject({method:'PUT',url:'/api/profile',headers,payload:{...profile,name:identity==='candidate'?'PRIVATE CANDIDATE PROFILE':'Fixture '+identity,role:'Engineer',goal:'Private goal '+identity,targetDate:'2027-06-01',weeklyHours:5,confirmed:true}});if(response.statusCode!==200)throw Error(response.body);
}
const secret=store.get<string>('_system','auth','remoteOwnerKey')!;
const {createHmac}=await import('node:crypto');const owner=createHmac('sha256',Buffer.from(secret,'base64')).update('candidate').digest('hex');
const profile=store.get<Profile>(owner,'profile','main')!;
const at=new Date().toISOString();store.put<Interview>(owner,'interviews','fixture-report',{id:'fixture-report',provider:'codex',round:'technical',mode:'learn',durationMinutes:5,createdAt:at,updatedAt:at,status:'completed',elapsedSeconds:60,profileSnapshot:profile,integrity:[],turns:[{id:'selected-answer',question:'Selected retry question',answer:'Selected text <img src=x onerror="window.reviewerInjected=true"> stays literal.',at},{id:'private-answer',question:'PRIVATE OTHER QUESTION',answer:'PRIVATE OTHER ANSWER',at}]});
for(const code of ['SELECTED ARTIFACT <img src=x onerror=window.reviewerInjected=true>','PRIVATE NEWER REVISION']){const artifact=createArtifactRevision(store,owner,{taskId:'signals',kind:'code',content:{code}});recordArtifactCheck(store,owner,artifact.id,{testVersion:'angular-rxjs-v1:sha256:'+'a'.repeat(64),environment:'restricted-container',results:[{name:'PRIVATE CHECK DETAILS',passed:true}]});}
await app.listen({host:'127.0.0.1',port:4577});console.log('P2_REVIEWER_READY');process.on('SIGTERM',()=>void app.close().then(()=>{store.close();process.exit();}));
