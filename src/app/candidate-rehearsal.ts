/** Candidate self-review stays in browser memory. Never passed to an API. */
export class CandidateRehearsal {
  static readonly maxDurationSeconds = 300;
  static readonly maxBytes = 50 * 1024 * 1024;
  state: 'idle'|'requesting'|'recording'|'ready'|'error' = 'idle';
  stream?: MediaStream;
  url = '';
  error = '';
  mimeType = '';
  elapsedSeconds = 0;
  hasVideo = false;
  private generation = 0;
  private recorder?: MediaRecorder;
  private chunks: Blob[] = [];
  private bytes = 0;
  private timer?: ReturnType<typeof setInterval>;
  private stopWatchdog?: ReturnType<typeof setTimeout>;
  private startedAt = 0;
  private stopping?: Promise<void>;
  private settleStop?: () => void;
  constructor(private readonly change: () => void = () => {}) {}
  get recording(): boolean { return this.state === 'recording'; }
  get pending(): boolean { return this.state === 'requesting'; }
  get playbackUrl(): string { return this.url; }
  clear(): void { this.discard(); }

  async start(selection: {audio: boolean; video: boolean}): Promise<void> {
    if (this.pending || this.recording || this.stopping) return;
    this.discard();
    const generation = this.generation;
    if (!selection.video) { this.fail('Select the camera for video rehearsal. Microphone audio is a separate optional choice.'); return; }
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.fail('Video rehearsal is unavailable in this browser. Continue with camera off.'); return;
    }
    this.state = 'requesting'; this.change();
    let stream: MediaStream | undefined;
    try {
      // Ask only for the separately selected devices, never camera by default.
      stream = await navigator.mediaDevices.getUserMedia({audio: selection.audio, video: {width: {ideal: 640}, height: {ideal: 480}}});
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream; this.hasVideo = true;
      const mimeType = ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, { ...(mimeType ? {mimeType} : {}), videoBitsPerSecond: 800_000, audioBitsPerSecond: 64_000 });
      this.recorder = recorder; this.mimeType = recorder.mimeType;
      recorder.ondataavailable = event => {
        if (generation !== this.generation || !event.data.size) return;
        if (this.bytes + event.data.size > CandidateRehearsal.maxBytes) {
          this.fail('Recording exceeded 50 MiB and was discarded. Try a shorter rehearsal.'); return;
        }
        this.bytes += event.data.size; this.chunks.push(event.data);
      };
      recorder.onerror = () => { if (generation === this.generation) this.fail('Recording failed and was discarded. Continue with camera off or retry.'); };
      recorder.onstop = () => {
        if (generation !== this.generation) return;
        this.releaseTracks();
        if (this.chunks.length) {
          this.url = URL.createObjectURL(new Blob(this.chunks, {type: this.mimeType}));
          this.state = 'ready';
        } else { this.state = 'error'; this.error = 'No recording was captured. Continue with camera off or retry.'; }
        this.chunks = []; this.bytes = 0; this.recorder = undefined;
        const resolve = this.settleStop; this.settleStop = undefined; this.stopping = undefined; resolve?.();
        this.change();
      };
      for (const track of stream.getTracks()) track.addEventListener('ended', () => {
        if (generation === this.generation) this.fail('Device permission or capture ended. The recording was discarded.');
      }, {once: true});
      recorder.start(1000);
      this.startedAt = performance.now(); this.state = 'recording';
      this.timer = setInterval(() => {
        this.elapsedSeconds = Math.min(CandidateRehearsal.maxDurationSeconds, Math.floor((performance.now() - this.startedAt) / 1000));
        if (this.elapsedSeconds >= CandidateRehearsal.maxDurationSeconds) void this.stop();
        this.change();
      }, 250);
      this.change();
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      if (generation === this.generation) this.fail('Camera or microphone access failed. No recording was kept. Continue with camera off or retry.');
    }
  }
  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') return;
    this.releaseTimer();
    this.stopping = new Promise(resolve => { this.settleStop = resolve; });
    const completion = this.stopping;
    this.stopWatchdog = setTimeout(() => { this.fail('Recording did not finish in time and was discarded.'); }, 3000);
    try { recorder.stop(); } catch { this.fail('Recording could not finish and was discarded.'); }
    return completion;
  }
  discard(): void {
    this.generation++;
    const recorder = this.recorder; this.recorder = undefined;
    if (recorder) {
      recorder.ondataavailable = null; recorder.onstop = null; recorder.onerror = null;
      if (recorder.state !== 'inactive') try { recorder.stop(); } catch { /* Release devices below. */ }
    }
    this.releaseTracks();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = ''; this.chunks = []; this.bytes = 0; this.elapsedSeconds = 0; this.mimeType = ''; this.hasVideo = false;
    const resolve = this.settleStop; this.settleStop = undefined; this.stopping = undefined; resolve?.();
    this.state = 'idle'; this.error = ''; this.change();
  }
  private fail(message: string): void { this.discard(); this.error = message; this.state = 'error'; this.change(); }
  private releaseTimer(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  private releaseTracks(): void { this.releaseTimer();if(this.stopWatchdog)clearTimeout(this.stopWatchdog);this.stopWatchdog=undefined; this.stream?.getTracks().forEach(track => track.stop()); this.stream = undefined; }
}
