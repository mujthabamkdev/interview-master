import { speechReadiness } from './voice-readiness-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// Synthetic in-memory fixture only. No provider, real microphone, browser recognition or existing local workspace is used.
const port = Number(process.env.VOICE_FIRST_PORT || 4366), base = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ['--import', 'tsx', 'tests/browser-server.ts'], { env: { ...process.env, SMOKE_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let browser, page, logs = '';
server.stdout.on('data', data => logs += data);
server.stderr.on('data', data => logs += data);
try {
  for (let i = 0; ; i++) {
    try { assert.equal((await fetch(base + '/api/health')).status, 200); break; }
    catch (error) { if (i === 100) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
  }
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12000);
  const errors = [], outside = [], submitted = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { outside.push(url.origin); await route.abort(); return; }
    await route.fallback();
  });
  let speechDestination = 'companion';
  await page.route(base + '/api/speech', route => route.fulfill({ json: speechReadiness({ destination: speechDestination, playback: 'browser' }) }));
  const transcriptionReplies = [];
  await page.route(base + '/api/speech/transcribe', route => route.fulfill({ json: { text: transcriptionReplies.shift() || 'I delayed the stale response and verified cancellation preserves the newest answer.' } }));
  await page.route(base + '/api/interviews/*/turn', async route => { submitted.push(route.request().postDataJSON()); await route.fallback(); });
  await page.addInitScript(() => {
    const fixture = window.mediaFixture = { level: 0, tracks: [], recorders: [], voices: [], browserRecognition: 0, cameraDenied: false, microphoneDenied: false, cameraRequests: 0, microphoneRequests: 0, currentSpeech: null, cancels: 0, heldPermission: false, releasePermission: null };
    window.SpeechRecognition = class { start() { fixture.browserRecognition++; } };
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [{ localService: true, lang: 'en-GB', name: 'Ava (Enhanced)', voiceURI: 'fixture-enhanced-ava' }],
      cancel() { fixture.cancels++; fixture.currentSpeech = null; },
      speak(utterance) { fixture.voices.push(utterance.text); fixture.currentSpeech = utterance;  },
    } });
    window.AudioContext = class {
      state = 'running';
      createAnalyser() { return { fftSize: 1024, getFloatTimeDomainData(array) { array.fill(fixture.level); } }; }
      createMediaStreamSource() { return { connect() {} }; }
      resume() { return Promise.resolve(); }
      close() { this.state = 'closed'; return Promise.resolve(); }
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      constructor(stream) { this.stream = stream; fixture.recorders.push(this); }
      start(timeslice) { this.timeslice = timeslice; this.state = 'recording'; }
      stop() { if (this.state === 'inactive') return; this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({ data: new Blob(['deterministic audio clip']) }); this.onstop?.(); }, 0); }
    };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async constraints => {
      const camera = constraints.video !== false;
      if (camera) fixture.cameraRequests++; else fixture.microphoneRequests++;
      if (camera ? fixture.cameraDenied : fixture.microphoneDenied) throw new DOMException('Permission denied', 'NotAllowedError');
      if (fixture.heldPermission) await new Promise(resolve => { fixture.releasePermission = resolve; });
      const listeners = {};
      const track = { kind: camera ? 'video' : 'audio', stopped: false, stop() { this.stopped = true; }, addEventListener(name, callback) { listeners[name] = callback; }, disconnect() { listeners.ended?.(); } };
      fixture.tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => camera ? [] : [track], getVideoTracks: () => camera ? [track] : [] };
    } });
  });
  await mkdir('output/voice-first', { recursive: true });
  const button = name => page.getByRole('button', { name, exact: true });
  const orb = page.locator('.voice-orb');
  const phase = value => page.locator(`.voice-orb[data-state="${value}"]`).waitFor();
  const startPlayback = async () => {
    await page.waitForFunction(() => !!window.mediaFixture.currentSpeech);
    assert.equal(await page.locator('.voice-orb.is-speaking').count(), 0, 'Queued speech cannot animate the speaking orb before actual playback.');
    await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; speech.onstart?.(); speech.onboundary?.({ name: 'word', charIndex: 0, charLength: 3 }); });
    await phase('speaking');
    assert.equal(await page.locator('.voice-orb.is-speaking').count(), 1);
  };
  const endPlayback = async () => {
    await page.evaluate(() => { const speech = window.mediaFixture.currentSpeech; window.mediaFixture.currentSpeech = null; speech?.onend?.(); });
    await phase('listening');
    assert.equal(await page.locator('.voice-orb.is-speaking').count(), 0, 'The orb stops speaking when playback finishes.');
  };
  const noOverflow = async (width, height = 844) => {
    await page.setViewportSize({ width, height });
    const metrics = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(metrics.content <= metrics.viewport + 1, `No horizontal overflow at ${width}px: ${JSON.stringify(metrics)}`);
    const box = await orb.boundingBox();
    assert.ok(box && box.width > 0 && box.x >= 0 && box.x + box.width <= width + 1, `The orb fits at ${width}px.`);
    await alignedRoom();
  };
  const alignedRoom = async () => {
    const geometry = await page.evaluate(() => {
      const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width}; };
      return {height:innerHeight,width:innerWidth,heading:rect('.live-heading'),content:rect('.live-room-content'),dock:rect('.interview-dock'),orb:rect('.voice-orb'),conversation:rect('.conversation-pane'),primary:rect('.room-response-controls'),buttons:[...document.querySelectorAll('.interview-dock button')].map(button=>{const r=button.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};})};
    });
    assert.ok(Math.abs(geometry.heading.left-geometry.content.left)<1 && Math.abs(geometry.heading.right-geometry.content.right)<1, 'The header, conversation and footer share one width.');
    assert.ok(geometry.primary.top>=geometry.dock.top && geometry.primary.bottom<=geometry.dock.bottom+1, 'The primary response controls stay in the dock.');
    assert.ok(geometry.content.top >= geometry.heading.bottom - 1, 'Conversation starts below the heading.');
    assert.ok(geometry.content.bottom <= geometry.dock.top + 1, 'Bottom controls never cover the conversation.');
    assert.ok(Math.abs(geometry.heading.left-geometry.dock.left)<1 && Math.abs(geometry.heading.right-geometry.dock.right)<1, 'Heading and footer share aligned edges.');
    assert.ok(Math.abs((geometry.orb.left+geometry.orb.right)-(geometry.conversation.left+geometry.conversation.right))<2, 'Speaker circle stays centered in the conversation.');
    assert.ok(geometry.dock.bottom <= geometry.height + 1, `Footer fits inside the viewport: ${JSON.stringify(geometry)}`);
    for (const box of geometry.buttons) assert.ok(box.left>=0 && box.right<=geometry.width+1 && box.top>=geometry.dock.top && box.bottom<=geometry.height+1,'Every round control stays visible inside the footer.');
  };
  await page.goto(base);
  await button('Unlock local workspace').click();
  // First-use profile can be completed aloud, including spoken dates and hours.
  transcriptionReplies.push('Voice Fixture Candidate', 'Backend engineer', 'March fifteenth twenty twenty seven', 'Five.');
  assert.equal(await page.locator('#home-message').count(), 0, 'Healthy onboarding starts without a typing composer.');
  await page.getByRole('region', { name: 'Spoken introduction', exact: true }).getByRole('button', { name: 'Speak', exact: true }).click();
  for(let index = 0; index < 4; index++) {
    await startPlayback(); await endPlayback();
    await page.evaluate(() => window.mediaFixture.level = .12);
    await page.waitForTimeout(500);
    await page.evaluate(() => window.mediaFixture.level = 0);
    if(index < 3) await page.waitForFunction(() => !!window.mediaFixture.currentSpeech);
  }
  await page.getByRole('heading', {name:'Does this sound right?',exact:true}).waitFor();
  assert.ok((await page.locator('.introduction-review').innerText()).includes('2027-03-15'));
  assert.ok((await page.locator('.introduction-review').innerText()).includes('5 hours a week'));
  await button('Confirm & start interview').click();
  await page.getByRole('heading', {name:'Check your setup',exact:true}).waitFor();
  // Work-sample discussions intentionally use the guided clip voice engine.
  // Ordinary rounds now use the separate native duplex call, not this fixture.
  await button('Interview options').click();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.interviewer-settings').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await button('Continue').click();
  const microphoneRequestsAtSetup = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  if (await button('Use audio only').isVisible()) await button('Use audio only').click();
  await page.locator('.voice-stage').waitFor();
  assert.equal(await page.locator('.voice-stage').isVisible(), true);
  assert.equal(await page.locator('.voice-transcript').evaluate(el => el.tagName), 'DETAILS');
  assert.equal(await page.locator('.voice-transcript').getAttribute('open'), null, 'Captions are available on demand.');
  assert.equal(await page.locator('#answer').count(), 0, 'A working voice interview has no text composer.');
  assert.equal(await page.locator('.room-options').getAttribute('open'), null, 'Optional room tools are collapsed.');
  assert.equal(await page.locator('.live-room-content details').count(), 0, 'The conversation is not split into optional sections.');
  assert.equal(await page.locator('.current-question').isVisible(), true, 'The current question is available without opening a transcript.');
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), microphoneRequestsAtSetup + 1, 'The first Start interview click requests microphone permission.');
  assert.equal(await page.getByRole('button', { name: 'Turn microphone off', exact: true }).count(), 0, 'Microphone controls appear after the opening question begins.');
  assert.equal(await page.locator('.answer-mode-tabs').count(), 0, 'Voice is the only interview mode.');
  assert.equal(await page.locator('.toast').count(), 0, 'Notifications are integrated into the room rather than floating over controls.');
  await button('Dismiss notification').click();
  await alignedRoom();
  await page.setViewportSize({width:1366,height:768});
  await alignedRoom();
  await page.setViewportSize({width:1024,height:768});
  await alignedRoom();
  await page.setViewportSize({width:1440,height:1000});
  await page.screenshot({ path: 'output/voice-first/desktop.png', fullPage: true });
  await noOverflow(390);
  await page.screenshot({ path: 'output/voice-first/mobile.png', fullPage: true });
  await noOverflow(320);
  await noOverflow(320, 568);
  await noOverflow(844, 390);
  await page.locator('.room-options > summary').click();
  const optionsBounds = await page.locator('.room-options-panel').boundingBox();
  assert.ok(optionsBounds.x >= 0 && optionsBounds.y >= 0 && optionsBounds.x + optionsBounds.width <= 845 && optionsBounds.y + optionsBounds.height <= 391, 'Options stay within a short landscape viewport.');
  await page.locator('.room-options > summary').click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  assert.equal(await page.locator('.voice-settings button').first().isDisabled(), true, 'Pause detection settings cannot silently change during a running call.');
  await startPlayback();
  assert.equal(await page.evaluate(() => window.mediaFixture.recorders.filter(recorder => recorder.state === 'recording').length), 0, 'Interviewer playback never records a candidate answer.');
  await page.screenshot({ path: 'output/voice-first/speaking.png', fullPage: true });
  await page.locator('.room-options > summary').click();
  await page.locator('.voice-transcript summary').click();
  await page.locator('.voice-transcript .spoken-caption mark').waitFor();
  await page.screenshot({ path: 'output/voice-first/options.png', fullPage: true });
  await page.locator('.room-options > summary').click();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const animations = await orb.evaluate(el => [el, ...el.querySelectorAll('*')].flatMap(node => [null, '::before', '::after'].map(pseudo => getComputedStyle(node, pseudo).animationName)));
  assert.ok(animations.every(name => name === 'none'), `Reduced motion disables every orb animation: ${animations.join(', ')}`);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await endPlayback();
  await page.locator('.room-options > summary').click();
  const turnsBeforeRepeat = submitted.length;
  let releaseRepeat, repeatStarted;
  const pendingRepeat = new Promise(resolve => repeatStarted = resolve);
  await page.route(base + '/api/interviews/*/control', async route => {
    await new Promise(resolve => {releaseRepeat = resolve; repeatStarted();});
    await route.fallback();
  });
  await button('Repeat question').click();
  await pendingRepeat;
  assert.equal(await button('Pause interview').isDisabled(), true, 'Pause cannot race a pending question repeat.');
  releaseRepeat();
  await page.unroute(base + '/api/interviews/*/control');
  await page.locator('.room-options > summary').click();
  await startPlayback(); await endPlayback();
  assert.equal(submitted.length, turnsBeforeRepeat, 'Repeating a question never submits or scores an answer.');
  await page.evaluate(() => window.mediaFixture.level = .12);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.mediaFixture.level = 0);
  await page.waitForFunction(() => window.mediaFixture.currentSpeech?.text === 'What failure case would you test first?');
  assert.equal(submitted.length, 1, 'The spoken answer advances the AI conversation without typing or Send.');
  assert.match(submitted[0].answer, /delayed the stale response/);
  await startPlayback();
  await endPlayback();
  await button('Turn microphone off').click();
  await phase('paused');
  assert.equal(await page.locator('.voice-orb.is-speaking').count(), 0);
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Thinking time stops microphone tracks.');
  await noOverflow(390);
  await page.screenshot({ path: 'output/voice-first/typed-mobile.png', fullPage: true });
  await noOverflow(320, 568);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: 'output/voice-first/typed-desktop.png', fullPage: true });
  assert.equal(await page.locator('#answer').count(), 0, 'Pausing the microphone does not turn a voice interview into chat.');
  await button('Voice isn’t working').click();
  await page.locator('#answer').waitFor();
  const draft = 'I would test how cancellation prevents an old request from updating the view.';
  await page.locator('#answer').fill(draft);
  await button('Pause interview').click();
  await button('Resume interview').waitFor();
  const microphonesBeforeResume = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await button('Resume interview').click();
  await page.locator('.voice-stage').waitFor();
  await page.waitForFunction(() => document.querySelector('.voice-orb')?.getAttribute('data-state') === 'listening' || !!window.mediaFixture.currentSpeech);
  if (await page.evaluate(() => !!window.mediaFixture.currentSpeech)) { await startPlayback(); await endPlayback(); }
  else await phase('listening');
  assert.equal(await page.locator('#answer').count(), 0, 'Resuming working voice hides the fallback composer.');
  assert.ok(await page.evaluate(() => window.mediaFixture.microphoneRequests) > microphonesBeforeResume, 'Resume requests microphone access again.');
  await page.evaluate(() => window.mediaFixture.microphoneDenied = true);
  await button('Turn microphone off').click();
  await button('Turn microphone on').click();
  await phase('error');
  assert.equal(await page.locator('#answer').inputValue(), draft, 'Permission failure exposes typing and preserves the draft.');
  await page.getByRole('alert').filter({ hasText: 'Permission denied' }).waitFor();
  assert.equal(await page.locator('.voice-orb.is-speaking').count(), 0, 'Permission denial cannot show speaking animation.');
  await page.evaluate(() => window.mediaFixture.microphoneDenied = false);
  await button('Turn microphone on').click();
  await phase('listening');
  await button('Turn microphone off').click();
  await phase('paused');
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true);
  // Hosted transcription must remain inert until consent, then stop on withdrawal.
  await button('End interview').click();
  await button('Discard session').click();
  speechDestination = 'hosted';
  await button('Start an interview').click();
  await button('Interview options').click();
  await page.locator('.advanced-setup > summary').click();
  await page.locator('.interviewer-settings').getByRole('group', { name: 'Interview stage', exact: true }).getByRole('button', { name: 'Work sample discussion', exact: true }).click();
  await button('Continue').click();
  const beforeHosted = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await button('Start interview').click();
  await page.locator('.voice-stage').waitFor();
  if (await button('Use audio only').isVisible()) await button('Use audio only').click();
  await page.locator('.speech-error').waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), beforeHosted, 'Hosted audio consent is required before a device request.');
  const consent = page.getByRole('checkbox', {name:'Allow audio transcription by my hosted companion',exact:true});
  assert.equal(await consent.isChecked(), false);
  await consent.check();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), beforeHosted, 'Consent alone does not start a microphone.');
  await button('Turn microphone on').click();
  await startPlayback(); await endPlayback();
  await consent.uncheck();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Withdrawing hosted consent releases every microphone track.');
  await page.locator('#answer').waitFor();
  await consent.check();
  await button('Turn microphone on').click();
  await startPlayback(); await endPlayback();

  // The pause save window cannot race a new microphone start.
  let releasePause, pauseStarted;
  const pendingPause = new Promise(resolve => pauseStarted = resolve);
  await page.route(base + '/api/interviews/*/save-progress', async route => {
    await new Promise(resolve => {releasePause = resolve; pauseStarted();});
    await route.fallback();
  });
  await button('Pause interview').click();
  await pendingPause;
  const beforePaused = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  assert.equal(await button('Turn microphone on').isDisabled(), true, 'A pending pause save disables microphone restart.');
  releasePause();
  await button('Resume interview').waitFor();
  await page.unroute(base + '/api/interviews/*/save-progress');
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), beforePaused);
  await button('Resume interview').click();
  await startPlayback(); await endPlayback();
  await button('Skip · I don’t know').click();
  await startPlayback(); await endPlayback();
  assert.equal(submitted.at(-1).skip, true, 'Skip is an explicit marker and resumes the spoken next question.');
  await button('End interview').click();
  await button('Discard session').click();
  await button('Open voice tutor').click();
  const afterHosted = await page.evaluate(() => window.mediaFixture.microphoneRequests);
  await button('Start voice tutor').click();
  await page.locator('.tutor-voice-stage').getByText(/Allow audio transcription/).waitFor();
  assert.equal(await page.evaluate(() => window.mediaFixture.microphoneRequests), afterHosted, 'Voice tutor also requires hosted audio consent.');
  await consent.check();
  await button('Start voice tutor').click();
  await page.waitForFunction(() => !!window.mediaFixture.currentSpeech);
  await consent.uncheck();
  assert.equal(await page.evaluate(() => window.mediaFixture.tracks.every(track => track.stopped)), true, 'Withdrawal also stops the voice tutor.');
  assert.equal(await page.evaluate(() => window.mediaFixture.browserRecognition), 0);
  assert.deepEqual(outside, [], 'All browser traffic stays within the synthetic fixture.');
  assert.deepEqual(errors, []);
   console.log('Guided voice interview fixture passed: voice-only work-sample flow, microphone permission on first start, explicit typing recovery, generated follow-ups, question speech, pause/resume, permission recovery, consented hosted transcription, withdrawal, pause-save race, spoken skip, reduced motion and responsive layout. Synthetic evidence only; no native duplex call, real devices or providers used.');
} catch (error) {
  if (page) await page.screenshot({ path: 'output/voice-first/failure.png', fullPage: true }).catch(() => {});
  console.error(logs.slice(-2000)); throw error;
} finally {
  await browser?.close(); server.kill('SIGTERM');
  await Promise.race([once(server, 'exit'), new Promise(resolve => setTimeout(resolve, 2000))]);
}
