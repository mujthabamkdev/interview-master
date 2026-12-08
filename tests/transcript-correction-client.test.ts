import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Exercise the actual component methods with synthetic requests, without Angular,
// browser devices, or providers, following the existing client lifecycle fixtures.
function member(path:string, name:string) {
  const source = ts.createSourceFile(path, readFileSync(path,'utf8'), ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(ts.isClassDeclaration)!;
  const method = declaration.members.find(item => item.name?.getText(source) === name)!;
  return (method as ts.MethodDeclaration).body!.getText(source);
}
const correction = new Function(ts.transpile(`async function correction(session:any,turn:any) ${member('src/app/app.component.ts','correctTranscript')}`, {target:ts.ScriptTarget.ES2022}) + '; return correction;')();
const updateReportSession = new Function(`return function(updated) ${member('src/app/app.component.ts','updateReportSession')}`)();
function fixture(failure:'save'|'refresh'|'report'|'none'='refresh') {
  const assessed={status:'assessed',score:80,evidence:[{quote:'Original wording'}],strengths:['Old strength'],improvements:['Old gap'],nextExercise:'Old task',rubricVersion:'v1'};
  const session={id:'interview',assessment:assessed,recap:{quote:'Original wording',gap:'Old recap'},turns:[{id:'turn',question:'Question',answer:'Original wording',assessment:assessed},{id:'other',question:'Other question',answer:'Unaffected answer',assessment:assessed}],transcript:[{role:'candidate',content:'Original wording'}],postCallReview:{status:'complete',groups:[{assessment:assessed}]}};
  const unrelated={id:'unrelated',assessment:assessed};
  const calls:string[]=[];
  const state:any={
    accessToken:'owner-a',transcriptCorrection:{turn:'Corrected wording'},practiceBusy:false,recapBusyId:'',debriefVoiceSessionId:'',practiceError:'',
    deliveryReview:{id:'old-source'},learnerEvidence:{id:'old-evidence'},recapError:'old-error',learningPlan:{memory:{observations:['old-assessment']}},diagnosticState:{old:true},practice:{corrections:[]},
    sessions:[session,unrelated],selectedHistory:session,lastSession:session,
    async request(path:string){calls.push(path);if(failure==='save')throw new Error('Save failed');if(path==='/api/practice/corrections')return {id:'saved-correction',text:'Corrected wording'};if(failure==='refresh'||failure==='report'&&path.startsWith('/api/interviews/'))throw new Error('Refresh failed');return path==='/api/practice'?{corrections:[{turnId:'turn',text:'Corrected wording'}]}:{...session,recap:undefined,assessment:{status:'not_assessed'},turns:[{...session.turns[0],answer:'Corrected wording',assessment:{status:'not_assessed'}}]};},
    async refreshLearningAfterCheck(){calls.push('learning');if(failure==='refresh')throw new Error('Refresh failed');state.learningPlan={memory:{observations:[]}};},
    updateReportSession, mapInterview(value:any){return value;},mapTranscript(value:any){return value.turns.map((turn:any)=>({role:'candidate',content:turn.answer}));},
    clearSourceMeasurements(){}, notify(){},errorText(error:Error){return error.message;},
  };
  return {state,session,unrelated,calls};
}
test('a saved transcript correction invalidates displayed reports and memory even when every refresh fails', async () => {
  const {state,session,unrelated,calls}=fixture();
  await correction.call(state,session,{id:'turn'});
  assert.equal(state.deliveryReview,undefined);assert.equal(state.learnerEvidence,undefined);assert.equal(state.learningPlan,undefined);assert.equal(state.diagnosticState,undefined);assert.equal(state.practice,undefined);assert.equal(state.recapError,undefined);
  const updated=state.selectedHistory;
  assert.equal(updated,state.lastSession);assert.equal(updated,state.sessions[0]);assert.equal(state.sessions[1],unrelated);
  assert.equal(updated.recap,undefined);assert.equal(updated.assessment.status,'not_assessed');assert.equal(updated.assessment.score,undefined);
  assert.equal(updated.turns[0].answer,'Corrected wording');assert.equal(updated.turns[0].originalAnswer,'Original wording');assert.equal(updated.turns[0].originalAssessment.score,80);assert.equal(updated.turns[0].assessment.status,'not_assessed');assert.equal(updated.turns[1],session.turns[1]);
  assert.equal(updated.transcript[0].content,'Corrected wording');assert.equal(updated.postCallReview.status,'superseded');assert.deepEqual(updated.postCallReview.groups,[]);
  assert.ok(calls.includes('/api/practice'));assert.ok(calls.includes('/api/interviews/interview'));assert.ok(calls.includes('learning'),'all refreshes are independently attempted');
  assert.match(state.practiceError,/Correction saved.*Refresh failed/);assert.equal(state.practiceBusy,false);
});
test('a rejected transcript correction preserves current report and observations', async () => {
  const {state,session}=fixture('save');
  await correction.call(state,session,{id:'turn'});
  assert.deepEqual(state.deliveryReview,{id:'old-source'});assert.deepEqual(state.learnerEvidence,{id:'old-evidence'});assert.ok(state.learningPlan);assert.equal(state.selectedHistory,session);assert.equal(session.assessment.score,80);
  assert.equal(state.recapError,'old-error');assert.equal(state.practiceError,'Save failed');assert.equal(state.practiceBusy,false);
});
test('report refresh failure preserves the invalidation while independently loading practice and learning', async () => {
  const {state,session}=fixture('report');await correction.call(state,session,{id:'turn'});
  assert.equal(state.selectedHistory.turns[0].answer,'Corrected wording');assert.equal(state.selectedHistory.assessment.status,'not_assessed');assert.equal(state.selectedHistory.recap,undefined);
  assert.deepEqual(state.learningPlan.memory.observations,[]);assert.equal(state.practice.corrections[0].text,'Corrected wording');assert.match(state.practiceError,/Correction saved/);
});
test('successful transcript refresh restores authoritative saved report', async () => {
  const {state,session}=fixture('none');await correction.call(state,session,{id:'turn'});
  assert.equal(state.selectedHistory.turns[0].answer,'Corrected wording');assert.equal(state.practice.corrections[0].text,'Corrected wording');assert.equal(state.practiceError,'');assert.equal(state.practiceBusy,false);
});
test('a correction response cannot repopulate a different signed-in workspace', async () => {
  const {state,session}=fixture();state.request=async()=>{state.accessToken='owner-b';state.practiceBusy=false;return {id:'saved-correction'};};
  await correction.call(state,session,{id:'turn'});
  assert.equal(state.selectedHistory,session);assert.equal(state.practiceError,'');assert.equal(state.practiceBusy,false);
});
test('holding visual describes interviewer pause without claiming microphone capture stopped', () => {
  const getter=new Function(`return function() ${member('src/app/interviewer-visual.component.ts','speechState')}`)();
  assert.equal(getter.call({speaking:false,phase:'holding'}),'Thinking time · interviewer paused');
});

test('returned skipped questions remain available after conversation controls but close after substantive answers', async () => {
  const { isConversationTurn } = await import('../shared/interview-turns.js');
  const getter = new Function('isConversationTurn', `return function() ${member('src/app/app.component.ts','textDrillReturnable')}`)(isConversationTurn);
  const root = { id:'root', skipped:true, answer:'Skip', followUpResolved:true };
  for (const interviewerAction of ['clarify','repeat','wait','candidate_question']) {
    const state = {textDrillTurns:[root,{id:'control',returnOfTurnId:'root',answer:'Please clarify',interviewerAction},{id:'returned',returnOfTurnId:'root',answer:'Skip again',skipped:true}]};
    assert.deepEqual(getter.call(state),[root],interviewerAction);
    state.textDrillTurns.push({id:'answered',returnOfTurnId:'root',answer:'My substantive response'});
    assert.deepEqual(getter.call(state),[]);
  }
});


test('resolved text drill count includes only fresh substantive answered questions', async () => {
  const { isConversationTurn } = await import('../shared/interview-turns.js');
  const getter = new Function('isConversationTurn', `return function() ${member('src/app/app.component.ts','textDrillResolvedCount')}`)(isConversationTurn);
  const state={textDrillTurns:[
    {id:'control',answer:'Clarify please',interviewerAction:'clarify',followUpResolved:true},
    {id:'fresh',answer:'Substantive answer',followUpResolved:true},
    {id:'returned',returnOfTurnId:'root',answer:'Returned answer',followUpResolved:true},
  ]};
  assert.equal(getter.call(state),1);
});


test('conversation controls do not generate answer coaching cards', async () => {
  const { isConversationTurn } = await import('../shared/interview-turns.js');
  const getter = new Function('isConversationTurn', `return function() ${member('src/app/app.component.ts','textDrillCoaching')}`)(isConversationTurn);
  const answer={id:'answer',answer:'Substantive response'};
  const skip={id:'skip',answer:'Skip',skipped:true};
  const state={strictMode:false,textDrillTurns:[{id:'control',answer:'Wait please',interviewerAction:'wait'},answer,skip]};
  assert.deepEqual(getter.call(state),[answer,skip]);
  state.strictMode=true;assert.deepEqual(getter.call(state),[]);
});


test('presented continuation text reaches transcript, current question, readback and guided reply', async () => {
  const { interviewerTurnText, isConversationTurn } = await import('../shared/interview-turns.js');
  const compile=(name:string,args:string[],dependencies:Record<string,unknown>={})=>new Function(...Object.keys(dependencies),ts.transpile(`function method(${args.join(',')}) ${member('src/app/app.component.ts',name)}`,{target:ts.ScriptTarget.ES2022})+';return method;')(...Object.values(dependencies));
  const mapping=compile('mapTranscript',['interview:any'],{interviewerTurnText,isConversationTurn});
  const getter=compile('currentQuestion',[]);
  const continuation={question:'Canonical packet prompt',interviewerAction:'wait',interviewerMessage:{action:'clarify',text:'Presented clarification'},answer:'Could you repeat?'};
  const transcript=mapping({turns:[{question:'Legacy question'},continuation]});
  assert.equal(transcript[0].content,'Legacy question');
  assert.equal(transcript[1].content,'Presented clarification');
  assert.equal(continuation.question,'Canonical packet prompt');
  const state:any={transcript,questionVoice:true,stopSpeechInputForPlayback(){},voicePreview:{stop(){}},readbackVoice:{stop(){},readAloud(text:string){state.heard=text;}},async sendAnswer(){return true;},sessionElapsed:0,currentInterviewTurnId:'continuation',sessionComplete:false};
  Object.defineProperty(state,'currentQuestion',{get(){return getter.call(state);}});
  compile('speakQuestion',[]).call(state);
  assert.equal(state.heard,'Presented clarification');
  const reply=await new Function(ts.transpile(`async function reply(answer:string,turnId:string,signal:any,span?:any) ${member('src/app/app.component.ts','submitSpokenAnswer')}`,{target:ts.ScriptTarget.ES2022})+';return reply;')().call(state,'Candidate response','prior',{});
  assert.equal(reply.question,'Presented clarification');
});

test('new and resumed text responses reveal within the room after render; polls and stale sessions do not', () => {
  const rendered:Array<()=>void>=[];
  const room={scrollTop:0,clientTop:1,clientHeight:200,getBoundingClientRect(){return {top:100};}};
  const latest={getBoundingClientRect(){return {top:850-room.scrollTop,bottom:950-room.scrollTop};}};
  const chat={closest(selector:string){assert.equal(selector,'.live-room-content');return room;},querySelectorAll(selector:string){assert.equal(selector,'.from-interviewer');return [latest];}};
  const selectors:string[]=[];
  const reveal=new Function('afterNextRender','document',ts.transpile(`function reveal(interviewId:string) ${member('src/app/app.component.ts','revealLatestTextResponse')}`,{target:ts.ScriptTarget.ES2022})+';return reveal;')(
    (callback:()=>void)=>rendered.push(callback), {querySelector(selector:string){selectors.push(selector);return chat;}});
  const state:any={sessionLiveVoice:false,sessionId:'active',sessionStage:'closed',accessToken:'owner',transcript:[{role:'interviewer',content:'Latest clarification'}],textChatUpdateKey:'',textChatScrollGeneration:0};
  reveal.call(state,'active');assert.equal(room.scrollTop,0,'waits for rendered room');
  state.sessionStage='live'; rendered.shift()!();
  assert.equal(room.scrollTop,737,'reveals the message in the actual scroll container without scrolling past it to coaching');
  room.scrollTop=50;reveal.call(state,'active');
  assert.equal(rendered.length,0,'identical polls preserve history reading position');
  state.transcript.push({role:'interviewer',content:'New response'});
  reveal.call(state,'active');assert.equal(rendered.length,1);
  state.sessionId='different';rendered.shift()!();assert.equal(room.scrollTop,50);
  state.sessionId='active';state.transcript.push({role:'interviewer',content:'Another response'});
  reveal.call(state,'active');state.sessionStage='closed';rendered.shift()!();assert.equal(room.scrollTop,50);
  reveal.call(state,'active');state.sessionStage='live';rendered.shift()!();assert.equal(room.scrollTop,737,'same transcript on explicit resume reveals latest');
  state.transcript.push({role:'interviewer',content:'Already visible'});reveal.call(state,'active');rendered.shift()!();assert.equal(room.scrollTop,737,'a visible response leaves room position alone');
  assert.ok(selectors.every(selector=>selector==='.live-text-chat'));
  state.sessionLiveVoice=true;reveal.call(state,'active');assert.equal(rendered.length,0);
  room.scrollTop=0;state.sessionLiveVoice=false;reveal.call(state,'active');rendered.shift()!();assert.equal(room.scrollTop,737,'typing recovery reveals unchanged transcript after the native layout removed it');
});
