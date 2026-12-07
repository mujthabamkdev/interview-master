import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { CandidateRehearsal } from '../src/app/candidate-rehearsal.js';

function fixture(deferred = false) {
  const saved = new Map<string, PropertyDescriptor|undefined>();
  const install = (key: string, value: unknown) => { saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, {configurable: true, value}); };
  let stopCount = 0, constraints: unknown, grant!: (stream: unknown) => void;
  const listeners: (() => void)[] = [];
  const stream = {getTracks: () => [{stop: () => {stopCount++;}, addEventListener: (_: string, callback: () => void) => {listeners.push(callback);}}]};
  const recorders: Recorder[] = [];
  class Recorder {
    static isTypeSupported(type: string) { return type === 'video/webm'; }
    state = 'inactive'; mimeType = 'video/webm';
    ondataavailable?: ((event: {data: Blob}) => void)|null; onstop?: (() => void)|null; onerror?: (() => void)|null;
    constructor() {recorders.push(this);}
    start() {this.state = 'recording';}
    stop() {this.state = 'inactive'; queueMicrotask(() => {this.ondataavailable?.({data: new Blob(['candidate-only-video'])}); this.onstop?.();});}
  }
  const revoked: string[] = [];
  install('navigator', {mediaDevices: {getUserMedia: (value: unknown) => {constraints = value; return deferred ? new Promise(resolve => {grant = resolve;}) : Promise.resolve(stream);}}});
  install('MediaRecorder', Recorder);
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => 'blob:local-rehearsal'; URL.revokeObjectURL = value => {revoked.push(value);};
  const rehearsal = new CandidateRehearsal();
  return {rehearsal, recorders, revoked, listeners, get stopCount() {return stopCount;}, get constraints() {return constraints;}, grant: () => grant(stream), restore() {rehearsal.discard(); for (const [key, descriptor] of saved) {if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);} URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke;}};
}
test('camera-only rehearsal requests no microphone; stop releases devices and discard revokes replay', async () => {
  const f = fixture(); try {
    await f.rehearsal.start({audio: false, video: true}); assert.equal((f.constraints as any).audio, false);
    assert.equal(f.rehearsal.recording, true); await f.rehearsal.stop();
    assert.equal(f.stopCount, 1); assert.equal(f.rehearsal.playbackUrl, 'blob:local-rehearsal');
    f.rehearsal.clear(); assert.equal(f.rehearsal.playbackUrl, ''); assert.deepEqual(f.revoked, ['blob:local-rehearsal']);
  } finally {f.restore();}
});
test('late camera resolution after exit is stopped without retaining media', async () => {
  const f = fixture(true); try {
    const starting = f.rehearsal.start({audio: true, video: true}); f.rehearsal.discard(); f.grant(); await starting;
    assert.equal(f.stopCount, 1); assert.equal(f.recorders.length, 0); assert.equal(f.rehearsal.state, 'idle');
  } finally {f.restore();}
});
test('permission loss and recording errors discard chunks, tracks and replay', async () => {
  const f = fixture(); try {
    await f.rehearsal.start({audio: true, video: true}); f.listeners[0]!();
    assert.equal(f.rehearsal.state, 'error'); assert.equal(f.stopCount, 1); assert.equal(f.rehearsal.url, '');
    await f.rehearsal.start({audio: false, video: true}); f.recorders[1]!.onerror?.();
    assert.equal(f.rehearsal.state, 'error'); assert.equal(f.rehearsal.url, '');
  } finally {f.restore();}
});
test('oversize media fails closed and camera remains a deliberate choice', async () => {
  const f = fixture(); try {
    await f.rehearsal.start({audio: true, video: false}); assert.equal(f.recorders.length, 0);
    await f.rehearsal.start({audio: true, video: true});
    f.recorders[0]!.ondataavailable?.({data: {size: CandidateRehearsal.maxBytes + 1} as Blob});
    assert.equal(f.rehearsal.state, 'error'); assert.equal(f.rehearsal.url, ''); assert.equal(f.stopCount, 1);
  } finally {f.restore();}
});
test('a missing recorder stop event expires and releases the camera', async () => {
  const f = fixture(); try {
    await f.rehearsal.start({audio: false, video: true});
    f.recorders[0]!.stop = function () {this.state = 'inactive';};
    await f.rehearsal.stop();
    assert.equal(f.rehearsal.state, 'error'); assert.equal(f.stopCount, 1); assert.equal(f.rehearsal.url, '');
    assert.match(f.rehearsal.error, /did not finish/);
  } finally {f.restore();}
});


test('pausing discards recording and pending camera permission before saving interview progress', async () => {
  const source=readFileSync('src/app/app.component.ts','utf8');
  const body=source.match(/async pauseSession\(\):Promise<void>\{([\s\S]*?)\n  \}/)![1]!;
  const pause=new Function(`return async function () {${body}}`)();
  for(const pending of [false,true]){
    const f=fixture(pending);
    try{
      const starting=f.rehearsal.start({audio:true,video:true});
      if(!pending)await starting;
      assert.equal(f.rehearsal.state,pending?'requesting':'recording');
      let saved=0;
      const state={rehearsal:f.rehearsal,spokenStartGeneration:0,spokenState:{active:false},spokenLoop:{hasUnsubmittedAudio:false},
        async settlePendingAudio(){assert.equal(f.rehearsal.state,'idle');},
        async saveSessionProgress(){assert.equal(f.rehearsal.state,'idle');saved++;return true;},sessionPaused:false};
      await pause.call(state);
      if(pending){f.grant();await starting;}
      assert.equal(saved,1);assert.equal(state.sessionPaused,true);assert.equal(f.stopCount,1);
      assert.equal(f.rehearsal.stream,undefined);assert.equal(f.rehearsal.playbackUrl,'');
      assert.equal(f.rehearsal.state,'idle');if(pending)assert.equal(f.recorders.length,0);
    }finally{f.restore();}
  }
});
