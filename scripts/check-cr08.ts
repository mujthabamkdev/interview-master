import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { evaluateCR08 } from './cr08-evaluation.js';
try{
 const args=process.argv.slice(2);if(args.length!==1||args[0]!.startsWith('-'))throw Error('Local file required.');
 const file=await open(args[0]!,constants.O_RDONLY|constants.O_NONBLOCK);
 let bytes:Buffer;
 try{
  if(!(await file.stat()).isFile())throw Error('Regular file required.');
  bytes=Buffer.alloc(4*1024*1024+1);let count=0;
  while(count<bytes.length){const result=await file.read(bytes,count,bytes.length-count,null);if(!result.bytesRead)break;count+=result.bytesRead;}
  if(count===bytes.length)throw Error('Evidence exceeds limit.');bytes=bytes.subarray(0,count);
 }finally{await file.close();}
 const report=evaluateCR08(JSON.parse(bytes.toString('utf8')));console.log(JSON.stringify(report,null,2));if(!report.calibrationReady||!report.learningReady)process.exitCode=1;
}catch{console.error('Unable to evaluate local CR08 metadata. Supply one regular JSON file under 4 MiB. Claims remain withheld.');process.exitCode=1;}
