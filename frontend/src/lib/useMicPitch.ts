import { useCallback, useRef, useState } from "react";
import pitchProcessorUrl from "../worklets/pitch-processor.js?url";

export interface MicPitchSample {
  hz: number | null;
  confidence: number;
  rms: number;
}

export function useMicPitch() {
  const [sample, setSample] = useState<MicPitchSample>({ hz: null, confidence: 0, rms: 0 });
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nodeRef = useRef<AudioWorkletNode | null>(null);

  const start = useCallback(async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      streamRef.current = stream;

      const ctx = new AudioContext();
      audioCtxRef.current = ctx;
      await ctx.audioWorklet.addModule(pitchProcessorUrl);

      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, "pitch-processor");
      nodeRef.current = node;

      node.port.onmessage = (ev: MessageEvent<{ hz: number | null; confidence?: number; rms: number }>) => {
        setSample({ hz: ev.data.hz, confidence: ev.data.confidence ?? 0, rms: ev.data.rms });
      };

      source.connect(node);
      setActive(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const stop = useCallback(() => {
    nodeRef.current?.port.close();
    nodeRef.current?.disconnect();
    nodeRef.current = null;
    audioCtxRef.current?.close();
    audioCtxRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setActive(false);
    setSample({ hz: null, confidence: 0, rms: 0 });
  }, []);

  return { sample, active, error, start, stop };
}
