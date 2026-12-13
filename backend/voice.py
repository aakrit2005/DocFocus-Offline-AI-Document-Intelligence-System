"""Offline voice: speech-to-text (faster-whisper) and TTS (Kokoro or Piper)."""
from __future__ import annotations

import importlib.util
import io
import os
import tempfile
import threading
import wave
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

import config
from logging_config import logger

router = APIRouter(prefix="/api")
_lock = threading.Lock()        # guards lazy model loading
_stt_lock = threading.Lock()    # one transcription at a time
_whisper = None
_tts_engine = None
_tts_type = None

VOICES_DIR = config.VOICES_DIR


def _module_available(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


# ------------------------------------------------------------------ model discovery
def _kokoro_files():
    """(model, voices) if both exist and kokoro_onnx is installed, else None. Used by BOTH status and TTS."""
    if not _module_available("kokoro_onnx") or not VOICES_DIR.is_dir():
        return None
    env_model, env_voices = os.getenv("KOKORO_MODEL"), os.getenv("KOKORO_VOICES")
    models = [VOICES_DIR / env_model] if env_model else sorted(VOICES_DIR.glob("kokoro*.onnx"), reverse=True)
    models = [m for m in models if m.exists()]
    if not models:
        return None
    model = models[0]
    if env_voices:
        voices = [VOICES_DIR / env_voices]
    else:
        voices = sorted(VOICES_DIR.glob("voices*.bin")) + sorted(VOICES_DIR.glob("voices*.json"))
    voices = [v for v in voices if v.exists()]
    if not voices:
        return None
    is_v1 = "v1" in model.name
    voices.sort(key=lambda v: ("v1" in v.name) != is_v1)  # prefer the voices bundle matching the model version
    return model, voices[0]


def _piper_model():
    if not _module_available("piper") or not VOICES_DIR.is_dir():
        return None
    for p in sorted(VOICES_DIR.glob("*.onnx")):
        if p.name.startswith("kokoro"):
            continue
        if p.with_name(p.name + ".json").exists():
            return p
    return None


def _get_whisper():
    global _whisper
    with _lock:
        if _whisper is not None:
            return _whisper
        if not _module_available("faster_whisper"):
            raise HTTPException(503, "faster-whisper is not installed. Run: pip install faster-whisper")
        from faster_whisper import WhisperModel

        local_default = config.MODELS_DIR / "faster-whisper-base.en"
        model_name = os.environ.get("WHISPER_MODEL") or (str(local_default) if local_default.is_dir() else "base.en")
        device = os.environ.get("WHISPER_DEVICE", "cpu")
        try:
            _whisper = WhisperModel(
                model_name,
                device=device,
                compute_type="int8",
                local_files_only=os.environ.get("HF_HUB_OFFLINE") == "1",
            )
        except Exception as e:
            logger.error(f"Whisper load failed ({model_name}): {e}")
            raise HTTPException(
                503,
                "Whisper model not available offline. Put a faster-whisper model folder at "
                f"{local_default} or set WHISPER_MODEL to its path.",
            )
        return _whisper


def _get_tts():
    global _tts_engine, _tts_type
    with _lock:
        if _tts_engine is not None:
            return _tts_engine, _tts_type

        kok = _kokoro_files()
        if kok:
            try:
                from kokoro_onnx import Kokoro

                _tts_engine = Kokoro(str(kok[0]), str(kok[1]))
                _tts_type = "kokoro"
                return _tts_engine, _tts_type
            except Exception as e:
                logger.error(f"Kokoro failed to load ({kok[0].name} + {kok[1].name}): {e}")

        pip = _piper_model()
        if pip:
            try:
                from piper import PiperVoice

                _tts_engine = PiperVoice.load(str(pip))
                _tts_type = "piper"
                return _tts_engine, _tts_type
            except Exception as e:
                logger.error(f"Piper failed to load ({pip.name}): {e}")

        raise HTTPException(
            503,
            f"No working TTS engine. Put Kokoro (model + matching voices file) or a Piper voice (.onnx + .onnx.json) in {VOICES_DIR}.",
        )


# ------------------------------------------------------------------ routes
@router.get("/voice/status")
def voice_status():
    has_kokoro = _kokoro_files() is not None
    has_piper = _piper_model() is not None
    return {
        "stt": _module_available("faster_whisper"),
        "tts": has_kokoro or has_piper,
        "engine": "kokoro" if has_kokoro else ("piper" if has_piper else "none"),
    }


@router.post("/stt")
def speech_to_text(audio: UploadFile = File(...)):
    data = audio.file.read()
    if not data:
        raise HTTPException(422, "Empty audio file received")
    if len(data) > 25 * 1024 * 1024:
        raise HTTPException(413, "Audio file exceeds 25MB limit")

    model = _get_whisper()
    suffix = Path(audio.filename or "recording.webm").suffix or ".webm"

    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
        f.write(data)
        tmp_path = f.name

    try:
        with _stt_lock:
            segments, _ = model.transcribe(tmp_path, beam_size=1, vad_filter=True)
            text = " ".join(s.text.strip() for s in segments).strip()
    finally:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)

    return {"text": text}


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=8000)


@router.post("/tts")
def text_to_speech(req: TTSRequest):
    engine, engine_type = _get_tts()

    if engine_type == "kokoro":
        import soundfile as sf

        wanted = os.getenv("KOKORO_VOICE", "af_heart")
        try:
            available = list(engine.get_voices())
            if available and wanted not in available:
                logger.warning(f"Kokoro voice '{wanted}' not in this voices bundle; using '{available[0]}'")
                wanted = available[0]
        except Exception:
            pass
        samples, sample_rate = engine.create(req.text, voice=wanted, speed=1.0)
        buf = io.BytesIO()
        sf.write(buf, samples, sample_rate, format="WAV")
        return Response(buf.getvalue(), media_type="audio/wav")

    if engine_type == "piper":
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav:
            if hasattr(engine, "synthesize_wav"):
                engine.synthesize_wav(req.text, wav)
            else:
                engine.synthesize(req.text, wav)
        return Response(buf.getvalue(), media_type="audio/wav")

    raise HTTPException(503, "Unknown TTS engine")