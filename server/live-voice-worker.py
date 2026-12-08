"""Local PersonaPlex inference. stdin/stdout carry framed PCM and captions."""

import json
import re
import struct
import sys
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import mlx.core as mx
import mlx.nn as nn
import numpy as np
import onnxruntime as ort
from transformers import WhisperFeatureExtractor
import rustymimi
import sentencepiece
import sherpa_onnx
from personaplex_mlx import models, utils
from personaplex_mlx.persona_utils import load_lm_weights, wrap_with_system_tags


FRAME_SAMPLES = 1920  # One Mimi frame, 80 ms at 24 kHz.
FRAME_BYTES = FRAME_SAMPLES * 2
SILENCE = bytes(FRAME_BYTES)
FRAME_MS = 80
CANDIDATE_PAUSE_MS = 1440
REPLY_END_PAUSE_MS = 1600
REPLY_INCOMPLETE_PAUSE_MS = 8000


class SemanticTurn:
    """Offline Smart Turn v3.2 acoustic/semantic EOT on trailing candidate audio."""

    def __init__(self, assets):
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(assets / "smart-turn-v3.2-cpu.onnx"),
                                            sess_options=options, providers=["CPUExecutionProvider"])
        self.extractor = WhisperFeatureExtractor(chunk_length=8)
        self.input_name = self.session.get_inputs()[0].name
        self.reset()

    def reset(self):
        self.frames = deque(maxlen=100)  # Eight seconds at 24 kHz, 80 ms/frame.
        self.has_speech = False
        self.quiet_ms = 0
        self.probability = None
        self.inference_ms = None

    def advance(self, samples, speaking):
        if speaking:
            self.has_speech = True
            self.quiet_ms = 0
            self.probability = None  # A resumed clause invalidates the old decision.
        if not self.has_speech:
            return None
        self.frames.append(samples.copy())
        if not speaking:
            self.quiet_ms += FRAME_MS
        if self.quiet_ms >= 640 and self.probability is None:
            self.probability = self.predict(np.concatenate(self.frames))
        return None if self.probability is None else self.probability > 0.5

    def predict(self, samples):
        started = time.monotonic()
        # Convert only the semantic detector input, retaining original PCM for
        # ASR and the duplex model. Interpolation is local and deterministic.
        audio = np.interp(np.arange(len(samples) * 2 // 3) * 1.5,
                          np.arange(len(samples)), samples).astype(np.float32)[-128000:]
        audio = np.pad(audio, (128000 - len(audio), 0))
        features = self.extractor(audio, sampling_rate=16000, return_tensors="np",
                                  padding="max_length", max_length=128000,
                                  truncation=True, do_normalize=True).input_features
        outputs = self.session.run(None, {self.input_name: features.astype(np.float32)})
        probability = float(np.asarray(outputs[0]).reshape(-1)[0])
        if not np.isfinite(probability) or not 0 <= probability <= 1:
            raise RuntimeError("Invalid semantic turn probability")
        self.inference_ms = (time.monotonic() - started) * 1000
        return probability


class TurnBoundary:
    """Local caption-informed timing heuristic, not learned semantic EOT."""

    def __init__(self, candidate_pause_ms=1440):
        self.candidate_pause_ms = candidate_pause_ms
        self.text = ""
        self.held = False
        self.last_speech_end = None
        self.latest_speech_start = None
        self.speaking = False
        self.hold_saw_pause = False
        self.hold_key = None
        self.hold_source = None
        self.hold_end = None
        self.caption_start = None
        self.segments = []
        self.ignore_through = -1
        self.offset = 0
        self.response_started = False
        self.caption_final = True
        self.semantic_complete = None

    def clear_context(self):
        """Retire previous captions without resetting audio/model context."""
        self.semantic_complete = None
        self.response_started = True
        self.ignore_through = max(self.ignore_through, self.offset)
        self.segments = []
        self.text = ""
        self.caption_start = None

    def control(self, action):
        if action not in ("hold", "resume", "interrupt"):
            raise ValueError("Unknown turn control")
        self.clear_context()
        self.held = action == "hold"
        self.hold_source = ("control", None) if self.held else None
        self.hold_saw_pause = False
        self.last_speech_end = None
        self.response_started = False

    def thinking_request(self, text, context=None):
        # Match direct requests only. Mentions, reported speech, quoted examples,
        # negation and hypothetical requests must not create an indefinite hold.
        tail = re.split(r"[.!?;]", text.rstrip(".!?; "))[-1].strip()
        context_tail = tail if context is None else re.split(r"[.!?;]", context.rstrip(".!?; "))[-1].strip()
        if re.search(r"[\"“”]|\b(?:said|says|say|asked|quote|phrase|words|told|would|might|if|not|never|don't|doesn't|didn't)\b", context_tail):
            return None
        match = re.fullmatch(
            r"(?:please[ ,]+)?(?:let me think(?: about (?:that|this))?(?: for a (?:moment|second))?|"
            r"(?:can|could) you (?:please )?give me (?:a moment|a second|some time)|"
            r"give me (?:a moment|a second|some time)|i need (?:a moment|a second|some time))"
            r"(?: (?:please|to think|to remember(?: the)?(?: numbers|details)?|to recall(?: the)?(?: numbers|details)?))?[ ,]*", tail)
        return re.sub(r"[^a-z ]", "", match.group(0)).strip() if match else None

    def captions(self, updates):
        for update in updates:
            text = update["text"].lower().strip()[-1600:]
            start = update.get("start")
            if start is not None and start <= self.ignore_through:
                continue
            if start is not None and self.caption_start is not None and start < self.caption_start:
                continue  # A delayed prior endpoint cannot replace current speech.
            if start is not None and self.segments and self.segments[-1][0] == start:
                self.segments[-1] = (start, text, update.get("final", True))
            else:
                self.segments.append((start, text, update.get("final", True)))
            self.segments = self.segments[-6:]
            self.text = " ".join(segment[1] for segment in self.segments)[-1600:]
            # A request must occupy whole ASR endpoints, never an arbitrary
            # suffix within narrative prose. Combine contiguous final fragments
            # while retaining their context for reported/negated request guards.
            fragments = [text]
            if start is not None:
                for previous in reversed(self.segments[:-1]):
                    if previous[0] is None or not previous[2]:
                        break
                    fragments.insert(0, previous[1])
            context = " ".join(fragments)[-1600:]
            request = None
            for index in range(len(fragments) - 1, -1, -1):
                request = self.thinking_request(" ".join(fragments[index:])[-1600:], context)
                if request:
                    break
            key = (start, request)
            end = update.get("end")
            stale_request = (end is not None and self.latest_speech_start is not None
                             and end <= self.latest_speech_start)
            if (self.held and self.hold_source is not None
                    and self.hold_source[0] == "caption" and not request):
                # A revision or later endpoint can retract the composed intent.
                # Explicit control holds remain independent of caption meaning.
                self.held = False
                self.hold_source = None
            if (request and key != self.hold_key and not stale_request
                    and self.hold_source != ("control", None)):
                self.held = True
                self.hold_source = ("caption", start)
                self.hold_end = end
                self.hold_key = key
                self.hold_saw_pause = False
            elif not request and start is None:
                self.hold_key = None
            self.caption_start = start
            self.caption_final = update.get("final", True)

    def advance(self, offset, speaking):
        self.offset = offset
        if self.held and not speaking:
            self.hold_saw_pause = True
        if speaking:
            if not self.speaking:
                self.latest_speech_start = offset
                # main() drains ASR before this frame's VAD advance. A delayed
                # request may therefore have arrived just before this onset.
                if (self.held and self.hold_source is not None
                        and self.hold_source[0] == "caption"
                        and self.hold_end is not None and self.hold_end <= offset):
                    self.held = False
                    self.hold_source = None
            self.response_started = False
            if self.held and self.hold_saw_pause:
                self.held = False
                self.hold_source = None
            self.last_speech_end = offset + FRAME_MS
        self.speaking = speaking

    def incomplete(self):
        # Bounded contextual English rules, not a learned semantic EOT model.
        text = self.text.strip()
        words = re.findall(r"[a-z']+", text)
        if not words or not self.caption_final:
            return True
        tail = re.split(r"[.!?;]", text.rstrip(".!?; "))[-1].strip()
        if text.endswith(("...", "—", "-", ":")):
            return True
        if words[-1] in {"and", "or", "but", "because", "if", "when", "while",
                          "the", "a", "an", "to", "of", "with", "for", "my", "our",
                          "is", "was", "were", "be", "been", "being", "that", "then", "um", "uh",
                          "its", "their", "your", "whether", "which", "whose"}:
            return True
        # Subject/auxiliary, complement-taking predicate, or self-repair still
        # promises content even when its last token looks like a complete noun.
        if re.search(r"\b(?:i|we|they|it|this|that) (?:would|could|should|will|can|have|had|am|are)$|"
                     r"\b(?:going to|need to|want to|decided to|reason is|means that|such as|for example|"
                     r"i mean|rather|sorry|let me rephrase|let me correct that|what i meant was)$", tail):
            return True
        # A subordinate clause alone is incomplete; an earlier independent
        # clause or a comma-delimited main clause completes the same thought.
        if re.match(r"^(?:because|although|if|when|while|unless|even though)\b", tail):
            if not re.search(r",\s*(?:i|we|they|it|the|this|our)\b|\bthen\b", tail):
                return True
        if re.search(r"\b(?:there (?:are|were)|i have|we have|considered) (?:two|three|four|several) "
                     r"(?:reasons|options|steps|tradeoffs|things)\s*(?:first)?$", tail):
            return True
        # A word count cannot establish a promised item count. Keep the
        # promise across sentence/ASR boundaries and require explicit item
        # separators or ordinal clauses with content after each label.
        promises = list(re.finditer(r"\b(two|three|four) (?:changes|options|steps|reasons|tradeoffs|constraints|things)\b", text))
        if promises:
            promised = promises[-1]
            count = {"two": 2, "three": 3, "four": 4}[promised.group(1)]
            items = text[promised.end():].strip(" :,.")
            finished = re.search(r"\b(?:that covers|that is all|that's all|finally)\b", items)
            if not finished and not (count == 2 and re.search(r"\bboth\b", items)):
                ordinals = list(re.finditer(r"\b(first|second|third|fourth)\b", items))
                if ordinals:
                    named = set()
                    for index, ordinal in enumerate(ordinals):
                        end = ordinals[index + 1].start() if index + 1 < len(ordinals) else len(items)
                        content = re.sub(r"^\s*(?:of all\b)?", "", items[ordinal.end():end])
                        if re.search(r"[a-z]+", content):
                            named.add(ordinal.group(1))
                    if len(named) < count:
                        return True
                else:
                    named = [item for item in re.split(r"\s*[,;]\s*(?:and\s+)?|\s+and\s+", items)
                             if re.search(r"[a-z]+", item)]
                    if len(named) < count:
                        return True
        if re.match(r"^(?:what|how|why) (?:i|we|they)\b", tail):
            if not re.search(r"\b(?:is|was|are|were)\b", tail):
                return True
        if re.match(r"^(?:the|one|our|my) (?:main )?(?:reason|thing|issue|problem|question)\b", tail):
            if not re.search(r"\b(?:is|was|are|were|means|involves|caused|requires)\b", tail):
                return True
        if re.search(r"\b(?:first|second|third|next)(?: of all)?[ ,]*$", tail):
            return True
        return False

    def waiting(self, offset):
        if self.held or self.last_speech_end is None:
            return True
        if self.response_started:
            return False
        pause = max(self.candidate_pause_ms, 3520 if self.incomplete() or self.semantic_complete is False else 0)
        return offset - self.last_speech_end < pause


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
        if len(self.pending) >= 12:
            raise RuntimeError("Candidate caption processing fell behind; transcript is incomplete")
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

    def drain(self, ending=False, wait=False):
        if ending:
            def finish():
                self.stream.input_finished()
                return self.result(self.speech_end, ending=True)

            self.pending.append(self.executor.submit(finish))
        updates = []
        while self.pending and (ending or wait or self.pending[0].done()):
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


def optimize_forced_audio_tail(generator):
    """Avoid unused trailing depformer work, retaining every sampler RNG draw.

    LmGen overwrites teacher-forced outputs before storing them. A depformer
    cache is reset on every sample call, so a forced suffix has no consumers.
    Interior forced slices still run: later unforced slices attend their KV.
    """
    # Sampling loop adapted from personaplex_mlx/models/lm.py, DepFormer.sample.
    # Copyright (c) Kyutai, all rights reserved. MIT License:
    # Permission is hereby granted, free of charge, to any person obtaining a
    # copy of this software and associated documentation files (the "Software"),
    # to deal in the Software without restriction, including without limitation
    # the rights to use, copy, modify, merge, publish, distribute, sublicense,
    # and/or sell copies of the Software, and to permit persons to whom the
    # Software is furnished to do so, subject to the following conditions:
    # The above copyright notice and this permission notice shall be included
    # in all copies or substantial portions of the Software.
    # THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    # IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    # FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
    # THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    # LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
    # FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
    # DEALINGS IN THE SOFTWARE.
    depformer = generator.model.depformer
    original = depformer.sample
    def supported_head(head):
        if type(head) is nn.QuantizedLinear:
            dtype_ok = head.scales.dtype == head.biases.dtype == mx.bfloat16
        elif type(head) is nn.Linear:
            dtype_ok = head.weight.dtype == mx.bfloat16
        else:
            return False
        bias = getattr(head, "bias", None)
        return (dtype_ok and head.weight.shape[0] == 2048
                and (bias is None or bias.dtype == mx.bfloat16))
    supported_heads = (len(depformer.slices) == 16
                       and generator.model.cfg.audio_tokens_per_stream == 8
                       and all(supported_head(part.linear_out) for part in depformer.slices))

    def sample(main_transformer_out, sampler, text_token, cache, cfg_coef=1.0,
               forced_audio_tokens=None, forced_audio_mask=None):
        fallback = lambda: original(main_transformer_out, sampler, text_token, cache,
                                   cfg_coef=cfg_coef, forced_audio_tokens=forced_audio_tokens,
                                   forced_audio_mask=forced_audio_mask)
        batch = text_token.shape[0]
        if (not supported_heads or type(sampler) is not utils.Sampler
                or generator.on_audio_hook is not None
                or main_transformer_out.dtype != mx.bfloat16
                or forced_audio_tokens is None or forced_audio_mask is None
                or forced_audio_tokens.shape != (batch, 16)
                or forced_audio_mask.shape != (batch, 16)):
            return fallback()
        mask = np.array(forced_audio_mask)
        # Restrict the shortcut to the uniform prefix/suffix masks used by
        # this worker. Unusual masks retain the installed implementation.
        if not np.all(mask == mask[0]):
            return fallback()
        cutoff = 16
        while cutoff and mask[0, cutoff - 1]:
            cutoff -= 1
        if cutoff == 16 or np.any(mask[:, :cutoff]):
            return fallback()
        for layer in cache:
            layer.reset()
        tokens = []
        last_token = text_token
        for index, part in enumerate(depformer.slices):
            if index < cutoff:
                if cfg_coef != 1:
                    last_token = mx.tile(last_token, (2, 1))
                xs = part.linear_in(main_transformer_out) + part.emb(last_token)
                xs = part.transformer(xs, cache=cache)
                logits = part.linear_out(xs)
                if cfg_coef != 1:
                    first, second = logits.split(2, axis=0)
                    logits = cfg_coef * first - (cfg_coef - 1) * second
            else:
                # All production heads have 2048 BF16 logits. The same sampler
                # and shape advance RNG identically, although unused codes vary.
                logits = mx.zeros((batch, 1, 2048), dtype=mx.bfloat16)
            sampled, _ = sampler(logits)
            if index < cutoff:
                last_token = mx.where(forced_audio_mask[:, index:index + 1],
                                      forced_audio_tokens[:, index:index + 1], sampled)
            tokens.append(sampled)
        return mx.stack(tokens, axis=1)

    depformer.sample = sample


def retain_voice_prefix(generator, retain):
    """Use the installed rotating cache's keep region without enlarging its ring."""
    caches = [layer.self_attn for layer in generator.model.transformer_cache]
    if not retain:
        # reset() preserves keep: clear the previous call's boundary BEFORE prefill.
        for cache in caches:
            cache.keep = 0
        return
    offsets = {cache.offset for cache in caches}
    if len(offsets) != 1:
        raise RuntimeError("Voice prefix cache positions disagree")
    prefix = offsets.pop()
    if any(not 0 < prefix < cache.max_size for cache in caches):
        raise RuntimeError("Voice prefix exceeds the bounded attention cache")
    # Includes actual voice embeddings, bootstrap/silence and tagged text tokens.
    # The audio delay cache is not the transformer prefix. Leave depformer alone.
    for cache in caches:
        cache.keep = prefix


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


def read_interview_prompt(incoming):
    # The TS brief is capped at 10,000 UTF-16 units, but UTF-8 and JSON
    # string escaping can expand its wire representation well beyond 8 KiB.
    wire = incoming.readline(65_537)
    if len(wire) > 65_536 or not wire.endswith(b"\n"):
        raise ValueError("Interview prompt exceeds the live wire budget")
    packet = json.loads(wire)
    if isinstance(packet, str):
        return packet, None, None, 1440
    if not isinstance(packet, dict) or not isinstance(packet.get("prompt"), str):
        raise ValueError("Interview prompt must be a string")
    opening = packet.get("opening")
    if opening is not None and (not isinstance(opening, str) or len(opening) > 400):
        raise ValueError("Interview opening must be a bounded string")
    voice_id = packet.get("voiceId")
    if voice_id is not None and (not isinstance(voice_id, str) or len(voice_id) != 5
            or voice_id[:4] not in ("NATF", "NATM") or voice_id[4] not in "0123"):
        raise ValueError("Invalid native voice selection")
    candidate_pause_ms = packet.get("nativeCandidatePauseMs", 1440)
    if type(candidate_pause_ms) is not int or candidate_pause_ms not in (1440, 3000, 6000):
        raise ValueError("Invalid native candidate pause")
    return packet["prompt"], opening, voice_id, candidate_pause_ms


class AssistantPhraseGuard:
    """Block repeated five-token continuations from completed assistant questions."""

    def __init__(self, sampler):
        self.sampler = sampler
        self.reset()

    def reset(self):
        self.questions = deque(maxlen=8)
        self.cancel()

    def cancel(self):
        self.active = False
        self.current = []
        self.pending_question = None

    def confirm(self, caption):
        # The closing piece is delayed with Mimi PCM. Only retain a question
        # once that exact pending caption survives current VAD/control state.
        if self.pending_question is not None and "?" in caption:
            self.questions.append(self.pending_question)
        self.pending_question = None

    def observe(self, token, piece):
        self.current = (self.current + [token])[-128:]
        if "?" in piece:
            if len(self.current) >= 5:
                self.pending_question = tuple(self.current)
            self.current = []

    def blocked(self, vocabulary):
        if len(self.current) < 4:
            return []
        prefix = tuple(self.current[-4:])
        return sorted({question[index + 4] for question in self.questions
                       for index in range(len(question) - 4)
                       if question[index:index + 4] == prefix
                       and 3 < question[index + 4] < vocabulary})

    def __call__(self, logits):
        if (not self.active or type(self.sampler) is not utils.Sampler
                or len(logits.shape) != 3 or logits.shape[:2] != (1, 1)):
            return self.sampler(logits)
        blocked = self.blocked(logits.shape[-1])
        if blocked:
            # Copy before masking; never rewrite model logits or earlier audio.
            masked = mx.array(logits)
            masked[..., blocked] = -float("inf")
            if bool(mx.any(mx.isfinite(masked))):
                return self.sampler(masked)
        return self.sampler(logits)


class LiveVoice:
    def __init__(self, assets, voice_name="NATF1"):
        # Bound reusable free buffers as streaming KV arrays grow. Active
        # model/context allocations remain governed by MLX's normal limits.
        mx.set_cache_limit(256 * 1024 * 1024)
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
        optimize_forced_audio_tail(self.generator)
        self.phrase_guard = AssistantPhraseGuard(self.generator.text_sampler)
        self.generator.text_sampler = self.phrase_guard
        self.silence_tokens = self.generator._encode_zero_frame()
        self.text = sentencepiece.SentencePieceProcessor(
            model_file=str(assets / "tokenizer_spm_32k_3.model")
        )
        self.codec_path = str(assets / "tokenizer-e351c8d8-checkpoint125.safetensors")
        self.assets = assets
        self.default_voice = voice_name
        self.voice_cache = {}
        self.select_voice(voice_name)
        self.codec = None
        self.semantic = SemanticTurn(assets)

    def select_voice(self, voice_name):
        if (not isinstance(voice_name, str) or len(voice_name) != 5
                or voice_name[:4] not in ("NATF", "NATM") or voice_name[4] not in "0123"):
            raise ValueError("Invalid native voice selection")
        if voice_name not in self.voice_cache:
            with np.load(self.assets / "voices" / f"{voice_name}.npz", allow_pickle=False) as voice:
                embeddings = [mx.array(item).astype(mx.bfloat16) for item in voice["embeddings"]]
                cache = mx.array(voice["cache"], dtype=mx.int32)
                self.voice_cache[voice_name] = (embeddings, cache)
        embeddings, cache = self.voice_cache[voice_name]
        self.generator.voice_prompt_embeddings = embeddings
        self.generator.voice_prompt_cache = cache

    def drain_decode(self):
        pending = getattr(self, "pending_decode", None)
        self.pending_decode = None
        if pending is not None and pending[0]:
            # Consume every result, even when playback was cancelled, so no old
            # decoder output can become the first frame of another call.
            return await_codec(self.codec.get_decoded)
        return None

    def start(self, prompt, opening=None, voice_id=None, candidate_pause_ms=1440):
        self.drain_decode()
        if getattr(self, "phrase_guard", None) is not None:
            self.phrase_guard.reset()
        if hasattr(self, "default_voice"):
            self.select_voice(self.default_voice if voice_id is None else voice_id)
        prompt_tokens = bound_interview_prompt(prompt, self.text)
        # Mimi's transformer runs at 25 Hz: two positions per 80 ms voice frame.
        # Its default 8192-position table ends an otherwise healthy call at
        # 5m28s. Allocate for our existing call limit without resetting the codec
        # mid-sentence or changing the bounded attention context.
        self.codec = rustymimi.StreamTokenizer(
            self.codec_path, num_codebooks=8, max_seq_len=self.generator.max_steps * 2
        )
        # Prime a reliable first interview question through the model's existing
        # forced-text input. Audio is generated in the selected native voice.
        self.opening_tokens = self.text.encode(opening) if opening else []
        self.opening_frame = 0
        self.opening_tail = 0
        self.turn = TurnBoundary(candidate_pause_ms=candidate_pause_ms)
        if getattr(self, "semantic", None) is not None:
            self.semantic.reset()
        self.phase = "speaking" if opening else "listening"
        self.interrupted = False
        self.reply_after = 0
        self.reply_silence_ms = 0
        self.reply_text = ""
        self.was_listening = False
        retain_voice_prefix(self.generator, False)
        self.generator.reset_streaming()
        self.generator.text_prompt_tokens = prompt_tokens
        self.generator.step_system_prompts()
        retain_voice_prefix(self.generator, True)
        mx.eval(self.generator.cache)

    def control(self, action):
        # Keep the decoder running continuously, but invalidate its queued audio
        # and caption immediately. The next step still consumes the result.
        if getattr(self, "pending_decode", None) is not None:
            self.pending_decode = (self.pending_decode[0], "", False)
        self.turn.control(action)
        if getattr(self, "phrase_guard", None) is not None:
            self.phrase_guard.cancel()
        if getattr(self, "semantic", None) is not None:
            self.semantic.reset()
        self.opening_tokens = []
        self.opening_tail = 0
        self.reply_after = None
        self.reply_text = ""
        self.reply_silence_ms = 0
        self.interrupted = action in ("hold", "interrupt")
        self.phase = "holding" if self.turn.held else "listening"

    def step(self, samples, offset=0, candidate_speech=False):
        self.turn.advance(offset, candidate_speech)
        if getattr(self, "semantic", None) is not None:
            self.turn.semantic_complete = self.semantic.advance(samples, candidate_speech)
        if candidate_speech:
            if getattr(self, "phrase_guard", None) is not None:
                self.phrase_guard.cancel()
            self.opening_tokens = []
            self.opening_tail = 0
            self.interrupted = self.phase == "speaking"
            self.reply_after = offset + FRAME_MS + CANDIDATE_PAUSE_MS
            self.reply_silence_ms = 0
            self.reply_text = ""
        self.codec.encode(samples)
        # Mimi runs encoder and decoder independently. Start this encode before
        # waiting for last frame's decode; at most one decode is outstanding.
        previous = getattr(self, "pending_decode", None)
        self.pending_decode = None
        decoded = await_codec(self.codec.get_decoded) if previous is not None and previous[0] else None
        # A queued frame can contain renewed speech at the silence deadline.
        # Account for it before naturally ending the reply, while current VAD
        # and explicit controls still invalidate cancelled decoder output.
        pending_allowed = (previous is not None and previous[2] and not candidate_speech
                           and not self.turn.held and self.reply_after is not None
                           and (not self.turn.waiting(offset) or bool(self.opening_tokens) or self.opening_tail > 0))
        if pending_allowed and decoded is not None and np.mean(decoded * decoded) > 0.009 ** 2:
            self.reply_silence_ms = 0
        end_pause = REPLY_END_PAUSE_MS if self.reply_text.rstrip().endswith('?') else REPLY_INCOMPLETE_PAUSE_MS
        # Count processed quiet frames, not wall-clock/input gaps under load.
        # A short hesitation cannot cut off an unfinished question.
        if self.reply_text and self.reply_silence_ms >= end_pause:
            self.reply_after = None
            self.reply_silence_ms = 0
            self.reply_text = ""
        listening = self.turn.held or self.reply_after is None or self.turn.waiting(offset)

        encoded = await_codec(self.codec.get_encoded)
        tokens = mx.array(encoded).transpose(1, 0)[:, : self.generator.user_codebooks, None]
        # Keep microphone audio in context, including when the interviewer is quiet.
        forced = None
        opening = bool(self.opening_tokens) or self.opening_tail > 0
        if self.opening_tokens:
            # One text piece per 240 ms gives the audio decoder room to speak.
            forced = self.opening_tokens.pop(0) if self.opening_frame % 3 == 0 else self.generator.zero_text_code
            self.opening_frame += 1
            if not self.opening_tokens:
                self.opening_tail = 25
        elif self.opening_tail > 0:
            forced = self.generator.zero_text_code
            self.opening_tail -= 1
            if not self.opening_tail:
                self.reply_after = None
        if opening and not self.turn.held:
            listening = False
        if (not opening and not listening and self.was_listening
                and self.reply_after is not None and self.reply_after > 0):
            # Candidate speech arms this transition; start/control cannot. Seed
            # only the first word, leaving the follow-up grounded in live audio.
            forced = self.text.encode("How")[0]
        self.phase = "holding" if self.turn.held else ("listening" if listening else "thinking")
        guard = getattr(self, "phrase_guard", None)
        # Confirm the previous completion before current generation can stage
        # another one. Current microphone/control state wins over delayed output.
        playable = previous is not None and previous[2] and not listening and not candidate_speech
        previous_caption = previous[1] if playable else ""
        if guard is not None:
            guard.confirm(previous_caption)
            guard.active = not listening and not opening and forced is None
        text = self.generator.step(
            input_tokens=tokens,
            moshi_tokens=self.silence_tokens if listening else None,
            text_token=forced if forced is not None else (self.generator.zero_text_code if listening else (0 if self.was_listening else None)),
        )
        self.was_listening = listening
        audio = self.generator.last_audio_tokens()
        if audio is not None:
            self.codec.decode(np.array(audio).astype(np.uint32))

        caption = ""
        if not listening and (forced is not None or text is not None):
            token = forced if forced is not None else int(text.item())
            if token > 3 and not self.text.is_control(token):
                caption = self.text.id_to_piece(token).replace("▁", " ")
                if guard is not None and not opening:
                    # The effective forced "How" starts the prefix, but its
                    # unused sampled proposal never enters question history.
                    guard.observe(token, caption)
        self.pending_decode = (audio is not None, caption, not listening)
        # Current microphone/control state wins over the delayed output. Never
        # replay an old utterance after barge-in or a hold/interrupt command.
        if not playable:
            decoded = None
        if listening:
            return SILENCE, ""
        if caption or (decoded is not None and np.mean(decoded * decoded) > 0.009 ** 2):
            if not self.reply_text:
                self.turn.clear_context()
                if getattr(self, "semantic", None) is not None:
                    self.semantic.reset()
            self.phase = "speaking"
            self.reply_silence_ms = 0
        else:
            self.reply_silence_ms += FRAME_MS
        self.reply_text = (self.reply_text + caption)[-600:]
        if decoded is None:
            return SILENCE, previous_caption
        return (np.clip(decoded, -1, 32767 / 32768) * 32768).astype("<i2").tobytes(), previous_caption


def main():
    incoming, outgoing = sys.stdin.buffer, sys.stdout.buffer
    assets = Path(sys.argv[1])
    voice = LiveVoice(assets, sys.argv[2] if len(sys.argv) > 2 else "NATF1")
    captions = CandidateCaptions(assets)
    speech = CandidateSpeech(assets)
    voice.start("You are a friendly interviewer.")
    voice.step(np.zeros(FRAME_SAMPLES, dtype=np.float32))
    voice.drain_decode()
    voice.codec = None
    outgoing.write(b"\x00")
    outgoing.flush()
    while command := incoming.read(1):
        if command == b"\x00":
            voice.start(*read_interview_prompt(incoming))
            captions.start()
            speech.start()
            last_speaking = False
            outgoing.write(b"\x01")
        elif command == b"\x04":
            action = incoming.read(1)
            if action not in (b"\x00", b"\x01", b"\x02"):
                raise ValueError("Unknown live turn control")
            voice.control({b"\x00": "hold", b"\x01": "resume", b"\x02": "interrupt"}[action])
            text = json.dumps(dict(phase=voice.phase, interrupted=voice.interrupted)).encode("utf-8")
            outgoing.write(b"\x03" + struct.pack("<H", len(text)) + text)
        elif command in (b"\x01", b"\x03"):
            offset = struct.unpack("<I", incoming.read(4))[0]
            frame = incoming.read(FRAME_BYTES + 1)
            if len(frame) != FRAME_BYTES + 1:
                break
            samples = np.frombuffer(frame, dtype="<i2", count=FRAME_SAMPLES).astype(np.float32) / 32768
            if command == b"\x03":
                # Recover queued speech in order without prematurely closing ASR input.
                candidate = captions.drain(wait=True)
                captions.offer(samples, offset)
                candidate.extend(captions.drain(wait=True))
                text = json.dumps(dict(candidate=candidate)).encode("utf-8")
                outgoing.write(b"\x03" + struct.pack("<H", len(text)) + text)
                outgoing.flush()
                continue
            captions.offer(samples, offset)
            speaking = speech.advance(samples)
            if speaking != last_speaking:
                activity = json.dumps(dict(candidateSpeaking=speaking)).encode("utf-8")
                outgoing.write(b"\x03" + struct.pack("<H", len(activity)) + activity)
                outgoing.flush()  # Stop browser playback before voice inference finishes.
                last_speaking = speaking
            candidate = captions.drain()
            voice.turn.captions(candidate)
            audio, caption = voice.step(samples, offset, speaking)
            if len(audio) != FRAME_BYTES:
                raise RuntimeError("Unexpected codec frame size")
            later = captions.drain()
            voice.turn.captions(later)
            candidate.extend(later)
            text = json.dumps(dict(interviewer=caption, candidate=candidate, phase=voice.phase, interrupted=voice.interrupted)).encode("utf-8")
            voice.interrupted = False
            outgoing.write(b"\x02" + struct.pack("<H", len(text)) + audio + text)
        elif command == b"\x02":
            voice.drain_decode()
            voice.codec = None
            text = json.dumps(dict(candidate=captions.drain(ending=True))).encode("utf-8")
            outgoing.write(b"\x03" + struct.pack("<H", len(text)) + text + b"\x00")
        else:
            raise ValueError("Unknown live audio command")
        outgoing.flush()


if __name__ == "__main__":
    main()
