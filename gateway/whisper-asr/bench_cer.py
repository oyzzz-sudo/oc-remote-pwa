import json
import re
import time
from pathlib import Path

from opencc import OpenCC

BASE = Path.home() / "whisper-asr"
PROMPT = "以下是普通话的句子。"
cc = OpenCC("t2s")

TAG = re.compile(r"<\|[^|]*\|>")
KEEP = re.compile(r"[^0-9a-z\u4e00-\u9fff]+")


def norm(t: str) -> str:
    t = TAG.sub("", t)
    t = cc.convert(t)
    t = KEEP.sub("", t.lower())
    return t


def cer(ref: str, hyp: str):
    r, h = norm(ref), norm(hyp)
    # proper Levenshtein
    prev = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        cur = [i] + [0] * len(h)
        for j in range(1, len(h) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] != h[j - 1]))
        prev = cur
    dist = prev[len(h)]
    return dist / max(1, len(r))


manifest = json.load(open(BASE / "gen_manifest.json"))

from funasr import AutoModel  # noqa: E402

t0 = time.time()
sv = AutoModel(model="iic/SenseVoiceSmall", device="cpu", disable_update=True, disable_pbar=True)
print(f"== sensevoice load {time.time() - t0:.1f}s", flush=True)
sv_total = 0.0
for item in manifest:
    t1 = time.time()
    res = sv.generate(input=str(BASE / item["file"]), language="zh", use_itn=True, batch_size=1)
    text = res[0]["text"]
    el = time.time() - t1
    sv_total += el
    rate = cer(item["text"], text)
    print(f"[sensevoice] {item['file']}: elapsed={el:.2f}s CER={rate * 100:.1f}%", flush=True)
    print(f"  TEXT: {text}", flush=True)
print(f"== sensevoice total {sv_total:.1f}s", flush=True)

from faster_whisper import WhisperModel  # noqa: E402

t0 = time.time()
m = WhisperModel(str(BASE / "models/fw-medium"), device="cpu", compute_type="int8")
print(f"== medium load {time.time() - t0:.1f}s", flush=True)
m_total = 0.0
for item in manifest:
    t1 = time.time()
    segs, info = m.transcribe(str(BASE / item["file"]), language="zh", beam_size=1, initial_prompt=PROMPT)
    text = "".join(s.text for s in segs).strip()
    el = time.time() - t1
    m_total += el
    rate = cer(item["text"], text)
    print(f"[medium] {item['file']}: dur={info.duration:.1f}s elapsed={el:.2f}s CER={rate * 100:.1f}%", flush=True)
    print(f"  TEXT: {text}", flush=True)
print(f"== medium total {m_total:.1f}s", flush=True)
print("ALL-DONE", flush=True)
