import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalSpokenInterview, splitSpeechText } from '../src/app/local-spoken-interview.js';

// Everything runs against a synthetic device: no microphone, network or provider.
function device(options: { voices?: boolean; deferredMicrophone?: boolean; stopDelay?: number; failRecorderStartAt?: number } = {}) {
  let time = 0, id = 0, stoppedTracks = 0, level = .1;
  let voices = options.voices === false ? [] : [{ localService: true, lang: 'en-US', name: 'Natural English', voiceURI: 'natural-device-voice' }];
  let grantMicrophone!: (stream: unknown) => void;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const timers = new Map<number, { at: number; run: () => void; interval?: number }>();
  const voiceListeners = new Set<() => void>();
  const utterances: Utterance[] = [], recorders: Recorder[] = [];
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  class Utterance {
    voice: unknown; lang = ''; rate = 1; pitch = 1;
    onstart?: () => void; onend?: () => void; onerror?: (event: { error: string }) => void;
    constructor(public text: string) {}
  }
  class Recorder {
    state = 'inactive'; mimeType = 'audio/webm';
    ondataavailable?: (event: { data: Blob }) => void; onstop?: () => void;
    constructor() { recorders.push(this); }
    start() { if (recorders.length === options.failRecorderStartAt) throw new Error('recorder restart failed'); this.state = 'recording'; this.ondataavailable?.({ data: new Blob(['header']) }); }
    stop() { this.state = 'inactive'; const finish = () => { this.ondataavailable?.({ data: new Blob(['tail']) }); this.onstop?.(); }; if (options.stopDelay) setTimeout(finish, options.stopDelay); else finish(); }
  }
  class Context {
    state = 'running';
    createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData: (samples: Float32Array) => samples.fill(level) }; }
    createMediaStreamSource() { return { connect() {} }; }
    async close() { this.state = 'closed'; }
  }
  const track = { stop() { stoppedTracks++; }, addEventListener() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  install('performance', { now: () => time });
  install('navigator', { mediaDevices: { getUserMedia: () => options.deferredMicrophone ? new Promise(resolve => { grantMicrophone = resolve; }) : Promise.resolve(stream) } });
  install('MediaRecorder', Recorder);
  install('SpeechSynthesisUtterance', Utterance);
  install('window', { AudioContext: Context, speechSynthesis: {
    getVoices: () => voices,
    addEventListener: (_name: string, listener: () => void) => voiceListeners.add(listener),
    removeEventListener: (_name: string, listener: () => void) => voiceListeners.delete(listener),
    cancel() {}, speak: (utterance: Utterance) => { utterances.push(utterance); utterance.onstart?.(); },
  } });
  install('setTimeout', (run: () => void, delay: number) => { const key = ++id; timers.set(key, { at: time + delay, run }); return key; });
  install('clearTimeout', (key: number) => timers.delete(key));
  install('setInterval', (run: () => void, delay: number) => { const key = ++id; timers.set(key, { at: time + delay, run, interval: delay }); return key; });
  install('clearInterval', (key: number) => timers.delete(key));
  const flush = async () => { for (let n = 0; n < 15; n++) await Promise.resolve(); };
  return {
    utterances, recorders, flush,
    get stoppedTracks() { return stoppedTracks; },
    get voiceListeners() { return voiceListeners.size; },
    grantMicrophone() { grantMicrophone(stream); },
    silence() { level = 0; },
    speak() { level = .1; },
    loadVoices() { voices = [{ localService: true, lang: 'en-US', name: 'Natural English', voiceURI: 'natural-device-voice' }]; for (const listener of [...voiceListeners]) listener(); },
    async advance(ms: number) {
      for (let n = 0; n < ms; n += 50) {
        time += Math.min(50, ms - n);
        for (const [key, timer] of [...timers]) if (timer.at <= time && timers.has(key)) {
          if (timer.interval) timer.at += timer.interval; else timers.delete(key);
          timer.run();
        }
        await flush();
      }
    },
    restore() { for (const [key, descriptor] of saved) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); },
  };
}

function interview() {
  return new LocalSpokenInterview({ transcribe: async () => '', submit: async () => ({ question: '', turnId: '', complete: true }), draft() {}, change() {} });
}

test('resume replays an unheard question after on-device voice failure', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('What did you own?', 'turn-1');
    d.utterances[0]!.onerror?.({ error: 'synthesis-failed' });
    assert.equal(loop.state.phase, 'error');
    assert.equal(d.recorders.length, 0);
    await loop.resume();
    assert.equal(d.utterances.length, 2, 'retry must replay the question before collecting an answer');
    assert.equal(d.utterances[1]!.text, 'What did you own?');
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.recorders.length, 0);
    d.utterances[1]!.onend?.(); await d.advance(250);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 1);
  } finally { loop.stop(); d.restore(); }
});

for (const editedDraft of ['Corrected recovery draft.', '']) {
  test(`resume uses the edited recovery draft after voice failure (${editedDraft ? 'replaced' : 'cleared'})`, async () => {
    const d = device(), drafts: string[] = [], submissions: string[] = [];
    const loop = new LocalSpokenInterview({
      transcribe: async () => 'I repaired the service.',
      submit: async answer => { submissions.push(answer); return { question: '', turnId: '', complete: true }; },
      draft: text => drafts.push(text), change() {},
    });
    try {
      await loop.start('Describe the incident.', 'turn-1', 'Original recovery draft.');
      d.utterances[0]!.onerror?.({ error: 'synthesis-failed' });
      await loop.resume(editedDraft);
      d.utterances[1]!.onend?.(); await d.advance(550);
      d.silence(); await d.advance(3000); await loop.settle();
      const expected = [editedDraft, 'I repaired the service.'].filter(Boolean).join(' ');
      assert.deepEqual(drafts, [expected]);
      assert.deepEqual(submissions, [expected]);
    } finally { loop.stop(); d.restore(); }
  });
}

test('resume appends retained audio to the edited draft and preserves its hold', async () => {
  const d = device(), drafts: string[] = [], clips: Blob[] = [], attempts: Blob[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async clip => { attempts.push(clip); if (attempts.length === 1) throw new Error('temporary failure'); return 'I repaired the service.'; },
    clip: clip => clips.push(clip),
    submit: async () => { assert.fail('held audio must not submit on recovery'); },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1', 'Original recovery draft.');
    d.utterances[0]!.onend?.(); await d.advance(550);
    await loop.takeThinkingTime();
    assert.equal(loop.state.phase, 'error');
    assert.equal(loop.hasUnsubmittedAudio, true);
    await loop.resume('Corrected recovery draft.');
    assert.deepEqual(attempts, [clips[0], clips[0]], 'retry must transcribe the same retained clip');
    assert.deepEqual(drafts, ['Corrected recovery draft. I repaired the service.']);
    assert.equal(loop.state.phase, 'paused');
    assert.equal(loop.hasUnsubmittedAudio, false);
    assert.equal(d.recorders.length, 1, 'held retry must not open a new recorder');
  } finally { loop.stop(); d.restore(); }
});

test('on-device voices may arrive asynchronously before the bounded readiness timeout', async () => {
  const d = device({ voices: false }), loop = interview();
  try {
    await loop.start('Describe the result.', 'turn-1');
    assert.equal(loop.state.phase, 'preparing');
    assert.equal(d.recorders.length, 0);
    d.loadVoices(); await d.flush();
    assert.equal(d.utterances.length, 1);
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.voiceListeners, 0, 'readiness listener must be removed after playback starts');
  } finally { loop.stop(); d.restore(); }
});

test('pausing during the playback tail prevents a late recorder from opening', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('Describe the result.', 'turn-1');
    d.utterances[0]!.onend?.();
    await loop.takeThinkingTime(); await d.advance(500);
    assert.equal(loop.state.phase, 'paused');
    assert.equal(d.recorders.length, 0);
    await loop.resume();
    assert.equal(loop.state.phase, 'listening', 'a fully heard question should not be replayed');
    assert.equal(d.utterances.length, 1);
  } finally { loop.stop(); d.restore(); }
});

test('pausing while microphone permission is pending cannot start voice or leak the granted stream', async () => {
  const d = device({ deferredMicrophone: true }), loop = interview();
  try {
    const starting = loop.start('Describe your role.', 'turn-1');
    await loop.takeThinkingTime();
    d.grantMicrophone(); await starting;
    assert.equal(loop.state.phase, 'paused');
    assert.equal(d.utterances.length, 0);
    assert.equal(d.recorders.length, 0);
    assert.ok(d.stoppedTracks > 0, 'late granted stream must be stopped');
  } finally { loop.stop(); d.restore(); }
});

test('pausing mid-question replays it on resume while explicit interruption proceeds to listening', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1');
    await loop.takeThinkingTime(); await loop.resume();
    assert.equal(d.utterances.length, 2);
    assert.equal(loop.state.phase, 'speaking');
    loop.interrupt(); await d.advance(250);
    assert.equal(loop.state.phase, 'listening');
    await loop.takeThinkingTime(); await loop.resume();
    assert.equal(d.utterances.length, 2, 'explicit interruption acknowledges the question');
    assert.equal(loop.state.phase, 'listening');
  } finally { loop.stop(); d.restore(); }
});

test('stopping while voices load removes callbacks and cannot restart playback later', async () => {
  const d = device({ voices: false }), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1');
    loop.stop(); d.loadVoices(); await d.advance(5000);
    assert.equal(loop.state.phase, 'off');
    assert.equal(d.voiceListeners, 0);
    assert.equal(d.utterances.length, 0);
    assert.equal(d.recorders.length, 0);
  } finally { loop.stop(); d.restore(); }
});

test('voice readiness timeout releases microphone and resume retries the question', async () => {
  const d = device({ voices: false }), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1'); await d.advance(5000);
    assert.equal(loop.state.phase, 'error');
    assert.equal(d.voiceListeners, 0);
    assert.ok(d.stoppedTracks > 0);
    d.loadVoices(); await loop.resume();
    assert.equal(d.utterances.length, 1);
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.recorders.length, 0);
  } finally { loop.stop(); d.restore(); }
});

test('a stale interrupted utterance cannot complete the replacement question', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1');
    const original = d.utterances[0]!;
    await loop.takeThinkingTime(); await loop.resume();
    original.onend?.(); original.onerror?.({ error: 'interrupted' }); await d.advance(500);
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.recorders.length, 0);
    d.utterances[1]!.onend?.(); await d.advance(250);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 1);
  } finally { loop.stop(); d.restore(); }
});

test('repeated interruptions honor the latest playback tail before opening capture', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1');
    loop.interrupt(); await d.advance(100); loop.interrupt(); await d.advance(150);
    assert.equal(d.recorders.length, 0, 'an older interrupt tail must not open capture early');
    await d.advance(100);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 1);
  } finally { loop.stop(); d.restore(); }
});

test('a voice that never finishes is cancelled and its question can be replayed', async () => {
  const d = device(), loop = interview();
  try {
    await loop.start('Describe your role.', 'turn-1'); await d.advance(15000);
    assert.equal(loop.state.phase, 'error');
    assert.match(loop.state.detail, /playback did not complete/);
    assert.equal(d.recorders.length, 0);
    await loop.resume();
    assert.equal(d.utterances.length, 2);
    assert.equal(loop.state.phase, 'speaking');
  } finally { loop.stop(); d.restore(); }
});

test('a spoken answer advances once and voice recovery replays the follow-up for the new turn', async () => {
  const d = device();
  const submissions: { answer: string; turnId: string }[] = [], drafts: string[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async clip => { assert.ok(clip.size > 0); return 'I owned delivery of the project.'; },
    submit: async (answer, turnId) => { submissions.push({ answer, turnId }); return { question: 'What changed as a result?', turnId: 'turn-2', complete: false }; },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe your role.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(550);
    d.silence(); await d.advance(3000); await loop.settle();
    assert.deepEqual(submissions, [{ answer: 'I owned delivery of the project.', turnId: 'turn-1' }]);
    assert.deepEqual(drafts, ['I owned delivery of the project.']);
    assert.equal(loop.state.turnId, 'turn-2');
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.recorders.length, 1, 'follow-up playback must finish before another recording');
    assert.equal(d.utterances[1]!.text, 'What changed as a result?');
    d.utterances[1]!.onerror?.({ error: 'synthesis-failed' }); await loop.resume();
    assert.equal(d.utterances[2]!.text, 'What changed as a result?');
    assert.equal(submissions.length, 1, 'voice retry must not resubmit the saved answer');
    d.utterances[2]!.onend?.(); await d.advance(250);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 2);
  } finally { loop.stop(); d.restore(); }
});

test('repeat stops capture, keeps the held draft and turn, and replays without submitting', async () => {
  const d = device(), drafts: string[] = [];
  let submissions = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async () => 'I owned the delivery.',
    submit: async () => { submissions++; return { question: '', turnId: '', complete: true }; },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe your role.', 'turn-1', 'My existing draft.');
    d.utterances[0]!.onend?.(); await d.advance(550);
    const capture = d.recorders[0]!;
    await loop.repeatQuestion();
    assert.equal(capture.state, 'inactive');
    assert.deepEqual(drafts, ['My existing draft. I owned the delivery.']);
    assert.equal(submissions, 0);
    assert.equal(loop.state.turnId, 'turn-1');
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.utterances.length, 2);
    assert.equal(d.utterances[1]!.text, 'Describe your role.');
    assert.equal(d.recorders.length, 1, 'capture remains stopped during repeated question');
    d.utterances[1]!.onend?.(); await d.advance(250);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(loop.state.caption, 'My existing draft. I owned the delivery.');
    assert.equal(d.recorders.length, 2);
    assert.equal(submissions, 0);
  } finally { loop.stop(); d.restore(); }
});

test('repeat cannot discard a clip that still needs transcription retry', async () => {
  const d = device(); let transcriptions = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async () => { transcriptions++; throw new Error('transcription unavailable'); },
    submit: async () => { assert.fail('repeat must not submit'); }, draft() {}, change() {},
  });
  try {
    await loop.start('Describe your role.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(550);
    await loop.takeThinkingTime();
    assert.equal(loop.state.phase, 'error');
    assert.equal(loop.hasUnsubmittedAudio, true);
    await loop.repeatQuestion();
    assert.equal(transcriptions, 1, 'repeat must not retry or discard the retained clip');
    assert.equal(loop.hasUnsubmittedAudio, true);
    assert.equal(d.utterances.length, 1);
    assert.notEqual(loop.state.phase, 'speaking');
  } finally { loop.stop(); d.restore(); }
});

test('stopping while repeat waits for transcription prevents late replay', async () => {
  const d = device(); let finish!: (value: string) => void;
  const loop = new LocalSpokenInterview({
    transcribe: () => new Promise(resolve => { finish = resolve; }),
    submit: async () => { assert.fail('cancelled repeat must not submit'); },
    draft() { assert.fail('cancelled repeat must not update the draft'); }, change() {},
  });
  try {
    await loop.start('Describe your role.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(550);
    const repeating = loop.repeatQuestion(); await d.flush();
    loop.stop(); finish('late answer'); await repeating;
    assert.equal(loop.state.phase, 'off');
    assert.equal(d.utterances.length, 1);
    assert.equal(d.recorders.length, 1);
  } finally { loop.stop(); d.restore(); }
});

test('long answers keep recording across clip boundaries and submit every segment once after silence', async () => {
  const d = device(), submissions: string[] = [], drafts: string[] = [], clips: Blob[] = [];
  let finalClip = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async clip => clips.includes(clip) ? ['I diagnosed the incident.', 'I repaired the service.', 'Then I verified recovery.'][finalClip++]! : 'preview',
    clip: clip => clips.push(clip),
    submit: async answer => { submissions.push(answer); return { question: '', turnId: '', complete: true }; },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(111000);
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 3);
    assert.equal(d.stoppedTracks, 0, 'clip rotation must keep the microphone stream open');
    assert.equal(submissions.length, 0);
    d.silence(); await d.advance(3000); await loop.settle();
    assert.equal(clips.length, 3);
    assert.deepEqual(submissions, ['I diagnosed the incident. I repaired the service. Then I verified recovery.']);
    assert.equal(drafts.length, 3);
    assert.equal(loop.state.phase, 'off');
  } finally { loop.stop(); d.restore(); }
});

test('retrying a held failed transcription keeps the pause and draft without submitting', async () => {
  const d = device(), drafts: string[] = [];
  let attempts = 0, submissions = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async () => { if (++attempts === 1) throw new Error('temporary failure'); return 'I repaired the service.'; },
    submit: async () => { submissions++; return { question: '', turnId: '', complete: true }; },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1', 'I diagnosed it.');
    d.utterances[0]!.onend?.(); await d.advance(550);
    await loop.takeThinkingTime();
    assert.equal(loop.state.phase, 'error');
    await loop.resume();
    assert.equal(loop.state.phase, 'paused');
    assert.equal(loop.hasUnsubmittedAudio, false);
    assert.equal(submissions, 0);
    assert.deepEqual(drafts, ['I diagnosed it. I repaired the service.']);
    assert.equal(d.recorders.length, 1);
    await loop.resume();
    assert.equal(loop.state.phase, 'listening');
    assert.equal(d.recorders.length, 2);
  } finally { loop.stop(); d.restore(); }
});

test('a later segment failure retries only remaining audio without duplicating the earlier draft', async () => {
  const d = device(), clips: Blob[] = [], submissions: string[] = [];
  const seen = new Map<Blob, number>();
  const loop = new LocalSpokenInterview({
    transcribe: async clip => {
      if (!clips.includes(clip)) return 'preview';
      const attempts = (seen.get(clip) ?? 0) + 1; seen.set(clip, attempts);
      if (clips.indexOf(clip) === 1 && attempts === 1) throw new Error('temporary failure');
      return clips.indexOf(clip) === 0 ? 'First part.' : 'Second part.';
    },
    clip: clip => clips.push(clip),
    submit: async answer => { submissions.push(answer); return { question: '', turnId: '', complete: true }; },
    draft() {}, change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(56000);
    d.silence(); await d.advance(3000); await loop.settle();
    assert.equal(loop.state.phase, 'error');
    assert.equal(loop.hasUnsubmittedAudio, true);
    await loop.resume();
    assert.deepEqual(submissions, ['First part. Second part.']);
    assert.equal(seen.get(clips[0]!), 1);
    assert.equal(seen.get(clips[1]!), 2);
  } finally { loop.stop(); d.restore(); }
});

test('initial silence across a segment boundary cannot block the later spoken answer', async () => {
  const d = device(), clips: Blob[] = [], submissions: string[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async () => 'I verified the recovery.', clip: clip => clips.push(clip),
    submit: async answer => { submissions.push(answer); return { question: '', turnId: '', complete: true }; },
    draft() {}, change() {},
  });
  try {
    d.silence(); await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(56000);
    d.speak(); await d.advance(1000); d.silence(); await d.advance(3000); await loop.settle();
    assert.equal(clips.length, 1, 'known unvoiced segments are discarded');
    assert.deepEqual(submissions, ['I verified the recovery.']);
  } finally { loop.stop(); d.restore(); }
});

test('an empty transcription retry retains the remaining segment and earlier draft', async () => {
  const d = device(), clips: Blob[] = [], submissions: string[] = [];
  let retries = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async clip => {
      if (!clips.includes(clip)) return 'preview';
      if (clips.indexOf(clip) === 0) return 'First part.';
      if (++retries === 1) throw new Error('temporary failure');
      return retries === 2 ? '' : 'Second part.';
    }, clip: clip => clips.push(clip),
    submit: async answer => { submissions.push(answer); return { question: '', turnId: '', complete: true }; },
    draft() {}, change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(56000); d.silence(); await d.advance(3000); await loop.settle();
    await loop.resume();
    assert.equal(loop.state.phase, 'paused');
    assert.equal(loop.hasUnsubmittedAudio, true);
    assert.equal(d.recorders.length, 2, 'empty retry must not silently open a replacement recorder');
    assert.equal(submissions.length, 0);
    await loop.resume();
    assert.deepEqual(submissions, ['First part. Second part.']);
  } finally { loop.stop(); d.restore(); }
});

test('a recorder restart failure preserves completed segments as a paused retry', async () => {
  const d = device({ failRecorderStartAt: 2 }), drafts: string[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async () => 'Completed segment.',
    submit: async () => { assert.fail('recovered recording failure must hold the draft'); },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(56000); await loop.settle();
    assert.equal(loop.state.phase, 'error');
    assert.equal(loop.hasUnsubmittedAudio, true);
    await loop.resume();
    assert.equal(loop.state.phase, 'paused');
    assert.deepEqual(drafts, ['Completed segment.']);
  } finally { loop.stop(); d.restore(); }
});

test('pause during asynchronous segment rotation holds all audio without submitting', async () => {
  const d = device({ stopDelay: 100 }), clips: Blob[] = [], drafts: string[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async clip => clips.includes(clip) ? 'Completed segment.' : 'preview', clip: clip => clips.push(clip),
    submit: async () => { assert.fail('pause during rotation must not submit'); },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(55250);
    const pausing = loop.takeThinkingTime(); await d.advance(300); await pausing;
    assert.equal(loop.state.phase, 'paused');
    assert.equal(drafts.length, 1);
    assert.equal(clips.length, 1);
    assert.ok(d.recorders.every(recorder => recorder.state === 'inactive'));
  } finally { loop.stop(); d.restore(); }
});

test('stop during asynchronous segment rotation cannot reopen a recorder', async () => {
  const d = device({ stopDelay: 100 }), loop = interview();
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(55250);
    loop.stop(); await d.advance(300); await loop.settle();
    assert.equal(loop.state.phase, 'off');
    assert.equal(d.recorders.length, 1);
  } finally { loop.stop(); d.restore(); }
});

test('pausing while the final recorder stop is pending prevents automatic submission', async () => {
  const d = device({ stopDelay: 100 }), drafts: string[] = [];
  const loop = new LocalSpokenInterview({
    transcribe: async () => 'My held answer.',
    submit: async () => { assert.fail('pause during finalization must hold the answer'); },
    draft: text => drafts.push(text), change() {},
  });
  try {
    await loop.start('Describe the incident.', 'turn-1');
    d.utterances[0]!.onend?.(); await d.advance(550);
    d.silence(); await d.advance(3000);
    assert.equal(loop.state.phase, 'thinking');
    const pausing = loop.takeThinkingTime(); await d.advance(200); await pausing;
    assert.equal(loop.state.phase, 'paused');
    assert.deepEqual(drafts, ['My held answer.']);
  } finally { loop.stop(); d.restore(); }
});


test('readback never opens a microphone, including pause, replay, interruption and late end events', async () => {
  const d = device(), loop = interview();
  try {
    loop.readAloud('Your answer is ready. Review the transcript before assessment.');
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.recorders.length, 0);
    await loop.takeThinkingTime();
    assert.equal(loop.state.phase, 'paused');
    await loop.resume();
    const current = d.utterances.at(-1)!;
    assert.equal(loop.state.phase, 'speaking');
    loop.interrupt(); current.onend?.(); await d.advance(1000);
    assert.equal(loop.state.active, false);
    assert.equal(d.recorders.length, 0);
    assert.equal(d.stoppedTracks, 0, 'readback does not even request a stream');
    loop.readAloud('Your debrief.');
    d.utterances.at(-1)!.onend?.(); await d.advance(1000);
    assert.equal(loop.state.active, false);
    assert.equal(d.recorders.length, 0);
    assert.equal(d.stoppedTracks, 0);
  } finally { loop.stop(); d.restore(); }
});

test('completed spoken answer can read back the transcript without reopening capture', async () => {
  const d = device();
  let submissions = 0;
  const loop = new LocalSpokenInterview({
    transcribe: async () => 'I owned the migration.',
    submit: async answer => { submissions++; return { question: `I heard: ${answer}`, turnId: 'review', complete: true, readAloud: true }; },
    draft() {}, change() {},
  });
  try {
    await loop.start('What did you own?', 'check-1');
    d.utterances[0]!.onend?.(); await d.advance(250);
    await d.advance(1000); d.silence(); await d.advance(4000);
    assert.equal(submissions, 1);
    assert.equal(loop.state.phase, 'speaking');
    assert.equal(d.utterances.at(-1)!.text, 'I heard: I owned the migration.');
    const captureCount = d.recorders.length;
    d.utterances.at(-1)!.onend?.(); await d.advance(1000);
    assert.equal(loop.state.active, false);
    assert.equal(d.recorders.length, captureCount, 'reviewing a transcript must not record a second answer');
  } finally { loop.stop(); d.restore(); }
});


test('stopping an inactive capture loop does not cancel another loop’s readback', async () => {
  const d = device(), capture = interview(), reader = interview();
  let cancels = 0;
  window.speechSynthesis.cancel = () => { cancels++; };
  try {
    reader.readAloud('Saved feedback.');
    const before = cancels;
    capture.stop(); await capture.takeThinkingTime();
    assert.equal(cancels, before, 'background state restoration must not interrupt active debrief speech');
    reader.stop();
    assert.ok(cancels > before, 'the reader still cancels its own active playback');
  } finally { capture.stop(); reader.stop(); d.restore(); }
});

test('an explicit browser voice preference bypasses companion synthesis and reaches device selection', async () => {
  const d = device();
  let synthesized = false;
  const loop = new LocalSpokenInterview({ preferredVoiceURI: () => 'natural-device-voice', synthesize: async () => { synthesized = true; return undefined; }, transcribe: async () => '', submit: async () => ({ question: '', turnId: '', complete: true }), draft() {}, change() {} });
  try {
    await loop.start('Describe your role.', 'turn-1');
    assert.equal(synthesized, false, 'companion audio must not override the selected browser voice');
    assert.equal(d.utterances.length, 1);
    assert.equal(d.utterances[0]!.pitch, 1);
  } finally { loop.stop(); d.restore(); }
});


test('companion synthesis failure never falls back to an available natural device voice', async () => {
  const d = device();
  const loop = new LocalSpokenInterview({
    synthesize: async () => { throw new Error('selected companion voice unavailable'); },
    transcribe: async () => '', submit: async () => ({ question: '', turnId: '', complete: true }), draft() {}, change() {},
  });
  try {
    loop.readAloud('Preview this selected voice.'); await d.flush();
    assert.equal(loop.state.phase, 'error');
    assert.match(loop.state.detail, /selected natural voice is unavailable/i);
    assert.equal(d.utterances.length, 0, 'another natural voice must not replace the selected companion');
    assert.equal(d.recorders.length, 0);
    assert.equal(d.stoppedTracks, 0, 'preview must not request a microphone');
  } finally { loop.stop(); d.restore(); }
});

test('an explicitly missing device voice cannot start another available natural voice', async () => {
  const d = device();
  const loop = new LocalSpokenInterview({ preferredVoiceURI: () => 'missing-device-voice', transcribe: async () => '', submit: async () => ({ question: '', turnId: '', complete: true }), draft() {}, change() {} });
  try {
    loop.readAloud('Preview this selected voice.'); await d.advance(5000);
    assert.equal(loop.state.phase, 'error');
    assert.equal(d.utterances.length, 0);
    assert.equal(d.recorders.length, 0);
  } finally { loop.stop(); d.restore(); }
});


test('long speech splits at the synthesis limit without losing or duplicating words', () => {
  for (const text of ['A concise answer.', 'Project evidence and measured outcomes. '.repeat(240), 'x'.repeat(6100)]) {
    const chunks = splitSpeechText(text);
    assert.ok(chunks.every(chunk => chunk.length > 0 && chunk.length <= 3000));
    assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
  }
  assert.deepEqual(splitSpeechText('   '), []);
});

for (const cancel of [false, true]) {
  test(`long neural readback synthesizes chunks sequentially (${cancel ? 'cancelled' : 'completed'})`, async () => {
    const d = device(), audioDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
    const audios: { onended?: () => void; onplaying?: () => void }[] = [], synthesized: string[] = [];
    class AudioFixture {
      onplaying?: () => void; onended?: () => void; onerror?: () => void;
      constructor() { audios.push(this); }
      play() { this.onplaying?.(); return Promise.resolve(); }
      pause() {} removeAttribute() {}
    }
    Object.defineProperty(globalThis, 'Audio', { configurable: true, writable: true, value: AudioFixture });
    const text = 'Distinct project evidence. '.repeat(250);
    const expected = splitSpeechText(text);
    const loop = new LocalSpokenInterview({
      synthesize: async chunk => { synthesized.push(chunk); return new Blob(['audio']); },
      transcribe: async () => { assert.fail('readback cannot transcribe'); },
      submit: async () => { assert.fail('readback cannot submit'); }, draft() {}, change() {},
    });
    try {
      loop.readAloud(text); await d.flush();
      assert.deepEqual(synthesized, [expected[0]], 'next chunk waits for audible completion');
      const firstEnd = audios[0]!.onended;
      if (cancel) {
        loop.stop(); firstEnd?.(); await d.flush();
        assert.equal(loop.state.phase, 'off');
        assert.equal(synthesized.length, 1, 'cancelled speech cannot generate or replay later chunks');
      } else {
        for (let index = 0; index < expected.length; index++) {
          assert.equal(audios.length, index + 1);
          audios[index]!.onended?.(); await d.flush();
        }
        assert.deepEqual(synthesized, expected);
        assert.equal(loop.state.active, false);
      }
      assert.equal(d.utterances.length, 0, 'chunked companion readback never switches browser voices');
      assert.equal(d.recorders.length, 0);
      assert.equal(d.stoppedTracks, 0);
    } finally {
      loop.stop(); d.restore();
      if (audioDescriptor) Object.defineProperty(globalThis, 'Audio', audioDescriptor); else Reflect.deleteProperty(globalThis, 'Audio');
    }
  });
}

test('review silence releases tracks without submitting; corrected confirmation preserves turn and span once', async () => {
 const d=device(); const submissions:{answer:string;turnId:string;span:unknown}[]=[];let finish!:(reply:any)=>void;
 const loop=new LocalSpokenInterview({transcribe:async()=> 'Raw caption.',submit:async(answer,turnId,_signal,span)=>{submissions.push({answer,turnId,span});return new Promise(resolve=>{finish=resolve;});},draft(){},change(){}});
 try{
  await loop.start('Question?', 'original-turn','',3000,undefined,'review');
  assert.equal(await loop.submitDraft('Too early'),false);
  d.utterances[0]!.onend?.();await d.advance(550);
  assert.equal(await loop.submitDraft('While capturing'),false);
  d.silence();await d.advance(3000);await loop.settle();
  assert.equal(loop.state.phase,'paused');assert.equal(loop.state.caption,'Raw caption.');assert.equal(submissions.length,0);assert.ok(d.stoppedTracks>0);
  assert.equal(await loop.submitDraft(' '),false);assert.equal(await loop.submitDraft('x'.repeat(18001)),false);
  const submitting=loop.submitDraft('Corrected candidate answer.');
  assert.equal(await loop.submitDraft('Repeated click'),false);assert.equal(submissions.length,1);assert.equal(submissions[0]!.turnId,'original-turn');assert.equal(submissions[0]!.answer,'Corrected candidate answer.');
  assert.ok((submissions[0]!.span as any).startedAt < (submissions[0]!.span as any).endedAt);
  finish({question:'Next question?',turnId:'next-turn',complete:false});await submitting;
  assert.equal(d.utterances.at(-1)!.text,'Next question?','confirmation clears hold before playback');
  d.utterances.at(-1)!.onend?.();await d.advance(550);d.speak();await d.advance(500);d.silence();await d.advance(3000);await loop.settle();
  assert.equal(loop.state.phase,'paused','review mode persists to the next question');
  assert.equal(submissions.length,1);
 }finally{loop.stop();d.restore();}
});

test('review continuation appends to the edited draft and retains the original capture start',async()=>{
 const d=device();let final=0;const drafts:string[]=[];const submitted:any[]=[];
 const loop=new LocalSpokenInterview({transcribe:async()=>++final===1?'First section.':'Continued section.',submit:async(answer,turnId,_signal,span)=>{submitted.push({answer,turnId,span});return {question:'',turnId:'',complete:true};},draft:text=>drafts.push(text),change(){}});
 try{
  await loop.start('Question?','same-turn','',3000,undefined,'review');d.utterances[0]!.onend?.();await d.advance(550);d.silence();await d.advance(3000);await loop.settle();
  await loop.resume('Edited first section.');d.speak();await d.advance(550);d.silence();await d.advance(3000);await loop.settle();
  assert.equal(loop.state.phase,'paused');assert.equal(submitted.length,0);assert.equal(drafts.at(-1),'Edited first section. Continued section.');
  assert.equal(await loop.submitDraft(drafts.at(-1)!),true);assert.equal(submitted[0].turnId,'same-turn');assert.ok(submitted[0].span.startedAt<1000);assert.ok(submitted[0].span.endedAt>4000);
  assert.equal(await loop.submitDraft('After stop'),false);
 }finally{loop.stop();d.restore();}
});

for(const transcript of ['failure',''])test(`review cannot submit unresolved ${transcript||'empty'} transcription`,async()=>{
 const d=device();let release!:(text:string)=>void;let submits=0;
 const loop=new LocalSpokenInterview({transcribe:()=>new Promise((resolve,reject)=>{release=text=>transcript==='failure'?reject(new Error('Unavailable')):resolve(text);}),submit:async()=>{submits++;return {question:'',turnId:'',complete:true};},draft(){},change(){}});
 try{
  await loop.start('Question?','turn','Prior draft',3000,undefined,'review');d.utterances[0]!.onend?.();await d.advance(550);d.silence();await d.advance(3000);
  assert.equal(await loop.submitDraft('During transcription'),false);release('');await d.flush();await loop.settle();
  assert.ok(['paused','error'].includes(loop.state.phase));assert.equal(await loop.submitDraft('Cannot replace failed audio'),false);assert.equal(submits,0);
 }finally{loop.stop();d.restore();}
});

test('stop invalidates late review transcription and confirmation follow-up',async()=>{
 const d=device();let transcript!:(text:string)=>void;let submitted=0;let reply!:(value:any)=>void;
 const loop=new LocalSpokenInterview({transcribe:()=>new Promise(resolve=>{transcript=resolve;}),submit:()=>{submitted++;return new Promise(resolve=>{reply=resolve;});},draft(){},change(){}});
 try{
  await loop.start('Question?','turn','',3000,undefined,'review');d.utterances[0]!.onend?.();await d.advance(550);d.silence();await d.advance(3000);loop.stop();transcript('Late caption');await d.flush();await loop.settle();
  assert.equal(loop.state.phase,'off');assert.equal(await loop.submitDraft('Stale'),false);assert.equal(submitted,0);
  d.speak();await loop.start('Question?','turn','',3000,undefined,'review');d.utterances.at(-1)!.onend?.();await d.advance(550);d.silence();await d.advance(3000);transcript('Caption');await d.flush();await loop.settle();
  const confirming=loop.submitDraft('Corrected');loop.stop();reply({question:'Stale follow-up',turnId:'other',complete:false});await confirming;
  assert.equal(loop.state.phase,'off');assert.equal(d.utterances.some(u=>u.text==='Stale follow-up'),false);
 }finally{loop.stop();d.restore();}
});

test('manual pause can confirm a draft and a later start defaults back to automatic sending',async()=>{
 const d=device();const answers:string[]=[];
 const loop=new LocalSpokenInterview({transcribe:async()=> 'Captured answer.',submit:async answer=>{answers.push(answer);return {question:'',turnId:'',complete:true};},draft(){},change(){}});
 try{
  await loop.start('Review question?','review-turn','',3000,undefined,'review');loop.stop();
  await loop.start('Automatic question?','automatic-turn');d.utterances.at(-1)!.onend?.();await d.advance(550);d.silence();await d.advance(3000);await loop.settle();
  assert.deepEqual(answers,['Captured answer.']);
  d.speak();await loop.start('Manual pause question?','manual-turn');d.utterances.at(-1)!.onend?.();await d.advance(550);await loop.takeThinkingTime();
  assert.equal(loop.state.phase,'paused');assert.equal(await loop.submitDraft('Edited manual draft.'),true);assert.deepEqual(answers,['Captured answer.','Edited manual draft.']);
 }finally{loop.stop();d.restore();}
});
