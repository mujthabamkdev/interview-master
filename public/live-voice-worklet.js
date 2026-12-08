/* Capture and play continuously on the audio thread, independent of UI updates. */
class InterviewAudio extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.frameSamples = processorOptions.frameSamples;
    this.inputFrame = new ArrayBuffer(this.frameSamples * 2 + 1);
    this.inputSamples = new Int16Array(this.inputFrame, 0, this.frameSamples);
    this.captureOffset = 0;
    this.playback = [];
    this.epoch = 0;
    this.playbackOffset = 0;
    this.buffering = true;
    this.muted = false;
    this.inputIsActive = false;
    this.outputIsActive = false;
    this.candidateSpeaking = false;
    this.outputTail = 0;
    this.levelSamples = 0;
    this.lastOutputLevel = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'playback-frame') {
        if (data.epoch !== this.epoch || !(data.pcm instanceof ArrayBuffer) || data.pcm.byteLength !== this.frameSamples * 2) return;
        if (this.candidateSpeaking) return;
        if (this.playback.length >= 24) {
          this.port.postMessage({ type: 'playback-overflow' });
          return;
        }
        this.playback.push({ ...data, samples: new Int16Array(data.pcm) });
      } else if (data.type === 'clear-playback') {
        this.epoch = data.epoch;
        this.playback.length = 0;
        this.playbackOffset = 0;
        this.buffering = true;
        this.outputTail = 0;
      } else if (data.type === 'mute') {
        this.muted = data.muted;
        if (this.muted) {
          this.inputSamples.fill(0);
          this.candidateSpeaking = false;
        }
      } else if (data.type === 'candidate-activity') {
        this.candidateSpeaking = !this.muted && data.speaking;
        if (this.candidateSpeaking) {
          this.playback.length = 0;
          this.playbackOffset = 0;
          this.buffering = true;
          this.outputTail = 0;
        }
      }
    };
  }

  process(inputs, outputs) {
    const mic = inputs[0]?.[0];
    const speaker = outputs[0][0];
    if (!speaker) return true;
    // Loudness is not speech. Only the local neural VAD may interrupt Jack.
    const candidateSpeaking = this.candidateSpeaking;
    for (let index = 0; index < speaker.length; index++) {
      const sample = this.muted ? 0 : (mic?.[index] ?? 0);
      this.inputSamples[this.captureOffset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.captureOffset === this.frameSamples) {
        // Keep the existing transport layout; speech is now detected server-side.
        new Uint8Array(this.inputFrame)[this.frameSamples * 2] = 0;
        this.port.postMessage(this.inputFrame, [this.inputFrame]);
        this.inputFrame = new ArrayBuffer(this.frameSamples * 2 + 1);
        this.inputSamples = new Int16Array(this.inputFrame, 0, this.frameSamples);
        this.captureOffset = 0;
      }
    }

    // Keep a cushion for uneven inference times without dropping playable frames.
    if (this.playback.length >= 4) this.buffering = false;
    let outputEnergy = 0;
    for (let index = 0; !this.buffering && index < speaker.length; index++) {
      const frame = this.playback[0];
      if (this.playbackOffset === 0 && frame.caption) this.port.postMessage({ type: 'playback-caption', epoch: frame.epoch, frameSequence: frame.frameSequence, turnId: frame.turnId, caption: frame.caption });
      const sample = frame.samples[this.playbackOffset++] / 32768;
      speaker[index] = sample;
      outputEnergy += sample * sample;
      if (this.playbackOffset === frame.samples.length) {
        this.playback.shift();
        this.playbackOffset = 0;
        this.buffering = this.playback.length === 0;
      }
    }
    if (outputEnergy / speaker.length > .009 ** 2) this.outputTail = sampleRate * .18;
    else this.outputTail = Math.max(0, this.outputTail - speaker.length);
    const interviewerSpeaking = this.outputTail > 0;
    // Report rendered PCM, not queued model audio. At most 25 level updates per
    // second, with an immediate zero when playback is cleared or runs dry.
    this.levelSamples += speaker.length;
    const outputLevel = Math.min(1, Math.sqrt(outputEnergy / speaker.length) * 5);
    if (this.levelSamples >= sampleRate / 25 || (this.lastOutputLevel > 0 && outputLevel === 0)) {
      this.levelSamples = 0;
      this.lastOutputLevel = outputLevel;
      this.port.postMessage({ type: 'playback-level', level: outputLevel });
    }
    if (candidateSpeaking !== this.inputIsActive || interviewerSpeaking !== this.outputIsActive) {
      this.inputIsActive = candidateSpeaking;
      this.outputIsActive = interviewerSpeaking;
      this.port.postMessage({ type: 'activity', candidateSpeaking, interviewerSpeaking });
    }
    return true;
  }
}

registerProcessor('interview-audio', InterviewAudio);
