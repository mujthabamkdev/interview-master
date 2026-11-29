import type { FastifyInstance } from 'fastify';
import { execFile } from 'node:child_process';import { promisify } from 'node:util';
import { access,mkdtemp,writeFile,readFile,rm } from 'node:fs/promises';import { constants } from 'node:fs';
import { join,resolve,delimiter } from 'node:path';import { tmpdir } from 'node:os';import { z } from 'zod';
const exec=promisify(execFile);let transcribing=false;
async function binary(name:string){for(const directory of (process.env.PATH||'').split(delimiter)){const path=join(directory,name);try{await access(path,constants.X_OK);return path;}catch{}}return undefined;}
export async function speechStatus(){const model=resolve(process.env.WHISPER_MODEL||'.data/models/ggml-tiny.en.bin');const [whisper,ffmpeg]=await Promise.all([binary('whisper-cli'),binary('ffmpeg')]);let available=false;try{await access(model,constants.R_OK);available=true;}catch{}return{ready:!!whisper&&!!ffmpeg&&available,engine:'whisper.cpp',message:!whisper||!ffmpeg?'Install whisper.cpp and ffmpeg to use private local dictation.':!available?'Download the local speech model with npm run setup:speech.':'Local speech is ready. Audio stays on this computer.',model,whisper,ffmpeg};}
export async function registerSpeechRoutes(app:FastifyInstance,statusFor:typeof speechStatus=speechStatus){
 app.get('/api/speech',async()=>{const status=await speechStatus();return{ready:status.ready,engine:status.engine,message:status.message};});
 app.post('/api/speech/transcribe',async(request,reply)=>{
  const parsed=z.object({base64:z.string().min(1).max(7*1024*1024)}).parse(request.body);
  if(!/^[A-Za-z\d+/]*={0,2}$/.test(parsed.base64))return reply.code(400).send({error:'Invalid audio encoding.'});
  const buffer=Buffer.from(parsed.base64,'base64');if(buffer.length>5*1024*1024)return reply.code(413).send({error:'Keep dictation under 5 MB (about one minute).'});
  if(transcribing)return reply.code(409).send({error:'Local transcription is busy. Wait for it to finish.'});
  transcribing=true;let directory:string|undefined;
  try{
   const status=await statusFor();if(!status.ready)return reply.code(503).send({error:status.message});
   directory=await mkdtemp(join(tmpdir(),'interview-audio-'));
   const input=join(directory,'audio.webm'),wav=join(directory,'audio.wav'),out=join(directory,'transcript');await writeFile(input,buffer,{mode:0o600});
   await exec(status.ffmpeg!,['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file,pipe','-i',input,'-t','90','-ar','16000','-ac','1','-c:a','pcm_s16le',wav],{timeout:20000,maxBuffer:10000});
   await exec(status.whisper!,['-m',status.model,'-f',wav,'-l','en','-nt','-otxt','-of',out,'-t','4','-d','90000'],{timeout:90000,maxBuffer:1024*1024});
   const text=(await readFile(out+'.txt','utf8')).trim().slice(0,18000);return{text,engine:'whisper.cpp',local:true};
  }catch{return reply.code(503).send({error:'Local transcription could not complete. Check the model and audio permissions, or type your answer.'});}
  finally{try{if(directory)await rm(directory,{recursive:true,force:true});}finally{transcribing=false;}}
 });
}
