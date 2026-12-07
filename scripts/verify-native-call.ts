// Opt-in, offline native-model probe. No server, vault, provider or browser.
// Run: node --import tsx scripts/verify-native-call.ts [--output /tmp/native-call.json]
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { cpus, release, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { LiveVoiceEngine } from '../server/live-voice-engine.js';
import { LIVE_VOICE_FRAME_BYTES, LIVE_VOICE_FRAME_MS } from '../shared/live-voice.js';

const run = promisify(execFile);
const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 2 && args[0] === '--output'), 'Usage: --output PATH');
assert.equal(process.platform, 'darwin', 'Requires existing local Apple Silicon installation');
const assets = resolve('.data/live-voice');
const model = await stat(join(assets, 'model.q4.safetensors'));
const directory = await mkdtemp(join(tmpdir(), 'native-call-probe-'));
const opening = 'I am Maya. Tell me about a backend decision you owned.';
const answers = [
  'I owned the retry design for a notification service. I stored an idempotency key and the result in one transaction. Retries returned the original result. We tested concurrent requests and a response lost after commit.',
  'Let me clarify my decision. We compared a unique database constraint with a distributed lock. I chose the constraint because it kept correctness inside the transaction. The tradeoff was extra storage, and we measured duplicate deliveries.',
];
const report: Record<string, unknown> = {
  createdAt: new Date().toISOString(), hardware: { cpu: cpus()[0]?.model, cores: cpus().length, memoryBytes: totalmem(), arch: process.arch },
  runtime: { os: process.platform, kernel: release(), node: process.version },
  model: { name: 'PersonaPlex 7B q4', bytes: model.size, modifiedAt: model.mtime.toISOString(), voice: 'NATF1' },
  method: { input: 'macOS say generated microphone PCM; no physical microphone', playback: 'worker PCM only; no browser or physical speaker latency', paceMs: 80, rmsThreshold: 0.009, network: 'sandbox-exec denies network for synthesis and inference', quality: 'Synthetic functional probe; human conversational quality not validated' },
  opening, syntheticAnswers: answers,
};
const engine = new LiveVoiceEngine({ INTERVIEW_DATA_DIR: resolve('.data'), NODE_ENV: 'development' }, () => {});
let timer: ReturnType<typeof setTimeout> | undefined;
let deadline: ReturnType<typeof setTimeout> | undefined;
try {
  const ffmpeg = (await run('/usr/bin/which', ['ffmpeg'], { timeout: 5000 })).stdout.trim();
  report.ffmpeg = (await run(ffmpeg, ['-version'], { timeout: 5000 })).stdout.split('\n')[0];
  const inputs: Buffer[] = [];
  for (const [index, answer] of answers.entries()) {
    const aiff = join(directory, `${index}.aiff`), pcm = join(directory, `${index}.pcm`);
    await run('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '/usr/bin/say', '-r', '185', '-o', aiff, answer], { timeout: 20000 });
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', aiff, '-ar', '24000', '-ac', '1', '-f', 's16le', pcm], { timeout: 10000 });
    inputs.push(await readFile(pcm));
  }
  await new Promise<void>((resolveReady, reject) => {
    deadline = setTimeout(() => reject(new Error('Native connect exceeded 120 seconds')), 120000);
    engine.available().then(available => { assert.ok(available, 'Installed local engine unavailable'); resolveReady(); }).catch(reject);
  });
  clearTimeout(deadline);
  const captions: Array<{ atMs: number; text: string }> = [];
  const candidate: Array<{ text: string; start: number; end: number; final: boolean }> = [];
  const phases: Array<{ atMs: number; phase: string }> = [];
  const activity: Array<{ atMs: number; speaking: boolean }> = [];
  Object.assign(report, { captions, candidate, phases, activity });
  let readyAt = 0, firstAudioMs: number | undefined, followupAudioMs: number | undefined;
  let sent = 0, pending = false, stage = 'opening', answerIndex = 0, answerByte = 0;
  let stageAt = 0, firstCandidateAt: number | undefined, interruptInputAt: number | undefined, interruptLatencyMs: number | undefined;
  let holdObserved = false, holdAudioLeak = false;
  let nextSendAt = 0;
  await new Promise<void>((done, reject) => {
    const fail = (error: unknown) => { clearTimeout(timer); clearTimeout(deadline); reject(error); };
    deadline = setTimeout(() => fail(new Error('Native prefill exceeded 120 seconds')), 120000);
    const send = () => {
      if (pending) return;
      const packet = Buffer.alloc(LIVE_VOICE_FRAME_BYTES + 1);
      if (stage === 'answer') {
        const input = inputs[answerIndex]!;
        input.copy(packet, 0, answerByte, answerByte + LIVE_VOICE_FRAME_BYTES);
        if (!answerByte) {
          if (!answerIndex) firstCandidateAt = performance.now();
          else interruptInputAt = performance.now();
        }
        answerByte += LIVE_VOICE_FRAME_BYTES;
        if (answerByte >= input.length) { stage = answerIndex ? 'finish' : 'followup'; stageAt = performance.now(); }
      }
      pending = true;
      engine.send(packet, sent * LIVE_VOICE_FRAME_MS);
      sent++;
      nextSendAt = performance.now() + LIVE_VOICE_FRAME_MS;
    };
    assert.ok(engine.open('You are Maya, a friendly technical interviewer. Ask one concise follow-up question about the candidate answer, then listen. Do not answer for the candidate.', {
      ready() {
        clearTimeout(deadline);
        readyAt = performance.now(); stageAt = readyAt;
        deadline = setTimeout(() => fail(new Error('Native media probe exceeded 90 seconds')), 90000);
        send();
      },
      failed() { fail(new Error('Local inference worker failed')); },
      frame(audio, update) {
        try {
          const now = performance.now(), atMs = Math.round(now - readyAt);
          if (update.interviewer) captions.push({ atMs, text: update.interviewer });
          candidate.push(...(update.candidate ?? []));
          if (update.phase && phases.at(-1)?.phase !== update.phase) phases.push({ atMs, phase: update.phase });
          if (update.candidateSpeaking !== undefined) {
            activity.push({ atMs, speaking: update.candidateSpeaking });
            if (update.candidateSpeaking && interruptInputAt !== undefined && interruptLatencyMs === undefined) interruptLatencyMs = now - interruptInputAt;
          }
          if (!audio) { if (update.phase === 'holding') holdObserved = true; return; }
          let energy = 0;
          for (let i = 0; i < audio.length; i += 2) energy += (audio.readInt16LE(i) / 32768) ** 2;
          const audible = Math.sqrt(energy / (audio.length / 2)) > 0.009;
          if (audible && firstAudioMs === undefined) firstAudioMs = now - readyAt;
          if (stage === 'hold' && holdObserved && audible) holdAudioLeak = true;
          if (stage === 'opening' && firstAudioMs !== undefined && update.phase === 'listening') {
            assert.ok(engine.control('hold')); stage = 'hold'; stageAt = now;
          } else if (stage === 'hold' && now - stageAt >= 1200) {
            assert.ok(engine.control('resume')); stage = 'answer'; answerByte = 0;
          } else if (stage === 'followup' && audible && now - stageAt > 1440) {
            followupAudioMs = now - readyAt;
            answerIndex = 1; answerByte = 0; stage = 'answer';
          } else if (stage === 'finish' && now - stageAt > 5500) {
            clearTimeout(deadline); done(); return;
          }
          pending = false;
          timer = setTimeout(send, Math.max(0, nextSendAt - performance.now()));
        } catch (error) { fail(error); }
      },
    }, opening), 'Unable to open local native call');
  });
  assert.ok(await engine.release(), 'Final ASR flush failed');
  Object.assign(report, { firstNonquietAudioFromReadyMs: firstAudioMs, followupAudioFromReadyMs: followupAudioMs,
    interruptionFromFirstFrameOfSecondAnswerMs: interruptLatencyMs, firstCandidateInputFromReadyMs: firstCandidateAt! - readyAt,
    sentFrames: sent, sentMediaMs: sent * 80, captions, candidate, phases, activity, holdObserved, holdAudioLeak });
  assert.ok(firstAudioMs !== undefined && followupAudioMs !== undefined, 'Expected opening audio and audio beyond opening');
  assert.ok(interruptLatencyMs !== undefined, 'Expected VAD interruption activity during follow-up');
  assert.ok(candidate.filter(item => item.final).length >= 2, 'Expected at least two final candidate transcripts');
  assert.ok(holdObserved && !holdAudioLeak, 'Hold must be acknowledged and suppress audio');
  report.passed = true;
} catch (error) {
  report.passed = false; report.error = error instanceof Error ? error.message : String(error); process.exitCode = 1;
} finally {
  clearTimeout(timer); clearTimeout(deadline); engine.shutdown();
  await rm(directory, { recursive: true, force: true });
}
const json = JSON.stringify(report, null, 2) + '\n';
if (args[1]) await writeFile(resolve(args[1]), json);
process.stdout.write(json);
