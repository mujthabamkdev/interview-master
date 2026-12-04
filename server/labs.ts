import type { FastifyInstance } from 'fastify';
import ts from 'typescript';
import { curriculum } from '../shared/curriculum.js';
import { z } from 'zod';
import type { VaultStore } from './store.js';
import { createArtifactRevision } from './practice.js';
import { createHash } from 'node:crypto';
export async function registerLabRoutes(app:FastifyInstance, store?:VaultStore) {
 app.get('/api/curriculum',async()=>curriculum.map(({tests,...exercise})=>({...exercise,hasTests:!!tests})));
 app.post('/api/labs/prepare',async(req,reply)=>{
  const parsed=z.object({exerciseId:z.string().max(80),code:z.string().max(30000)}).safeParse(req.body);
  if(!parsed.success)return reply.code(400).send({error:'Choose an exercise and provide code under 30,000 characters.'});
  const exercise=curriculum.find(e=>e.id===parsed.data.exerciseId);
  if(!exercise?.tests)return reply.code(400).send({error:'This exercise is assessed through an explanation, not executable tests.'});
  // Transpilation only: candidate source is never executed in the companion process.
  const output=ts.transpileModule(parsed.data.code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
  const errors=(output.diagnostics??[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
  if(errors.length)return reply.code(400).send({error:errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText,' ')).join('\n').slice(0,2000)});
  const artifact=store?createArtifactRevision(store,req.ownerId,{taskId:exercise.id,kind:'code',content:{code:parsed.data.code}}):undefined;
  const testVersion=`browser-${createHash('sha256').update(exercise.tests).digest('hex').slice(0,20)}`;
  return {code:output.outputText.replace(/^Object\.defineProperty\(exports,.*$/gm, '').replace(/^exports\.[^\n]*$/gm, ''),tests:exercise.tests,timeoutMs:2500,artifactId:artifact?.id,contentHash:artifact?.contentHash,testVersion,disclaimer:'Practice checks run in a browser sandbox. Client-reported results are linked to this revision and are not a tamper-proof assessment.'};
 });
}
