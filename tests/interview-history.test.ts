import test from 'node:test';
import assert from 'node:assert/strict';
import {emptyHistoryFilters,historyMetadata,filterInterviewHistory,parseHistoryFilters,writeHistoryFilters} from '../src/app/interview-history.js';
const saved={id:'old',title:'Technical interview',date:'2026-12-01T23:59:00Z',round:'technical',profileSnapshot:{role:'Engineer',company:'Old & Co'},targetPacket:{packet:{name:'Archived packet'}},liveVoice:false,turns:[{question:'Describe your work',answer:'Private answer keyword',assessment:{status:'assessed'}}]};
test('frozen historical metadata and combined filters preserve identity and exclude answer text',()=>{
  assert.deepEqual(historyMetadata(saved),{role:'Engineer',company:'Old & Co',label:'Archived packet',target:'Old & Co · Archived packet',round:'technical',date:'2026-12-01',mode:'guided',assessment:'assessed'});
  const sessions=[saved,{...saved,id:'other',profileSnapshot:{role:'Designer',company:'New Co'}}];
  assert.deepEqual(filterInterviewHistory(sessions,{query:'ARCHIVED',role:'Engineer',target:'Old & Co · Archived packet',round:'technical',from:'2026-12-01',to:'2026-12-01',mode:'guided',assessment:'assessed'}),[saved]);
  assert.deepEqual(filterInterviewHistory(sessions,{query:'Private answer keyword'}),[]);
  assert.equal(filterInterviewHistory(sessions,{}).length,2);
});
test('legacy modes stay unknown and only persisted markers identify voice or text',()=>{
  assert.equal(historyMetadata({}).mode,'unknown');
  assert.equal(historyMetadata({participationMode:'future'}).mode,'unknown');
  assert.equal(historyMetadata({liveVoice:true}).mode,'live');
  assert.equal(historyMetadata({liveVoice:false,textDrill:{}}).mode,'text');
  assert.equal(historyMetadata({participationMode:'text',liveVoice:false}).mode,'text');
});
test('assessment states never infer zero or treat missing evidence as assessed',()=>{
  assert.equal(historyMetadata({}).assessment,'unassessed');
  assert.equal(historyMetadata({assessment:{status:'not_assessed'}}).assessment,'unassessed');
  assert.equal(historyMetadata({...saved,turns:[...saved.turns,{question:'Another question',answer:'Unreviewed'}]}).assessment,'partial');
  for(const status of ['pending','failed','cancelled','superseded'])assert.equal(historyMetadata({...saved,postCallReview:{status}}).assessment,status);
  assert.equal(historyMetadata({...saved,postCallReview:{status:'complete'}}).assessment,'assessed');
});
test('URL filters safely roundtrip escaped labels while preserving answer and source params',()=>{
  const original=new URLSearchParams('answer=turn%2F1&source=history&hq=obsolete&hq=duplicate');
  const filters={...emptyHistoryFilters(),query:'C++ & <script>',target:'Old & Co · Archived packet',mode:'unknown'};
  const output=writeHistoryFilters(original,filters);
  assert.deepEqual(parseHistoryFilters(new URLSearchParams(output.toString())),filters);
  assert.equal(output.get('answer'),'turn/1');assert.equal(output.get('source'),'history');assert.equal(output.getAll('hq').length,1);
  assert.equal(original.get('hq'),'obsolete');
  assert.equal(writeHistoryFilters(output,emptyHistoryFilters()).get('hq'),null);
});
test('malformed calendar dates, unknown enums, reversed bounds recover without trapping history',()=>{
  const bad=parseHistoryFilters(new URLSearchParams('hfrom=2026-02-30&hto=bad&hmode=flying&hassessment=zero&hq='+ 'a'.repeat(300)));
  assert.equal(bad.from,'');assert.equal(bad.to,'');assert.equal(bad.mode,'');assert.equal(bad.assessment,'');assert.equal(bad.query.length,160);
  const reverse=parseHistoryFilters(new URLSearchParams('hfrom=2026-12-02&hto=2026-12-01'));
  assert.equal(reverse.from,'');assert.equal(reverse.to,'');
  assert.equal(historyMetadata({...saved,date:'2026-02-30'}).date,'');
  assert.deepEqual(filterInterviewHistory([{...saved,date:'bad'}],{from:'2026-01-01'}),[]);
});

test('conversation controls do not dilute substantive assessment coverage',()=>{
  for(const interviewerAction of ['repeat','wait','clarify','candidate_question'] as const){
    const control={question:'What did you say?',answer:'Please repeat',interviewerAction};
    assert.equal(historyMetadata({...saved,turns:[...saved.turns,control]}).assessment,'assessed');
    assert.equal(historyMetadata({turns:[control]}).assessment,'unassessed');
  }
});
