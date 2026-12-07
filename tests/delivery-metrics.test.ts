import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildDeliveryMetrics,isCurrentDelivery,type DeliverySegment} from '../shared/delivery-metrics.js';
const transcript='Um maybe we can retry.';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const segment=(overrides:Partial<DeliverySegment>={}):DeliverySegment=>({id:'s1',text:transcript,speaker:'candidate',startMs:1000,endMs:6000,confidence:'high',trusted:true,timingCoverage:'complete',voicedSpans:[{startMs:2000,endMs:3000},{startMs:4000,endMs:5000}],...overrides});
const build=(segments?:DeliverySegment[])=>buildDeliveryMetrics({consent:true,transcript,sourceHash:hash({transcript,segments}),segments});
test('transcript cues retain exact definitions, counts and word denominator, never acoustic guesses',()=>{
 const result=build();assert.equal(result.transcriptStructure.wordCount.value,5);assert.equal(result.transcriptStructure.fillers.value,1);assert.equal(result.transcriptStructure.hedges.value,1);assert.deepEqual(result.transcriptStructure.fillers.denominator,{value:5,unit:'transcript-words'});
 assert.equal(result.acoustic.voicedRate.value,null);assert.equal(result.acoustic.pause.value,null);assert.equal(result.acoustic.overlap.value,null);assert.equal(result.timingCoverage.status,'unavailable');assert.deepEqual(result.sourceSegmentIds,[]);
});
test('trusted complete spans establish rate and internal pause with units and provenance',()=>{
 const result=build([segment()]);assert.equal(result.acoustic.voicedRate.value,150);assert.equal(result.acoustic.pause.value,1000);assert.deepEqual(result.acoustic.voicedRate.denominator,{value:2000,unit:'voiced-milliseconds'});assert.deepEqual(result.sourceSegmentIds,['s1']);assert.equal(result.timingCoverage.observedMilliseconds,3000);assert.equal(result.acoustic.overlap.value,null);
});
test('validated no internal gap is zero; missing spans remain unavailable',()=>{
 assert.equal(build([segment({voicedSpans:[{startMs:2000,endMs:5000}]})]).acoustic.pause.value,0);
 assert.equal(build([segment({voicedSpans:undefined})]).acoustic.pause.value,null);
 assert.equal(build([segment({voicedSpans:[]})]).acoustic.pause.value,null);
});
test('wait between utterances and leading/trailing recording silence are excluded',()=>{
 const segments=[segment({text:'Um maybe'}),segment({id:'s2',text:'we can retry.',startMs:100000,endMs:105000,voicedSpans:[{startMs:101000,endMs:102000}]})];
 const result=build(segments);assert.equal(result.timingCoverage.voicedMilliseconds,3000);assert.equal(result.timingCoverage.observedMilliseconds,4000);assert.equal(result.acoustic.pause.value,1000);assert.equal(result.acoustic.voicedRate.value,100);
});
test('bad clocks, partial coverage, reordered spans, low confidence and unknown speakers fail closed',()=>{
 const bad:Partial<DeliverySegment>[]=[{startMs:NaN},{endMs:1000},{startMs:-1},{confidence:'low'},{trusted:false},{speaker:'unknown'},{timingCoverage:'partial'},{text:'different'},{voicedSpans:[{startMs:4000,endMs:5000},{startMs:2000,endMs:3000}]},{voicedSpans:[{startMs:0,endMs:3000}]},{voicedSpans:[{startMs:2000,endMs:4000},{startMs:3000,endMs:5000}]}];
 for(const overrides of bad){const result=build([segment(overrides)]);assert.equal(result.acoustic.voicedRate.value,null,JSON.stringify(overrides));assert.equal(result.acoustic.pause.value,null);assert.ok(result.acoustic.pause.unavailableReason);assert.equal(result.timingCoverage.status,'unavailable');}
 assert.equal(build([segment(),segment()]).acoustic.pause.value,null);
 assert.equal(build([segment(),segment({id:'s2',startMs:0})]).acoustic.pause.value,null);
});
test('corrections stale saved provenance; disable and contest suppress observations',()=>{
 const result=build([segment()]);assert.equal(isCurrentDelivery(result,result.sourceHash),true);assert.equal(isCurrentDelivery(result,hash('corrected transcript')),false);assert.equal(isCurrentDelivery(result,'bad'),false);
 for(const options of [{consent:false},{consent:true,contested:true}]){const hidden=buildDeliveryMetrics({...options,transcript,sourceHash:result.sourceHash,segments:[segment()]});assert.equal(hidden.transcriptStructure.fillers.value,null);assert.equal(hidden.acoustic.voicedRate.value,null);assert.equal(isCurrentDelivery(hidden,result.sourceHash),false);assert.deepEqual(hidden.sourceSegmentIds,[]);}
 assert.throws(()=>buildDeliveryMetrics({consent:true,transcript,sourceHash:'bad'}),/SHA-256/);
});
test('empty transcript unavailable while nonempty transcript without cues has observed zero',()=>{
 const clean=buildDeliveryMetrics({consent:true,transcript:'We retry.',sourceHash:hash('We retry.')});assert.equal(clean.transcriptStructure.fillers.value,0);
 const empty=buildDeliveryMetrics({consent:true,transcript:'',sourceHash:hash('')});assert.equal(empty.transcriptStructure.fillers.value,null);
});
