"""FastAPI app exposing the separation + pitch-extraction pipeline.

Processing takes ~10-40s for a 3-minute song on this GPU, so results are
persisted to disk keyed by a hash of the uploaded file's content: re-uploading
the same song is instant on the second request instead of reprocessing. Once
the frontend needs progress feedback for the (still synchronous) first-time
processing, this should move to a background job with a polling/websocket
status endpoint instead of blocking the HTTP request.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import soundfile as sf
import torch
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from typing_extensions import TypedDict

from singalong_backend.pipeline.pitch import extract_pitch_curve
from singalong_backend.pipeline.separation import build_separator, separate_vocals

DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent.parent
OUTPUT_ROOT = BACKEND_DIR / "output" / "songs"
OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)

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

app.mount("/audio", StaticFiles(directory=OUTPUT_ROOT), name="audio")


class PitchFrame(TypedDict):
    t: float
    hz: float | None
    confidence: float


class ProcessSongResponse(TypedDict):
    song_id: str
    duration_seconds: float
    hop_seconds: float
    instrumental_url: str
    vocals_url: str
    frames: list[PitchFrame]


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "device": DEVICE}


def _pitch_curve_to_frames(pitch_curve) -> list[PitchFrame]:
    return [
        {
            "t": round(float(t), 4),
            "hz": None if f != f else round(float(f), 2),  # f != f checks NaN
            "confidence": round(float(c), 4),
        }
        for t, f, c in zip(pitch_curve.times, pitch_curve.frequency_hz, pitch_curve.confidence)
    ]


@app.post("/api/songs/process")
async def process_song(file: UploadFile) -> ProcessSongResponse:
    if not file.filename:
        raise HTTPException(400, "Missing filename")

    content = await file.read()
    song_id = hashlib.sha256(content).hexdigest()[:16]
    song_dir = OUTPUT_ROOT / song_id
    pitch_json_path = song_dir / "pitch.json"

    if pitch_json_path.exists():
        cached: dict[str, Any] = json.loads(pitch_json_path.read_text())
        return {
            "song_id": song_id,
            "duration_seconds": cached["duration_seconds"],
            "hop_seconds": cached["hop_seconds"],
            "instrumental_url": f"/audio/{song_id}/instrumental.wav",
            "vocals_url": f"/audio/{song_id}/vocals.wav",
            "frames": cached["frames"],
        }

    with tempfile.TemporaryDirectory() as tmp:
        input_path = Path(tmp) / file.filename
        input_path.write_bytes(content)

        separator = state["separator"]
        sep_result = separate_vocals(separator, input_path, song_dir)  # type: ignore[arg-type]

        vocals_np, sr = sf.read(str(sep_result.vocals_path), dtype="float32", always_2d=True)
        vocals_audio = torch.from_numpy(vocals_np.T)

        pitch_curve = extract_pitch_curve(vocals_audio, sr, device=DEVICE)

    frames = _pitch_curve_to_frames(pitch_curve)
    duration_seconds = float(pitch_curve.times[-1]) if len(pitch_curve.times) else 0.0
    hop_seconds = float(pitch_curve.times[1] - pitch_curve.times[0]) if len(pitch_curve.times) > 1 else 0.0

    pitch_json_path.write_text(
        json.dumps({"duration_seconds": duration_seconds, "hop_seconds": hop_seconds, "frames": frames})
    )

    return {
        "song_id": song_id,
        "duration_seconds": duration_seconds,
        "hop_seconds": hop_seconds,
        "instrumental_url": f"/audio/{song_id}/instrumental.wav",
        "vocals_url": f"/audio/{song_id}/vocals.wav",
        "frames": frames,
    }
