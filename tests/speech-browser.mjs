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
let logs = '', stdout = '', browser, page, serverFailure;
server.stdout.on('data', data => { stdout += data; logs += data; });
server.stderr.on('data', data => logs += data);
server.on('error', error => { serverFailure = error; });
server.on('exit', (code, signal) => {
  serverFailure ||= new Error(`Speech fixture exited before browser completion (code ${code}, signal ${signal || 'none'}).`);
});
const requireOwnFixture = async () => {
  let lastHealthError;
  for (let attempt = 0; attempt <= 100; attempt++) {
    if (serverFailure) throw serverFailure;
    if (server.exitCode !== null || server.signalCode !== null) throw new Error('Speech fixture exited before readiness.');
    // Another service on this port must never satisfy this child's readiness.
    if (/(?:^|\r?\n)SMOKE_READY\r?\n/.test(stdout)) {
      try {
        assert.equal((await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })).status, 200);
        if (serverFailure) throw serverFailure;
        return;
      } catch (error) { lastHealthError = error; }
    }
    if (serverFailure) throw serverFailure;
    if (attempt === 100) throw new Error('Own speech fixture did not become ready.', { cause: lastHealthError });
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
try {
  await requireOwnFixture();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let localReady = false, speechChecks = 0, transcriptions = 0, transcriptionFails = false;
  const coachRequests = [];
  const transcriptionReplies = [], heldTranscriptions = [], transcriptionPayloads = [];
  await page.route('**/api/speech', route => {
    speechChecks++;
    return route.fulfill({ json: { ready: localReady, message: 'Test local speech status.', destination: 'companion' } });
  });
  await page.route('**/api/speech/transcribe', async route => {
    transcriptions++;
    transcriptionPayloads.push(Buffer.from(route.request().postDataJSON().base64, 'base64').toString());
    const response=transcriptionReplies.shift();
    if(response?.hold)await new Promise(resolve=>heldTranscriptions.push(resolve));
    try {return transcriptionFails||response?.fail ? await route.fulfill({ status: 503, json: { error: 'Transient test transcription failure.' } }) : await route.fulfill({ json: { text: response?.text??'Locally dictated answer.' } });}
    catch(error){if(!response?.hold)throw error;} // Deliberately released after abort/navigation.
  });
  await page.route('**/api/coach', async route => { coachRequests.push(route.request().postDataJSON()); await route.continue(); });
  await page.addInitScript(() => {
    window.testSpeech = { instances: [], tracksStopped: 0, recorders: [], throwStart: false, micError: '', holdMic: false, releaseMic: null, activeTranscriptions:0,maxTranscriptions:0 };
    const nativeFetch=window.fetch.bind(window);
    window.fetch=async(...args)=>{
      const tracked=String(args[0]).endsWith('/api/speech/transcribe');
      if(tracked){window.testSpeech.activeTranscriptions++;window.testSpeech.maxTranscriptions=Math.max(window.testSpeech.maxTranscriptions,window.testSpeech.activeTranscriptions);}
      try{return await nativeFetch(...args);}finally{if(tracked){if(window.testSpeech.holdTranscriptionSettlement)await new Promise(resolve=>window.testSpeech.releaseTranscriptionSettlement=resolve);window.testSpeech.activeTranscriptions--;}}
    };
    window.SpeechRecognition = class {
      constructor() { window.testSpeech.instances.push(this); }
      start() { if (window.testSpeech.throwStart) throw new DOMException('Blocked', 'NotAllowedError'); }
      stop() { this.onend?.(); }
      abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); }
    };
    window.MediaRecorder = class {
      state = 'inactive'; mimeType = 'audio/webm';
      constructor() { window.testSpeech.recorders.push(this); }
      start(timeslice) { this.state = 'recording'; this.timeslice=timeslice; }
      emitChunk(text='chunk audio') { if(this.state==='recording')this.ondataavailable?.({ data:new Blob([text]) }); }
      requestData() { this.emitChunk(); }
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
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('heading', { name: 'Your profile', exact: true }).waitFor();
  await page.locator('input[name=name]').fill('QA Candidate');
  await page.locator('input[name=role]').fill('Backend Engineer');
  await page.locator('input[name=target]').fill('2027-04-01');
  await page.locator('input[name=hours]').fill('5');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.locator('.toast').filter({ hasText: 'Profile confirmed and saved to your encrypted vault.' }).waitFor();
  await page.getByRole('heading', { name: 'Ready for your next interview?', exact: true }).waitFor();
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await page.getByRole('button', { name: 'Guided voice', exact: true }).click();
  await page.getByText('Test local speech status.', { exact: true }).waitFor();
  const checksBefore = speechChecks;
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await page.getByRole('button', { name: 'Ask tutor', exact: true }).click();
  const mic = page.getByRole('button', { name: 'Dictate message', exact: true });
  const stopDictation = page.getByRole('button', { name: 'Stop and review dictation', exact: true });
  const speechError = page.locator('.coach-panel .error-text[role="alert"]');
  const homeDraft = page.locator('#coach-message');
  const browserStartsWhenLocalUnavailable = await page.evaluate(() => window.testSpeech.instances.length);
  const microphoneRequestsBeforeUnavailable = await page.evaluate(() => window.testSpeech.recorders.length);
  await mic.click();
  await speechError.filter({ hasText: 'Speech is not ready' }).waitFor();
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), browserStartsWhenLocalUnavailable, 'A failed authenticated local readiness check must not silently activate browser recognition.');
  assert.equal(await page.evaluate(() => window.testSpeech.recorders.length), microphoneRequestsBeforeUnavailable, 'Dictation does not request the microphone when local speech is unavailable.');
  localReady = true; // Simulate setup finishing after the workspace was loaded.
  await page.locator('.sidebar .settings-link').click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & voice', exact: true }).click();
  await page.getByText('Interview service', {exact:true}).click();
  const refreshedSpeech = page.waitForResponse(response => response.url() === base + '/api/speech');
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await refreshedSpeech;
  await page.getByRole('button', { name: 'Guided voice', exact: true }).click();
  await page.getByText('Voice input is ready', { exact: true }).waitFor();
  assert.ok(speechChecks > checksBefore, 'Connection refresh reads local speech readiness after setup.');
  await page.getByRole('button', { name: 'Learning', exact: true }).click();
  await page.getByRole('button', { name: 'Ask tutor', exact: true }).click();
  if (!await page.locator('#coach-message').count()) await page.locator('.coach-panel').getByRole('button', { name: 'Voice isn’t working', exact: true }).click();
  const browserStarts = await page.evaluate(() => window.testSpeech.instances.length);
  await mic.click();
  await stopDictation.waitFor();
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), browserStarts, 'Ready local speech must bypass the browser speech service.');
  await stopDictation.click();
  await page.waitForFunction(() => document.querySelector('#coach-message')?.value === 'Locally dictated answer.');
  assert.equal(transcriptions, 1);
  assert.equal(coachRequests.length, 0, 'A finalized transcript remains a draft until Send to tutor is pressed.');
  assert.equal(await page.getByRole('button', { name: 'Send to tutor', exact: true }).isEnabled(), true, 'The transcript can be explicitly sent after review.');
  await page.getByRole('button', { name: 'Send to tutor', exact: true }).click();
  await page.locator('.coach-message').filter({ hasText: 'Let us practise a cancellation boundary' }).waitFor();
  assert.equal(coachRequests.length, 1, 'Only explicit Send submits the transcript.');
  assert.equal(coachRequests[0].message, 'Locally dictated answer.');
  await homeDraft.fill('Locally dictated answer.');
  assert.ok(await page.evaluate(() => window.testSpeech.tracksStopped > 0));
  for (const [code, message] of [['NotAllowedError', 'access was blocked'], ['NotReadableError', 'input device'], ['NotFoundError', 'input device']]) {
    await page.evaluate(code => window.testSpeech.micError = code, code);
    await mic.click();
    await speechError.filter({ hasText: message }).waitFor();
    assert.equal(await mic.isEnabled(), true, 'Microphone failures allow retry.');
    if (code !== 'NotAllowedError') assert.doesNotMatch(await speechError.innerText(), /permission|not granted/i, 'Device failures must not be reported as permission denial.');
    assert.equal(await homeDraft.inputValue(), 'Locally dictated answer.', 'Microphone failures preserve the current draft.');
  }
  await page.evaluate(() => window.testSpeech.micError = '');
  transcriptionFails = true;
  await mic.click();
  await stopDictation.waitFor();
  await stopDictation.click();
  await speechError.filter({ hasText: 'Transient test transcription failure.' }).waitFor();
  assert.equal(await homeDraft.inputValue(), 'Locally dictated answer.', 'Transcription failure keeps the current draft.');
  assert.equal(transcriptions, 2);
  transcriptionFails = false;

  const emitChunk=async text=>page.evaluate(text=>window.testSpeech.recorders.at(-1).emitChunk(text),text);
  const waitForTranscriptions=async expected=>{
    for(let i=0;transcriptions<expected;i++){assert.ok(i<100,'Expected the cumulative preview request.');await new Promise(resolve=>setTimeout(resolve,20));}
    assert.equal(transcriptions,expected);
  };
  const releasePreview=()=>{assert.ok(heldTranscriptions.length,'A preview must be pending.');heldTranscriptions.shift()();};
  const interviewPreview=page.locator('section[aria-label="Dictation transcript preview"]');
  await homeDraft.fill('Typed starting answer.');
  transcriptionReplies.push({text:'Interim local preview.',hold:true},{text:'Final local transcription.'});
  const previewStart=transcriptions;
  await mic.click();await stopDictation.waitFor();
  assert.equal(await page.evaluate(()=>window.testSpeech.recorders.at(-1).timeslice),5000,'Preview requests use periodic chunks from one continuous recording.');
  await emitChunk('first audio chunk');await waitForTranscriptions(previewStart+1);
  await emitChunk('second audio chunk');await emitChunk('third audio chunk');
  await page.waitForTimeout(100);
  assert.equal(transcriptions,previewStart+1,'More recording chunks must not overlap a pending preview.');
  assert.equal(await homeDraft.inputValue(),'Typed starting answer.','An in-flight preview does not edit the message draft.');
  releasePreview();
  await interviewPreview.getByText('Interim local preview.',{exact:true}).waitFor();
  assert.equal(await homeDraft.inputValue(),'Typed starting answer.','The visible provisional transcript remains separate from the final draft.');
  await stopDictation.click();
  await page.waitForFunction(()=>document.querySelector('#coach-message')?.value==='Typed starting answer. Final local transcription.');
  assert.equal(transcriptions,previewStart+2,'Stopping runs one final transcription.');
  assert.equal(transcriptionPayloads.at(-1),'first audio chunksecond audio chunkthird audio chunktest audio','Final recognition uses the whole recording, including chunks collected while a preview was pending.');
  assert.doesNotMatch(await homeDraft.inputValue(),/Interim/,'Provisional text is never appended alongside the final transcript.');

  // A failed preview keeps recording usable; a later cumulative chunk recovers.
  const draftBeforePreviewFailure=await homeDraft.inputValue();
  const failureStart=transcriptions;
  transcriptionReplies.push({fail:true},{text:'Recovered preview.'},{text:'Recovered final.'});
  await mic.click();await stopDictation.waitFor();await emitChunk('preview failure audio');
  await waitForTranscriptions(failureStart+1);await page.waitForFunction(()=>window.testSpeech.activeTranscriptions===0);
  assert.equal(await homeDraft.inputValue(),draftBeforePreviewFailure);
  assert.equal(await stopDictation.isEnabled(),true,'A preview failure does not disable stopping or retrying dictation.');
  await emitChunk(' recovery audio');await interviewPreview.getByText('Recovered preview.',{exact:true}).waitFor();
  await stopDictation.click();await page.waitForFunction(expected=>document.querySelector('#coach-message')?.value===expected,draftBeforePreviewFailure+' Recovered final.');

  // Stop waits for the outstanding preview before starting the final request.
  const serializationStart=transcriptions,draftBeforeSerialization=await homeDraft.inputValue();
  transcriptionReplies.push({text:'Pending at stop.',hold:true},{text:'Serialized final.'});
  await mic.click();await stopDictation.waitFor();await emitChunk('serialized audio');await waitForTranscriptions(serializationStart+1);
  await stopDictation.click();await page.waitForTimeout(100);
  assert.equal(transcriptions,serializationStart+1,'Final transcription waits until the preview request settles.');
  releasePreview();
  await page.waitForFunction(expected=>document.querySelector('#coach-message')?.value===expected,draftBeforeSerialization+' Serialized final.');
  assert.equal(await page.evaluate(()=>window.testSpeech.maxTranscriptions),1,'Preview and final transcription calls never overlap.');

  const beforeDelayedPermission=transcriptions;
  await page.evaluate(() => { window.testSpeech.micError = ''; window.testSpeech.holdMic = true; });
  await mic.click();
  await page.waitForFunction(() => !!window.testSpeech.releaseMic);
  await page.getByRole('button', { name: 'Interviews', exact: true }).click();
  const stoppedBefore = await page.evaluate(() => window.testSpeech.tracksStopped);
  await page.evaluate(() => window.testSpeech.releaseMic());
  await page.waitForFunction(count => window.testSpeech.tracksStopped > count, stoppedBefore);
  assert.equal(transcriptions, beforeDelayedPermission, 'A permission request resolved after navigation must not transcribe.');
  await page.evaluate(()=>window.testSpeech.holdMic=false);

  // Tutor previews follow the same separate-draft and serialization rules.
  await page.getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  const coachDraft=page.locator('#coach-message'),coachPreview=page.getByTestId('coach-dictation-preview');
  await coachDraft.fill('Typed tutor question.');
  transcriptionReplies.push({text:'Tutor partial.'},{text:'Tutor final.'});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('tutor preview audio');await coachPreview.getByText('Tutor partial.',{exact:true}).waitFor();
  assert.equal(await coachDraft.inputValue(),'Typed tutor question.');
  assert.equal(await page.getByRole('button',{name:'Send to tutor',exact:true}).isEnabled(),false,'Recording previews cannot be sent automatically.');
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#coach-message')?.value==='Typed tutor question. Tutor final.');

  // Recorder failure must leave its actionable error visible after capture cleanup.
  const beforeRecorderError=transcriptions,stoppedBeforeRecorderError=await page.evaluate(()=>window.testSpeech.tracksStopped);
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await page.evaluate(()=>window.testSpeech.recorders.at(-1).onerror?.({error:new Error('Synthetic recorder failure')}));
  await page.getByText('Recording failed. Type your message or try the microphone again.',{exact:true}).waitFor();
  assert.equal(await coachDraft.inputValue(),'Typed tutor question. Tutor final.','A recorder error preserves the existing tutor draft.');
  assert.equal(await coachPreview.count(),0,'Recorder cleanup removes provisional text.');
  assert.equal(await page.getByRole('button',{name:'Dictate message',exact:true}).isEnabled(),true,'Recorder errors leave dictation available for retry.');
  assert.ok(await page.evaluate(()=>window.testSpeech.tracksStopped)>stoppedBeforeRecorderError,'Recorder errors release the microphone.');
  await emitChunk('discarded recorder error audio');await page.waitForTimeout(100);
  assert.equal(transcriptions,beforeRecorderError,'A failed recorder never requests a preview or appends a final transcript.');

  // Cancelled requests may take time to settle; a new recording must await their drain.
  const beforeDrain=transcriptions;
  transcriptionReplies.push({text:'STALE-DRAIN-PREVIEW',hold:true});
  await page.evaluate(()=>window.testSpeech.holdTranscriptionSettlement=true);
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('pending drain audio');await waitForTranscriptions(beforeDrain+1);
  await page.getByRole('button',{name:'Interviews',exact:true}).click();
  await page.waitForFunction(()=>!!window.testSpeech.releaseTranscriptionSettlement);
  const recordersBeforeDrain=await page.evaluate(()=>window.testSpeech.recorders.length);
  await page.getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.testSpeech.recorders.length),recordersBeforeDrain,'New dictation waits for the cancelled preview to settle before opening the microphone.');
  assert.equal(transcriptions,beforeDrain+1,'A cancelled preview cannot overlap another request.');
  releasePreview();
  await page.evaluate(()=>{window.testSpeech.holdTranscriptionSettlement=false;window.testSpeech.releaseTranscriptionSettlement();window.testSpeech.releaseTranscriptionSettlement=null;});
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  assert.equal(await coachDraft.inputValue(),'Typed tutor question. Tutor final.');
  assert.equal(await page.getByText('STALE-DRAIN-PREVIEW',{exact:true}).count(),0,'The cancelled preview cannot update the new recording.');
  await page.getByRole('button',{name:'Interviews',exact:true}).click();
  await page.getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  assert.equal(transcriptions,beforeDrain+1,'Discarding the new recording does not transcribe it.');

  // An old preview returned after navigation cannot populate the next view/draft.
  const beforeNavigation=transcriptions;
  transcriptionReplies.push({text:'STALE-NAVIGATION-PREVIEW',hold:true});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('navigation audio');await waitForTranscriptions(beforeNavigation+1);
  await page.getByRole('button',{name:'Interviews',exact:true}).click();
  await page.waitForFunction(()=>window.testSpeech.activeTranscriptions===0);
  releasePreview();
  await page.getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  assert.equal(await coachDraft.inputValue(),'Typed tutor question. Tutor final.');
  assert.equal(await page.getByText('STALE-NAVIGATION-PREVIEW',{exact:true}).count(),0);
  assert.equal(transcriptions,beforeNavigation+1,'Navigating discards the recording without starting a final transcription.');

  // Browser Back bypasses navigation buttons: stop the active recorder and abort its pending preview.
  await page.getByRole('button',{name:'My practice',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  const historyDraft=await coachDraft.inputValue(),beforeHistory=transcriptions;
  const stoppedBeforeHistory=await page.evaluate(()=>window.testSpeech.tracksStopped);
  transcriptionReplies.push({text:'STALE-BACK-PREVIEW',hold:true});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('browser history audio');await waitForTranscriptions(beforeHistory+1);
  await page.goBack();
  await page.waitForURL('**/learning/practice');
  await page.waitForFunction(count=>window.testSpeech.tracksStopped>count&&window.testSpeech.recorders.at(-1).state==='inactive'&&window.testSpeech.activeTranscriptions===0,stoppedBeforeHistory);
  assert.equal(await page.locator('#coach-message').count(),0,'Browser Back leaves the tutor view.');
  releasePreview();
  await page.goForward();await coachDraft.waitFor();
  await emitChunk('discarded audio after browser Back');
  assert.equal(await coachDraft.inputValue(),historyDraft,'A preview returned after browser Back cannot overwrite the tutor draft.');
  assert.equal(await page.getByText('STALE-BACK-PREVIEW',{exact:true}).count(),0);
  assert.equal(await coachPreview.count(),0,'Browser history clears provisional tutor text.');
  assert.equal(transcriptions,beforeHistory+1,'Browser Back stops recording without another preview or final transcription.');

  // A microphone permission request that resolves after browser Back is disposed without recording.
  await page.getByRole('button',{name:'My practice',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  await coachDraft.fill('Reviewable draft before pending microphone.');
  const beforePendingHistory=transcriptions;
  const pendingHistoryState=await page.evaluate(()=>{window.testSpeech.holdMic=true;window.testSpeech.releaseMic=null;return {tracksStopped:window.testSpeech.tracksStopped,recorders:window.testSpeech.recorders.length};});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.waitForFunction(()=>!!window.testSpeech.releaseMic);
  await page.goBack();await page.waitForURL('**/learning/practice');
  await page.evaluate(()=>window.testSpeech.releaseMic());
  await page.waitForFunction(count=>window.testSpeech.tracksStopped>count,pendingHistoryState.tracksStopped);
  assert.equal(await page.evaluate(()=>window.testSpeech.recorders.length),pendingHistoryState.recorders,'Cancelled tutor permission never constructs a recorder.');
  await page.goForward();await coachDraft.waitFor();
  assert.equal(await coachDraft.inputValue(),'Reviewable draft before pending microphone.','Late microphone permission cannot overwrite the tutor draft.');
  assert.equal(await page.getByRole('button',{name:'Dictate message',exact:true}).isEnabled(),true,'Returning after a cancelled permission request permits retry.');
  assert.equal(transcriptions,beforePendingHistory,'Late permission after browser Back never starts transcription.');
  await page.evaluate(()=>{window.testSpeech.holdMic=false;window.testSpeech.releaseMic=null;});

  // Returning to a correction's source report also disposes tutor capture and its late preview.
  const authHeaders={authorization:'Bearer '+await page.evaluate(()=>sessionStorage.getItem('im-access-token'))};
  const fixturePost=async(path,data)=>{const response=await page.request.post(base+path,{headers:authHeaders,data});assert.equal(response.status(),200,await response.text());return response.json();};
  const sourceInterview=await fixturePost('/api/interviews',{provider:'codex',round:'technical',mode:'learn',durationMinutes:5});
  await fixturePost('/api/interviews/'+sourceInterview.id+'/turn',{answer:'I cancel stale requests and verify the newest result stays visible.',elapsedSeconds:60});
  await fixturePost('/api/interviews/'+sourceInterview.id+'/complete',{elapsedSeconds:60});
  await page.reload();
  await page.getByRole('heading',{name:'Your AI tutor',exact:true}).waitFor();
  if (!await coachDraft.count()) await page.locator('.coach-panel').getByRole('button',{name:'Voice isn’t working',exact:true}).click();
  await coachDraft.waitFor();
  await page.locator('.sidebar nav').getByRole('button',{name:'Interviews',exact:true}).click();
  await page.locator('.history-row').first().click();
  assert.equal(new URL(page.url()).pathname,'/interviews/report/'+sourceInterview.id);
  await page.locator('.priority-correction').getByRole('button',{name:'Practise this correction',exact:true}).click();
  const sourceDraft=await coachDraft.inputValue(),beforeSourceReturn=transcriptions;
  const stoppedBeforeSourceReturn=await page.evaluate(()=>window.testSpeech.tracksStopped);
  transcriptionReplies.push({text:'STALE-SOURCE-REPORT-PREVIEW',hold:true});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('source report audio');await waitForTranscriptions(beforeSourceReturn+1);
  await page.getByRole('button',{name:'Return to source report',exact:true}).click();
  await page.locator('.transcript-card').waitFor();
  assert.equal(new URL(page.url()).pathname,'/interviews/report/'+sourceInterview.id);
  await page.waitForFunction(count=>window.testSpeech.tracksStopped>count&&window.testSpeech.recorders.at(-1).state==='inactive'&&window.testSpeech.activeTranscriptions===0,stoppedBeforeSourceReturn);
  releasePreview();
  await page.locator('.sidebar nav').getByRole('button',{name:'Learning',exact:true}).click();
  await page.getByRole('button',{name:'Ask tutor',exact:true}).click();
  assert.equal(await coachDraft.inputValue(),sourceDraft,'Returning to the source report preserves the correction draft against late previews.');
  assert.equal(await page.getByText('STALE-SOURCE-REPORT-PREVIEW',{exact:true}).count(),0);
  assert.equal(await coachPreview.count(),0);
  assert.equal(transcriptions,beforeSourceReturn+1,'Returning to the source report never starts a final transcription.');

  const beforeLock=transcriptions;
  transcriptionReplies.push({text:'STALE-LOCK-PREVIEW',hold:true});
  await page.getByRole('button',{name:'Dictate message',exact:true}).click();
  await page.getByRole('button',{name:'Stop and review dictation',exact:true}).waitFor();
  await emitChunk('lock audio');await waitForTranscriptions(beforeLock+1);
  await page.getByRole('button',{name:'Sign out of local workspace',exact:true}).click();
  await page.getByRole('heading',{name:'Sign in to continue',exact:true}).waitFor();
  await page.waitForFunction(()=>window.testSpeech.activeTranscriptions===0);releasePreview();
  assert.equal(await page.getByText('STALE-LOCK-PREVIEW',{exact:true}).count(),0);
  assert.equal(await page.locator('#coach-message').count(),0,'Lock removes the private tutor draft and preview.');
  assert.equal(transcriptions,beforeLock+1,'Lock never starts a final transcription.');
  assert.equal(await page.evaluate(() => window.testSpeech.instances.length), 0, 'Authenticated interviews never fall back to a browser speech service.');
  assert.deepEqual(errors, [], 'No browser runtime errors.');
  console.log('Speech browser regression passed: local cumulative recording previews, separate drafts, single final append, serialized requests, preview recovery, browser Back recording/pending-permission cleanup, source report capture cleanup, stale navigation/lock cleanup, no browser fallback, and permission/error recovery.');
} catch (error) { console.error('Page diagnostic:', await page?.locator('body').innerText().catch(() => '') || ''); console.error(logs.slice(-2000)); throw error; }
finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 2000))]);
  }
}
