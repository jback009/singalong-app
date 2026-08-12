"""Vocal separation via Demucs.

Demucs splits a mixed song into stems (drums, bass, other, vocals). We only
care about the vocals stem — that's what we'll run pitch extraction on,
since the instrumental track would otherwise confuse a pitch tracker.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import torch
from demucs.api import Separator, save_audio


@dataclass
class SeparationResult:
    vocals_path: Path
    instrumental_path: Path
    sample_rate: int


def build_separator(model: str = "htdemucs", device: str | None = None) -> Separator:
    """Load the Demucs model once. This is the expensive step (weight loading +
    moving to GPU), so callers that serve multiple requests should build one
    Separator at startup and reuse it, rather than calling this per-request.

    `model="htdemucs"` is Demucs' default hybrid transformer model — good quality
    at a reasonable speed. `htdemucs_ft` (fine-tuned) is more accurate but ~4x
    slower (it runs 4 sub-models and averages them); worth switching to later
    once the pipeline is validated, but overkill for a first end-to-end pass.
    """
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    return Separator(model=model, device=device)


def separate_vocals(separator: Separator, input_path: Path, output_dir: Path) -> SeparationResult:
    """Run an already-loaded Demucs separator on `input_path`, writing the
    isolated vocals stem and a summed instrumental (drums+bass+other) to
    `output_dir`. The instrumental is what the frontend plays back as the
    karaoke backing track; vocals are only used for pitch extraction.
    """
    output_dir.mkdir(parents=True, exist_ok=True)

    _origin, stems = separator.separate_audio_file(input_path)

    vocals = stems["vocals"]
    vocals_path = output_dir / "vocals.wav"
    save_audio(vocals, str(vocals_path), samplerate=separator.samplerate)

    instrumental = sum(tensor for name, tensor in stems.items() if name != "vocals")
    instrumental_path = output_dir / "instrumental.wav"
    save_audio(instrumental, str(instrumental_path), samplerate=separator.samplerate)

    return SeparationResult(
        vocals_path=vocals_path,
        instrumental_path=instrumental_path,
        sample_rate=separator.samplerate,
    )
