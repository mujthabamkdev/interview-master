"""Local PersonaPlex inference. stdin/stdout carry framed PCM and captions."""

import json
import struct
import sys
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mlx.core as mx
import numpy as np
import rustymimi
import sentencepiece
import sherpa_onnx
from personaplex_mlx import models, utils
from personaplex_mlx.persona_utils import load_lm_weights, wrap_with_system_tags


FRAME_SAMPLES = 1920  # One Mimi frame, 80 ms at 24 kHz.
FRAME_BYTES = FRAME_SAMPLES * 2
SILENCE = bytes(FRAME_BYTES)
FRAME_MS = 80
CANDIDATE_PAUSE_MS = 800
REPLY_END_PAUSE_MS = 1600
REPLY_INCOMPLETE_PAUSE_MS = 8000


class CandidateSpeech:
    """Reject non-speech mic noise before interrupting the voice model."""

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
        self.start()

    def start(self):
        self.vad.reset()
        self.offset = 0
        self.speaking = False

    def advance(self, samples):
        # Linear 24 kHz -> 16 kHz conversion for the small VAD window only.
        # Both the voice model and caption recognizer keep the original PCM.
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
        self.speaking = speaking
        return speaking


class CandidateCaptions:
    """Streaming ASR runs independently of the voice model."""

    def __init__(self, assets):
        directory = assets / "sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8"
        self.recognizer = sherpa_onnx.OnlineRecognizer.from_nemo_ctc(
            model=str(directory / "model.int8.onnx"),
            tokens=str(directory / "tokens.txt"),
            num_threads=2,
            enable_endpoint_detection=True,
            rule2_min_trailing_silence=0.96,
            rule3_min_utterance_length=40,
        )
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.pending = deque()

    def start(self):
        self.stream = self.recognizer.create_stream()
        self.speech_start = None
        self.speech_end = 0
        self.previous = ""

    def offer(self, samples, offset):
        if len(self.pending) < 12:
            self.pending.append(self.executor.submit(self.advance, samples, offset))

    def advance(self, samples, offset):
        if np.mean(samples * samples) > 0.009 ** 2:
            if self.speech_start is None:
                self.speech_start = offset
            self.speech_end = offset + FRAME_MS
        self.stream.accept_waveform(24000, samples)
        return self.result(offset, ending=False)

    def result(self, offset, ending):
        while self.recognizer.is_ready(self.stream):
            self.recognizer.decode_stream(self.stream)
        text = self.recognizer.get_result(self.stream).strip()
        final = ending or self.recognizer.is_endpoint(self.stream)
        update = None
        if text and (text != self.previous or final):
            start = self.speech_start if self.speech_start is not None else offset
            update = dict(text=text, start=start, end=max(start, self.speech_end), final=final)
        if final:
            if not ending:
                self.recognizer.reset(self.stream)
            self.speech_start = None
            self.previous = ""
        else:
            self.previous = text
        return update

    def drain(self, ending=False):
        if ending:
            def finish():
                self.stream.input_finished()
                return self.result(self.speech_end, ending=True)

            self.pending.append(self.executor.submit(finish))
        updates = []
        while self.pending and (ending or self.pending[0].done()):
            update = self.pending.popleft().result()
            if update:
                updates.append(update)
        return updates


def await_codec(result):
    deadline = time.monotonic() + 2
    while True:
        value = result()
        if value is not None:
            return value
        if time.monotonic() >= deadline:
            raise RuntimeError("The audio codec stopped responding")
        time.sleep(0.0005)


def bound_interview_prompt(prompt, tokenizer, max_tokens=1800):
    """Keep trusted policy whole; budget serialized untrusted data in real tokens."""
    marker = "\nUNTRUSTED_INTERVIEW_BRIEF="
    policy, separator, payload = prompt.partition(marker)
    encode = lambda text: tokenizer.encode(wrap_with_system_tags(text))
    if len(encode(policy)) > max_tokens:
        raise ValueError("Interviewer policy exceeds the live prompt token budget")
    if not separator:
        return encode(policy)
    brief = json.loads(payload)
    if not isinstance(brief, dict):
        raise ValueError("Interview briefing must be an object")
    brief["contextMayBeTruncated"] = True
    render = lambda: encode(policy + marker + json.dumps(brief, ensure_ascii=False, separators=(",", ":")))
    tokens = render()
    if len(tokens) <= max_tokens:
        return tokens
    profile = brief.get("profile", {})
    session = brief.get("session", {})
    knowledge = brief.get("candidateKnowledge", {})
    # Drop optional evidence before shortening the current question or answer.
    optional = [(profile, "resumeExcerpt"), (profile, "jobDescription"),
                (session, "earlierQuestions"), (knowledge, "unresolved")]
    for owner, key in optional:
        if isinstance(owner, dict) and key in owner:
            del owner[key]
            tokens = render()
            if len(tokens) <= max_tokens:
                return tokens
    recent = session.get("recentTurns", []) if isinstance(session, dict) else []
    while isinstance(recent, list) and len(recent) > 1:
        recent.pop(0)
        tokens = render()
        if len(tokens) <= max_tokens:
            return tokens

    # Keep one source of prior demonstrated knowledge when space permits.
    for owner, key in [(brief, "previousSessions"), (knowledge, "observations")]:
        entries = owner.get(key, []) if isinstance(owner, dict) else []
        while isinstance(entries, list) and len(entries) > 1:
            entries.pop()
            tokens = render()
            if len(tokens) <= max_tokens:
                return tokens

    def strings(value, path=()):
        result = []
        if isinstance(value, dict):
            for key, item in value.items():
                if isinstance(item, str) and item:
                    result.append((value, key, item, path + (key,)))
                else:
                    result.extend(strings(item, path + (key,)))
        elif isinstance(value, list):
            for index, item in enumerate(value):
                if isinstance(item, str) and item:
                    result.append((value, index, item, path + (index,)))
                else:
                    result.extend(strings(item, path + (index,)))
        return result

    # Prefer profile/list text first, then reduce latest-turn strings only as needed.
    while len(tokens) > max_tokens:
        candidates = strings(brief)
        if not candidates:
            break
        # Reserve short evidence excerpts and the latest turn until bulky profile
        # text is gone; then shorten all remaining text only if still necessary.
        other = [item for item in candidates if "recentTurns" not in item[3]
                 and (not any(key in item[3] for key in ("previousSessions", "observations")) or len(item[2]) > 80)]
        substantial = [item for item in candidates if len(item[2]) > 80]
        owner, key, text, _ = max(other or substantial or candidates, key=lambda item: len(item[2]))
        owner[key] = text[:len(text) // 2]
        tokens = render()  # Escapes and multilingual text must be measured exactly.
    if len(tokens) <= max_tokens:
        return tokens
    # Even structural metadata may be oversized. Retain the last turn if possible.
    minimal = {"contextMayBeTruncated": True}
    if isinstance(recent, list) and recent:
        minimal["session"] = {"recentTurns": recent[-1:]}
    brief.clear()
    brief.update(minimal)
    tokens = render()
    if len(tokens) > max_tokens:
        brief.clear()
        brief["contextMayBeTruncated"] = True
        tokens = render()
    if len(tokens) > max_tokens:
        raise ValueError("Interview briefing cannot fit the live prompt token budget")
    return tokens


class LiveVoice:
    def __init__(self, assets, voice_name="NATF1"):
        config = models.config_personaplex_7b_v1()
        # Attention trims to context + the current frame by physical slot, but
        # the KV cache rotates. A larger ring excludes newly written slots after
        # wraparound, so the interviewer can miss the newest microphone audio.
        # Match the ring to the attended window: preserve all 3000 history
        # frames plus the current frame, with no trimming or hidden writes.
        config.transformer.max_seq_len = config.transformer.context + 1
        model = models.Lm(config)
        model.set_dtype(mx.bfloat16)
        load_lm_weights(model, config, str(assets / "model.q4.safetensors"), 4)
        mx.eval(model.parameters())
        self.generator = models.LmGen(
            model=model,
            max_steps=92000,  # Two hours of 80 ms frames, with room for the prompt.
            text_sampler=utils.Sampler(temp=0.7, top_k=25),
            audio_sampler=utils.Sampler(temp=0.8, top_k=250),
            audio_silence_frame_cnt=6,
        )
        self.silence_tokens = self.generator._encode_zero_frame()
        self.text = sentencepiece.SentencePieceProcessor(
            model_file=str(assets / "tokenizer_spm_32k_3.model")
        )
        self.codec_path = str(assets / "tokenizer-e351c8d8-checkpoint125.safetensors")
        with np.load(assets / "voices" / f"{voice_name}.npz", allow_pickle=False) as voice:
            self.generator.voice_prompt_embeddings = [
                mx.array(embedding).astype(mx.bfloat16) for embedding in voice["embeddings"]
            ]
            self.generator.voice_prompt_cache = mx.array(voice["cache"], dtype=mx.int32)
        self.codec = None

    def start(self, prompt):
        prompt_tokens = bound_interview_prompt(prompt, self.text)
        # Mimi's transformer runs at 25 Hz: two positions per 80 ms voice frame.
        # Its default 8192-position table ends an otherwise healthy call at
        # 5m28s. Allocate for our existing call limit without resetting the codec
        # mid-sentence or changing the bounded attention context.
        self.codec = rustymimi.StreamTokenizer(
            self.codec_path, num_codebooks=8, max_seq_len=self.generator.max_steps * 2
        )
        self.reply_after = 0
        self.reply_silence_ms = 0
        self.reply_text = ""
        self.was_listening = False
        self.generator.reset_streaming()
        self.generator.text_prompt_tokens = prompt_tokens
        self.generator.step_system_prompts()
        mx.eval(self.generator.cache)

    def step(self, samples, offset=0, candidate_speech=False):
        if candidate_speech:
            self.reply_after = offset + FRAME_MS + CANDIDATE_PAUSE_MS
            self.reply_silence_ms = 0
            self.reply_text = ""
        end_pause = REPLY_END_PAUSE_MS if self.reply_text.rstrip().endswith('?') else REPLY_INCOMPLETE_PAUSE_MS
        # Count processed quiet frames, not wall-clock/input gaps under load.
        # A short hesitation in an unfinished sentence must not force Jack quiet.
        if self.reply_text and self.reply_silence_ms >= end_pause:
            self.reply_after = None
            self.reply_silence_ms = 0
            self.reply_text = ""
        listening = self.reply_after is None or offset < self.reply_after

        self.codec.encode(samples)
        encoded = await_codec(self.codec.get_encoded)
        tokens = mx.array(encoded).transpose(1, 0)[:, : self.generator.user_codebooks, None]
        # Keep the mic in the model's context while forcing only Jack's side quiet.
        text = self.generator.step(
            input_tokens=tokens,
            moshi_tokens=self.silence_tokens if listening else None,
            text_token=self.generator.zero_text_code if listening else (0 if self.was_listening else None),
        )
        self.was_listening = listening
        audio = self.generator.last_audio_tokens()
        decoded = None
        if audio is not None:
            self.codec.decode(np.array(audio).astype(np.uint32))
            decoded = await_codec(self.codec.get_decoded)
        if listening:
            return SILENCE, ""

        caption = ""
        if text is not None:
            token = int(text.item())
            if token > 3 and not self.text.is_control(token):
                caption = self.text.id_to_piece(token).replace("▁", " ")
        if caption or (decoded is not None and np.mean(decoded * decoded) > 0.009 ** 2):
            self.reply_silence_ms = 0
        else:
            self.reply_silence_ms += FRAME_MS
        self.reply_text = (self.reply_text + caption)[-600:]
        if decoded is None:
            return SILENCE, caption
        return (np.clip(decoded, -1, 32767 / 32768) * 32768).astype("<i2").tobytes(), caption


def read_interview_prompt(incoming):
    """Read one JSON string line; leave following binary commands untouched."""
    # UTF-8 and JSON escaping can expand the app's 10,000-character brief.
    wire = incoming.readline(65_537)
    if len(wire) > 65_536 or not wire.endswith(b"\n"):
        raise ValueError("Interview prompt is incomplete or exceeds the live wire budget")
    prompt = json.loads(wire)
    if not isinstance(prompt, str):
        raise ValueError("Interview prompt must be a string")
    return prompt


def main():
    incoming, outgoing = sys.stdin.buffer, sys.stdout.buffer
    assets = Path(sys.argv[1])
    voice = LiveVoice(assets, sys.argv[2] if len(sys.argv) > 2 else "NATF1")
    captions = CandidateCaptions(assets)
    speech = CandidateSpeech(assets)
    voice.start("You are a friendly interviewer.")
    voice.step(np.zeros(FRAME_SAMPLES, dtype=np.float32))
    voice.codec = None
    outgoing.write(b"\x00")
    outgoing.flush()
    while command := incoming.read(1):
        if command == b"\x00":
            voice.start(read_interview_prompt(incoming))
            captions.start()
            speech.start()
            last_speaking = False
            outgoing.write(b"\x01")
        elif command in (b"\x01", b"\x03"):
            offset = struct.unpack("<I", incoming.read(4))[0]
            frame = incoming.read(FRAME_BYTES + 1)
            if len(frame) != FRAME_BYTES + 1:
                break
            samples = np.frombuffer(frame, dtype="<i2", count=FRAME_SAMPLES).astype(np.float32) / 32768
            captions.offer(samples, offset)
            if command == b"\x03":
                continue  # Recover the last queued speech for the transcript on hang-up.
            speaking = speech.advance(samples)
            if speaking != last_speaking:
                activity = json.dumps(dict(candidateSpeaking=speaking)).encode("utf-8")
                outgoing.write(b"\x03" + struct.pack("<H", len(activity)) + activity)
                outgoing.flush()  # Stop browser playback before voice inference finishes.
                last_speaking = speaking
            audio, caption = voice.step(samples, offset, speaking)
            if len(audio) != FRAME_BYTES:
                raise RuntimeError("Unexpected codec frame size")
            candidate = captions.drain()
            text = json.dumps(dict(interviewer=caption, candidate=candidate)).encode("utf-8") if caption or candidate else b""
            outgoing.write(b"\x02" + struct.pack("<H", len(text)) + audio + text)
        elif command == b"\x02":
            voice.codec = None
            text = json.dumps(dict(candidate=captions.drain(ending=True))).encode("utf-8")
            outgoing.write(b"\x03" + struct.pack("<H", len(text)) + text + b"\x00")
        else:
            raise ValueError("Unknown live audio command")
        outgoing.flush()


if __name__ == "__main__":
    main()
