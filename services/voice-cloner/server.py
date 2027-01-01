"""
Rasayani Desk — Update 9 Optional ₹0 Local Voice-Cloner Microservice (FastAPI + Coqui XTTS-v2)
Exposes:
  GET  /health      -> {"ok": true, "engine": "xtts_v2", ...}
  POST /synthesize  -> {"audio_base64": "...", "mime_type": "audio/wav"}
"""

from __future__ import annotations

import base64
import os
import tempfile
from typing import Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(
    title="Rasayani Desk Local Voice Cloner",
    version="1.0.0",
    description="₹0 local voice-cloning endpoint for WhatsApp PTT reminders.",
)

MODEL_NAME = os.environ.get(
    "XTTS_MODEL_NAME", "tts_models/multilingual/multi-dataset/xtts_v2"
)
_tts_engine = None


def get_tts_engine():
    global _tts_engine
    if _tts_engine is not None:
        return _tts_engine
    try:
        import torch
        from TTS.api import TTS

        device = "cuda" if torch.cuda.is_available() else "cpu"
        _tts_engine = TTS(MODEL_NAME).to(device)
        return _tts_engine
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(
            f"Coqui TTS / XTTS-v2 not initialized ({exc}). Run: pip install -r requirements.txt"
        ) from exc


def normalize_xtts_lang(locale: str) -> str:
    loc = (locale or "en-IN").lower()
    if loc.startswith("hi"):
        return "hi"
    # XTTS-v2 supports 'en' and 'hi' natively; romanized Telugu falls back cleanly to 'en'
    return "en"


class SynthesizeRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=1200)
    language: Optional[str] = Field(default="en-IN")
    speaker_wav_base64: str = Field(..., min_length=16)


class SynthesizeResponse(BaseModel):
    ok: bool = True
    engine: str = "xtts_v2"
    mime_type: str = "audio/wav"
    audio_base64: str


@app.get("/health")
def health():
    tts_installed = False
    cuda_available = False
    try:
        import torch
        import TTS  # noqa: F401

        tts_installed = True
        cuda_available = bool(torch.cuda.is_available())
    except Exception:
        tts_installed = False

    return {
        "ok": True,
        "service": "rasayani-voice-cloner",
        "model": MODEL_NAME,
        "tts_installed": tts_installed,
        "device": "cuda" if cuda_available else "cpu",
    }


@app.post("/synthesize", response_model=SynthesizeResponse)
def synthesize(req: SynthesizeRequest):
    try:
        speaker_bytes = base64.b64decode(req.speaker_wav_base64, validate=False)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid speaker_wav_base64: {exc}")

    if len(speaker_bytes) == 0 or len(speaker_bytes) > 10 * 1024 * 1024:
        raise HTTPException(
            status_code=400, detail="Reference speaker audio must be >0B and <=10MB."
        )

    try:
        tts = get_tts_engine()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    lang = normalize_xtts_lang(req.language or "en-IN")

    with tempfile.TemporaryDirectory(prefix="rd_voice_") as tmpdir:
        ref_path = os.path.join(tmpdir, "speaker_ref.wav")
        out_path = os.path.join(tmpdir, "synthesized.wav")
        with open(ref_path, "wb") as f:
            f.write(speaker_bytes)

        try:
            tts.tts_to_file(
                text=req.text.strip(),
                speaker_wav=ref_path,
                language=lang,
                file_path=out_path,
            )
            with open(out_path, "rb") as out_f:
                wav_bytes = out_f.read()
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"XTTS synthesis failed: {exc}")

    return SynthesizeResponse(
        audio_base64=base64.b64encode(wav_bytes).decode("ascii"),
    )
