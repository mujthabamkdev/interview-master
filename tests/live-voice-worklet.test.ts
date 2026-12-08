import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_INPUT_BYTES, LIVE_VOICE_SAMPLE_RATE } from '../shared/live-voice.js';

const source = readFileSync('public/live-voice-worklet.js', 'utf8');
const frameSamples = LIVE_VOICE_FRAME_BYTES / 2;
const quantum = 128;

function audioWorklet() {
  const messages: unknown[] = [];
  let epoch = 0, sequence = 0;
  const port = { postMessage: (data: unknown) => messages.push(data), onmessage: (_event: { data: unknown }) => {} };
  const Worklet = runInNewContext(`${source}\nInterviewAudio`, {
    ArrayBuffer, Int16Array, Uint8Array, sampleRate: LIVE_VOICE_SAMPLE_RATE,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor() {},
  });
  const worklet = new Worklet({ processorOptions: { frameSamples } });
  return {
    messages,
    clear() { port.onmessage({ data: { type: 'clear-playback', epoch: ++epoch } }); },
    speech(speaking: boolean) { port.onmessage({ data: { type: 'candidate-activity', speaking } }); },
    queue(value: number, caption?: object) { port.onmessage({ data: { type: 'playback-frame', epoch, frameSequence: sequence++, turnId: 'turn-1', caption, pcm: new Int16Array(frameSamples).fill(value).buffer } }); },
    render(quanta = 1, mic = 0) {
      const heard: number[] = [];
      for (let i = 0; i < quanta; i++) {
        const speaker = new Float32Array(quantum);
        worklet.process([[new Float32Array(quantum).fill(mic)]], [[speaker]]);
        heard.push(speaker[0]! * 32768);
      }
      return heard;
    },
  };
}

test('live playback keeps the start and order of a burst and re-buffers after an underrun', () => {
  const audio = audioWorklet();
  const frames = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
  for (const value of frames) audio.queue(value);
  const quantaPerFrame = frameSamples / quantum;
  assert.deepEqual(audio.render(frames.length * quantaPerFrame), frames.flatMap(value => Array(quantaPerFrame).fill(value)));
  assert.deepEqual(audio.render(), [0]);
  audio.queue(9000);
  assert.deepEqual(audio.render(), [0]);
  for (const value of [10000, 11000, 12000]) audio.queue(value);
  assert.deepEqual(audio.render(), [9000]);
});

test('mic noise cannot interrupt Jack; confirmed speech interrupts playback and keeps streaming PCM', () => {
  const audio = audioWorklet();
  for (let i = 0; i < 12; i++) audio.queue(4000);
  assert.deepEqual(audio.render(), [4000]);
  assert.ok(audio.render(8, .2).every(value => value === 4000), '43 ms spike does not cut Jack off');
  audio.render();
  assert.ok(audio.render(30, .02).every(value => value === 4000), 'sustained background noise cannot cut Jack off');
  audio.speech(true);
  assert.ok(audio.render(15, .2).every(value => value === 0), 'confirmed speech immediately cuts off playback');
  audio.queue(4000);
  assert.ok(audio.render(80).every(value => value === 0), 'a brief pause does not replay the interrupted reply');
  const inputs = audio.messages.filter(message => message instanceof ArrayBuffer);
  assert.ok(inputs.length > 3);
  assert.ok(inputs.every(frame => frame.byteLength === LIVE_VOICE_INPUT_BYTES));
  const speech = inputs.find(frame => new Int16Array(frame, 0, frameSamples).some(sample => sample > 6000));
  assert.ok(speech);
  assert.ok(new Int16Array(speech, 0, frameSamples).some(sample => sample > 6000));
  assert.equal(new Uint8Array(inputs.at(-1)!)[LIVE_VOICE_FRAME_BYTES], 0);
  audio.speech(false);
  for (let i = 0; i < 4; i++) audio.queue(5000);
  assert.deepEqual(audio.render(), [5000], 'playback resumes after confirmed speech ends');
});


test('explicit playback clear silences queued output while microphone capture continues', () => {
  const audio = audioWorklet();
  for (let i = 0; i < 8; i++) audio.queue(4000);
  assert.deepEqual(audio.render(), [4000]);
  audio.clear();
  assert.ok(audio.render(30, .2).every(value => value === 0));
  const frames = audio.messages.filter(value => value instanceof ArrayBuffer) as ArrayBuffer[];
  assert.ok(frames.length > 0);
  assert.ok(new Int16Array(frames.at(-1)!, 0, frameSamples).some(value => value > 0));
});


test('captions wait for consumed frame starts including silence and underrun cushion', () => {
  const audio = audioWorklet();
  const caption = { text: 'Silent source', utteranceStartMs: 0, sourceStartMs: 0, sourceEndMs: 80 };
  const captions = () => audio.messages.filter((m: any) => m.type === 'playback-caption') as any[];
  audio.queue(0, caption); audio.queue(1000); audio.queue(2000, { ...caption, text: 'Later' });
  audio.render(20); assert.equal(captions().length, 0);
  audio.queue(3000); audio.render(); assert.equal(captions()[0].caption.text, 'Silent source');
  audio.render(59); assert.deepEqual(captions().map(m => m.frameSequence), [0, 2]);
  audio.queue(4000, caption); audio.render(20); assert.equal(captions().length, 2);
  audio.clear(); for (let i = 0; i < 4; i++) audio.queue(5000);
  audio.render(60); assert.equal(captions().length, 2);
});

test('overflow caps playback and never renders rejected frame captions', () => {
  const audio = audioWorklet();
  for (let i = 0; i < 25; i++) audio.queue(1000, { text: String(i) });
  assert.equal(audio.messages.filter((m: any) => m.type === 'playback-overflow').length, 1);
  audio.render(360);
  assert.equal(audio.messages.filter((m: any) => m.type === 'playback-caption').length, 24);
});
