"""
KITT Voice Server — F5-TTS with voice cloning.

Speaks coaching messages in a cloned KITT voice using F5-TTS flow matching.
POST /speak { "text": "..." } → audio/wav

Usage:
  python3 scripts/kitt-voice-server.py

Runs on port 8400 by default.
"""

import io
import os
import logging
from pathlib import Path

import torch
import soundfile as sf

from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO, format="[kitt-voice] %(message)s")
logger = logging.getLogger("kitt-voice")

app = FastAPI(title="KITT Voice Server")

# ─── Config ──────────────────────────────────────────
VOICE_SAMPLES_DIR = Path(__file__).parent.parent / "assets" / "kitt-voice"
PORT = int(os.environ.get("KITT_VOICE_PORT", "8400"))
DEVICE = "mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu"

# Reference text matching the first 10s of kitt-ref-10s.wav (fish.audio KITT coaching clip).
# F5-TTS needs ref_text aligned with ref_audio for faithful voice cloning.
REF_TEXT = (
    "Good morning Arturo. You have six meetings today, totaling four hours. "
    "Your heaviest block is ten thirty to noon. I recommend blocking focus time "
    "this afternoon."
)
# Preferred reference file — trimmed to 10s to avoid F5-TTS's 12s internal clipping
PREFERRED_REF = "kitt-ref-10s.wav"

# ─── Model loading (lazy) ────────────────────────────
_model = None

def get_model():
    global _model
    if _model is None:
        logger.info(f"Loading F5-TTS on {DEVICE}...")
        from f5_tts.api import F5TTS
        _model = F5TTS(device=DEVICE)
        logger.info("F5-TTS loaded.")
    return _model


def get_best_sample() -> Path:
    """Pick the best voice sample for reference.

    Uses the pre-trimmed 10s reference file to avoid F5-TTS's
    internal 12s clipping, which causes ref_text/audio misalignment.
    """
    preferred = VOICE_SAMPLES_DIR / PREFERRED_REF
    if preferred.exists():
        return preferred

    samples = list(VOICE_SAMPLES_DIR.glob("*.mp3")) + list(VOICE_SAMPLES_DIR.glob("*.wav"))
    if not samples:
        raise FileNotFoundError(f"No voice samples found in {VOICE_SAMPLES_DIR}")

    ranked = sorted(samples, key=lambda p: p.stat().st_size, reverse=True)
    return ranked[0]


# ─── Endpoints ───────────────────────────────────────

class SpeakRequest(BaseModel):
    text: str
    sample_path: str | None = None


@app.get("/health")
async def health():
    samples = list(VOICE_SAMPLES_DIR.glob("*.mp3")) + list(VOICE_SAMPLES_DIR.glob("*.wav"))
    return {
        "status": "ok",
        "engine": "f5-tts",
        "device": DEVICE,
        "samples": len(samples),
        "model_loaded": _model is not None,
    }


@app.post("/speak")
async def speak(req: SpeakRequest):
    if not req.text.strip():
        raise HTTPException(status_code=400, detail="text is required")

    try:
        model = get_model()

        # Pick voice sample
        if req.sample_path:
            sample = Path(req.sample_path)
            if not sample.exists():
                raise HTTPException(status_code=400, detail=f"Sample not found: {req.sample_path}")
        else:
            sample = get_best_sample()

        logger.info(f"Speaking: '{req.text[:80]}...' (sample: {sample.name})")

        # Generate speech via F5-TTS flow matching
        wav, sr, _ = model.infer(
            ref_file=str(sample),
            ref_text=REF_TEXT,
            gen_text=req.text.strip(),
            nfe_step=32,
            speed=1.0,
        )

        # Convert numpy array to torch tensor for processing
        wav_tensor = torch.from_numpy(wav).unsqueeze(0).float()

        # Normalize volume to ~90% peak
        peak = wav_tensor.abs().max()
        if peak > 0:
            wav_tensor = wav_tensor * (0.9 / peak)

        # Serialize with soundfile because torchaudio's encoder path is flaky
        # with in-memory buffers on this local setup.
        wav_clamped = torch.clamp(wav_tensor, -1.0, 1.0).squeeze(0).cpu().numpy()
        buffer = io.BytesIO()
        sf.write(buffer, wav_clamped, sr, format="WAV", subtype="PCM_16")
        buffer.seek(0)

        return StreamingResponse(
            buffer,
            media_type="audio/wav",
            headers={"Content-Disposition": "inline; filename=kitt-speech.wav"},
        )

    except Exception as e:
        logger.error(f"TTS failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


if __name__ == "__main__":
    import uvicorn
    logger.info(f"Starting KITT Voice Server on port {PORT} (device: {DEVICE})")
    logger.info(f"Voice samples: {VOICE_SAMPLES_DIR}")
    logger.info(f"Engine: F5-TTS (flow matching)")
    uvicorn.run(app, host="0.0.0.0", port=PORT, log_level="info")
