// Text-to-speech: natural Piper voice from the local backend, falling back
// to the operating system voice (Web Speech API) when unavailable.
import { getApiUrl } from "@/lib/api";

export const TTS_EVENT = "odi:tts-changed";
let currentId: string | null = null;
let audio: HTMLAudioElement | null = null;
let audioUrl: string | null = null;
let token = 0;

export function ttsSupported() {
  return typeof window !== "undefined" && ("speechSynthesis" in window || "Audio" in window);
}

export function speakingId() {
  return currentId;
}

function setCurrent(id: string | null) {
  currentId = id;
  window.dispatchEvent(new Event(TTS_EVENT));
}

export function markdownToSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " Code example omitted. ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\d+(,\s*\d+)*\]/g, "")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/[*_~]+/g, "")
    .replace(/^-{3,}$/gm, "")
    .replace(/\n{2,}/g, ". ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanupAudio() {
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio = null;
  }
  if (audioUrl) {
    URL.revokeObjectURL(audioUrl);
    audioUrl = null;
  }
}

export function stopSpeaking() {
  if (typeof window === "undefined") return;
  token++;
  cleanupAudio();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  setCurrent(null);
}

function speakBrowser(id: string, text: string) {
  if (!("speechSynthesis" in window)) return setCurrent(null);
  const parts = text.match(/[^.!?]+[.!?]*/g)?.reduce<string[]>((acc, s) => {
    const last = acc[acc.length - 1];
    if (last && last.length + s.length < 200) acc[acc.length - 1] = last + s;
    else acc.push(s);
    return acc;
  }, []) ?? [text];
  parts.forEach((part, i) => {
    const u = new SpeechSynthesisUtterance(part.trim());
    if (i === parts.length - 1) u.onend = () => currentId === id && setCurrent(null);
    u.onerror = () => currentId === id && setCurrent(null);
    window.speechSynthesis.speak(u);
  });
}

export async function speak(id: string, markdown: string) {
  if (!ttsSupported()) return;
  stopSpeaking();
  const text = markdownToSpeech(markdown);
  if (!text) return;
  const my = ++token;
  setCurrent(id);
  try {
    const res = await fetch(`${getApiUrl()}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.slice(0, 8000) }),
    });
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    if (my !== token) return;
    audioUrl = URL.createObjectURL(blob);
    audio = new Audio(audioUrl);
    audio.onended = () => {
      if (my === token) {
        cleanupAudio();
        setCurrent(null);
      }
    };
    audio.onerror = () => {
      if (my === token) {
        cleanupAudio();
        setCurrent(null);
      }
    };
    await audio.play();
  } catch {
    if (my !== token) return;
    cleanupAudio();
    speakBrowser(id, text);
  }
}
