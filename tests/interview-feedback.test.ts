import test from 'node:test';
import assert from 'node:assert/strict';
import {hasInterviewFeedback} from '../shared/interview-feedback.js';
test('answer feedback is available even when unrelated answers cannot form a round score',()=>{
  assert.equal(hasInterviewFeedback({assessment:{status:'not_assessed'},turns:[{assessment:{status:'assessed',score:82}},{assessment:{status:'assessed',score:65}}]}),true);
});
test('missing, invalidated and nonnumeric feedback stays unavailable',()=>{
  for(const session of [{},{turns:[]},{assessment:{status:'not_assessed',score:82}},{turns:[{assessment:{status:'not_assessed',score:82}}]},{assessment:{status:'assessed',score:NaN}}])assert.equal(hasInterviewFeedback(session),false);
  assert.equal(hasInterviewFeedback({assessment:{status:'assessed',score:0}}),true);
});
