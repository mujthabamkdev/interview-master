import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { LIVE_VOICE_CONNECT_TIMEOUT_MS } from '../shared/live-voice.js';
import { registerLiveInterview } from '../server/live-interview.js';
import type { LiveVoiceEngine } from '../server/live-voice-engine.js';
import type { Interview } from '../shared/types.js';

// The merged transport retains a ready worker across reconnects. Model warm-up is
// explicit through /api/speech/live-voice/retry; it no longer runs inside sockets.
class Socket extends EventEmitter {
  OPEN = 1; readyState = 1; bufferedAmount = 0; events: any[] = [];
  send(value: string) { this.events.push(JSON.parse(value)); }
  close() { if(this.readyState === 3)return; this.readyState = 3; this.emit('close'); }
}
function fixture() {
  let route!: (socket: WebSocket, request: unknown) => void;
  const app = {addHook(){},log:{error(){}},get(_path:string,_options:unknown,handler:typeof route){route=handler;}} as unknown as FastifyInstance;
  let opens=0,releases=0,authorized=true,available=true;
  let release:()=>Promise<boolean>=async()=>true;
  const engine = {available(){assert.fail('Socket creation must not load a model');},resolveVoice(){return undefined;},open(){opens++;return available;},release(){releases++;return release();},shutdown(){},send(){}} as unknown as LiveVoiceEngine;
  const current={id:'synthetic',liveVoice:true,status:'active',round:'technical',mode:'learn',durationMinutes:30,turns:[],profileSnapshot:{role:'Engineer',stack:[],projects:[],gaps:[]}} as unknown as Interview;
  const stop=registerLiveInterview(app,engine,owner=>owner==='owner-a'?current:undefined,()=>assert.fail('No audio to persist'),()=>true);
  return {stop,current,connect(callId=randomUUID(),owner='owner-a'){
    const socket=new Socket();route(socket as unknown as WebSocket,{ownerId:owner,params:{id:current.id},query:{callId},liveVoiceAuthorized:()=>authorized});return socket;
  },setAuthorized(value:boolean){authorized=value;},setAvailable(value:boolean){available=value;},setRelease(value:()=>Promise<boolean>){release=value;},get opens(){return opens;},get releases(){return releases;}};
}

test('reentrant close shares release and keeps a worker exclusive until cleanup completes',async()=>{
  const f=fixture();let finish!:(value:boolean)=>void;f.setRelease(()=>new Promise(resolve=>{finish=resolve;}));
  const first=f.connect();await f.stop('another-owner');assert.equal(first.readyState,1);
  assert.match(JSON.stringify(f.connect().events),/busy/);
  const ending=f.stop('owner-a');await Promise.resolve();assert.equal(first.readyState,3);assert.equal(f.releases,1);
  const again=f.stop('owner-a');assert.match(JSON.stringify(f.connect().events),/busy/);assert.equal(f.opens,1);
  finish(true);await Promise.all([ending,again]);
  f.setRelease(async()=>true);const next=f.connect();assert.equal(next.readyState,1);assert.equal(f.opens,2);
  await f.stop('owner-a');assert.equal(f.releases,2);
});

test('an unavailable worker is rejected without implicit model warm-up',()=>{
  const f=fixture();f.setAvailable(false);const socket=f.connect();assert.equal(socket.readyState,3);assert.equal(f.opens,1);assert.equal(f.releases,0);assert.match(JSON.stringify(socket.events),/unavailable/);
});

test('an expired authorization cannot claim the worker',()=>{
  const f=fixture();f.setAuthorized(false);assert.equal(f.connect().readyState,3);assert.equal(f.opens,0);assert.equal(f.releases,0);
});

test('prefill timeout releases ownership and permits a new call identity',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const f=fixture();const socket=f.connect();
  t.mock.timers.tick(LIVE_VOICE_CONNECT_TIMEOUT_MS-1);assert.equal(socket.readyState,1);
  t.mock.timers.tick(1);await tick();assert.equal(socket.readyState,3);assert.match(JSON.stringify(socket.events),/too long to connect/);assert.equal(f.releases,1);
  const retry=f.connect();assert.equal(retry.readyState,1);assert.equal(f.opens,2);await f.stop('owner-a');
});
