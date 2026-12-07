import { createHash } from 'node:crypto';
import { z } from 'zod';

const transcript=z.string().max(18000).refine(value=>value===value.trim(),'Use exact trimmed transcripts.');
const conditions=['quiet','background-noise','normal-pauses','technical-vocabulary','code-switch'] as const;
const captureSchema=z.object({
  version:z.literal('communication-capture-v1'),language:z.literal('en'),
  recognition:z.object({engine:z.string().trim().min(1).max(200),version:z.string().trim().min(1).max(200)}).strict(),
  tts:z.object({voice:z.string().trim().min(1).max(200),local:z.boolean(),verifiedAudible:z.boolean()}).strict(),
  samples:z.array(z.object({id:z.string().trim().min(1).max(200),reference:transcript.refine(value=>value.length>0),hypothesis:transcript,technicalTerms:z.array(z.string().trim().min(1).max(300)).max(100),codeSwitch:z.boolean(),participantReviewed:z.boolean(),condition:z.enum(conditions)}).strict()).min(1).max(50),
}).strict().refine(value=>new Set(value.samples.map(sample=>sample.id)).size===value.samples.length,'Duplicate sample IDs.');
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
// Preserve punctuation inside identifiers/numbers (node.js, foo_bar, 3.14, C++).
// Only sentence punctuation at whitespace token edges is ignored.
export const normalizedWords=(value:string)=>value.normalize('NFC').toLowerCase().split(/\s+/u).map(word=>word.replace(/^[\p{Ps}\p{Pi}"',!?;:]+|[\p{Pe}\p{Pf}"'.,!?;:]+$/gu,'').replace(/^\.+(?!\d)/u,'')).filter(Boolean);

export function wordErrors(reference:readonly string[],hypothesis:readonly string[]){
  if(reference.length*hypothesis.length>4_000_000)throw new Error('Communication alignment work limit exceeded.');
  if(!reference.length||!hypothesis.length)return {substitutions:0,deletions:reference.length,insertions:hypothesis.length,errors:reference.length+hypothesis.length,referenceWords:reference.length,hypothesisWords:hypothesis.length,wer:reference.length?1:null};
  // Rolling edit-distance rows keep memory bounded for large transcripts.
  // Every cell carries the selected alignment's S/D/I counts; ties prefer
  // substitution, then deletion, then insertion deterministically.
  type Cell={substitutions:number;deletions:number;insertions:number};
  const total=(cell:Cell)=>cell.substitutions+cell.deletions+cell.insertions;
  let previous:Cell[]=Array.from({length:hypothesis.length+1},(_,insertions)=>({substitutions:0,deletions:0,insertions}));
  for(let i=1;i<=reference.length;i++){
    const current:Cell[]=[{substitutions:0,deletions:i,insertions:0}];
    for(let j=1;j<=hypothesis.length;j++){
      const diagonal=previous[j-1]!;
      if(reference[i-1]===hypothesis[j-1])current.push({...diagonal});
      else{
        const choices=[{...diagonal,substitutions:diagonal.substitutions+1},{...previous[j]!,deletions:previous[j]!.deletions+1},{...current[j-1]!,insertions:current[j-1]!.insertions+1}];
        current.push(choices.reduce((best,item)=>total(item)<total(best)?item:best));
      }
    }
    previous=current;
  }
  const counts=previous[hypothesis.length]!;
  return {...counts,errors:total(counts),referenceWords:reference.length,hypothesisWords:hypothesis.length,wer:reference.length?total(counts)/reference.length:null};
}
const containsPhrase=(words:string[],phrase:string[])=>phrase.length>0&&words.some((_,index)=>phrase.every((word,offset)=>words[index+offset]===word));

/** Offline operator-supplied captures only; no audio inference or authenticity claim. */
export function evaluateCommunication(raw:unknown){
  const parsed=captureSchema.safeParse(raw);
  if(!parsed.success)throw new Error('Invalid communication evaluation capture.');
  const capture=parsed.data;
  const prepared=capture.samples.map(sample=>({sample,reference:normalizedWords(sample.reference),hypothesis:normalizedWords(sample.hypothesis)}));
  // Preflight the whole capture before any quadratic alignment work begins.
  let totalCells=0;
  for(const {reference,hypothesis} of prepared){
    if(!reference.length)throw new Error('Invalid communication evaluation capture.');
    const cells=reference.length*hypothesis.length;totalCells+=cells;
    if(cells>4_000_000||totalCells>20_000_000)throw new Error('Communication alignment work limit exceeded.');
  }
  const samples=prepared.map(({sample,reference,hypothesis})=>{
    const terms=[...new Map(sample.technicalTerms.map(term=>{const words=normalizedWords(term);return [JSON.stringify(words),words] as const;})).values()];
    // Recall counts only terms actually present in the supplied reference.
    const eligible=terms.filter(term=>containsPhrase(reference,term));
    const found=eligible.filter(term=>containsPhrase(hypothesis,term)).length;
    return {idHash:hash(sample.id),condition:sample.condition,referenceCharacters:sample.reference.length,hypothesisCharacters:sample.hypothesis.length,...wordErrors(reference,hypothesis),technicalTerms:{referenceCount:eligible.length,recognizedCount:found,missingCount:eligible.length-found,recall:eligible.length?found/eligible.length:null,excludedNotInReferenceCount:terms.length-eligible.length},participantReviewed:sample.participantReviewed,englishCoverageEligible:!sample.codeSwitch&&sample.condition!=='code-switch',codeSwitchUnverified:sample.codeSwitch||sample.condition==='code-switch'};
  });
  const aggregate=(rows:typeof samples)=>{
    const sums=rows.reduce((sum,row)=>({referenceWords:sum.referenceWords+row.referenceWords,hypothesisWords:sum.hypothesisWords+row.hypothesisWords,substitutions:sum.substitutions+row.substitutions,deletions:sum.deletions+row.deletions,insertions:sum.insertions+row.insertions,errors:sum.errors+row.errors,technicalReferenceCount:sum.technicalReferenceCount+row.technicalTerms.referenceCount,technicalRecognizedCount:sum.technicalRecognizedCount+row.technicalTerms.recognizedCount}),{referenceWords:0,hypothesisWords:0,substitutions:0,deletions:0,insertions:0,errors:0,technicalReferenceCount:0,technicalRecognizedCount:0});
    return {sampleCount:rows.length,...sums,wer:sums.referenceWords?sums.errors/sums.referenceWords:null,technicalMissingCount:sums.technicalReferenceCount-sums.technicalRecognizedCount,technicalRecall:sums.technicalReferenceCount?sums.technicalRecognizedCount/sums.technicalReferenceCount:null};
  };
  return {version:'communication-evaluation-report-v1',language:'en',recognitionFingerprint:hash(JSON.stringify(capture.recognition)),tts:{voiceFingerprint:hash(capture.tts.voice),local:capture.tts.local,audibilityReported:capture.tts.verifiedAudible,localAudibilityReported:capture.tts.local&&capture.tts.verifiedAudible,authenticityVerified:false},aggregate:aggregate(samples),englishCoverage:aggregate(samples.filter(sample=>sample.englishCoverageEligible)),conditions:conditions.map(condition=>({condition,...aggregate(samples.filter(sample=>sample.condition===condition))})),samples,provenanceVerified:false,participantReviewAuthenticityVerified:false,qualityPass:null,note:'Offline text comparison of operator-supplied captures only. Alignment is bounded to 4 million word-pair cells per sample and 20 million per capture. No universal threshold or quality pass is asserted. Code-switch samples remain unverified and do not establish English coverage. Participant review and TTS audibility are reported, not authenticated. Results do not grade accents, establish mastery or learning benefit, prove other languages, or authorize provider usage.'};
}
