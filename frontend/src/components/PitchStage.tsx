import { useEffect, useRef, useState } from "react";
import type { ProcessSongResponse } from "../lib/api";
import { audioUrl } from "../lib/api";
import { hzToMidi, noteInfoForMidi, intonationForCents } from "../lib/music";
import { useMicPitch } from "../lib/useMicPitch";

interface Props {
  song: ProcessSongResponse;
  songName: string;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const W = 900;
const H = 300;
const PAD_L = 44;
const PAD_R = 12;
const PAD_T = 10;
const PAD_B = 10;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;
const WINDOW_SECONDS = 6; // visible time span; playhead sits at the center

// How long a live-mic sample stays visible on the trail before aging out.
const LIVE_TRAIL_SECONDS = WINDOW_SECONDS / 2 + 0.5;

function fmtTime(s: number): string {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

export function PitchStage({ song, songName }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const gridGroupRef = useRef<SVGGElement>(null);
  const refPathGroupRef = useRef<SVGGElement>(null);
  const livePathRef = useRef<SVGPathElement>(null);
  const playheadDotRef = useRef<SVGCircleElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [displayTime, setDisplayTime] = useState(0);
  const [duration] = useState(song.duration_seconds);
  const [track, setTrack] = useState<"instrumental" | "vocals">("instrumental");
  const [readout, setReadout] = useState<{ note: string; hz: number | null; cents: number | null }>({
    note: "—",
    hz: null,
    cents: null,
  });

  const { sample: micSample, active: micActive, error: micError, start: startMic, stop: stopMic } = useMicPitch();

  // Rolling buffer of recent live-mic samples, timestamped against the song's
  // own clock (audio.currentTime), so they plot on the same axis as the
  // reference curve regardless of any mic/output latency.
  const liveHistory = useRef<{ t: number; hz: number }[]>([]);

  // --- static domain + gridlines, computed once from the full reference curve ---
  const domain = useRef<{ minMidi: number; maxMidi: number } | null>(null);
  if (domain.current === null) {
    let minMidi = Infinity;
    let maxMidi = -Infinity;
    for (const f of song.frames) {
      if (f.hz == null) continue;
      const m = hzToMidi(f.hz);
      if (m < minMidi) minMidi = m;
      if (m > maxMidi) maxMidi = m;
    }
    if (!Number.isFinite(minMidi)) {
      minMidi = 55;
      maxMidi = 75;
    }
    domain.current = { minMidi: Math.floor(minMidi) - 1.5, maxMidi: Math.ceil(maxMidi) + 1.5 };
  }
  const { minMidi, maxMidi } = domain.current;

  function yForMidi(m: number): number {
    return PAD_T + (1 - (m - minMidi) / (maxMidi - minMidi)) * PLOT_H;
  }

  // x maps a song-time offset from the current playhead into plot space,
  // with the playhead fixed at the horizontal center.
  function xForOffset(offsetSeconds: number): number {
    return PAD_L + PLOT_W / 2 + (offsetSeconds / WINDOW_SECONDS) * PLOT_W;
  }

  // --- draw static note gridlines once ---
  useEffect(() => {
    const g = gridGroupRef.current;
    if (!g) return;
    g.innerHTML = "";
    for (let m = Math.ceil(minMidi); m <= Math.floor(maxMidi); m++) {
      const info = noteInfoForMidi(m);
      const y = yForMidi(m);
      const line = document.createElementNS(SVG_NS, "line");
      line.setAttribute("x1", String(PAD_L));
      line.setAttribute("x2", String(W - PAD_R));
      line.setAttribute("y1", String(y));
      line.setAttribute("y2", String(y));
      line.setAttribute("class", "grid-line" + (info.isC ? " octave" : ""));
      g.appendChild(line);

      if (info.isC) {
        const label = document.createElementNS(SVG_NS, "text");
        label.setAttribute("x", String(PAD_L - 6));
        label.setAttribute("y", String(y + 3));
        label.setAttribute("text-anchor", "end");
        label.setAttribute("class", "note-label octave");
        label.textContent = info.name;
        g.appendChild(label);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minMidi, maxMidi]);

  // --- binary search helper into the (time-sorted) frame array ---
  function frameIndexAt(t: number): number {
    const frames = song.frames;
    let lo = 0;
    let hi = frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // --- main render loop: redraw the scrolling window every frame ---
  useEffect(() => {
    let raf = 0;

    function draw() {
      const audio = audioRef.current;
      const t = audio ? audio.currentTime : 0;
      setDisplayTime(t);

      // reference curve: segments within [t - W/2, t + W/2], split on gaps,
      // opacity by confidence, same technique as the pipeline preview.
      const refGroup = refPathGroupRef.current;
      if (refGroup) {
        refGroup.innerHTML = "";
        const startT = t - WINDOW_SECONDS / 2;
        const endT = t + WINDOW_SECONDS / 2;
        let i = Math.max(0, frameIndexAt(startT) - 1);
        let seg: { x: number; y: number; c: number }[] = [];
        const flush = () => {
          if (seg.length > 1) {
            const meanConf = seg.reduce((a, p) => a + p.c, 0) / seg.length;
            const d = seg.map((p, idx) => (idx === 0 ? "M" : "L") + p.x.toFixed(2) + "," + p.y.toFixed(2)).join(" ");
            const path = document.createElementNS(SVG_NS, "path");
            path.setAttribute("d", d);
            path.setAttribute("class", "pitch-seg ref-seg");
            path.setAttribute("opacity", (0.35 + 0.65 * meanConf).toFixed(2));
            refGroup.appendChild(path);
          }
          seg = [];
        };
        while (i < song.frames.length && song.frames[i].t <= endT) {
          const f = song.frames[i];
          if (f.hz == null) {
            flush();
          } else {
            seg.push({ x: xForOffset(f.t - t), y: yForMidi(hzToMidi(f.hz)), c: f.confidence });
          }
          i++;
        }
        flush();
      }

      // live mic trail
      if (micSample.hz != null) {
        liveHistory.current.push({ t, hz: micSample.hz });
      }
      const cutoff = t - LIVE_TRAIL_SECONDS;
      while (liveHistory.current.length && liveHistory.current[0].t < cutoff) {
        liveHistory.current.shift();
      }
      if (livePathRef.current) {
        const pts = liveHistory.current.filter((p) => Math.abs(p.t - t) <= WINDOW_SECONDS / 2);
        if (pts.length > 1) {
          const d = pts
            .map((p, idx) => (idx === 0 ? "M" : "L") + xForOffset(p.t - t).toFixed(2) + "," + yForMidi(hzToMidi(p.hz)).toFixed(2))
            .join(" ");
          livePathRef.current.setAttribute("d", d);
          livePathRef.current.style.opacity = "1";
        } else {
          livePathRef.current.style.opacity = "0";
        }
      }

      // reference readout at the playhead
      const idx = Math.min(song.frames.length - 1, frameIndexAt(t));
      const refFrame = song.frames[idx];
      if (refFrame && refFrame.hz != null) {
        const m = hzToMidi(refFrame.hz);
        const info = noteInfoForMidi(m);
        setReadout({ note: info.name, hz: refFrame.hz, cents: null });
        if (playheadDotRef.current) {
          playheadDotRef.current.setAttribute("cy", String(yForMidi(m)));
          playheadDotRef.current.style.opacity = "1";
        }
      } else {
        setReadout({ note: "—", hz: null, cents: null });
        if (playheadDotRef.current) playheadDotRef.current.style.opacity = "0";
      }

      raf = requestAnimationFrame(draw);
    }

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [micSample, song]);

  // --- cents deviation between live mic and reference at the playhead ---
  let liveCentsLabel = "—";
  let liveIntonationClass = "";
  if (micSample.hz != null && readout.hz != null) {
    const liveMidi = hzToMidi(micSample.hz);
    const refMidi = hzToMidi(readout.hz);
    const centsOff = Math.round((liveMidi - refMidi) * 100);
    const intonation = intonationForCents(centsOff);
    liveIntonationClass = intonation;
    liveCentsLabel =
      intonation === "in-tune"
        ? `${centsOff > 0 ? "+" : ""}${centsOff}¢ · in tune`
        : `${centsOff > 0 ? "+" : ""}${centsOff}¢ · ${intonation}`;
  }

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play();
    else audio.pause();
  }

  function handleScrub(e: React.ChangeEvent<HTMLInputElement>) {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = (Number(e.target.value) / 1000) * duration;
  }

  // Switching tracks swaps the <audio> src, which normally resets playback
  // to 0 — restore the position (and resume playing, if it was) so scrubbing
  // between "sing along" and "hear the melody" doesn't lose your place.
  function switchTrack(next: "instrumental" | "vocals") {
    if (next === track) return;
    const audio = audioRef.current;
    const resumeAt = audio?.currentTime ?? 0;
    const wasPlaying = audio ? !audio.paused : false;
    setTrack(next);
    requestAnimationFrame(() => {
      const el = audioRef.current;
      if (!el) return;
      const onReady = () => {
        el.currentTime = resumeAt;
        if (wasPlaying) el.play();
        el.removeEventListener("loadedmetadata", onReady);
      };
      el.addEventListener("loadedmetadata", onReady);
    });
  }

  return (
    <div className="stage">
      <div className="stage-header">
        <div>
          <p className="eyebrow">Now loaded</p>
          <h2 className="song-name">{songName}</h2>
        </div>
        <button
          className={"btn " + (micActive ? "btn-live-on" : "btn-live-off")}
          onClick={() => (micActive ? stopMic() : startMic())}
        >
          {micActive ? "● Mic on" : "Enable mic"}
        </button>
      </div>
      {micError && <p className="upload-error">Mic error: {micError}</p>}

      <div className="track-switch" role="group" aria-label="Playback track">
        <button
          className={"track-btn" + (track === "instrumental" ? " active" : "")}
          onClick={() => switchTrack("instrumental")}
        >
          Instrumental
        </button>
        <button
          className={"track-btn" + (track === "vocals" ? " active" : "")}
          onClick={() => switchTrack("vocals")}
        >
          Vocals (reference)
        </button>
      </div>

      <div className="transport">
        <button className="play-btn" onClick={togglePlay} aria-label={isPlaying ? "Pause" : "Play"}>
          {isPlaying ? (
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M3 1.5h3.5v13H3v-13zM9.5 1.5H13v13H9.5v-13z" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M3 1.5v13l11-6.5-11-6.5z" />
            </svg>
          )}
        </button>
        <input
          type="range"
          min={0}
          max={1000}
          value={duration ? Math.round((displayTime / duration) * 1000) : 0}
          onChange={handleScrub}
        />
        <span className="time">
          {fmtTime(displayTime)} / {fmtTime(duration)}
        </span>
      </div>

      <div className="chart-area">
        <svg ref={svgRef} className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          <g ref={gridGroupRef} />
          <g ref={refPathGroupRef} />
          <path ref={livePathRef} className="pitch-seg live-seg" d="" />
          <line className="playhead" x1={PAD_L + PLOT_W / 2} x2={PAD_L + PLOT_W / 2} y1={PAD_T} y2={H - PAD_B} />
          <circle ref={playheadDotRef} className="playhead-dot" r="5" cx={PAD_L + PLOT_W / 2} cy="-10" />
        </svg>
      </div>

      <div className="readout">
        <div className="stat">
          <span className="label">Reference note</span>
          <span className="value">{readout.note}</span>
        </div>
        <div className="stat">
          <span className="label">Reference Hz</span>
          <span className="value dim">{readout.hz != null ? readout.hz.toFixed(1) : "—"}</span>
        </div>
        <div className="stat">
          <span className="label">Your Hz</span>
          <span className="value dim">{micSample.hz != null ? micSample.hz.toFixed(1) : "—"}</span>
        </div>
        <div className="stat">
          <span className="label">Deviation</span>
          <span className={"value " + liveIntonationClass}>{liveCentsLabel}</span>
        </div>
      </div>

      <audio
        ref={audioRef}
        src={audioUrl(track === "instrumental" ? song.instrumental_url : song.vocals_url)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
      />
    </div>
  );
}
