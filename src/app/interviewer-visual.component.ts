import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, ViewChild, inject } from '@angular/core';

type FrameTrack = MediaStreamTrack & { requestFrame?: () => void };

/** Original fictional portrait. No camera, recording, remote assets or synthetic idle motion. */
@Component({
  selector: 'app-interviewer-visual', standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <figure class="participant" [attr.data-phase]="phase" [attr.data-speaking]="speaking" [attr.data-mouth-level]="mouthLevel" [attr.data-visual-state]="state">
      <div class="portrait">
        <canvas #canvas width="640" height="340" [class.surface-hidden]="state === 'ready'" role="img" aria-label="Maya, an original illustrated AI interviewer"></canvas>
        <video #video muted playsinline autoplay [class.surface-hidden]="state !== 'ready'" aria-label="Maya, locally rendered AI avatar" (error)="unavailable()"></video>
        <span class="name">Maya <span>AI interviewer</span></span>
      </div>
      <figcaption>
        <span class="disclosure">AI-generated voice · original rendered avatar</span>
        <span class="speech" role="status">{{ speechState }}</span>
        @if (state === 'initializing') { <span class="notice" role="status">Getting ready…</span> }
        @if (state === 'unavailable') {
          <span class="notice" role="status">Video unavailable. Audio can continue.</span>
          <button type="button" (click)="retry()">Retry video</button>
        }
        @if (reducedMotion) { <span class="notice">Static portrait · reduced motion</span> }
      </figcaption>
    </figure>`,
  styles: [`
    :host{display:block;width:min(280px,100%);min-width:0;margin-inline:auto}
    .participant{margin:0;overflow:hidden;border:1px solid var(--border,#e2e8f0);border-radius:16px;background:var(--surface,#ffffff);color:var(--ink,#0f172a);box-shadow:var(--card-shadow,0 1px 3px rgb(15 23 42 / 5%))}
    .portrait{position:relative;aspect-ratio:32/17;overflow:hidden;background:#eef2ff}
    canvas,video{display:block;width:100%;height:100%;object-fit:cover}
    .surface-hidden{position:absolute;visibility:hidden;pointer-events:none;inset:0}
    .name{position:absolute;left:10px;bottom:8px;background:rgb(255 255 255 / 94%);padding:4px 9px;border:1px solid #e2e8f0;border-radius:8px;font-size:14px;font-weight:700;color:#0f172a}
    .name span{font-weight:500;font-size:14px;color:#475569;margin-left:5px}
    .disclosure{width:100%;color:var(--secondary,#475569)}
    figcaption{display:flex;flex-wrap:wrap;gap:4px 8px;padding:8px 12px;font-size:14px;line-height:1.4}
    .speech{font-weight:600;color:var(--accent-ink,#4338ca)}.notice{color:var(--secondary,#475569)}
    button{font:inherit;min-height:44px;color:var(--accent-ink,#4338ca);background:var(--accent-soft,#eef2ff);border:1px solid #c7d2fe;border-radius:8px;padding:6px 12px;cursor:pointer;font-weight:600}
    button:focus-visible{outline:3px solid var(--accent-ink,#4338ca);outline-offset:2px}
    @media(max-width:600px){:host{width:min(190px,100%)}.name{left:6px;bottom:6px;padding:3px 7px;font-size:14px}figcaption{font-size:14px;padding:6px 8px}}
  `]
})
export class InterviewerVisualComponent implements AfterViewInit, OnChanges, OnDestroy {
  @Input() phase = 'idle';
  @Input() speaking = false;
  /** Candidate microphone state; independent of interviewer output playback. */
  @Input() muted = false;
  /** Actual output playback RMS, normalized by the caller. Zero for speech without sample access. */
  @Input() level = 0;
  @Output() visualReady = new EventEmitter<void>();
  @Output() visualUnavailable = new EventEmitter<void>();
  @ViewChild('canvas', { static: true }) private canvas!: ElementRef<HTMLCanvasElement>;
  @ViewChild('video', { static: true }) private video!: ElementRef<HTMLVideoElement>;
  state: 'initializing' | 'ready' | 'static' | 'unavailable' = 'initializing';
  reducedMotion = false;
  private cdr = inject(ChangeDetectorRef);
  private stream?: MediaStream;
  private track?: FrameTrack;
  private media?: MediaQueryList;
  private initialized = false;
  private destroyed = false;
  private generation = 0;
  private playTimeout?: ReturnType<typeof setTimeout>;
  private frame = 0;
  private lastMouth = -1;
  private readonly motionChanged = () => { this.reducedMotion = !!this.media?.matches; this.retry(); };
  private readonly visibilityChanged = () => {
    if (document.hidden) { this.stop(); this.state = 'static'; }
    else this.retry();
    this.cdr.markForCheck();
  };
  private readonly pageHidden = () => { this.stop(); this.state = 'static'; this.cdr.markForCheck(); };
  private readonly pageShown = () => this.retry();
  private readonly trackEnded = () => this.unavailable();

  get mouthLevel(): number {
    return !this.speaking || this.reducedMotion || document.hidden ? 0 : Math.round(Math.min(1, Math.max(0, Number.isFinite(this.level) ? this.level : 0)) * 100) / 100;
  }
  get speechState(): string {
    if (this.speaking) return this.muted ? 'Maya is speaking · microphone muted' : 'Maya is speaking';
    if (this.muted && this.phase === 'listening') return 'Microphone muted';
    switch (this.phase) {
      case 'listening': return 'Listening to you';
      case 'thinking': return 'Preparing a response';
      case 'holding': return 'Thinking time · microphone paused';
      case 'reconnecting': return 'Reconnecting audio';
      case 'off': return 'Maya is quiet';
      case 'connecting': return 'Connecting audio';
      case 'ended': return 'Interview ended';
      case 'error': return 'Audio needs attention';
      default: return 'Maya is quiet';
    }
  }
  ngAfterViewInit(): void {
    this.initialized = true;
    this.media = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotion = this.media.matches;
    this.media.addEventListener('change', this.motionChanged);
    document.addEventListener('visibilitychange', this.visibilityChanged);
    window.addEventListener('pagehide', this.pageHidden);
    window.addEventListener('pageshow', this.pageShown);
    // Defer state/output updates beyond the parent's initial change detection.
    queueMicrotask(() => this.retry());
  }
  ngOnChanges(): void { if (this.initialized) this.scheduleDraw(); }
  retry(): void {
    if (!this.initialized || this.destroyed) return;
    this.stop();
    if (this.reducedMotion || document.hidden) {
      this.state = 'static'; this.draw(); this.cdr.markForCheck(); return;
    }
    this.state = 'initializing';
    const generation = this.generation;
    try {
      const canvas = this.canvas.nativeElement;
      if (!canvas.getContext('2d') || typeof canvas.captureStream !== 'function') throw new Error('Canvas capture unavailable');
      this.stream = canvas.captureStream(0);
      this.track = this.stream.getVideoTracks()[0] as FrameTrack;
      if (typeof this.track?.requestFrame !== 'function') throw new Error('Manual video frames unavailable');
      this.track.addEventListener('ended', this.trackEnded);
      this.playTimeout = setTimeout(() => { if (generation === this.generation) this.unavailable(); }, 5000);
      const video = this.video.nativeElement;
      video.muted = true;
      video.srcObject = this.stream;
      this.draw();
      void video.play().then(() => {
        if (this.destroyed || generation !== this.generation) return;
        clearTimeout(this.playTimeout); this.playTimeout = undefined;
        this.state = 'ready'; this.visualReady.emit(); this.cdr.markForCheck();
      }).catch(() => { if (generation === this.generation) this.unavailable(); });
    } catch { this.unavailable(); }
    this.cdr.markForCheck();
  }
  unavailable(): void {
    if (this.destroyed) return;
    this.stop(); this.state = 'unavailable'; this.draw();
    this.visualUnavailable.emit(); this.cdr.markForCheck();
  }
  private scheduleDraw(): void {
    if (this.destroyed || document.hidden || this.frame || this.lastMouth === this.mouthLevel) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.draw(); });
  }
  private draw(): void {
    if (this.destroyed || document.hidden) return;
    const c = this.canvas.nativeElement.getContext('2d');
    if (!c) return;
    this.lastMouth = this.state === 'unavailable' ? 0 : this.mouthLevel;
    c.clearRect(0, 0, 640, 340);
    c.fillStyle = '#eef2ff'; c.fillRect(0, 0, 640, 340);
    const ellipse = (x: number, y: number, rx: number, ry: number, color: string) => {
      c.fillStyle = color; c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); c.fill();
    };
    ellipse(320, 178, 142, 142, '#e0e7ff');
    ellipse(320, 125, 83, 100, '#1e293b');
    ellipse(320, 346, 143, 116, '#4338ca');
    c.fillStyle = '#c78f70'; c.fillRect(295, 205, 50, 59);
    ellipse(320, 250, 25, 13, '#c78f70');
    ellipse(320, 145, 67, 85, '#dba888');
    ellipse(252, 151, 9, 16, '#dba888'); ellipse(388, 151, 9, 16, '#dba888');
    c.fillStyle = '#283c4a'; c.beginPath(); c.moveTo(252, 122); c.bezierCurveTo(242, 12, 385, 12, 389, 125); c.bezierCurveTo(354, 117, 333, 89, 324, 70); c.bezierCurveTo(305, 103, 281, 113, 252, 122); c.fill();
    ellipse(294, 145, 5, 6, '#273b48'); ellipse(346, 145, 5, 6, '#273b48');
    c.strokeStyle = '#835d4e'; c.lineWidth = 3; c.lineCap = 'round';
    c.beginPath(); c.moveTo(319, 156); c.lineTo(314, 176); c.lineTo(323, 177); c.stroke();
    if (this.lastMouth > 0.02) {
      ellipse(320, 197, 15 + this.lastMouth * 3, 2 + this.lastMouth * 13, '#694338');
      ellipse(320, 202 + this.lastMouth * 3, 9, this.lastMouth * 3, '#c88178');
    } else {
      c.beginPath(); c.moveTo(304, 193); c.quadraticCurveTo(320, 205, 336, 193); c.stroke();
    }
    this.track?.requestFrame?.();
  }
  private stop(): void {
    this.generation++;
    clearTimeout(this.playTimeout); this.playTimeout = undefined;
    this.track?.removeEventListener('ended', this.trackEnded);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0; this.lastMouth = -1;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined; this.track = undefined;
    const video = this.video?.nativeElement;
    if (video) { video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load(); }
  }
  ngOnDestroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stop();
    this.media?.removeEventListener('change', this.motionChanged);
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    window.removeEventListener('pagehide', this.pageHidden);
    window.removeEventListener('pageshow', this.pageShown);
    const canvas = this.canvas?.nativeElement;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
  }
}
