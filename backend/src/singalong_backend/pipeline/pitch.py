"""Pitch curve extraction via torchcrepe.

CREPE is a CNN trained directly on pitch estimation; it's markedly more robust
than classic DSP trackers (autocorrelation, YIN) on audio that still carries
separation artifacts from Demucs, which is exactly what we're feeding it.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import torch
import torchcrepe

# torchcrepe's own operating sample rate. We resample to this regardless of
# the source file's rate, then report timestamps back in real seconds so the
# frontend doesn't need to know this detail.
CREPE_SAMPLE_RATE = 16000

# Human singing voice range, roughly E2-E6. Constraining the search range
# both speeds up inference and avoids octave errors outside plausible bounds.
FMIN_HZ = 65.0
FMAX_HZ = 1300.0

HOP_LENGTH = 160  # 10ms frames at 16kHz


@dataclass
class PitchCurve:
    times: np.ndarray  # seconds, shape (T,)
    frequency_hz: np.ndarray  # Hz, shape (T,); NaN where unvoiced
    confidence: np.ndarray  # 0-1 periodicity, shape (T,)


def extract_pitch_curve(
    audio: torch.Tensor,
    sample_rate: int,
    device: str | None = None,
    confidence_threshold: float = 0.5,
) -> PitchCurve:
    """Extract a time-aligned f0 curve from a mono or stereo waveform tensor.

    `audio` is expected as (channels, samples) float32, as returned by
    torchaudio/demucs loading utilities.
    """
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"

    if audio.dim() == 2 and audio.shape[0] > 1:
        audio = audio.mean(dim=0, keepdim=True)
    elif audio.dim() == 1:
        audio = audio.unsqueeze(0)

    if sample_rate != CREPE_SAMPLE_RATE:
        import torchaudio

        audio = torchaudio.functional.resample(audio, sample_rate, CREPE_SAMPLE_RATE)

    audio = audio.to(device)

    pitch, periodicity = torchcrepe.predict(
        audio,
        CREPE_SAMPLE_RATE,
        hop_length=HOP_LENGTH,
        fmin=FMIN_HZ,
        fmax=FMAX_HZ,
        model="full",
        batch_size=1024,
        device=device,
        return_periodicity=True,
    )

    # Median filtering smooths single-frame octave-jump errors; a 3-frame
    # window on periodicity likewise stops one noisy frame from flipping a
    # voiced note to "unvoiced" and back.
    periodicity = torchcrepe.filter.median(periodicity, 3)
    pitch = torchcrepe.filter.median(pitch, 3)

    pitch = pitch.squeeze(0).cpu().numpy()
    periodicity = periodicity.squeeze(0).cpu().numpy()

    frequency_hz = pitch.copy()
    frequency_hz[periodicity < confidence_threshold] = np.nan

    n_frames = pitch.shape[0]
    times = np.arange(n_frames) * (HOP_LENGTH / CREPE_SAMPLE_RATE)

    return PitchCurve(times=times, frequency_hz=frequency_hz, confidence=periodicity)
