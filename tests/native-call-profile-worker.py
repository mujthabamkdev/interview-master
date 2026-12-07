"""Opt-in observer for synthetic native browser fixtures; never changes inference."""

import functools
import json
import os
from pathlib import Path
import runpy
import threading
import time


class Profile:
    def __init__(self, output, mx):
        self.output = output
        self.mx = mx
        self.started = time.monotonic()
        self.last_write = self.started
        self.frames = 0
        self.last_written_frame = 0
        self.media_ms = 0
        self.buckets = {}
        self.dropped = 0
        self.write_failures = 0
        self.lock = threading.RLock()

    def observe(self, stage, elapsed_ms, failed=False, offset=None):
        with self.lock:
            now = time.monotonic()
            bucket_ms = int((now - self.started) // 5) * 5000
            if bucket_ms not in self.buckets:
                self.buckets[bucket_ms] = dict(fromElapsedMs=bucket_ms, stages={})
                if len(self.buckets) > 60:
                    del self.buckets[min(self.buckets)]
                    self.dropped += 1
            bucket = self.buckets[bucket_ms]
            if offset is not None:
                self.media_ms = offset
                self.frames += 1
            bucket['lastMediaMs'] = self.media_ms
            summary = bucket['stages'].setdefault(stage, dict(calls=0, totalMs=0, maxMs=0, failures=0))
            summary['calls'] += 1
            summary['totalMs'] += elapsed_ms
            summary['maxMs'] = max(summary['maxMs'], elapsed_ms)
            summary['failures'] += int(failed)
            if now - self.last_write >= 1 or self.frames - self.last_written_frame >= 125:
                self.write()

    def write(self):
        with self.lock:
            memory = {}
            for label, method in [('activeBytes', 'get_active_memory'), ('cacheBytes', 'get_cache_memory'), ('peakBytes', 'get_peak_memory')]:
                try:
                    memory[label] = int(getattr(self.mx, method)())
                except Exception:
                    memory[label] = None
            if self.buckets:
                self.buckets[max(self.buckets)]['mlxMemory'] = memory
            # Fixed metadata and numeric aggregates only: no input/output payloads.
            report = dict(schemaVersion=1, fixture='synthetic-native-call', pid=os.getpid(),
                          elapsedMs=round((time.monotonic() - self.started) * 1000),
                          frames=self.frames, lastMediaMs=self.media_ms, droppedBuckets=self.dropped,
                          writeFailures=self.write_failures, mlxMemory=memory,
                          timing='inclusive nested host call duration; no added MLX evaluation or synchronization',
                          buckets=[self.buckets[key] for key in sorted(self.buckets)])
            temporary = self.output.with_name(self.output.name + '.' + str(os.getpid()) + '.tmp')
            try:
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
                with os.fdopen(fd, 'w') as target:
                    json.dump(report, target, separators=(',', ':'))
                os.replace(temporary, self.output)
            except OSError:
                self.write_failures += 1
            self.last_write = time.monotonic()
            self.last_written_frame = self.frames


def measured(original, stage, profile):
    @functools.wraps(original)
    def call(*args, **kwargs):
        started = time.monotonic()
        failed = True
        try:
            result = original(*args, **kwargs)
            failed = False
            return result
        finally:
            offset = (kwargs.get('offset', args[2] if len(args) > 2 else 0)
                      if stage == 'voiceStep' else None)
            profile.observe(stage, (time.monotonic() - started) * 1000, failed, offset)
    return call


class TimedCodec:
    """Forward to the real Rust codec, whose native methods may be read-only."""
    def __init__(self, codec, profile):
        self._codec = codec
        for name in ('encode', 'get_encoded', 'decode', 'get_decoded'):
            setattr(self, name, measured(getattr(codec, name), 'codec.' + name, profile))

    def __getattr__(self, name):
        return getattr(self._codec, name)


def instrument(namespace, profile):
    for class_name, method_name, stage in [('LiveVoice', 'step', 'voiceStep'),
                                            ('SemanticTurn', 'predict', 'semanticPredict'),
                                            ('CandidateSpeech', 'advance', 'candidateVad'),
                                            ('CandidateCaptions', 'offer', 'captions.offer'),
                                            ('CandidateCaptions', 'advance', 'captions.advance'),
                                            ('CandidateCaptions', 'drain', 'captions.drain')]:
        owner = namespace[class_name]
        setattr(owner, method_name, measured(getattr(owner, method_name), stage, profile))

    voice = namespace['LiveVoice']
    original_init, original_start = voice.__init__, voice.start

    @functools.wraps(original_init)
    def init(self, *args, **kwargs):
        original_init(self, *args, **kwargs)
        self.generator.step = measured(self.generator.step, 'generator.step', profile)

    @functools.wraps(original_start)
    def start(self, *args, **kwargs):
        result = original_start(self, *args, **kwargs)
        # start() replaces the codec for warmup and each call. Keep its real
        # instance and forward every call/result; do not patch native classes.
        if self.codec is not None and not isinstance(self.codec, TimedCodec):
            self.codec = TimedCodec(self.codec, profile)
        return result

    voice.__init__, voice.start = init, start

    original_await = namespace['await_codec']

    @functools.wraps(original_await)
    def wait_codec(result):
        name = getattr(result, '__name__', '')
        stage = 'codec.await_' + (name if name in ('get_encoded', 'get_decoded') else 'result')
        return measured(original_await, stage, profile)(result)

    # runpy returns a copy of the namespace. Functions retain the original
    # globals, so replace the actual lookup used by step()/drain_decode().
    original_start.__globals__['await_codec'] = wait_codec
    namespace['await_codec'] = wait_codec


def main():
    worker = Path(__file__).resolve().parents[1] / 'server' / 'live-voice-worker.py'
    requested = os.environ.get('NATIVE_CALL_PROFILE_OUTPUT')
    output = Path(requested).absolute() if requested else None
    if output is not None:
        parent = output.parent.resolve(strict=True)
        if not output.is_absolute() or not output.is_relative_to('/private/tmp') or not parent.is_relative_to('/private/tmp'):
            raise ValueError('Profile output must remain under /private/tmp')
    # runpy changes argv[0] only while loading; main sees the original assets/voice.
    namespace = runpy.run_path(str(worker), run_name='native_profile')
    if output is None:
        namespace['main']()
        return
    profile = Profile(output, namespace['mx'])
    instrument(namespace, profile)
    profile.write()
    try:
        namespace['main']()
    finally:
        profile.write()


if __name__ == '__main__':
    main()
