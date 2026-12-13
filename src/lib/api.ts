export type Source = {
  chunk_id: number;
  source: string;
  page: number;
  confidence: number;
  rrf_score: number;
  snippet: string;
};

export type ChatAttachment = {
  name: string;
  pages?: number | undefined;
  chunks?: number | undefined;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  attachment?: ChatAttachment | undefined;
  sources?: Source[];
  isLoading?: boolean;
  error?: string;
};

export type WatchFolderStatus = {
  path: string;
  enabled: boolean;
  processed: number;
  pending: string[];
  failed: string[];
  last_error: string | null;
};

export type HealthResponse = {
  status: string;
  knowledge_base: boolean;
  documents: number;
};

export type DocumentInfo = {
  name: string;
  path: string;
  pages: number;
  chunks: number;
  added: string;
};

export type UploadResponse = {
  name: string;
  pages: number;
  chunks: number;
  status: string;
};

export type ChatResponse = {
  answer: string;
  sources: Source[];
};

export const API_URL_STORAGE_KEY = "rag_api_url";
export const DEFAULT_API_URL = "http://localhost:8000";

/** True when the UI is served by the local backend itself (desktop app). */
function isServedByBackend(): boolean {
  if (typeof window === "undefined") return false;
  const { hostname, port } = window.location;
  return (hostname === "127.0.0.1" || hostname === "localhost") && port === "8000";
}

export function getApiUrl(): string {
  if (typeof window !== "undefined") {
    const stored = window.localStorage.getItem(API_URL_STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim().replace(/\/+$/, "");
  }
  // Same-origin: calls become /api/chat, /api/health, ...
  if (isServedByBackend()) return "";
  const env = import.meta.env["VITE_API_URL"] as string | undefined;
  if (env && env.trim()) return env.trim().replace(/\/+$/, "");
  return DEFAULT_API_URL;
}

export function setApiUrl(url: string) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(API_URL_STORAGE_KEY, url.trim().replace(/\/+$/, ""));
}

async function extractError(res: Response): Promise<string> {
  let detail = "";
  try {
    const data = (await res.json()) as { detail?: unknown };
    if (typeof data?.detail === "string") detail = data.detail;
  } catch {
    /* ignore non-JSON bodies */
  }
  switch (res.status) {
    case 409:
      return detail || "Document already exists";
    case 422:
      return detail || "No extractable text found in PDF";
    case 500:
      return detail || "Ingestion failed";
    default:
      return detail || `Request failed (${res.status})`;
  }
}

export async function checkHealth(baseUrl?: string): Promise<HealthResponse> {
  const res = await fetch(`${baseUrl ?? getApiUrl()}/api/health`);
  if (!res.ok) throw new Error(await extractError(res));
  const data = (await res.json()) as Partial<HealthResponse>;
  return {
    status: typeof data.status === "string" ? data.status : "unknown",
    knowledge_base: Boolean(data.knowledge_base),
    documents: typeof data.documents === "number" ? data.documents : 0,
  };
}

export async function listDocuments(): Promise<DocumentInfo[]> {
  const res = await fetch(`${getApiUrl()}/api/documents`);
  if (!res.ok) throw new Error(await extractError(res));
  const data: unknown = await res.json();
  if (!Array.isArray(data)) return [];
  return data.map((raw) => {
    const d = (raw ?? {}) as Partial<DocumentInfo>;
    return {
      name: typeof d.name === "string" ? d.name : "Unknown file",
      path: typeof d.path === "string" ? d.path : "",
      pages: typeof d.pages === "number" ? d.pages : 0,
      chunks: typeof d.chunks === "number" ? d.chunks : 0,
      added: typeof d.added === "string" ? d.added : "",
    };
  });
}

export async function uploadDocument(file: File): Promise<UploadResponse> {
  const body = new FormData();
  body.append("file", file);
  const res = await fetch(`${getApiUrl()}/api/documents/upload`, { method: "POST", body });
  if (!res.ok) throw new Error(await extractError(res));
  const data = (await res.json()) as Partial<UploadResponse>;
  return {
    name: typeof data.name === "string" ? data.name : file.name,
    pages: typeof data.pages === "number" ? data.pages : 0,
    chunks: typeof data.chunks === "number" ? data.chunks : 0,
    status: typeof data.status === "string" ? data.status : "ingested",
  };
}

function normalizeSource(raw: unknown): Source {
  const s = (raw ?? {}) as Partial<Source>;
  return {
    chunk_id: typeof s.chunk_id === "number" ? s.chunk_id : -1,
    source: typeof s.source === "string" ? s.source : "Unknown",
    page: typeof s.page === "number" ? s.page : 0,
    confidence: typeof s.confidence === "number" ? s.confidence : 0,
    rrf_score: typeof s.rrf_score === "number" ? s.rrf_score : 0,
    snippet: typeof s.snippet === "string" ? s.snippet : "",
  };
}

export type ChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export async function askQuestion(
  query: string,
  history: ChatTurn[] = [],
  topK = 8
): Promise<ChatResponse> {
  const res = await fetch(`${getApiUrl()}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      history,
      top_k: topK,
    }),
  });
  if (!res.ok) throw new Error(await extractError(res));
  const data = (await res.json()) as Partial<ChatResponse>;
  return {
    answer: typeof data.answer === "string" ? data.answer : "The backend returned an empty answer.",
    sources: Array.isArray(data.sources) ? data.sources.map(normalizeSource) : [],
  };
}

/** Returns null when the backend has no watch folder configured (404). */
export async function getWatchFolder(): Promise<WatchFolderStatus | null> {
  const res = await fetch(`${getApiUrl()}/api/watch-folder`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(await extractError(res));
  const d = (await res.json()) as Partial<WatchFolderStatus>;
  return {
    path: typeof d.path === "string" ? d.path : "",
    enabled: Boolean(d.enabled),
    processed: typeof d.processed === "number" ? d.processed : 0,
    pending: Array.isArray(d.pending) ? d.pending.map(String) : [],
    failed: Array.isArray(d.failed) ? d.failed.map(String) : [],
    last_error: typeof d.last_error === "string" ? d.last_error : null,
  };
}

type DesktopBridge = { isDesktop: true; openFolder?: (dir: string) => Promise<string> };

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  const d = (window as unknown as { desktop?: DesktopBridge }).desktop;
  return d?.isDesktop ? d : null;
}
