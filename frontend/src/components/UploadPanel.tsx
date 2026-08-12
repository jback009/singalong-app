import { useRef, useState } from "react";
import { processSong, type ProcessSongResponse } from "../lib/api";

interface Props {
  onProcessed: (song: ProcessSongResponse, fileName: string) => void;
}

export function UploadPanel({ onProcessed }: Props) {
  const [status, setStatus] = useState<"idle" | "processing" | "error">("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    setStatus("processing");
    setErrorMessage("");
    try {
      const result = await processSong(file);
      onProcessed(result, file.name);
      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="upload-panel">
      <p className="upload-title">Load a song</p>
      <p className="upload-hint">
        Separates vocals from instrumental and extracts a reference pitch curve. Takes 10&ndash;40s the
        first time; instant on repeat uploads of the same file.
      </p>
      <div className="upload-row">
        <button
          className="btn btn-primary"
          disabled={status === "processing"}
          onClick={() => inputRef.current?.click()}
        >
          {status === "processing" ? "Processing…" : "Choose audio file"}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
            e.target.value = "";
          }}
        />
      </div>
      {status === "error" && <p className="upload-error">{errorMessage}</p>}
    </div>
  );
}
