import { useState } from "react";
import type { ProcessSongResponse } from "./lib/api";
import { UploadPanel } from "./components/UploadPanel";
import { PitchStage } from "./components/PitchStage";
import "./app.css";

function App() {
  const [song, setSong] = useState<ProcessSongResponse | null>(null);
  const [songName, setSongName] = useState("");

  return (
    <div className="page">
      <header className="app-header">
        <p className="eyebrow">Singalong</p>
        <h1>Pitch Trainer</h1>
        <p className="sub">
          Load a song, sing along, and see whether you're sharp or flat against the extracted
          melody in real time.
        </p>
      </header>

      <UploadPanel onProcessed={(result, name) => { setSong(result); setSongName(name); }} />

      {song && <PitchStage song={song} songName={songName} />}
    </div>
  );
}

export default App;
