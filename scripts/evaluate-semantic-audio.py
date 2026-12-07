"""Offline synthetic evaluation of the worker's actual SemanticTurn class.

Run: python3 scripts/evaluate-semantic-audio.py --output docs/mc03-semantic-audio-reference.json
The launcher enforces a macOS network-denying sandbox before loading libraries,
synthesizing speech, or running inference. It never imports the duplex model.
"""

import argparse
import ast
from collections import Counter, deque
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
MODEL_SHA256 = "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f"
# Chosen before inference; no hidden text fixture is read and no threshold is tuned.
CASES = [
    ("complete", "I documented the rollback procedure before we deployed."),
    ("complete", "Our error rate fell from five percent to less than one percent."),
    ("complete", "The customer accepted the smaller scope and we shipped on Friday."),
    ("complete", "I preferred the simpler design because the team could maintain it."),
    ("complete", "We tested both the successful request and the recovery after a crash."),
    ("complete", "That is all I wanted to explain about the incident."),
    ("unfinished", "The reason the second deployment failed was"),
    ("unfinished", "If the database connection disappears during the transaction"),
    ("unfinished", "I would compare the two approaches by measuring"),
    ("unfinished", "There were three failures, the first was a timeout, the second was"),
    ("unfinished", "I initially chose the cache, but on reflection I would"),
    ("unfinished", "Before we could release the updated service"),
]


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def evaluate(args):
    import numpy as np
    import onnxruntime as ort
    from transformers import WhisperFeatureExtractor

    assets = ROOT / ".data/live-voice"
    model = assets / "smart-turn-v3.2-cpu.onnx"
    model_hash = digest(model)
    if model_hash != MODEL_SHA256:
        raise RuntimeError("Installed semantic model hash differs from the pinned model")
    worker = ROOT / "server/live-voice-worker.py"
    source = worker.read_text()
    tree = ast.parse(source)
    semantic = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == "SemanticTurn")
    constants = {node.targets[0].id: ast.literal_eval(node.value) for node in tree.body
                 if isinstance(node, ast.Assign) and len(node.targets) == 1
                 and isinstance(node.targets[0], ast.Name)
                 and node.targets[0].id in ("FRAME_SAMPLES", "FRAME_MS")}
    namespace = dict(np=np, ort=ort, WhisperFeatureExtractor=WhisperFeatureExtractor,
                     deque=deque, time=time, **constants)
    exec(compile(ast.Module(body=[semantic], type_ignores=[]), str(worker), "exec"), namespace)
    load_start = time.monotonic()
    detector = namespace["SemanticTurn"](assets)
    load_ms = (time.monotonic() - load_start) * 1000
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("An installed local ffmpeg is required")
    report = {
        "schemaVersion": 1, "createdAt": datetime.now(timezone.utc).isoformat(),
        "method": {
            "input": "Independent hand-authored English text synthesized by installed macOS say",
            "voice": args.voice, "wordsPerMinute": 175,
            "network": "sandbox-exec (deny network*) covers synthesis, conversion and inference",
            "workerClass": "SemanticTurn extracted by AST, without importing PersonaPlex or loading its weights",
            "speechActivity": "Oracle segmentation: trimmed generated PCM frames marked speaking, followed by eight quiet frames; real Silero VAD is not exercised",
            "quietFrames": 8, "frameMs": constants["FRAME_MS"],
            "threshold": "Actual worker decision; no threshold tuning or replacement classifier",
        },
        "setup": {"python": platform.python_version(), "os": platform.platform(),
                  "machine": platform.machine(), "cpu": subprocess.check_output(
                      ["/usr/sbin/sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
                  "packages": {name: importlib.metadata.version(name) for name in ("numpy", "onnxruntime", "transformers")},
                  "ffmpeg": subprocess.check_output([ffmpeg, "-version"], text=True).splitlines()[0]},
        "model": {"path": str(model.relative_to(ROOT)), "sha256": model_hash,
                  "bytes": model.stat().st_size, "providers": detector.session.get_providers(),
                  "sessionLoadMs": load_ms},
        "workerSha256": hashlib.sha256(source.encode()).hexdigest(),
        "semanticClassSha256": hashlib.sha256(ast.dump(semantic).encode()).hexdigest(),
        "limitations": [
            "Synthetic text labels are author judgments, not human conversational annotations.",
            "Text-to-speech can give unfinished clauses a final intonation; errors may reflect this mismatch.",
            "One installed English synthesis voice, twelve cases, no accents, background noise, echo or physical microphone.",
            "This evaluates SemanticTurn alone, not combined caption rules, ASR, VAD, browser playback or duplex response quality.",
            "Inference timings include feature extraction and run alongside other local work; they are not end-to-end call latency.",
            "No examples or thresholds are altered after observing predictions; all mismatches are retained.",
        ], "cases": [],
    }
    with tempfile.TemporaryDirectory(prefix="semantic-audio-evaluation-") as temporary:
        for index, (expected, text) in enumerate(CASES, 1):
            entry = {"id": f"synthetic-audio-{index:02d}", "text": text, "expected": expected}
            try:
                aiff = Path(temporary) / "speech.aiff"
                subprocess.run(["/usr/bin/say", "-v", args.voice, "-r", "175", "-o", str(aiff), text], check=True, timeout=25)
                raw = subprocess.check_output([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(aiff),
                                               "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"], timeout=20)
                samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
                active = np.flatnonzero(np.abs(samples) > 0.005)
                if not len(active):
                    raise RuntimeError("Synthesis produced no active audio")
                samples = samples[active[0]:active[-1] + 1]
                frame_size = constants["FRAME_SAMPLES"]
                detector.reset()
                for start in range(0, len(samples), frame_size):
                    frame = np.pad(samples[start:start + frame_size], (0, max(0, frame_size - len(samples[start:start + frame_size]))))
                    detector.advance(frame, True)
                prediction = None
                for _ in range(8):
                    prediction = detector.advance(np.zeros(frame_size, dtype=np.float32), False)
                if prediction is None or detector.probability is None:
                    raise RuntimeError("Actual detector did not decide after eight quiet frames")
                entry.update(durationMs=len(samples) / 24, pcmSha256=hashlib.sha256(raw).hexdigest(),
                             probability=detector.probability, inferenceMs=detector.inference_ms,
                             prediction="complete" if prediction else "unfinished")
                entry["matched"] = entry["prediction"] == expected
            except Exception as error:
                entry.update(matched=False, error=f"{type(error).__name__}: {error}")
            report["cases"].append(entry)
            print(f"{entry['id']}: expected={expected}, prediction={entry.get('prediction', 'ERROR')}", file=sys.stderr, flush=True)
    matched = sum(case["matched"] for case in report["cases"])
    timings = [case["inferenceMs"] for case in report["cases"] if "inferenceMs" in case]
    report["summary"] = {
        "cases": len(CASES), "matched": matched, "mismatched": len(CASES) - matched,
        "executionErrors": sum("error" in case for case in report["cases"]),
        "confusion": dict(Counter(f"{case['expected']}->{case.get('prediction', 'error')}" for case in report["cases"])),
        "inferenceMs": {"minimum": min(timings), "median": statistics.median(timings), "maximum": max(timings)} if timings else None,
        "evaluationPassed": matched == len(CASES),
    }
    serialized = json.dumps(report, indent=2, allow_nan=False) + "\n"
    if args.output:
        Path(args.output).write_text(serialized)
    print(serialized)
    return 1 if report["summary"]["executionErrors"] else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output")
    parser.add_argument("--voice", default="Samantha", help="Already-installed macOS English voice; never downloads")
    parser.add_argument("--inside-sandbox", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.inside_sandbox:
        return evaluate(args)
    if sys.platform != "darwin":
        parser.error("Requires an existing macOS installation")
    command = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)",
               str(ROOT / ".data/live-voice/venv/bin/python"), "-I", str(Path(__file__).resolve()),
               "--inside-sandbox", "--voice", args.voice]
    if args.output:
        command += ["--output", str(Path(args.output).resolve())]
    environment = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"}
    return subprocess.run(command, cwd=ROOT, env=environment, timeout=300).returncode


if __name__ == "__main__":
    raise SystemExit(main())
