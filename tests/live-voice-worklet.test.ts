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
  const port = { postMessage: (data: unknown) => messages.push(data), onmessage: (_event: { data: ArrayBuffer | { type: string; speaking: boolean } }) => {} };
  const Worklet = runInNewContext(`${source}\nInterviewAudio`, {
    ArrayBuffer, Int16Array, Uint8Array, sampleRate: LIVE_VOICE_SAMPLE_RATE,
    AudioWorkletProcessor: class { port = port; },
    registerProcessor() {},
  });
  const worklet = new Worklet({ processorOptions: { frameSamples } });
  return {
    messages,
    speech(speaking: boolean) { port.onmessage({ data: { type: 'candidate-activity', speaking } }); },
    queue(value: number) { port.onmessage({ data: new Int16Array(frameSamples).fill(value).buffer }); },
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

test('avatar amplitude follows rendered output, not queued frames or microphone noise', () => {
  const audio = audioWorklet();
  const levels = () => audio.messages.filter((event: any) => event?.type === 'playback-level') as { level: number }[];
  audio.render(10, .5);
  assert.ok(levels().every(event => event.level === 0), 'Microphone energy cannot animate the interviewer');
  for (let i = 0; i < 3; i++) audio.queue(1000);
  audio.render(10);
  assert.equal(levels().at(-1)!.level, 0, 'Queued audio waiting for buffering is silent');
  audio.queue(1000); audio.render(10);
  const quiet = levels().at(-1)!.level;
  assert.ok(quiet > 0 && quiet < .5);
  audio.speech(true); audio.render();
  assert.equal(levels().at(-1)!.level, 0, 'Interruption immediately closes the rendered mouth');
  audio.speech(false);
  for (let i = 0; i < 4; i++) audio.queue(8000);
  audio.render(10);
  assert.ok(levels().at(-1)!.level > quiet, 'Mouth responds to actual output amplitude');
  assert.ok(levels().length <= 8, 'Amplitude reporting is bounded rather than every audio quantum');
});
