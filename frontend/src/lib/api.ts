const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8000";

export interface PitchFrame {
  t: number;
  hz: number | null;
  confidence: number;
}

export interface ProcessSongResponse {
  song_id: string;
  duration_seconds: number;
  hop_seconds: number;
  instrumental_url: string;
  vocals_url: string;
  frames: PitchFrame[];
}

export async function processSong(file: File): Promise<ProcessSongResponse> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch(`${API_BASE}/api/songs/process`, {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    throw new Error(`Processing failed (${res.status}): ${await res.text()}`);
  }

  return res.json();
}

export function audioUrl(path: string): string {
  return `${API_BASE}${path}`;
}
