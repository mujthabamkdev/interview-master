import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLearningPlan } from '../server/learning.js';
import { defaultProfile } from '../shared/seed.js';
import type { Interview } from '../shared/types.js';
function session(score:number,mode:'learn'|'exam'='exam',provider:'codex'|'claude'='codex'):Interview{return{id:Math.random().toString(),provider,round:'technical',mode,durationMinutes:30,createdAt:'2026-01-01',updatedAt:'2026-01-01',status:'completed',integrity:[],profileSnapshot:defaultProfile,turns:[{id:'t',question:'q',answer:'My evidence',at:'2026-01-01',assessment:{status:'assessed',score,strengths:[],improvements:[],evidence:[{quote:'My evidence',observation:'Specific'}],nextExercise:'Explain',rubricVersion:'v1'}}]};}
test('progress begins with no fabricated evidence',()=>{const p=buildLearningPlan(defaultProfile,[],[]);assert.equal(p.signals.length,0);assert.equal(p.independentInterviews,0);assert.equal(p.recommended.length,3);});
test('coached answers do not create independent improvement',()=>{const p=buildLearningPlan(defaultProfile,[session(20,'learn'),session(50,'learn'),session(90,'learn')],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');assert.equal(p.signals[0]?.independentAttempts,0);});
test('integrity events exclude an exam from independent trend',()=>{const s=session(90);s.integrity=[{type:'paste',at:'now'}];const p=buildLearningPlan(defaultProfile,[session(30),session(50),s],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
test('model/provider changes are not comparable trend evidence',()=>{const p=buildLearningPlan(defaultProfile,[session(20),session(40),session(80,'exam','claude')],[]);assert.equal(p.signals[0]?.trend,'insufficient_evidence');});
test('three comparable exam answers can identify a plateau',()=>{const p=buildLearningPlan(defaultProfile,[session(60),session(63),session(61)],[]);assert.equal(p.signals[0]?.trend,'plateau');assert.match(p.signals[0]!.next,/prerequisite/);});
