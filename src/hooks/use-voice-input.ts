import { useCallback, useRef, useState } from "react";
import { getApiUrl } from "@/lib/api";

export type VoiceState = "idle" | "recording" | "transcribing";

async function transcribe(blob: Blob): Promise<string> {
  const body = new FormData();
  body.append("audio", blob, "speech.webm");
  const res = await fetch(`${getApiUrl()}/api/stt`, { method: "POST", body });
  if (!res.ok) {
    let detail = `Speech recognition failed (${res.status})`;
    try {
      const d = (await res.json()) as { detail?: string };
      if (d.detail) detail = d.detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }
  const d = (await res.json()) as { text?: string };
  return (d.text ?? "").trim();
}

export function useVoiceInput(
  onText: (text: string) => void,
  onError: (msg: string) => void,
  options?: {
    silenceMs?: number; // silence duration before auto-stop (default: 1300ms)
    speechThreshold?: number; // RMS energy threshold (default: 0.022)
  }
) {
  const [state, setState] = useState<VoiceState>("idle");
  const rec = useRef<MediaRecorder | null>(null);
  const cleanupVad = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    if (cleanupVad.current) {
      cleanupVad.current();
      cleanupVad.current = null;
    }
    if (rec.current && rec.current.state === "recording") {
      rec.current.stop();
    }
  }, []);

  const start = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const chunks: Blob[] = [];
      const r = new MediaRecorder(stream);
      rec.current = r;

      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = async () => {
        if (cleanupVad.current) {
          cleanupVad.current();
          cleanupVad.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        setState("transcribing");
        try {
          const blob = new Blob(chunks, { type: r.mimeType || "audio/webm" });
          const text = await transcribe(blob);
          if (text) onText(text);
          else onError("Didn't catch that — try speaking a bit louder.");
        } catch (e) {
          onError(e instanceof Error ? e.message : "Speech recognition failed");
        } finally {
          setState("idle");
        }
      };

      // Silence detection setup (Web Audio API)
      const silenceMs = options?.silenceMs ?? 1300;
      const threshold = options?.speechThreshold ?? 0.022;

      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);

      const buf = new Float32Array(analyser.fftSize);
      let rafId = 0;
      let hasSpoken = false;
      let loudFrames = 0;
      let lastLoudTime = 0;
      const startTime = performance.now();

      const vadLoop = () => {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = buf[i] ?? 0;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / buf.length);
        const now = performance.now();

        if (rms > threshold) {
          loudFrames++;
          lastLoudTime = now;
          if (loudFrames >= 3) {
            hasSpoken = true;
          }
        } else {
          loudFrames = 0;
          // Auto-stop when user stops speaking after saying something
          if (hasSpoken && lastLoudTime > 0 && now - lastLoudTime > silenceMs) {
            stop();
            return;
          }
          // Timeout if mic was clicked but no speech occurred for 8 seconds
          if (!hasSpoken && now - startTime > 8000) {
            stop();
            return;
          }
        }
        rafId = requestAnimationFrame(vadLoop);
      };

      cleanupVad.current = () => {
        cancelAnimationFrame(rafId);
        try {
          source.disconnect();
          analyser.disconnect();
          void audioCtx.close();
        } catch {
          /* ignore */
        }
      };

      r.start();
      setState("recording");
      rafId = requestAnimationFrame(vadLoop);
    } catch {
      onError("Microphone not available or permission denied");
    }
  }, [onText, onError, stop, options?.silenceMs, options?.speechThreshold]);

  return { state, start, stop };
}
