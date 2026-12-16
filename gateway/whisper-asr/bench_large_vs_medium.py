#!/usr/bin/env python3
"""Benchmark: large-v3 vs medium on same audio, beam_size=1 (prod setting).

Usage: python3 bench_large_vs_medium.py <audio1> [audio2 ...]
Loads each model once, transcribes every audio, reports wall time + RTF + text.
Does NOT touch the production launchd service (separate process, read-only model dirs).
"""

import sys
import time
from pathlib import Path

from faster_whisper import WhisperModel

BASE = Path.home() / "whisper-asr" / "models"
MODELS = {
    "medium": BASE / "fw-medium",
    "large-v3": BASE / "fw-large-v3",
}

audios = sys.argv[1:]
if not audios:
    print("no audio given")
    sys.exit(1)

results = {}
for name, path in MODELS.items():
    if not Path(path).exists():
        print(f"[skip] {name}: {path} not found")
        continue
    t0 = time.time()
    model = WhisperModel(str(path), device="cpu", compute_type="int8")
    load_s = time.time() - t0
    print(f"\n===== {name} (load {load_s:.1f}s) =====")
    for audio in audios:
        t1 = time.time()
        segments, info = model.transcribe(
            audio,
            language="zh",
            beam_size=1,
            vad_filter=False,
            initial_prompt="以下是普通话的句子。",
        )
        segs = list(segments)  # transcription happens here
        dt = time.time() - t1
        text = "".join(s.text for s in segs).strip()
        results.setdefault(audio, {})[name] = (dt, text)
        # audio duration from faster-whisper metadata
        print(f"[{Path(audio).name}] {dt:.2f}s (audio {info.duration:.1f}s, RTF {dt / info.duration:.2f}x)")
        print(f"  text: {text}")
    del model

print("\n===== SUMMARY =====")
for audio, per in results.items():
    print(f"\n{Path(audio).name}:")
    for name, (dt, text) in per.items():
        print(f"  {name:10s} {dt:6.2f}s  {text}")
