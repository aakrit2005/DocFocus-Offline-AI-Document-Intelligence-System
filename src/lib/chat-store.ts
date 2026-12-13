import type { ChatMessage } from "@/lib/api";

export type ChatSession = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
};

const SESSIONS_KEY = "odi_chat_sessions";
const ACTIVE_KEY = "odi_active_chat";
export const SESSIONS_EVENT = "odi:sessions-changed";
export const OPEN_CHAT_EVENT = "odi:open-chat";

function hasStorage() {
  return typeof window !== "undefined" && !!window.localStorage;
}

export function listSessions(): ChatSession[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(SESSIONS_KEY);
    const parsed = raw ? (JSON.parse(raw) as ChatSession[]) : [];
    return Array.isArray(parsed) ? parsed.sort((a, b) => b.updatedAt - a.updatedAt) : [];
  } catch {
    return [];
  }
}

function writeAll(sessions: ChatSession[]) {
  window.localStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  window.dispatchEvent(new Event(SESSIONS_EVENT));
}

export function getSession(id: string): ChatSession | undefined {
  return listSessions().find((s) => s.id === id);
}

export function makeTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "New chat";
  const cap = clean.charAt(0).toUpperCase() + clean.slice(1);
  return cap.length > 42 ? cap.slice(0, 40).trimEnd() + "…" : cap;
}

/** Save messages for a session (creates it if missing). Loading placeholders are not stored. */
export function saveSession(id: string, messages: ChatMessage[]) {
  if (!hasStorage()) return;
  const clean = messages
    .filter((m) => !m.isLoading)
    .map(({ isLoading: _l, ...m }) => m);
  if (clean.length === 0) return;
  const all = listSessions();
  const existing = all.find((s) => s.id === id);
  const now = Date.now();
  if (existing) {
    existing.messages = clean;
    existing.updatedAt = now;
  } else {
    const firstUser = clean.find((m) => m.role === "user");
    const title = makeTitle(firstUser?.content || firstUser?.attachment?.name || "");
    all.push({ id, title, createdAt: now, updatedAt: now, messages: clean });
  }
  writeAll(all);
}

export function deleteSession(id: string) {
  if (!hasStorage()) return;
  if (getActiveSessionId() === id) window.localStorage.removeItem(ACTIVE_KEY);
  writeAll(listSessions().filter((s) => s.id !== id));
}

export function getActiveSessionId(): string | null {
  if (!hasStorage()) return null;
  return window.localStorage.getItem(ACTIVE_KEY);
}

export function setActiveSessionId(id: string | null) {
  if (!hasStorage()) return;
  if (id) window.localStorage.setItem(ACTIVE_KEY, id);
  else window.localStorage.removeItem(ACTIVE_KEY);
  window.dispatchEvent(new Event(SESSIONS_EVENT));
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return "Yesterday";
  if (d < 7) return `${d}d ago`;
  return new Date(ts).toLocaleDateString();
}
