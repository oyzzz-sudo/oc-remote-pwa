# whisper-asr — local speech-to-text fallback service

A small FastAPI + faster-whisper service, API-compatible with
[onerahmet/openai-whisper-asr-webservice](https://github.com/onerahmet/openai-whisper-asr-webservice)
(`POST /asr`, multipart `audio_file`). The gateway (`gateway/server.mjs`) calls it as the
local/offline fallback backend when cloud ASR (Doubao) is unavailable or not configured.

## Files

- `server.py` — the service itself. Model = local model directory (e.g.
  `Systran/faster-whisper-medium` downloaded once, then run offline with int8).
- `whisper-asr.plist.example` — launchd agent template (macOS autostart + keepalive).
  Copy to `com.<yourname>.whisper-asr.plist`, replace `YOUR_*` placeholders, install to
  `~/Library/LaunchAgents/`.
- `node_run.py` — generic helper: run a shell command on any node running `opencode serve`
  via its in-band `/api/shell` (used to manage the ASR host without ssh).
  Configure with `NODE_SERVE_BASE` + `NODE_SERVE_TOKEN` env (or a gitignored `.token` file).
- `bench_*.py` + `gen_manifest.json` — offline accuracy/latency benchmark harness
  (CER scoring, model comparisons). Optional; kept for reproducibility of the tuning notes below.
- `requirements.txt` — runtime deps for `server.py` (bench scripts need extra packages:
  opencc, funasr, etc.).

## Install (macOS example)

```bash
cd whisper-asr
python3 -m venv venv && venv/bin/pip install -r requirements.txt
# model: download once (HuggingFace), e.g. to models/fw-medium, then stay offline
cp whisper-asr.plist.example com.me.whisper-asr.plist
# edit com.me.whisper-asr.plist: replace YOUR_USER / YOURNAME / paths / bind address
cp com.me.whisper-asr.plist ~/Library/LaunchAgents/
launchctl bootout gui/$(id -u)/com.me.whisper-asr 2>/dev/null
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.me.whisper-asr.plist
curl http://127.0.0.1:9001/   # health: {"status":"ok",...}
```

Then point the gateway at it: `ASR_WHISPER_BASE=http://127.0.0.1:9001` (or the host's
tailnet IP if it runs on a different machine).

Optional hardening: set `ASR_WHISPER_TOKEN=<random>` on both the service and the gateway
(the gateway then sends `Authorization: Bearer <token>` and the service rejects other
callers). Uploads larger than 30MB are rejected by default (`ASR_MAX_BYTES` overrides
this). Keep the service bound to localhost/tailnet, not a public interface.

## Why two ASR backends (Doubao cloud first, local whisper fallback)

The gateway tries backends in order (see `ASR_BACKENDS` in `gateway/server.mjs`):

1. **Doubao (Volcengine seed-asr flash) cloud API — primary.**
   - Quality: large-model ASR, clearly better zh homophone/code-switch accuracy than
     whisper-medium (our CER benchmarks showed medium-grade local models lagging on
     numbers, mixed zh/en terms, and tongue twisters — see `gen_manifest.json` cases).
   - Latency: ~0.1x realtime + network vs ~0.4x realtime local (medium int8, beam=1).
   - Cost: ~0.8 CNY per hour of audio — negligible at voice-note volumes.
   - Zero local CPU: the gateway host (often a NAS) stays idle instead of burning cores.
2. **Local faster-whisper — fallback.**
   - Works fully offline / when the cloud API is down, rate-limited, or the audio format
     is one Doubao rejects (webm/opus fail fast and fall through automatically).
   - beam_size=1 (greedy): measured same zh accuracy as beam=5 at ~0.4x realtime —
     lower latency, no meaningful quality loss for voice notes.

Format note: phone browsers record webm/opus; the gateway transcodes nothing — Doubao
doesn't accept webm/opus (fails fast → falls back), so the whisper backend must accept it
(`server.py` writes any upload to a temp file with its real extension and lets
faster-whisper decode it).
