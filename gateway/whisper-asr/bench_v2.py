import time
from pathlib import Path

from faster_whisper import WhisperModel

BASE = Path.home() / "whisper-asr"
MODELS = [
    ("medium", str(BASE / "models/fw-medium")),
    ("large-v3", str(BASE / "models/fw-large-v3")),
]
AUDIOS = [
    "test_audio.aiff",       # 9.1s baseline
    "test_long.aiff",        # 93s long
    "hard_fast.aiff",        # 320 wpm fast speech
    "hard_codeswitch.aiff",  # zh/en mixed proper nouns
    "hard_homophone.aiff",   # homophone disambiguation
    "hard_tongue.aiff",      # tongue twister
]
PROMPT = "以下是普通话的句子。"

for name, path in MODELS:
    t0 = time.time()
    model = WhisperModel(path, device="cpu", compute_type="int8")
    load_s = time.time() - t0
    print(f"== {name} (load {load_s:.1f}s)", flush=True)
    for a in AUDIOS:
        f = str(BASE / a)
        t1 = time.time()
        segments, info = model.transcribe(f, language="zh", beam_size=1, initial_prompt=PROMPT)
        text = "".join(s.text for s in segments).strip()
        el = time.time() - t1
        rtf = el / info.duration if info.duration else 0.0
        print(f"[{name}] {a}: dur={info.duration:.1f}s elapsed={el:.1f}s RTF={rtf:.2f}", flush=True)
        print(f"  TEXT: {text}", flush=True)
print("ALL-DONE", flush=True)
