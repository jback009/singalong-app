# Singalong — Karaoke Pitch Trainer

Sing along to a song and see, in real time, whether you're sharp or flat against
the original vocal melody.

## How it works

1. You upload a song (mp3/wav/etc).
2. The backend runs it through **Demucs** to separate vocals from the
   instrumental, then runs **torchcrepe** on the isolated vocals to extract a
   reference pitch curve (frequency over time).
3. The frontend plays back the instrumental (so you can sing without the
   original vocal competing with you) and draws the reference pitch curve as a
   scrolling piano-roll.
4. Your mic audio is analyzed live in the browser (autocorrelation pitch
   detection), and your pitch is compared against the reference curve at the
   current playback position — surfaced as a note name, Hz, and a cents
   (sharp/flat) readout.

The "Vocals" tab lets you listen to the original isolated vocal performance to
learn the melody; the sharp/flat comparison always scores you against the
reference pitch curve regardless of which track is playing back.

## Tech stack

**Backend** — `backend/`
- **Python 3.11**, managed with [uv](https://docs.astral.sh/uv/) (pinned via
  `uv python install`, independent of whatever Python version the host OS
  ships — this project started on a machine with Python 3.14 preinstalled,
  which is too new for the PyTorch/Demucs/numba ecosystem)
- **FastAPI** + **uvicorn** — HTTP API
- **[Demucs](https://github.com/facebookresearch/demucs)** (`htdemucs` model)
  — vocal/instrumental separation
- **[torchcrepe](https://github.com/maxrmorrison/torchcrepe)** — CNN-based
  pitch tracking (CREPE, ported to PyTorch), run on the isolated vocal stem
- **PyTorch** (CUDA 12.8 build) — runs Demucs and torchcrepe on GPU when
  available
- **soundfile** — audio I/O

**Frontend** — `frontend/`
- **React 19** + **TypeScript**, built with **Vite**
- **Web Audio API** — `AudioWorklet` running a real-time autocorrelation
  pitch detector on mic input, entirely in-browser (no server round trip for
  live pitch)
- Plain **SVG** for the pitch visualization (no charting library) and plain
  CSS (no UI framework)

**Tooling**
- **uv** — Python dependency/version management
- **npm** — Node dependency management (Node 22)
- **git** + **GitHub** (`jback009/singalong-app`, public)

## Architecture

```
song file (upload)
      │
      ▼
POST /api/songs/process  ──►  Demucs separation ──► vocals.wav, instrumental.wav
      │                              │
      │                              ▼
      │                       torchcrepe pitch extraction
      │                              │
      ▼                              ▼
   song_id  ◄──────────────  pitch curve (10ms-resolution frames: t, hz, confidence)
      │
      ▼
results persisted to backend/output/songs/{song_id}/
(cached by content hash — re-uploading the same file skips reprocessing)
      │
      ▼
GET /audio/{song_id}/instrumental.wav  ──►  <audio> playback in browser
GET /audio/{song_id}/vocals.wav        ──►  <audio> playback in browser
pitch curve JSON                       ──►  scrolling reference chart

                    mic input (getUserMedia)
                          │
                          ▼
              AudioWorklet: autocorrelation pitch detection
                          │
                          ▼
         compared live against reference curve at current
         playback time → note / Hz / cents sharp-flat readout
```

## Current status

Done:
- Backend pipeline (separation + pitch extraction) validated end-to-end on a
  test song, both as a standalone script and through the live API
- Result caching (by uploaded file content hash) so re-processing the same
  song is instant after the first run
- Frontend: upload flow, instrumental/vocals playback with track switching,
  scrolling piano-roll pitch chart, live mic pitch detection, real-time
  sharp/flat comparison

Not yet done:
- Processing is still a **synchronous** HTTP request (10-40s for a 3-minute
  song on first run) — fine for local dev, but will need to move to a
  background job with progress feedback before this is a real product
- No automated browser test coverage yet (manual testing only so far)
- No deployment/production setup

## Running it locally

**Backend** (from `backend/`):
```bash
uv run uvicorn singalong_backend.api.main:app --port 8000
```

**Frontend** (from `frontend/`):
```bash
npm run dev
```
Then open the printed local URL (default `http://localhost:5173`).

The frontend expects the backend at `http://localhost:8000` (override with a
`VITE_API_BASE` env var if needed).
