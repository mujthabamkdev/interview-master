import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { evaluateCommunication } from './communication-evaluation.js';

try{
  const args=process.argv.slice(2);
  if(args.length!==1||args[0]!.startsWith('-'))throw new Error('One local file required.');
  const file=await open(args[0]!,constants.O_RDONLY|constants.O_NONBLOCK);
  let raw:unknown;
  try{
    if(!(await file.stat()).isFile())throw new Error('Regular file required.');
    const bytes=Buffer.alloc(4*1024*1024+1);let count=0;
    while(count<bytes.length){const read=await file.read(bytes,count,bytes.length-count,null);if(!read.bytesRead)break;count+=read.bytesRead;}
    if(count===bytes.length)throw new Error('File too large.');
    raw=JSON.parse(bytes.subarray(0,count).toString('utf8'));
  }finally{await file.close();}
  console.log(JSON.stringify(evaluateCommunication(raw),null,2));
}catch{
  console.error('Communication evaluation failed. Supply one regular local communication-capture-v1 JSON file of at most 4 MiB. No transcript or provider was processed externally.');
  process.exitCode=1;
}
