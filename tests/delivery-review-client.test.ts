import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import ts from 'typescript';

const source=ts.createSourceFile('app.ts',readFileSync('src/app/app.component.ts','utf8'),ts.ScriptTarget.Latest,true);
const declaration=source.statements.find(ts.isClassDeclaration)!;
const method=(name:string)=>{
  const member=declaration.members.find(item=>item.name?.getText(source)===name) as ts.MethodDeclaration;
  return new Function(ts.transpile(`async function run(session:any) ${member.body!.getText(source)}`,{target:ts.ScriptTarget.ES2022})+'; return run;')();
};
const prepare=method('prepareDeliveryReview'),request=method('requestDelivery');
const reviewed={interviewId:'round',sourceHash:'a'.repeat(64),sources:[{turnId:'turn',text:'My saved words.'}]};
function fixture(){
  const calls:{path:string;body?:any}[]=[];
  const state:any={accessToken:'owner',practiceBusy:false,practiceError:'',deliverySourceReview:undefined,deliveryTranscriptConfirmed:false,deliveryReview:undefined,
    async request(path:string,options?:any){calls.push({path,body:options?.body?JSON.parse(options.body):undefined});return options?{id:'review',interviewId:'round'}:reviewed;},
    cancelDeliveryReview(){this.deliverySourceReview=undefined;this.deliveryTranscriptConfirmed=false;},errorText(error:Error){return error.message;},
  };
  return {state,calls};
}
test('transcript preview generates no coaching; only explicit confirmation submits the exact source',async()=>{
  const {state,calls}=fixture();await prepare.call(state,{id:'round'});
  assert.deepEqual(state.deliverySourceReview,reviewed);assert.equal(state.deliveryReview,undefined);assert.equal(state.deliveryTranscriptConfirmed,false);assert.equal(calls.length,1);
  await request.call(state,{id:'round'});assert.equal(calls.length,1,'unconfirmed review sends nothing');
  state.deliveryTranscriptConfirmed=true;await request.call(state,{id:'another'});assert.equal(calls.length,1,'confirmation belongs to one round');
  await request.call(state,{id:'round'});
  assert.deepEqual(calls[1].body,{interviewId:'round',sourceHash:reviewed.sourceHash,recognitionQuality:'adequate',consent:true});
  assert.equal(state.deliveryReview.id,'review');assert.equal(state.deliverySourceReview,undefined);assert.equal(state.deliveryTranscriptConfirmed,false);assert.equal(state.practiceBusy,false);
});
test('stale source rejection resets confirmation and exposes no coaching',async()=>{
  const {state}=fixture();await prepare.call(state,{id:'round'});state.deliveryTranscriptConfirmed=true;
  state.request=async()=>{throw new Error('The transcript changed. Review it again.');};
  await request.call(state,{id:'round'});
  assert.equal(state.deliveryReview,undefined);assert.equal(state.deliverySourceReview,undefined);assert.equal(state.deliveryTranscriptConfirmed,false);assert.match(state.practiceError,/transcript changed/);assert.equal(state.practiceBusy,false);
});
test('source fetch and coaching responses do not restore another owner’s private state',async()=>{
  for(const action of [prepare,request]){
    const {state}=fixture();state.deliverySourceReview=reviewed;state.deliveryTranscriptConfirmed=true;
    state.request=async()=>{state.accessToken='another-owner';state.deliverySourceReview=undefined;state.deliveryReview=undefined;state.practiceBusy=false;return reviewed;};
    await action.call(state,{id:'round'});
    assert.equal(state.deliverySourceReview,undefined);assert.equal(state.deliveryReview,undefined);assert.equal(state.practiceBusy,false);assert.equal(state.practiceError,'');
  }
});
