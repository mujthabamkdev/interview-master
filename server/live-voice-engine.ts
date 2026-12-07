import { PERSONAPLEX_VOICES } from '../shared/character-voices.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isRemoteDeployment } from './auth.js';
import { LIVE_VOICE_FRAME_BYTES, type LiveVoiceStatus, type VoiceServiceCapability } from '../shared/live-voice.js';

type CallOutput = {
  ready(): void;
  frame(audio: Buffer | undefined, captions: VoiceCaptions): void;
  failed(): void;
};

export type CandidateCaption = { text: string; start: number; end: number; final: boolean };
type VoiceCaptions = { interviewer?: string; candidate?: CandidateCaption[]; candidateSpeaking?: boolean; phase?: 'listening' | 'thinking' | 'speaking' | 'holding'; interrupted?: boolean };
export type VoiceControlAction = 'hold' | 'resume' | 'interrupt';

export class LiveVoiceEngine {
  private process?: ChildProcessWithoutNullStreams;
  private output?: CallOutput;
  private ready = false;
  private buffer = Buffer.alloc(0);
  private startup?: Promise<boolean>;
  private readonly supported: boolean;
  private onRelease?: (flushed: boolean) => void;
  private releasing?: Promise<boolean>;
  private readonly assets: string;
  private readonly voice: string;

  constructor(env: NodeJS.ProcessEnv, private readonly logFailure: () => void) {
    this.assets = resolve(env.INTERVIEW_DATA_DIR || '.data', 'live-voice');
    this.voice = env.INTERVIEW_LIVE_VOICE?.trim() || 'NATF1';
    this.supported = !isRemoteDeployment(env) && env.NODE_ENV !== 'test' && process.platform === 'darwin' && process.arch === 'arm64';
    if (!this.supported) return;
    // Native voice loads only on an explicit available() request.
  }

  get status(): LiveVoiceStatus {
    if (!this.process) return 'unavailable';
    return this.ready || this.output ? 'ready' : 'warming';
  }

  get capability(): VoiceServiceCapability {
    const state = !this.supported ? 'unsupported' : !this.hasVoiceAssets() ? 'assets_missing'
      : this.output || this.onRelease ? 'busy' : !this.process ? 'unavailable' : this.ready ? 'ready' : 'warming';
    const reasons = {
      unsupported: 'Live voice requires the local companion on Apple Silicon macOS. Use Guided voice when available, or Quick text drill.',
      assets_missing: 'Live voice assets are missing or incomplete. Run the local live-voice setup before choosing this mode.',
      warming: 'The local live voice model is warming up. Refresh readiness when it finishes.',
      busy: 'The local live voice service is handling another call. Wait until it is free.',
      ready: 'The local live voice service is ready. Microphone access and output still need checking on this device.',
      unavailable: 'The local live voice worker is stopped. Retry service readiness to warm it again.',
    };
    return { state, reason: reasons[state], languages: ['en'], destination: 'companion', voices: this.supported ? this.voices : [], defaultVoiceId: this.voice };
  }

  async available(): Promise<boolean> {
    // A stopped worker must not leave the companion unavailable until restart.
    // Retry once per request; concurrent callers share the same warm-up.
    if (!this.process && this.supported && this.hasVoiceAssets()) {
      this.startup = this.warm();
    }
    return !!(await this.startup) && !!this.process;
  }

  get voices() {
    return PERSONAPLEX_VOICES.filter(voice => existsSync(resolve(this.assets, 'voices', `${voice.id}.npz`)));
  }

  resolveVoice(voiceId: unknown = this.voice): string | undefined {
    return typeof voiceId === 'string' && this.voices.some(voice => voice.id === voiceId) ? voiceId : undefined;
  }

  open(prompt: string, output: CallOutput, opening?: string, voiceId?: string): boolean {
    const selectedVoice = this.resolveVoice(voiceId);
    if (!selectedVoice) return false;
    if (!this.process || !this.ready || this.output) return false;
    this.ready = false;
    this.output = output;
    this.process.stdin.write('\x00' + JSON.stringify({ prompt, opening, voiceId: selectedVoice }) + '\n');
    return true;
  }

  send(input: Buffer, start: number, captionsOnly = false): void {
    if (!this.output || this.onRelease) return;
    const header = Buffer.alloc(5);
    header[0] = captionsOnly ? 3 : 1;
    header.writeUInt32LE(start, 1);
    this.process?.stdin.write(Buffer.concat([header, input]));
  }

  control(action: VoiceControlAction): boolean {
    if (action !== 'hold' && action !== 'resume' && action !== 'interrupt') return false;
    if (!this.output || !this.process || this.onRelease) return false;
    this.process.stdin.write(Buffer.from([4, { hold: 0, resume: 1, interrupt: 2 }[action]]));
    return true;
  }

  release(): Promise<boolean> {
    if (this.releasing) return this.releasing;
    const child = this.process;
    if (!this.output || !child) return Promise.resolve(false);
    // Install ownership before writing: stream failures can reenter cleanup.
    let finish!: (flushed: boolean) => void;
    const result = this.releasing = new Promise<boolean>(resolve => { finish = resolve; });
    const timeout = setTimeout(() => { this.shutdown(); this.logFailure(); }, 5000);
    this.onRelease = flushed => {
      clearTimeout(timeout);
      this.onRelease = undefined;
      this.releasing = undefined;
      finish(flushed);
    };
    try { child.stdin.write(Buffer.from([2])); }
    catch { this.shutdown(); this.logFailure(); }
    return result;
  }

  shutdown(): void {
    const child = this.process;
    this.process = undefined;
    this.ready = false;
    this.buffer = Buffer.alloc(0);
    child?.kill();
    this.output = undefined;
    this.onRelease?.(false);
  }

  private hasVoiceAssets(): boolean {
    if (!/^(?:NAT[FM][0-3])$/.test(this.voice)
      || !existsSync(resolve(this.assets, 'voices', `${this.voice}.npz`))
      || !existsSync(resolve(this.assets, 'smart-turn-v3.2-cpu.onnx'))) return false;
    const required = ['venv/bin/python', 'model.q4.safetensors', 'tokenizer-e351c8d8-checkpoint125.safetensors',
      'tokenizer_spm_32k_3.model', 'silero_vad.onnx',
      'sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/model.int8.onnx',
      'sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/tokens.txt'];
    if (required.some(path => !existsSync(resolve(this.assets, path)))) return false;
    try {
      return readFileSync(resolve(this.assets, 'installed'), 'utf8').trim() === 'personaplex-natf1-streaming-captions-smart-turn-v3.2';
    } catch { return false; }
  }

  private warm(): Promise<boolean> {
    const child = this.process = spawn('/usr/bin/sandbox-exec', [
      '-p', '(version 1)(allow default)(deny network*)',
      resolve(this.assets, 'venv/bin/python'), '-I', 'server/live-voice-worker.py', this.assets, this.voice,
    ], { env: { PATH: '/usr/bin:/bin', HOME: this.assets, HF_HUB_OFFLINE: '1' } });
    return new Promise(resolveStartup => {
      const timeout = setTimeout(() => failed(), 60_000);
      const failed = () => {
        clearTimeout(timeout);
        if (this.process === child) {
          const output = this.output;
          this.shutdown();
          this.logFailure();
          output?.failed();
        }
        resolveStartup(false);
      };
      child.once('error', failed);
      child.once('exit', failed);
      child.stdin.on('error', failed);
      child.stderr.resume();  // Keep diagnostics that might include prompt data out of the logs.
      child.stdout.on('data', (chunk: Buffer) => {
        if (this.process !== child) return;
        this.buffer = Buffer.concat([this.buffer, chunk]);
        while (this.buffer.length) {
          const kind = this.buffer[0];
          if (kind === 0 || kind === 1) {
            this.buffer = this.buffer.subarray(1);
            if (kind === 1) this.output?.ready();
            else {
              this.ready = true;
              this.output = undefined;
              this.onRelease?.(true);
              clearTimeout(timeout);
              resolveStartup(true);
            }
            continue;
          }
          if (kind !== 2 && kind !== 3) { failed(); return; }
          if (this.buffer.length < 3) return;
          const captionStart = kind === 2 ? 3 + LIVE_VOICE_FRAME_BYTES : 3;
          const end = captionStart + this.buffer.readUInt16LE(1);
          if (this.buffer.length < end) return;
          const audio = kind === 2 ? this.buffer.subarray(3, captionStart) : undefined;
          const captions = this.buffer.toString('utf8', captionStart, end);
          this.buffer = this.buffer.subarray(end);
          let updates: VoiceCaptions;
          try { updates = captions ? JSON.parse(captions) : {}; }
          catch { failed(); return; }
          this.output?.frame(audio, updates);
        }
      });
    });
  }
}
