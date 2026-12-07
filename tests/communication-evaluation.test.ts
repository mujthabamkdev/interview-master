import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateCommunication, normalizedWords, wordErrors } from '../scripts/communication-evaluation.js';

function capture(reference='A bounded queue uses back pressure.',hypothesis='A bounded queue uses back pressure.'){
  return {version:'communication-capture-v1',language:'en',recognition:{engine:'PRIVATE engine',version:'PRIVATE version'},tts:{voice:'PRIVATE voice',local:true,verifiedAudible:true},samples:[{id:'PRIVATE sample id',reference,hypothesis,technicalTerms:['back pressure'],codeSwitch:false,participantReviewed:true,condition:'technical-vocabulary'}]};
}
test('standard word alignment counts substitutions deletions insertions and empty hypothesis',()=>{
  assert.deepEqual(wordErrors(['one','two'],['one','three']),{substitutions:1,deletions:0,insertions:0,errors:1,referenceWords:2,hypothesisWords:2,wer:0.5});
  assert.equal(wordErrors(['one','two'],['one']).deletions,1);
  assert.equal(wordErrors(['one'],['one','two']).insertions,1);
  const empty=evaluateCommunication(capture('one two','')).aggregate;assert.equal(empty.wer,1);assert.equal(empty.deletions,2);
  assert.equal(wordErrors(['one'],['one','two','three']).wer,2,'WER can exceed one with insertions');
});
test('normalization ignores case and sentence-edge punctuation while preserving identifiers and numbers',()=>{
  assert.deepEqual(normalizedWords('“CAFÉ,” (node.js) foo_bar C++ 3.14 14.'),['café','node.js','foo_bar','c++','3.14','14']);
  assert.equal(evaluateCommunication(capture('Cafe\u0301, uses Node.js!','CAFÉ uses node.js')).aggregate.wer,0);
  assert.equal(evaluateCommunication(capture('foo_bar 3.14 C++','foo bar 314 C')).aggregate.errors>0,true);
  assert.equal(evaluateCommunication(capture('.5 -3 007','5 3 7')).aggregate.substitutions,3);
});
test('alignment limits reject oversized pairs and total capture work before alignment',()=>{
  const words=Array(2100).fill('PRIVATE');
  assert.throws(()=>wordErrors(words,words),/^Error: Communication alignment work limit exceeded\.$/);
  assert.throws(()=>evaluateCommunication(capture(words.join(' '),words.join(' '))),/^Error: Communication alignment work limit exceeded\.$/);
  const input=capture(Array(650).fill('PRIVATE').join(' '),Array(650).fill('PRIVATE').join(' '));
  input.samples=Array.from({length:50},(_,i)=>({...input.samples[0]!,id:String(i)}));
  // Each pair fits, but 50 * 650 * 650 exceeds the aggregate budget.
  assert.throws(()=>evaluateCommunication(input),/^Error: Communication alignment work limit exceeded\.$/);
  assert.equal(wordErrors(words,[]).deletions,2100);assert.equal(wordErrors([],words).insertions,2100);
});
test('technical phrase recall requires normalized contiguous words actually present in reference',()=>{
  const input=capture('Back pressure uses Node.js and foo_bar.','BACK, pressure uses node.js and foo bar.');
  input.samples[0]!.technicalTerms=['back pressure','BACK PRESSURE','Node.js','foo_bar','absent phrase'];
  const report=evaluateCommunication(input),terms=report.samples[0]!.technicalTerms;
  assert.deepEqual(terms,{referenceCount:3,recognizedCount:2,missingCount:1,recall:2/3,excludedNotInReferenceCount:1});
  assert.equal(evaluateCommunication(capture('back pressure','back extra pressure')).samples[0]!.technicalTerms.missingCount,1);
});
test('code-switch samples never count as English coverage and report only redacted metrics',()=>{
  const input=capture('PRIVATE transcript terminology','PRIVATE transcript terminology');
  input.samples[0]!.technicalTerms=['PRIVATE transcript'];input.samples[0]!.codeSwitch=true;
  const report=evaluateCommunication(input);
  assert.equal(report.aggregate.sampleCount,1);assert.equal(report.englishCoverage.sampleCount,0);assert.equal(report.englishCoverage.wer,null);
  assert.equal(report.samples[0]!.codeSwitchUnverified,true);assert.match(report.samples[0]!.idHash,/^[a-f0-9]{64}$/);
  assert.equal(report.tts.localAudibilityReported,true);assert.equal(report.tts.authenticityVerified,false);assert.equal(report.qualityPass,null);assert.equal(report.provenanceVerified,false);
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|terminology/);
  input.samples[0]!.codeSwitch=false;input.samples[0]!.condition='code-switch';assert.equal(evaluateCommunication(input).englishCoverage.sampleCount,0);
  input.tts.local=false;assert.equal(evaluateCommunication(input).tts.localAudibilityReported,false);
});
test('invalid captures reject generically including duplicates unsupported languages and nontrimmed transcripts',()=>{
  const input=capture();
  for(const invalid of [{...input,language:'fr'},{...input,samples:[input.samples[0],input.samples[0]]},{...input,samples:[{...input.samples[0],reference:' trailing '}]},{...input,samples:[{...input.samples[0],reference:'!!!'}]},{...input,samples:Array.from({length:51},(_,i)=>({...input.samples[0],id:String(i)}))}]){
    assert.throws(()=>evaluateCommunication(invalid),error=>String(error)==='Error: Invalid communication evaluation capture.');
  }
});
test('CLI stays local and redacts errors and outputs while bounding regular input files',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'communication-evaluation-')),file=join(directory,'capture.json');
  const run=(...args:string[])=>spawnSync(process.execPath,['--import','tsx','scripts/check-communication.ts',...args],{encoding:'utf8',timeout:15000});
  try{
    await writeFile(file,JSON.stringify(capture()));let result=run(file);assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).qualityPass,null);assert.doesNotMatch(result.stdout,/PRIVATE/);
    await writeFile(file,'{PRIVATE invalid transcript');result=run(file);assert.equal(result.status,1);assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE/);
    await writeFile(file,' '.repeat(4*1024*1024+1));assert.equal(run(file).status,1);
    assert.equal(run(directory).status,1);assert.equal(run('/dev/null').status,1);assert.equal(run().status,1);
  }finally{await rm(directory,{recursive:true,force:true});}
});
