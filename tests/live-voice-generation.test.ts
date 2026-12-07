import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { test } from 'node:test';

let unavailable = process.platform !== 'darwin' || !existsSync('.data/live-voice/venv/bin/python');
if (!unavailable) {
  try { execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '/usr/bin/true'], { stdio: 'pipe' }); }
  catch { unavailable = true; }
}

test('forced depformer suffix preserves effective codes and future RNG across CFG, masks and quantization', { skip: unavailable }, () => {
  execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', '.data/live-voice/venv/bin/python', '-I', '-c', `
import ast, time
from types import SimpleNamespace
import mlx.core as mx
import mlx.nn as nn
import numpy as np
from personaplex_mlx import models, utils
from personaplex_mlx.models.lm import DepFormer
from personaplex_mlx.modules.transformer import Transformer
tree = ast.parse(open('server/live-voice-worker.py').read())
helper = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'optimize_forced_audio_tail')
ns = dict(mx=mx, nn=nn, np=np, utils=utils)
exec(compile(ast.Module(body=[helper], type_ignores=[]), '<forced-tail>', 'exec'), ns)
cfg = models.config_personaplex_7b_v1()
cfg.transformer.d_model = 32
t = cfg.depformer.transformer
t.d_model = 32
t.num_heads = 4
t.num_layers = 1
t.dim_feedforward = 96
t.max_seq_len = 32
dep = DepFormer(cfg)
dep.set_dtype(mx.bfloat16)
mx.eval(dep.parameters())
original = dep.sample
gen = SimpleNamespace(model=SimpleNamespace(depformer=dep, cfg=cfg), on_audio_hook=None)
ns['optimize_forced_audio_tail'](gen)
optimized = dep.sample
sampler = utils.Sampler(temp=.8, top_k=250)
forced = mx.arange(32).reshape(2, 16).astype(mx.int32)
text = mx.array([[5], [6]])
masks = [mx.array([[False]*16]*2), mx.array([[False]*8+[True]*8]*2),
         mx.array([[True]*16]*2), mx.array([[False,True]*8]*2),
         mx.array([[False]*8+[True]*8,[False]*16])]
for quantized in (False, True):
    if quantized:
        nn.quantize(dep, group_size=32, bits=4)
        mx.eval(dep.parameters())
    weights = dep.parameters()
    assert len(dep.slices) == 16
    for coef in (1., 1.5):
        hidden = mx.ones((2 if coef == 1 else 4, 1, 32), dtype=mx.bfloat16) * .1
        def run(fn):
            mx.random.seed(1234)
            results = []
            for mask in masks + masks[::-1]:
                cache = dep.slices[0].transformer.make_cache()
                raw = fn(hidden, sampler, text, cache, cfg_coef=coef,
                    forced_audio_tokens=forced, forced_audio_mask=mask)
                effective = mx.where(mask[...,None], forced[...,None], raw)
                mx.eval(effective)
                results.append(np.array(effective))
            state = [np.array(item) for item in mx.random.state]
            following = np.array(mx.random.uniform(shape=(8,)))
            return results, state, following
        reference = run(original)
        actual = run(optimized)
        for left, right in zip(reference[0], actual[0]):
            np.testing.assert_array_equal(left, right)
        for left, right in zip(reference[1], actual[1]):
            np.testing.assert_array_equal(left, right)
        np.testing.assert_array_equal(reference[2], actual[2])
    # Count real transformer executions, proving the fast path was exercised.
    call_count = [0]
    transform = Transformer.__call__
    def counted(self, *args, **kwargs):
        call_count[0] += 1
        return transform(self, *args, **kwargs)
    Transformer.__call__ = counted
    hidden = mx.ones((2,1,32), dtype=mx.bfloat16)
    for mask, expected in ((masks[0],16), (masks[1],8), (masks[2],0), (masks[3],16), (masks[4],16)):
        call_count[0] = 0
        raw = optimized(hidden, sampler, text, dep.slices[0].transformer.make_cache(),
            forced_audio_tokens=forced, forced_audio_mask=mask)
        mx.eval(raw)
        assert call_count[0] == expected, (call_count[0], expected)
    Transformer.__call__ = transform
    # A raw audio observer must see original samples, including unused codes.
    gen.on_audio_hook = lambda _: None
    hidden = mx.ones((2,1,32), dtype=mx.bfloat16)
    def observed(fn):
        mx.random.seed(42)
        raw = fn(hidden, sampler, text, dep.slices[0].transformer.make_cache(),
            forced_audio_tokens=forced, forced_audio_mask=masks[2])
        mx.eval(raw)
        return np.array(raw)
    np.testing.assert_array_equal(observed(original), observed(optimized))
    gen.on_audio_hook = None
    assert len(dep.slices) == 16 and dep.parameters().keys() == weights.keys()
    # Small saturated timing comparison; no voice model weights are loaded.
    for mask, label in ((masks[1], 'assistant'), (masks[2], 'listening')):
        timings = []
        for fn in (original, optimized):
            durations = []
            for iteration in range(12):
                started = time.monotonic()
                result = fn(hidden, sampler, text, dep.slices[0].transformer.make_cache(),
                    forced_audio_tokens=forced, forced_audio_mask=mask)
                mx.eval(result)
                if iteration >= 2: durations.append((time.monotonic()-started)*1000)
            timings.append(round(float(np.median(durations)),3))
        print('Tiny', 'q4' if quantized else 'BF16', label, 'serial/shortcut median ms:', timings)
print('Tiny installed BF16/q4 + CFG parity passed: effective codes, next RNG state, following random draw, arbitrary masks, audio hook fallback.')
`], { timeout: 60000, stdio: 'inherit' });
});
