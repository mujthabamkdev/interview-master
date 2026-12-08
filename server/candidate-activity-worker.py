"""Local Silero speech activity only. stdin: 3840-byte PCM frames; stdout: 0 ready,
1 non-speech, 2 speech. No ASR, synthesis, downloads, network, or audio persistence.
The Node owner bounds startup/frame time and kills this process on cancellation.
"""
import sys
from pathlib import Path

import numpy as np
import sherpa_onnx

FRAME_BYTES = 1920 * 2


class CandidateSpeech:
    """Keep the existing live voice CandidateSpeech detection/resampling semantics."""

    def __init__(self, assets):
        config = sherpa_onnx.VadModelConfig()
        config.silero_vad.model = str(assets / "silero_vad.onnx")
        config.silero_vad.threshold = 0.6
        config.silero_vad.min_speech_duration = 0.064
        config.silero_vad.min_silence_duration = 0.16
        config.silero_vad.max_speech_duration = 40
        config.sample_rate = 16000
        config.num_threads = 1
        self.vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=45)
        self.window = np.zeros(config.silero_vad.window_size, dtype=np.float32)
        self.vad.reset()
        self.offset = 0

    def advance(self, samples):
        resampled = np.zeros(len(samples) * 2 // 3, dtype=np.float32)
        resampled[::2] = samples[::3]
        resampled[1::2] = (samples[1::3] + samples[2::3]) * 0.5
        speaking = False
        for start in range(0, len(resampled), 1):
            self.window[self.offset] = resampled[start]
            self.offset += 1
            if self.offset == len(self.window):
                self.vad.accept_waveform(self.window)
                speaking |= self.vad.is_speech_detected()
                self.offset = 0
                while not self.vad.empty():
                    self.vad.pop()
        return speaking


def read_frame(incoming):
    frame = incoming.read(FRAME_BYTES)
    if frame and len(frame) != FRAME_BYTES:
        raise ValueError("Incomplete PCM frame")
    return frame


def main():
    assets = Path(sys.argv[1]).resolve(strict=True)
    if not (assets / "silero_vad.onnx").is_file():
        raise ValueError("Missing local VAD asset")
    detector = CandidateSpeech(assets)
    incoming, outgoing = sys.stdin.buffer, sys.stdout.buffer
    outgoing.write(b"\x00")
    outgoing.flush()
    while True:
        frame = read_frame(incoming)
        if not frame:
            return
        samples = np.frombuffer(frame, dtype="<i2").astype(np.float32) / 32768.0
        speaking = detector.advance(samples)
        outgoing.write(b"\x02" if speaking else b"\x01")
        outgoing.flush()
        del frame, samples


if __name__ == "__main__":
    main()
