"""FastAPI app exposing the separation + pitch-extraction pipeline.

For now this is a single synchronous endpoint: upload a song, get back a
pitch curve for its isolated vocal track. Processing takes ~30-40s for a
3-minute song on this GPU, which is tolerable synchronously for now; once the
frontend needs progress feedback we should move this to a background job with
a polling/websocket status endpoint instead of blocking the HTTP request.
"""

from __future__ import annotations

import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from typing_extensions import TypedDict

from singalong_backend.pipeline.pitch import extract_pitch_curve
from singalong_backend.pipeline.separation import build_separator, separate_vocals

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

# Populated at startup by the lifespan handler; avoids reloading Demucs
# weights on every request.
state: dict[str, object] = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    state["separator"] = build_separator(device=DEVICE)
    yield
    state.clear()


app = FastAPI(title="Singalong Pitch Training API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],  # Vite's default dev port
    allow_methods=["*"],
    allow_headers=["*"],
)


class PitchFrame(TypedDict):
    t: float
    hz: float | None
    confidence: float


class ProcessSongResponse(TypedDict):
    duration_seconds: float
    hop_seconds: float
    frames: list[PitchFrame]


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "device": DEVICE}


@app.post("/api/songs/process")
async def process_song(file: UploadFile) -> ProcessSongResponse:
    if not file.filename:
        raise HTTPException(400, "Missing filename")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        input_path = tmp_dir / file.filename
        with input_path.open("wb") as f:
            shutil.copyfileobj(file.file, f)

        separator = state["separator"]
        sep_result = separate_vocals(separator, input_path, tmp_dir)  # type: ignore[arg-type]

        vocals_np, sr = sf.read(str(sep_result.vocals_path), dtype="float32", always_2d=True)
        vocals_audio = torch.from_numpy(vocals_np.T)

        pitch_curve = extract_pitch_curve(vocals_audio, sr, device=DEVICE)

    frames: list[PitchFrame] = [
        {
            "t": round(float(t), 4),
            "hz": None if f != f else round(float(f), 2),  # f != f checks NaN
            "confidence": round(float(c), 4),
        }
        for t, f, c in zip(pitch_curve.times, pitch_curve.frequency_hz, pitch_curve.confidence)
    ]

    return {
        "duration_seconds": float(pitch_curve.times[-1]) if len(pitch_curve.times) else 0.0,
        "hop_seconds": float(pitch_curve.times[1] - pitch_curve.times[0]) if len(pitch_curve.times) > 1 else 0.0,
        "frames": frames,
    }
