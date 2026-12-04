import type { FastifyInstance } from 'fastify';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { VaultStore } from './store.js';
import { createArtifactRevision, recordArtifactCheck } from './practice.js';
const exec=promisify(execFile);
const image='interview-master-lab:local';
export const nativeFixtures = {
 signals:{title:'Angular signal state',instruction:'Export createSearchState() returning query = signal(\'\'), results = signal([]), and total = computed(() => results().length). Explain why total should be computed rather than manually synchronized.',starterCode:"import { signal, computed } from '@angular/core';\nexport function createSearchState() {\n  // Return query, results and total signals.\n}\n"},
 race:{title:'RxJS request cancellation',instruction:'Export createResults(filters$, request) returning a stream that uses the latest request only, recovers from an inner request failure, and continues listening for filter changes. Explain cancellation and the error boundary.',starterCode:"import { switchMap, catchError, EMPTY } from 'rxjs';\nexport function createResults(filters$, request) {\n  // Return an observable.\n}\n"}
};
export const dockerArguments=(name:string,id:keyof typeof nativeFixtures,imageRef=image)=>['run','--rm','-i','--name',name,'--read-only','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--pids-limit','64','--memory','256m','--cpus','1','--user','1000:1000','--tmpfs','/opt/lab/work:rw,nosuid,nodev,size=1m,uid=1000,gid=1000,mode=0700','--tmpfs','/tmp:rw,nosuid,nodev,size=64m',imageRef,id];

/** Candidate source travels only over stdin; no host files or sockets enter the container. */
function runContainer(name:string,id:keyof typeof nativeFixtures,code:string,signal:AbortSignal,imageRef=image):Promise<string>{
 if(signal.aborted)return Promise.reject(new Error('The local exercise was cancelled.'));
 return new Promise((resolve,reject)=>{
  const child=spawn('docker',dockerArguments(name,id,imageRef),{shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true});
  const output:Buffer[]=[];
  let bytes=0, failure:Error|undefined;
  const stop=(error:Error)=>{if(failure)return;failure=error;child.kill('SIGKILL');};
  const cancel=()=>stop(new Error('The local exercise was cancelled.'));
  const timeout=setTimeout(()=>stop(new Error('The exercise exceeded the 20-second limit.')),20000);
  timeout.unref();
  signal.addEventListener('abort',cancel,{once:true});
  const collect=(chunk:Buffer,keep:boolean)=>{
   bytes+=chunk.length;
   if(bytes>256*1024){stop(new Error('The local exercise exceeded its output limit.'));return;}
   if(keep)output.push(chunk);
  };
  child.stdout.on('data',(chunk:Buffer)=>collect(chunk,true));
  child.stderr.on('data',(chunk:Buffer)=>collect(chunk,false));
  child.stdin.on('error',()=>{/* A closed input pipe is reported through process completion. */});
  child.once('error',()=>{failure=new Error('Local runner unavailable. Start Docker and build the lab image described in Learning.');});
  child.once('close',()=>{
   clearTimeout(timeout);signal.removeEventListener('abort',cancel);
   if(failure)reject(failure);else resolve(Buffer.concat(output).toString('utf8'));
  });
  child.stdin.end(code,'utf8');
 });
}
export async function registerNativeLabRoutes(app:FastifyInstance,store?:VaultStore){
 let running=false;
 let activeController:AbortController|undefined;
 app.addHook('preClose',async()=>{activeController?.abort();});
 app.get('/api/native-labs',async()=>{
  try{await exec('docker',['image','inspect',image,'--format','{{.Id}}'],{timeout:5000,maxBuffer:10000});return {ready:true,exercises:nativeFixtures,message:'Local isolated Angular/RxJS runner ready.'};}
  catch{return {ready:false,exercises:nativeFixtures,message:'Build the optional local lab image: docker build -t interview-master-lab:local labs. Docker must be running.'};}
 });
 app.post('/api/native-labs/run',async(request,reply)=>{
  const {exerciseId,code}=z.object({exerciseId:z.enum(['signals','race']),code:z.string().min(1).max(30000)}).parse(request.body);
  if(running)return reply.code(409).send({error:'A local lab is already running. Wait for it to finish.'});
  running=true;
  const name=`interview-lab-${randomUUID()}`;
  const controller=new AbortController();activeController=controller;
  const abort=()=>controller.abort();
  const disconnected=()=>{if(!reply.raw.writableEnded)abort();};
  request.raw.once('aborted',abort);reply.raw.once('close',disconnected);
  let artifact:ReturnType<typeof createArtifactRevision>|undefined;
  try{
   artifact=store?createArtifactRevision(store,request.ownerId,{taskId:exerciseId,kind:'code',content:{code}}):undefined;
   const imageInfo=await exec('docker',['image','inspect',image,'--format','{{.Id}}'],{timeout:5000,maxBuffer:10000,shell:false});
   const imageId=imageInfo.stdout.trim();
   if(!/^sha256:[a-f0-9]{64}$/.test(imageId))throw new Error('The local runner image identity could not be verified. Rebuild the lab image.');
   const testVersion=`angular-rxjs-v1:${imageId}`;
   const stdout=await runContainer(name,exerciseId,code,controller.signal,imageId);
   const lines=stdout.trim().split('\n');
   const line=[...lines].reverse().find(l=>{try{return JSON.parse(l)?.channel==='interview-master-native';}catch{return false;}});
   if(!line)throw new Error('The runner did not return a valid test result. Start Docker and rebuild the lab image if needed.');
   const parsed=JSON.parse(line);
   const results=Array.isArray(parsed.results)?parsed.results.slice(0,20):[],error=typeof parsed.error==='string'?parsed.error.slice(0,600):undefined;
   if(store&&artifact)recordArtifactCheck(store,request.ownerId,artifact.id,{testVersion,environment:'restricted-container',results,error});
   return {passed:parsed.passed===true,results,error,artifactId:artifact?.id,contentHash:artifact?.contentHash,testVersion,disclaimer:'Practice checks run locally in a restricted container. Results apply only to the saved revision, not to later code or general competence.'};
  }catch(error){return reply.code(503).send({error:error instanceof Error?error.message:'Local runner failed.',artifactId:artifact?.id});}
  finally{request.raw.removeListener('aborted',abort);reply.raw.removeListener('close',disconnected);await exec('docker',['rm','-f',name],{timeout:3000,maxBuffer:10000,shell:false}).catch(()=>undefined);activeController=undefined;running=false;}
 });
}
