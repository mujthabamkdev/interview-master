/** Coaching observations only: never competence, identity, affect or hiring evidence. */
export interface DeliverySegment {
 id:string;text:string;speaker:'candidate'|'interviewer'|'unknown';startMs:number;endMs:number;
 confidence:'high'|'low';trusted:boolean;timingCoverage:'complete'|'partial';
 /** Actual detected voiced spans on the same recording clock, not answer elapsed time. */
 voicedSpans?:{startMs:number;endMs:number}[];
}
export interface DeliveryMetric {
 value:number|null;unit:'words'|'occurrences'|'words/voiced-minute'|'milliseconds';
 denominator:{value:number;unit:'transcript-words'|'voiced-milliseconds'|'observed-milliseconds'}|null;
 uncertainty:'transcript-dependent'|'measurement-dependent'|'unavailable';unavailableReason?:string;
}
export interface DeliveryMetrics {
 version:'delivery-metrics-v1';enabled:boolean;contested:boolean;sourceHash:string;sourceSegmentIds:string[];
 timingCoverage:{status:'complete'|'unavailable';candidateWords:number;transcriptWords:number;observedMilliseconds:number|null;voicedMilliseconds:number|null};
 transcriptStructure:{wordCount:DeliveryMetric;fillers:DeliveryMetric;hedges:DeliveryMetric;definitions:{fillers:string;hedges:string;words:string}};
 acoustic:{voicedRate:DeliveryMetric;pause:DeliveryMetric;overlap:DeliveryMetric};note:string;
}
export interface DeliveryMetricsInput {consent:boolean;contested?:boolean;transcript:string;sourceHash:string;segments?:readonly DeliverySegment[]}
const hashValid=(value:string)=>/^[a-f0-9]{64}$/.test(value);
const normalized=(value:string)=>value.trim().replace(/\s+/g,' ');
const words=(value:string)=>value.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)??[];
const unavailable=(unit:DeliveryMetric['unit'],reason:string):DeliveryMetric=>({value:null,unit,denominator:null,uncertainty:'unavailable',unavailableReason:reason});
/**
 * Caller computes SHA-256 over exact transcript AND segment provenance, including corrections.
 * Trust flags must originate in the recording pipeline, never candidate-supplied elapsed times.
 * Pauses are only internal gaps between voiced spans within each complete candidate segment;
 * inter-segment wait, interviewer time, leading/trailing silence and network delay are excluded.
 * Overlap remains unavailable: a segment list does not establish complete dual-channel coverage.
 */
export function buildDeliveryMetrics(input:DeliveryMetricsInput):DeliveryMetrics {
 if(!hashValid(input.sourceHash))throw new RangeError('sourceHash must be lowercase SHA-256');
 if(typeof input.transcript!=='string'||input.transcript.length>200000)throw new RangeError('Transcript exceeds supported bounds');
 const enabled=input.consent===true,blocked=!enabled||input.contested===true;
 const reason=!enabled?'Candidate has not enabled delivery observations.':input.contested?'Candidate contested these observations.':!words(input.transcript).length?'No transcript words available.':undefined;
 const count=words(input.transcript).length;
 const cue=(value:number,unit:DeliveryMetric['unit']):DeliveryMetric=>reason?unavailable(unit,reason):({value,unit,denominator:{value:count,unit:'transcript-words'},uncertainty:'transcript-dependent'});
 const result:DeliveryMetrics={version:'delivery-metrics-v1',enabled,contested:input.contested===true,sourceHash:input.sourceHash,sourceSegmentIds:[],timingCoverage:{status:'unavailable',candidateWords:0,transcriptWords:blocked?0:count,observedMilliseconds:null,voicedMilliseconds:null},transcriptStructure:{wordCount:cue(count,'words'),fillers:cue(words(input.transcript).filter(word=>/^(um|uh|erm)$/i.test(word)).length,'occurrences'),hedges:cue(words(input.transcript).filter(word=>/^(maybe|perhaps|possibly)$/i.test(word)).length,'occurrences'),definitions:{fillers:'Exact case-insensitive transcript tokens: um, uh, erm. Context may change meaning; no audio filler detection.',hedges:'Exact case-insensitive transcript tokens: maybe, perhaps, possibly. Uncertainty can be appropriate; no confidence judgment.',words:'Unicode letter/number tokens with internal apostrophes; transcript-dependent count.'}},acoustic:{voicedRate:unavailable('words/voiced-minute',reason??'Complete trusted voiced timing is unavailable.'),pause:unavailable('milliseconds',reason??'Complete trusted voiced timing is unavailable.'),overlap:unavailable('milliseconds',reason??'Complete simultaneous speaker-channel coverage is unavailable.')},note:'Optional, contestable coaching observations only. Transcript tokens and detected timing depend on source quality. No universal rate target or competence inference. Disable or contest to hide observations.'};
 if(reason)return result;
 const segments=input.segments;
 let timingReason:string|undefined;
 if(!segments?.length||segments.length>2000)timingReason='No bounded complete trusted segments available.';
 const ids=new Set<string>();let priorStart=-1,priorCandidateEnd=-1,observed=0,voiced=0,pause=0;
 const candidateText:string[]=[];
 if(!timingReason)for(const segment of segments!){
  if(!segment||typeof segment.id!=='string'||!segment.id||segment.id.length>128||ids.has(segment.id)||typeof segment.text!=='string'||segment.text.length>200000){timingReason='Invalid or duplicate segment provenance.';break;}
  ids.add(segment.id);
  if(segment.trusted!==true||segment.confidence!=='high'||segment.timingCoverage!=='complete'||!['candidate','interviewer'].includes(segment.speaker)){timingReason='Partial, untrusted, low-confidence or unknown-speaker timing.';break;}
  if(!Number.isFinite(segment.startMs)||!Number.isFinite(segment.endMs)||segment.startMs<0||segment.endMs<=segment.startMs||segment.startMs<priorStart){timingReason='Invalid or reordered recording timing.';break;}
  priorStart=segment.startMs;
  if(segment.speaker!=='candidate')continue;
  if(segment.startMs<priorCandidateEnd){timingReason='Overlapping candidate segments cannot establish unique voiced time.';break;}
  priorCandidateEnd=segment.endMs;candidateText.push(segment.text);
  if(!segment.voicedSpans?.length||segment.voicedSpans.length>10000){timingReason='Candidate voiced spans are missing.';break;}
  let lastEnd:number|undefined;
  for(const span of segment.voicedSpans){
   if(!Number.isFinite(span.startMs)||!Number.isFinite(span.endMs)||span.startMs<segment.startMs||span.endMs>segment.endMs||span.endMs<=span.startMs||(lastEnd!==undefined&&span.startMs<lastEnd)){timingReason='Invalid, overlapping or reordered voiced spans.';break;}
   voiced+=span.endMs-span.startMs;if(lastEnd!==undefined)pause+=span.startMs-lastEnd;lastEnd=span.endMs;
  }
  if(timingReason)break;
  observed+=segment.voicedSpans.at(-1)!.endMs-segment.voicedSpans[0]!.startMs;
 }
 if(!timingReason&&normalized(candidateText.join(' '))!==normalized(input.transcript))timingReason='Timed candidate segments do not cover the exact current transcript.';
 if(timingReason||voiced<=0){for(const key of ['voicedRate','pause'] as const)result.acoustic[key]=unavailable(result.acoustic[key].unit,timingReason??'No validated voiced duration.');return result;}
 result.sourceSegmentIds=segments!.map(segment=>segment.id);
 result.timingCoverage={status:'complete',candidateWords:count,transcriptWords:count,observedMilliseconds:observed,voicedMilliseconds:voiced};
 result.acoustic.voicedRate={value:count*60000/voiced,unit:'words/voiced-minute',denominator:{value:voiced,unit:'voiced-milliseconds'},uncertainty:'measurement-dependent'};
 result.acoustic.pause={value:pause,unit:'milliseconds',denominator:{value:observed,unit:'observed-milliseconds'},uncertainty:'measurement-dependent'};
 return result;
}
export function isCurrentDelivery(result:DeliveryMetrics|undefined|null,sourceHash:string):boolean {
 return !!result&&result.version==='delivery-metrics-v1'&&result.enabled===true&&result.contested!==true&&hashValid(sourceHash)&&result.sourceHash===sourceHash;
}
