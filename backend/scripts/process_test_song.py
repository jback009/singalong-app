"""End-to-end pipeline smoke test: separate vocals, extract pitch, save outputs.

Run with: uv run python scripts/process_test_song.py
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import soundfile as sf
import torch

from singalong_backend.pipeline.pitch import extract_pitch_curve
from singalong_backend.pipeline.separation import build_separator, separate_vocals

BACKEND_DIR = Path(__file__).resolve().parent.parent
INPUT_SONG = BACKEND_DIR / "test_audio" / "happy_avanti.mp3"
OUTPUT_DIR = BACKEND_DIR / "output"


def main() -> None:
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"Device: {device}")
    if device == "cuda":
        print(f"GPU: {torch.cuda.get_device_name(0)}")

    print(f"\n[1/2] Separating vocals from {INPUT_SONG.name} ...")
    t0 = time.time()
    separator = build_separator(device=device)
    sep_result = separate_vocals(separator, INPUT_SONG, OUTPUT_DIR)
    print(f"  done in {time.time() - t0:.1f}s -> {sep_result.vocals_path}, {sep_result.instrumental_path}")

    print("\n[2/2] Extracting pitch curve from isolated vocals ...")
    t0 = time.time()
    vocals_np, sr = sf.read(str(sep_result.vocals_path), dtype="float32", always_2d=True)
    vocals_audio = torch.from_numpy(vocals_np.T)  # (frames, channels) -> (channels, frames)
    pitch_curve = extract_pitch_curve(vocals_audio, sr, device=device)
    print(f"  done in {time.time() - t0:.1f}s")

    voiced_mask = ~torch.isnan(torch.from_numpy(pitch_curve.frequency_hz))
    voiced_pct = 100 * voiced_mask.float().mean().item()
    voiced_freqs = pitch_curve.frequency_hz[~torch.isnan(torch.from_numpy(pitch_curve.frequency_hz)).numpy()]

    print(f"\nTotal frames: {len(pitch_curve.times)}")
    print(f"Voiced frames: {voiced_pct:.1f}%")
    if len(voiced_freqs) > 0:
        print(f"Pitch range (voiced): {voiced_freqs.min():.1f}Hz - {voiced_freqs.max():.1f}Hz")

    out_path = OUTPUT_DIR / "happy_avanti_pitch.json"
    payload = {
        "source_file": INPUT_SONG.name,
        "vocals_file": sep_result.vocals_path.name,
        "hop_seconds": float(pitch_curve.times[1] - pitch_curve.times[0]) if len(pitch_curve.times) > 1 else None,
        "frames": [
            {
                "t": round(float(t), 4),
                "hz": None if (f != f) else round(float(f), 2),  # f != f checks NaN
                "confidence": round(float(c), 4),
            }
            for t, f, c in zip(pitch_curve.times, pitch_curve.frequency_hz, pitch_curve.confidence)
        ],
    }
    out_path.write_text(json.dumps(payload))
    print(f"\nWrote pitch curve JSON: {out_path} ({out_path.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
