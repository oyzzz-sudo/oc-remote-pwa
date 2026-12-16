# Whisper ASR service — API-compatible with onerahmet/openai-whisper-asr-webservice
# Endpoint: POST /asr?task=transcribe&language=zh&output=json&initial_prompt=... (multipart field: audio_file)
# Response: {"text": "...", "engine": "medium"}
# Role: local fallback ONLY. Doubao Seed-ASR is called directly by the NAS gateway (server.mjs asrTranscribe);
#       this backend is reached only when the cloud path fails or the format is unsupported (e.g. webm/opus).
import os
import tempfile
import time
from typing import Optional

from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from faster_whisper import WhisperModel

MODEL = os.environ.get('ASR_MODEL', 'medium')
CT = os.environ.get('ASR_COMPUTE_TYPE', 'int8')
TOKEN = os.environ.get('ASR_WHISPER_TOKEN', '')
MAX_AUDIO_BYTES = int(os.environ.get('ASR_MAX_BYTES', str(30 * 1024 * 1024)))
ROOT = os.path.expanduser('~/whisper-asr/models')

model = WhisperModel(MODEL, device='cpu', compute_type=CT, download_root=ROOT)

app = FastAPI()


@app.get('/')
def root():
    return {'status': 'ok', 'model': MODEL, 'engine': 'medium_fallback (doubao handled by gateway)',
            'compute_type': CT}


@app.post('/asr')
async def asr(audio_file: UploadFile = File(...), task: str = 'transcribe',
              language: str = 'zh', output: str = 'json', initial_prompt: str = '',
              vad_filter: bool = False, beam_size: int = 5,
              authorization: Optional[str] = Header(default=None)):
    if TOKEN and authorization != f'Bearer {TOKEN}':
        raise HTTPException(status_code=401, detail='unauthorized')
    data = await audio_file.read()
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail='audio too large')
    t0 = time.time()
    tmp = tempfile.NamedTemporaryFile(suffix='.audio', delete=True)
    try:
        tmp.write(data)
        tmp.flush()
        segs, info = model.transcribe(tmp.name, language=language or None,
                                      initial_prompt=initial_prompt or None,
                                      beam_size=beam_size, vad_filter=vad_filter)
        text = ''.join(s.text for s in segs).strip()
    finally:
        tmp.close()
    print(f'[asr] medium ok {len(data)}B beam={beam_size} in {time.time() - t0:.1f}s "{text[:40]}"', flush=True)
    return {'text': text, 'engine': MODEL}
