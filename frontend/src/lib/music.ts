// Shared Hz <-> note math. 12-TET, A4 = 440Hz — same convention the backend
// pitch curve was extracted with.

const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export interface NoteInfo {
  name: string;
  midiRounded: number;
  isC: boolean;
  cents: number; // signed deviation from the nearest semitone, -50..50
}

export function noteInfoForMidi(midi: number): NoteInfo {
  const rounded = Math.round(midi);
  const octave = Math.floor(rounded / 12) - 1;
  const pitchClass = ((rounded % 12) + 12) % 12;
  return {
    name: NOTE_NAMES[pitchClass] + octave,
    midiRounded: rounded,
    isC: pitchClass === 0,
    cents: Math.round((midi - rounded) * 100),
  };
}

export type Intonation = "flat" | "sharp" | "in-tune";

export function intonationForCents(cents: number, tolerance = 8): Intonation {
  if (cents > tolerance) return "sharp";
  if (cents < -tolerance) return "flat";
  return "in-tune";
}
