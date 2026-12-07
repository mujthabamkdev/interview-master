const events = new Set(['setup-completed', 'first-question', 'session-completed', 'session-resumed', 'speech-permission-failed', 'transcription-failed', 'answer-retry', 'correction-started', 'retest-attempt']);
export type JourneyEvent = 'setup-completed'|'first-question'|'session-completed'|'session-resumed'|'speech-permission-failed'|'transcription-failed'|'answer-retry'|'correction-started'|'retest-attempt';

/** Best-effort, content-free signals to the existing companion. Never blocks practice. */
export function createJourneyReporter(destination: () => {api:string;token:string}, send:typeof fetch = fetch) {
  let ownerToken='', disabled=false, count=0, windowStarted=0;
  return {note(event:JourneyEvent):void {
    try {
    const {api,token}=destination();
    if(token!==ownerToken){ownerToken=token;disabled=false;count=0;windowStarted=0;}
    if(!token||disabled||!events.has(event))return;
    const now=performance.now();
    if(now-windowStarted>=60_000){count=0;windowStarted=now;}
    // Stop a noisy or failed reporter for this sign-in; a new sign-in resets it.
    if(++count>120){disabled=true;return;}
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),3000);
    const stop=()=>{if(ownerToken===token)disabled=true;};
    try {
      void send(api+'/api/operations/events',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({event}),signal:controller.signal})
        .then(response=>{if(!response.ok)stop();},stop).finally(()=>clearTimeout(timer));
    }catch{clearTimeout(timer);stop();}
    }catch{disabled=true;}
  }};
}
