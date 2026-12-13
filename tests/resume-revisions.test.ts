import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VaultStore } from '../server/store.js';
import { registerResumeRevisionRoutes, resumeTextHash, exportResumeRevisions, importResumeRevisions, resolveApprovedResume } from '../server/resume-revisions.js';
import { extractResumeSegments } from '../shared/resume-revisions.js';

test('extractive revisions reject overlap, invented spans and split characters', () => {
  for (const spans of [[{start:0,end:99}],[{start:0,end:4},{start:2,end:5}],[{start:3,end:2}]]) assert.throws(() => extractResumeSegments('Hello',spans));
  assert.throws(() => extractResumeSegments('😀',[{start:0,end:1}]));
  assert.equal(extractResumeSegments('Hello world',[{start:6,end:11},{start:0,end:5}]),'world\nHello');
});

test('immutable source, explicit decisions, isolation, stale packets, export and validated backup', async () => {
  const dir = await mkdtemp(join(tmpdir(),'resume-test-'));
  const store = new VaultStore(join(dir,'vault.sqlite'),Buffer.alloc(32,7));
  const app = Fastify();
  app.decorateRequest('ownerId','alice');
  app.setErrorHandler((error,_req,reply) => reply.code((error as {statusCode?:number}).statusCode ?? 400).send({error:(error as Error).message}));
  await registerResumeRevisionRoutes(app,store);
  const text = 'Built APIs.\nReviewed code.', targetPacketId = randomUUID();
  store.put('alice','profile','main',{confirmed:true,resumeText:text});
  store.put('alice','target-packets',targetPacketId,{version:1});
  const post = async (path:string,payload:unknown) => app.inject({method:'POST',url:'/api/resume-revisions/'+path,payload:payload as object});
  try {
    assert.equal((await post('bases',{expectedSourceHash:resumeTextHash('stale')})).statusCode,409);
    const base = (await post('bases',{expectedSourceHash:resumeTextHash(text)})).json();
    store.put('alice','profile','main',{confirmed:true,resumeText:'Changed'});
    const proposalInput = {baseId:base.id,targetPacketId,expectedVersion:1,segments:[{start:12,end:text.length}]};
    assert.equal((await post('proposals',{...proposalInput,text:'Invented achievement'})).statusCode,400);
    const proposal = (await post('proposals',proposalInput)).json();
    assert.equal(proposal.text,'Reviewed code.');
    assert.throws(() => resolveApprovedResume(store,'alice',proposal.id));
    assert.equal((await post(`proposals/${proposal.id}/approve`,{})).statusCode,400);
    store.put('alice','target-packets',targetPacketId,{version:2});
    assert.equal((await post(`proposals/${proposal.id}/approve`,{consent:true})).statusCode,409);
    store.put('alice','target-packets',targetPacketId,{version:1,archivedAt:new Date().toISOString()});
    assert.equal((await post('proposals',proposalInput)).statusCode,409);
    store.put('alice','target-packets',targetPacketId,{version:1});
    assert.equal((await post(`proposals/${proposal.id}/approve`,{consent:true})).statusCode,200);
    assert.throws(() => resolveApprovedResume(store,'bob',proposal.id));
    assert.throws(() => resolveApprovedResume(store,'alice',proposal.id,randomUUID()));
    assert.equal((await app.inject({url:`/api/resume-revisions/proposals/${proposal.id}/export`})).body,proposal.text);
    assert.equal((await post(`proposals/${proposal.id}/reject`,{})).statusCode,409);
    const rejected = (await post('proposals',proposalInput)).json();
    await post(`proposals/${rejected.id}/reject`,{});
    assert.throws(() => resolveApprovedResume(store,'alice',rejected.id));
    const state = exportResumeRevisions(store,'alice');
    assert.equal(state.bases[0]!.text,text);
    const tampered = structuredClone(state);tampered.proposals[0]!.text='Invented';
    assert.throws(() => importResumeRevisions(store,'bob',tampered));
    assert.equal(exportResumeRevisions(store,'bob').bases.length,0);
    importResumeRevisions(store,'bob',state);
    assert.equal(resolveApprovedResume(store,'bob',proposal.id).text,proposal.text);
    assert.equal((await app.inject({method:'DELETE',url:`/api/resume-revisions/bases/${base.id}`})).statusCode,409);
    store.put('alice','target-packets',targetPacketId,{version:2,resumeRevisionId:proposal.id});
    assert.equal((await app.inject({method:'DELETE',url:`/api/resume-revisions/proposals/${proposal.id}`})).statusCode,409);
    store.delete('alice','target-packets',targetPacketId);
    for (const id of [proposal.id,rejected.id]) assert.equal((await app.inject({method:'DELETE',url:`/api/resume-revisions/proposals/${id}`})).statusCode,200);
    assert.equal((await app.inject({method:'DELETE',url:`/api/resume-revisions/bases/${base.id}`})).statusCode,200);
    assert.deepEqual(exportResumeRevisions(store,'alice'),{bases:[],proposals:[]});
  } finally { await app.close();store.close();await rm(dir,{recursive:true,force:true}); }
});
