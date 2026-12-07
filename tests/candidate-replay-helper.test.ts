import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateReplayEntries, requestedReplayEntry, replaySelectionForUpdate, releaseReplayPlayer, replaySeekPosition, replayTime } from '../src/app/candidate-replay.js';

test('candidate clips retain exact turn linkage and split-clip order without invented transcript offsets',()=>{
 const clips=[{sessionId:'session',url:'blob:one',turnId:'a',bytes:12,durationMs:7000},{sessionId:'session',url:'blob:two',turnId:'b',bytes:10,durationMs:11000},{sessionId:'session',url:'blob:three',turnId:'a',bytes:15,durationMs:9000}];
 const turns=[{id:'b',question:'Second question?',answer:'My second answer.'},{id:'a',question:'First question?',answer:'My whole first answer.'}];
 const before=structuredClone({clips,turns}),entries=candidateReplayEntries(clips,turns,'session');
 assert.deepEqual(entries.map(entry=>[entry.turnId,entry.part,entry.index,entry.question]),[['a',1,0,'First question?'],['b',1,1,'Second question?'],['a',2,2,'First question?']]);
 assert.ok(entries.every(entry=>entry.available));
 assert.equal(entries[2]!.answer,'My whole first answer.');
 assert.ok(entries.every(entry=>!('wordOffset' in entry)&&!('timelineOffset' in entry)));
 assert.deepEqual({clips,turns},before);
 assert.deepEqual(candidateReplayEntries(clips,[],'session'),[]);
 assert.equal(candidateReplayEntries([],turns).length,0);
});

test('remote, empty, malformed and zero-length clips are unavailable without a media request',()=>{
 for(const patch of [{url:'https://example.com/audio'},{url:'data:audio/wav;base64,aaa'},{url:''},{sessionId:'session',url:'blob:'},{bytes:0},{bytes:NaN},{durationMs:Infinity},{durationMs:0}]){
  assert.equal(candidateReplayEntries([{sessionId:'session',url:'blob:local',turnId:'a',bytes:10,durationMs:1000,...patch}],[{id:'a',question:'Question'}],'session')[0]!.available,false);
 }
});

test('within-clip seeking uses finite decoded bounds and never estimates missing duration',()=>{
 assert.equal(replaySeekPosition(-5,12),0);
 assert.equal(replaySeekPosition(6.5,12),6.5);
 assert.equal(replaySeekPosition(20,12),12);
 assert.equal(replaySeekPosition(20,Infinity),null);
 assert.equal(replaySeekPosition(NaN,12),null);
 assert.equal(replaySeekPosition(1,0),null);
 assert.equal(replayTime(65.9),'1:05');
 assert.equal(replayTime(Infinity),'Unavailable');
});

test('detaching a player pauses and clears its media source without revoking parent-owned URLs',()=>{
 const calls:string[]=[];
 const player={pause(){calls.push('pause');},removeAttribute(name:string){calls.push('remove '+name);},load(){calls.push('load');}};
 releaseReplayPlayer(player);
 assert.deepEqual(calls,['pause','remove src','load']);
 assert.doesNotThrow(()=>releaseReplayPlayer(undefined));
 calls.length=0;
 releaseReplayPlayer({...player,pause(){throw new Error('unloaded');}});
 assert.deepEqual(calls,['remove src','load']);
});

test('explicit requests reject cross-session, unknown, deleted and invalid media while keeping multipart order',()=>{
 const clips=[{sessionId:'other',turnId:'a',url:'blob:wrong',bytes:10,durationMs:1},{sessionId:'session',turnId:'a',url:'https://invalid',bytes:10,durationMs:1},{sessionId:'session',turnId:'b',url:'blob:unrelated',bytes:10,durationMs:1},{sessionId:'session',turnId:'a',url:'blob:first',bytes:10,durationMs:1},{sessionId:'session',turnId:'a',url:'blob:second',bytes:10,durationMs:1}];
 const turns=[{id:'a',question:'A'},{id:'b',question:'B'}];
 const entries=candidateReplayEntries(clips,turns,'session');
 const request={sessionId:'session',turnId:'a',sequence:1};
 assert.equal(requestedReplayEntry(entries,request,'session')?.url,'blob:first');
 assert.deepEqual(entries.filter(e=>e.turnId==='a').map(e=>e.part),[1,2,3]);
 for(const patch of [{sessionId:'other'},{sessionId:''},{turnId:'missing'},{turnId:''}])assert.equal(requestedReplayEntry(entries,{...request,...patch},'session'),undefined);
 assert.equal(requestedReplayEntry([],request,'session'),undefined);
 assert.deepEqual(candidateReplayEntries(clips,turns,''),[]);
 assert.deepEqual(candidateReplayEntries(clips,[], 'session'),[]);
});

test('unchanged evidence refresh preserves manually selected multipart clip but new click resets first part',()=>{
 const clips=['first','second'].map(name=>({sessionId:'session',turnId:'a',url:'blob:'+name,bytes:10,durationMs:1000}));
 const turns=[{id:'a',question:'A',answer:'Updated transcript'}];
 const entries=candidateReplayEntries(clips,turns,'session'),request={sessionId:'session',turnId:'a',sequence:7};
 assert.equal(replaySelectionForUpdate(entries,request,'session',7,'blob:second')?.url,'blob:second');
 assert.equal(replaySelectionForUpdate(entries,{...request,sequence:8},'session',7,'blob:second')?.url,'blob:first');
 assert.equal(replaySelectionForUpdate(entries.slice(0,1),request,'session',7,'blob:second')?.url,'blob:first');
 assert.equal(replaySelectionForUpdate([],request,'session',7,'blob:second'),undefined);
 assert.equal(replaySelectionForUpdate(candidateReplayEntries(clips,[],'session'),request,'session',7,'blob:second'),undefined);
 assert.equal(replaySelectionForUpdate(entries,{...request,sessionId:'other'},'session',7,'blob:second'),undefined);
});
