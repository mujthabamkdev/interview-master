import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';

test('local model setup requires owner auth, same origin and a catalog-only request', async () => {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 19));
  const app = await buildApp({store, env:{NODE_ENV:'test'}, staticRoot:false});
  try {
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const response = await app.inject({method, url:'/api/local-models/setup', ...(method==='POST'?{payload:{modelId:'qwen3:8b'}}:{})});
      assert.equal(response.statusCode,401);
    }
    const auth = (await app.inject({method:'POST',url:'/api/auth/local'})).json();
    const headers = {authorization:`Bearer ${auth.accessToken}`};
    for (const origin of ['https://untrusted.example','http://127.0.0.1:9999']) {
      const response=await app.inject({method:'POST',url:'/api/local-models/setup',headers:{...headers,origin},payload:{modelId:'qwen3:8b'}});
      assert.equal(response.statusCode,403);
    }
    for(const payload of [{modelId:'https://example.com/model'},{modelId:'qwen3:8b',command:'ollama serve'},{modelId:'qwen3:8b',endpoint:'http://127.0.0.1:9000'},{modelId:'learner/existing:latest'}]) {
      const response=await app.inject({method:'POST',url:'/api/local-models/setup',headers,payload});
      assert.equal(response.statusCode,400,response.body);
    }
  } finally {await app.close();store.close();}
});

test('hosted owner cannot probe or install local models or select local inference', async () => {
  const store=new VaultStore(':memory:',Buffer.alloc(32,20));
  const app=await buildApp({store,staticRoot:false,env:{NODE_ENV:'test',INTERVIEW_REMOTE_MODE:'1',INTERVIEW_WEB_ORIGIN:'https://interview.example',SUPABASE_URL:'https://auth.example.invalid',SUPABASE_ANON_KEY:'sb_publishable_fixture'},verifySupabaseToken:async()=>({id:'fixture-owner',emailConfirmed:true,provider:'github'})});
  try {
    const headers={authorization:'Bearer fixture-token-for-local-boundary-check',origin:'https://interview.example'};
    for(const [method,url,payload] of [
      ['GET','/api/local-models',undefined],['GET','/api/local-models/setup',undefined],['POST','/api/local-models/setup',{modelId:'qwen3:8b'}],['DELETE','/api/local-models/setup',undefined],['POST','/api/providers/local/check',undefined],['POST','/api/interviews',{provider:'local',model:'local-fixture',round:'technical',mode:'learn',durationMinutes:15}],['POST','/api/coach',{provider:'local',model:'local-fixture',message:'Explain an index.'}],
    ] as const) {
      const response=await app.inject({method,url,headers,...(payload?{payload}:{})});
      assert.equal(response.statusCode,404,`${method} ${url}: ${response.body}`);
    }
  } finally {await app.close();store.close();}
});
