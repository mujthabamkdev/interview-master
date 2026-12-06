import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

test('live codec positional capacity covers the entire supported call without resetting audio', () => {
  execFileSync('python3', ['-c', `
import ast
from types import SimpleNamespace

tree = ast.parse(open('server/live-voice-worker.py').read())
voice = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'LiveVoice')
start = next(node for node in voice.body if isinstance(node, ast.FunctionDef) and node.name == 'start')
namespace = dict(mx=SimpleNamespace(eval=lambda _: None), wrap_with_system_tags=lambda text: text)
created = []
namespace['rustymimi'] = SimpleNamespace(StreamTokenizer=lambda *args, **kwargs: created.append(kwargs))
exec(compile(ast.Module(body=[start], type_ignores=[]), '<voice-start>', 'exec'), namespace)
generator = SimpleNamespace(max_steps=92000, cache=None, reset_streaming=lambda: None,
    step_system_prompts=lambda: None)
worker = SimpleNamespace(codec_path='offline-codec', generator=generator,
    text=SimpleNamespace(encode=lambda text: []))
namespace['start'](worker, 'Interview prompt')
assert len(created) == 1, 'Start one continuous codec, not periodic resets'
assert created[0].get('max_seq_len', 8192) >= generator.max_steps * 2, 'Codec runs at 25 Hz, twice the voice frame rate; default capacity ends calls near five minutes'
assert created[0]['num_codebooks'] == 8
`]);
});

test('live voice keeps listening through pauses and explicitly ends forced text padding before replying', () => {
  // Exercise the worker's real step method without loading models or native packages.
  execFileSync('python3', ['-c', `
import ast
from types import SimpleNamespace

tree = ast.parse(open('server/live-voice-worker.py').read())
voice = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'LiveVoice')
step = next(node for node in voice.body if isinstance(node, ast.FunctionDef) and node.name == 'step')
namespace = dict(FRAME_MS=80, CANDIDATE_PAUSE_MS=800, REPLY_END_PAUSE_MS=1600,
    REPLY_INCOMPLETE_PAUSE_MS=8000, SILENCE=b'quiet')
exec(compile(ast.Module(body=[step], type_ignores=[]), '<live-worker-step>', 'exec'), namespace)

class Codes:
    def transpose(self, *args): return self
    def __getitem__(self, index): return self

calls = []
namespace['mx'] = SimpleNamespace(array=lambda _: Codes())
namespace['await_codec'] = lambda read: read()
generator = SimpleNamespace(zero_text_code=3, user_codebooks=8,
    step=lambda **kwargs: calls.append(kwargs), last_audio_tokens=lambda: None)
worker = SimpleNamespace(reply_after=0, reply_silence_ms=0, reply_text='', was_listening=False,
    silence_tokens=object(), generator=generator,
    codec=SimpleNamespace(encode=lambda _: None, get_encoded=lambda: None))
advance = lambda at, speech=False: namespace['step'](worker, object(), at, speech)

advance(0)
assert calls[-1]['text_token'] is None
advance(80, True)
assert calls[-1]['moshi_tokens'] is worker.silence_tokens
assert calls[-1]['text_token'] == 3
advance(560)  # Pause inside an answer must not start a reply.
assert calls[-1]['text_token'] == 3
advance(640, True)
advance(1440)
assert calls[-1]['text_token'] == 3
advance(1520)  # Eight hundred ms after the last speech frame ended.
assert calls[-1]['moshi_tokens'] is None
assert calls[-1]['text_token'] == 0
advance(1600)
assert calls[-1]['text_token'] is None
worker.reply_text = 'Could you explain your'
worker.reply_silence_ms = 1600
advance(2560)
assert calls[-1]['moshi_tokens'] is None  # A hesitation cannot cut off an unfinished question.
advance(12000)  # Input drops / wall-clock stalls cannot consume the silence allowance.
assert calls[-1]['moshi_tokens'] is None
worker.reply_text += ' decision?'
worker.reply_silence_ms = 1600
advance(12080)  # Only a completed question uses the short ending pause.
assert calls[-1]['moshi_tokens'] is worker.silence_tokens
advance(13000, True)
advance(13880)
assert calls[-1]['text_token'] == 0
assert calls[-1]['moshi_tokens'] is None
`]);
});

test('installed local speech detector rejects hum and broadband mic noise', {
  skip: process.platform !== 'darwin' || !existsSync('.data/live-voice/venv/bin/python') || !existsSync('.data/live-voice/silero_vad.onnx'),
}, () => {
  execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '.data/live-voice/venv/bin/python', '-I', '-c', `
import ast
from pathlib import Path
import numpy as np
import sherpa_onnx
tree = ast.parse(Path('server/live-voice-worker.py').read_text())
speech = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'CandidateSpeech')
namespace = dict(np=np, sherpa_onnx=sherpa_onnx)
exec(compile(ast.Module(body=[speech], type_ignores=[]), '<candidate-speech>', 'exec'), namespace)
vad = namespace['CandidateSpeech'](Path('.data/live-voice'))
hum = (.025 * np.sin(np.arange(24000 * 3) * 2 * np.pi * 100 / 24000)).astype(np.float32)
noise = np.random.default_rng(1).normal(0, .02, 24000 * 3).astype(np.float32)
for samples in (hum, noise):
    vad.start()
    for offset in range(0, len(samples) - 1920, 1920):
        assert not vad.advance(samples[offset:offset + 1920]), 'Noise must not interrupt Jack'
`]);
});

test('live voice rolling context always includes the newest microphone frame after wraparound', {
  skip: process.platform !== 'darwin' || !existsSync('.data/live-voice/venv/bin/python'),
}, () => {
  execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '.data/live-voice/venv/bin/python', '-I', '-c', `
import ast
from types import SimpleNamespace
import mlx.core as mx
from personaplex_mlx.modules.kv_cache import RotatingKVCache

tree = ast.parse(open('server/live-voice-worker.py').read())
voice = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'LiveVoice')
init = next(node for node in voice.body if isinstance(node, ast.FunctionDef) and node.name == '__init__')
# Exercise the real configuration setup without loading the multi-GB model.
setup = []
for node in init.body:
    if isinstance(node, ast.Assign) and any(isinstance(target, ast.Name) and target.id == 'model' for target in node.targets):
        break
    setup.append(node)
config = SimpleNamespace(transformer=SimpleNamespace(context=4, max_seq_len=8))
namespace = dict(models=SimpleNamespace(config_personaplex_7b_v1=lambda: config))
exec(compile(ast.Module(body=setup, type_ignores=[]), '<voice-config>', 'exec'), namespace)
cache = RotatingKVCache(head_dim=1, n_kv_heads=1, max_size=config.transformer.max_seq_len)
for frame in range(25):
    keys, _ = cache.update_and_fetch(mx.array([[[[float(frame)]]]]), mx.array([[[[float(frame)]]]]))
    visible = keys[:, :, -min(config.transformer.context + 1, keys.shape[2]):, :]
    values = {int(value.item()) for value in mx.array(visible).reshape(-1)}
    assert frame in values, 'Attention discarded the newest microphone frame after cache wrap'
    assert values == set(range(max(0, frame - config.transformer.context), frame + 1)), 'Preserve the full recent context, not just the newest frame'
assert keys.shape[2] <= config.transformer.context + 1, 'Retain only the attended context, not unused cache slots'
`]);
});
