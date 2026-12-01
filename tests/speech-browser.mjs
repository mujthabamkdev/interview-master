import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright';

// Exercise the actual Angular event handlers without relying on an external speech service
// or the test machine's microphone. The fixture never invokes a real interview provider.
const port = Number(process.env.SPEECH_TEST_PORT || 4323), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], {
  env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
});
let logs = '', browser;
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let localReady = false, speechChecks = 0, transcriptions = 0, transcriptionFails = false;
  await page.route('**/api/speech', route => {
    speechChecks++;
    return route.fulfill({ json: { ready: localReady, message: 'Test local speech status.', destination: 'companion' } });
  });
  await page.route('**/api/speech/transcribe', route => {
    transcriptions++;
    return transcriptionFails ? route.fulfill({ status: 503, json: { error: 'Transient test transcription failure.' } }) : route.fulfill({ json: { text: 'Locally dictated answer.' } });
  });
  await page.addInitScript(() => {
    window.testSpeech = { instances: [], tracksStopped: 0, recorders: [], throwStart: false, micError: '', holdMic: false, releaseMic: null };
    window.SpeechRecognition = class {
      constructor() { window.testSpeech.instances.push(this); }
      start() { if (window.testSpeech.throwStart) throw new DOMException('Blocked', 'NotAllowedError'); }
      stop() { this.onend?.(); }
      abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); }
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      constructor() { window.testSpeech.recorders.push(this); }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['test audio']) });
        this.onstop?.();
      }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => {
      if (window.testSpeech.micError) throw new DOMException('Test microphone failure', window.testSpeech.micError);
      if (window.testSpeech.holdMic) await new Promise(resolve => window.testSpeech.releaseMic = resolve);
      return { getTracks: () => [{ stop: () => window.testSpeech.tracksStopped++ }] };
    }});
  });
  await page.goto(base);
  await page.getByRole('heading', { name: 'Sign in to continue', exact: true }).waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0);
  await page.getByRole('button', { name: 'Unlock local workspace', exact: true }).click();
  await page.getByRole('heading', { name: 'Profile & goals', exact: true }).waitFor();
  await page.locator('input[name=name]').fill('QA Candidate');
  await page.locator('input[name=role]').fill('Backend Engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Profile confirmed and saved to your encrypted vault.' }).waitFor();
  await page.getByRole('heading', { name: 'Your interview practice', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Connections', exact: true }).click();
  await page.getByText('Test local speech status.', { exact: true }).waitFor();
  const checksBefore = speechChecks;
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
  assert.equal(await page.getByRole('button', { name: 'Begin browser practice', exact: false }).count(), 0);
  await page.getByRole('button', { name: 'Begin AI interview', exact: false }).click();
  await page.locator('#answer').waitFor();
  const mic = page.locator('.answer-actions button').first();
  const speechError = page.locator('.answer-actions + .error-text');
  const browserStartsWhenLocalUnavailable = await page.evaluate(() => window.testSpeech.instances.length);
  await mic.click();
  await speechError.filter({ hasText: 'Browser speech was not started' }).waitFor();
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), browserStartsWhenLocalUnavailable, 'A failed authenticated local readiness check must not silently activate browser recognition.');
  await page.locator('.finish-button').click();
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  localReady = true; // Simulate setup finishing after the workspace was loaded.
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Start an interview', exact: false }).click();
  await page.getByRole('button', { name: 'Begin AI interview', exact: false }).click();
  await page.locator('#answer').waitFor();
  const browserStarts = await page.evaluate(() => window.testSpeech.instances.length);
  await mic.click();
  await mic.filter({ hasText: 'Stop dictation' }).waitFor();
  assert.ok(speechChecks > checksBefore, 'Mic must refresh local readiness after setup.');
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), browserStarts, 'Ready local speech must bypass the browser speech service.');
  await mic.click();
  await page.waitForFunction(() => document.querySelector('#answer')?.value === 'Locally dictated answer.');
  assert.equal(transcriptions, 1);
  assert.ok(await page.evaluate(() => window.testSpeech.tracksStopped > 0));
  for (const [code, message] of [['NotAllowedError', 'access was blocked'], ['NotReadableError', 'input device'], ['NotFoundError', 'input device']]) {
    await page.evaluate(code => window.testSpeech.micError = code, code);
    await mic.click();
    await speechError.filter({ hasText: message }).waitFor();
    assert.equal(await mic.isEnabled(), true, 'Microphone failures allow retry.');
    if (code !== 'NotAllowedError') assert.doesNotMatch(await speechError.innerText(), /permission|not granted/i, 'Device failures must not be reported as permission denial.');
    assert.equal(await page.locator('#answer').inputValue(), 'Locally dictated answer.', 'Microphone failures preserve the typed or transcribed draft.');
  }
  await page.evaluate(() => window.testSpeech.micError = '');
  transcriptionFails = true;
  await mic.click();
  await mic.filter({ hasText: 'Stop dictation' }).waitFor();
  await mic.click();
  await speechError.filter({ hasText: 'Transient test transcription failure.' }).waitFor();
  assert.equal(await page.locator('#answer').inputValue(), 'Locally dictated answer.', 'Transcription failure keeps the existing draft.');
  assert.equal(transcriptions, 2);
  transcriptionFails = false;
  await page.evaluate(() => { window.testSpeech.micError = ''; window.testSpeech.holdMic = true; });
  await mic.click();
  await page.waitForFunction(() => !!window.testSpeech.releaseMic);
  await page.locator('.finish-button').click();
  await page.getByRole('button',{name:'Finish without submitting draft',exact:true}).click();
  await page.getByRole('button', { name: 'Close dialog', exact: true }).waitFor();
  const stoppedBefore = await page.evaluate(() => window.testSpeech.tracksStopped);
  await page.evaluate(() => window.testSpeech.releaseMic());
  await page.waitForFunction(count => window.testSpeech.tracksStopped > count, stoppedBefore);
  assert.equal(transcriptions, 2, 'A permission request resolved after close must not transcribe.');
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), 0, 'Authenticated interviews never fall back to a browser speech service.');
  assert.deepEqual(errors, [], 'No browser runtime errors.');
  console.log('Speech browser regression passed: login-only gating, generated interviews, no browser fallback, refreshed local readiness, local transcription, retryable microphone and transcription errors, and cleanup after delayed permission.');
} catch (error) { console.error(logs.slice(-2000)); throw error; }
finally {
  await browser?.close(); server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
