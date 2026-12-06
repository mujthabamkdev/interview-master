// Explicit opt-in integration: live configured AI, local Whisper and native Chromium
// recording. Synthetic microphone audio and simulated speech playback; no physical mic.
// Uses an in-memory vault and never changes an existing workspace.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { buildApp } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { speechStatus } from '../server/speech.js';

const provider = process.argv[2] || 'codex';
assert.ok(provider === 'codex' || provider === 'antigravity', 'Choose codex or antigravity.');
const configuredModel = provider === 'antigravity' ? process.env.INTERVIEW_ANTIGRAVITY_MODEL : process.env.INTERVIEW_CODEX_MODEL;
const captureBase = provider === 'antigravity' ? join(tmpdir(), 'interview-antigravity-browser') : '/tmp/interview-xingchi-browser';
const speech = await speechStatus();
assert.ok(speech.ready, speech.message);
assert.equal(process.platform, 'darwin', 'This integration generates its sample with macOS say.');
const directory = await mkdtemp(join(tmpdir(), 'interview-live-voice-'));
const store = new VaultStore(':memory:', Buffer.alloc(32, 37));
const app = await buildApp({ store, env: { NODE_ENV: 'test', INTERVIEW_DATA_DIR: directory } });
let browser, page;
try {
  const run = promisify(execFile);
  const input = join(directory, 'answer.aiff'), wav = join(directory, 'answer.wav');
  await run('say', ['-r', '185', '-o', input, 'I would use a stable idempotency key for each notification and atomically store the key and result so retries return the original result. I would test concurrent requests and a response lost after commit.']);
  await run(speech.ffmpeg!, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', input, '-ar', '16000', '-ac', '1', wav]);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(120000);
  const errors: string[] = [], outside: string[] = [], submitted: { answer: string }[] = [];
  let transcriptionRequests = 0;
  let startedProvider: string | undefined;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== base) { outside.push(url.origin); return route.abort(); }
    if (url.pathname === '/api/interviews' && request.method() === 'POST') startedProvider = request.postDataJSON().provider;
    if (url.pathname.endsWith('/turn') && request.method() === 'POST') submitted.push(request.postDataJSON());
    if (url.pathname === '/api/speech/transcribe') transcriptionRequests++;
    return route.fallback();
  });
  // Keep this source as browser JavaScript: tsx's named-function helpers are
  // Node-scoped and cannot be serialized into an isolated page callback.
  await page.addInitScript({ content: `{
    const base64 = ${JSON.stringify((await readFile(wav)).toString('base64'))};
    const fixture = window.liveVoiceFixture = { currentSpeech: null, voices: [], streams: [], contexts: [], play: null };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Simulated local playback' }],
      cancel() { fixture.currentSpeech = null; },
      speak(utterance) { fixture.currentSpeech = utterance; fixture.voices.push(utterance); },
    } });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      if (!constraints.audio || constraints.video !== false) throw new Error('Only synthetic microphone audio is allowed.');
      const context = new AudioContext();
      await context.resume();
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const audio = await context.decodeAudioData(bytes.buffer);
      const destination = context.createMediaStreamDestination();
      fixture.contexts.push(context); fixture.streams.push(destination.stream);
      fixture.play = () => new Promise(resolve => {
        const source = context.createBufferSource(); source.buffer = audio; source.connect(destination);
        source.onended = () => { source.disconnect(); resolve(); }; source.start();
      });
      return destination.stream;
    } });
  }` });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(base);
  await button('Unlock local workspace').click();
  await page.locator('.interviewer-home').waitFor();
  const token = await page.evaluate(() => sessionStorage.getItem('im-access-token'));
  const headers = { authorization: `Bearer ${token}` };
  const profile = await (await page.request.get(base + '/api/profile', { headers })).json();
  const saved = await page.request.put(base + '/api/profile', { headers, data: {
    ...profile, name: 'Synthetic Voice Candidate', role: 'Backend Engineer', experience: '3 years',
    stack: ['TypeScript', 'Node.js'], goal: 'Explain request retries and idempotency', weeklyHours: 3,
    projects: ['Notification delivery service'], targetDate: '2027-04-01', confirmed: true,
  } });
  assert.equal(saved.status(), 200);
  await page.reload();
  await button('Technical interview').click();
  if (provider === 'antigravity') {
    await button('Interview options').click();
    await page.locator('.advanced-setup > summary').click();
    await page.locator('.harness-select select').selectOption(provider);
    await button('Continue').click();
  }
  await page.getByRole('heading', { name: 'Check your setup', exact: true }).waitFor();
  console.log('Starting a live browser interview…');
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  assert.equal(startedProvider, provider, 'The browser requests the selected AI provider.');
  console.log('Opening received; checking voice playback readiness…');
  await page.waitForFunction(() => !!(window as any).liveVoiceFixture?.currentSpeech, undefined, { timeout: 15000 });
  assert.equal(await page.locator('#answer').count(), 0, 'Working voice flow keeps typing hidden.');
  const opening = await page.locator('.current-question').innerText();
  await page.evaluate(() => {
    const fixture = (window as any).liveVoiceFixture, speech = fixture.currentSpeech;
    speech.onstart?.(); fixture.currentSpeech = null; speech.onend?.();
  });
  await page.locator('.voice-orb[data-state="listening"]').waitFor();
  console.log('Playing generated speech into the native browser recorder…');
  await page.evaluate(() => (window as any).liveVoiceFixture.play());
  await page.waitForFunction(() => !!(window as any).liveVoiceFixture.currentSpeech);
  assert.ok(transcriptionRequests > 0, 'The recording reached real local transcription.');
  assert.equal(submitted.length, 1, 'Quiet pause submits one voice answer without Send.');
  assert.match(submitted[0]!.answer, /key|notification|retries|concurrent/i);
  assert.doesNotMatch(submitted[0]!.answer, /\[no audio\]|\[BLANK_AUDIO\]/);
  const followup = await page.locator('.current-question').innerText();
  assert.notEqual(followup, opening);
  assert.equal(await page.locator('#answer').count(), 0);
  await page.evaluate(() => (window as any).liveVoiceFixture.currentSpeech.onstart?.());
  await page.locator('.voice-orb[data-state="speaking"]').waitFor();
  await page.screenshot({ path: `${captureBase}.png`, fullPage: true });
  await page.evaluate(() => {
    const fixture = (window as any).liveVoiceFixture, speech = fixture.currentSpeech;
    fixture.currentSpeech = null; speech.onend?.();
  });
  await page.locator('.voice-orb[data-state="listening"]').waitFor();
  await button('Turn microphone off').click();
  await page.locator('.voice-orb[data-state="paused"]').waitFor();
  assert.ok(await page.evaluate(() => (window as any).liveVoiceFixture.streams.every((stream: MediaStream) => stream.getTracks().every(track => track.readyState === 'ended'))));
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log(JSON.stringify({ provider, configuredModel, opening, transcript: submitted[0]!.answer, followup, transcriptionRequests }));
  console.log('PASS live browser voice loop: real AI opening/follow-up, native recording, real local Whisper, automatic quiet-pause submission, hidden typing and microphone cleanup. Synthetic input and simulated playback; physical devices were not tested.');
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-5000));
    await page.screenshot({ path: `${captureBase}-failure.png`, fullPage: true }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close(); await app.close(); store.close(); await rm(directory, { recursive: true, force: true });
}
