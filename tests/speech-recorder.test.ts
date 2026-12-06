import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { speechStatus } from '../server/speech.js';

// Explicit local-only integration gate: installed binaries/model, generated audio,
// actual Chromium WebAudio/MediaRecorder, in-memory authenticated API. No providers.
test('independent browser recorder segments transcribe through sandboxed local Whisper', {
  skip: process.env.INTERVIEW_NATIVE_SPEECH_INTEGRATION !== '1' || process.platform !== 'darwin',
  timeout: 120000,
}, async () => {
  const status = await speechStatus();
  assert.equal(status.ready, true, status.message);
  const directory = await mkdtemp(join(tmpdir(), 'interview-recorder-'));
  const store = new VaultStore(':memory:', Buffer.alloc(32, 7));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false });
  const browser = await chromium.launch({ headless: true });
  try {
    const run = promisify(execFile);
    const input = join(directory, 'sentence.aiff'), wav = join(directory, 'sentence.wav');
    await run('say', ['-r', '140', '-o', input, 'I tested the service and verified the result.']);
    await run(status.ffmpeg!, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', input, '-ar', '16000', '-ac', '1', wav]);
    const page = await browser.newPage();
    const clips = await page.evaluate(async base64 => {
      const context = new AudioContext();
      await context.resume();
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const audio = await context.decodeAudioData(bytes.buffer);
      const destination = context.createMediaStreamDestination();
      const clips: string[] = [];
      try {
        for (let i = 0; i < 2; i++) {
          const recorder = new MediaRecorder(destination.stream);
          const chunks: Blob[] = [];
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          const stopped = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
          recorder.start(250);
          const source = context.createBufferSource(); source.buffer = audio; source.connect(destination);
          const ended = new Promise<void>(resolve => { source.onended = () => resolve(); });
          source.start(); await ended;
          await new Promise(resolve => setTimeout(resolve, 250));
          recorder.stop(); await stopped;
          const buffer = new Uint8Array(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
          let binary = ''; for (const byte of buffer) binary += String.fromCharCode(byte);
          clips.push(btoa(binary)); source.disconnect();
        }
      } finally { destination.stream.getTracks().forEach(track => track.stop()); await context.close(); }
      return clips;
    }, (await readFile(wav)).toString('base64'));
    const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
    const headers = { authorization: `Bearer ${login.json().accessToken}` };
    for (const base64 of clips) {
      const response = await app.inject({ method: 'POST', url: '/api/speech/transcribe', headers, payload: { base64 } });
      assert.equal(response.statusCode, 200, response.body);
      assert.match(response.json().text, /tested the service/i);
      assert.match(response.json().text, /verified the result/i);
    }
  } finally { await browser.close(); await app.close(); store.close(); await rm(directory, { recursive: true, force: true }); }
});
