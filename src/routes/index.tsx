import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowUp, FileUp, Loader2, Mic, Sparkle, Square } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { AppShell } from "@/components/app-shell";
import { ChatMessageItem } from "@/components/chat-message";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { AttachmentCard, type AttachmentState } from "@/components/attachment-card";
import {
  askQuestion,
  uploadDocument,
  type ChatAttachment,
  type ChatMessage,
} from "@/lib/api";
import { cn } from "@/lib/utils";
import { speak, stopSpeaking } from "@/lib/tts";
import { useVoiceInput } from "@/hooks/use-voice-input";
import {
  getActiveSessionId,
  getSession,
  OPEN_CHAT_EVENT,
  saveSession,
  SESSIONS_EVENT,
  setActiveSessionId,
} from "@/lib/chat-store";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Chat · DOCFOCUS" },
      {
        name: "description",
        content:
          "Ask questions about your own PDFs. Answers are grounded only in your uploaded documents, with page-level sources and confidence scores.",
      },
      { property: "og:title", content: "DOCFOCUS" },
      {
        property: "og:description",
        content:
          "Private, offline document Q&A with grounded answers, page citations and confidence scores.",
      },
    ],
  }),
  component: ChatPage,
});

function newId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

type PendingAttachment = {
  name: string;
  state: AttachmentState;
  pages?: number;
  chunks?: number;
  error?: string;
};

function ChatPage() {
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [dragging, setDragging] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadToken = useRef(0);

  const uploading = attachment?.state === "uploading";
  const readyAttachment = attachment?.state === "ready" ? attachment : null;

  const [sessionId, setSessionId] = useState<string | null>(null);
  const loaded = useRef(false);

  // Restore the last open conversation after hydration.
  useEffect(() => {
    const active = getActiveSessionId();
    const s = active ? getSession(active) : undefined;
    if (s) {
      setSessionId(s.id);
      setMessages(s.messages);
    } else {
      const id = newId();
      setSessionId(id);
      setActiveSessionId(id);
    }
    loaded.current = true;
  }, []);

  // Auto-save every change.
  useEffect(() => {
    if (!loaded.current || !sessionId) return;
    saveSession(sessionId, messages);
  }, [messages, sessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    const newChat = () => {
      stopSpeaking();
      const id = newId();
      setSessionId(id);
      setActiveSessionId(id);
      setMessages([]);
      setInput("");
      setAttachment(null);
      textareaRef.current?.focus();
    };
    const openChat = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const s = getSession(id);
      if (!s) return;
      stopSpeaking();
      setSessionId(s.id);
      setActiveSessionId(s.id);
      setMessages(s.messages);
      setInput("");
      setAttachment(null);
    };
    const onDeleted = () => {
      const active = getActiveSessionId();
      if (!active) newChat();
    };
    window.addEventListener("odi:new-chat", newChat);
    window.addEventListener(OPEN_CHAT_EVENT, openChat);
    window.addEventListener(SESSIONS_EVENT, onDeleted);
    return () => {
      window.removeEventListener("odi:new-chat", newChat);
      window.removeEventListener(OPEN_CHAT_EVENT, openChat);
      window.removeEventListener(SESSIONS_EVENT, onDeleted);
      stopSpeaking();
    };
  }, []);

  const send = useCallback(async (override?: string, speakReply = false) => {
    const query = (override ?? input).trim();
    if (busy || uploading) return;
    const att: ChatAttachment | undefined = readyAttachment
      ? { name: readyAttachment.name, pages: readyAttachment.pages, chunks: readyAttachment.chunks }
      : undefined;
    if (!query && !att) return;

    setInput("");
    setAttachment(null);

    // Attachment without a question: just confirm it's ready.
    if (!query && att) {
      setMessages((prev) => [
        ...prev,
        { id: newId(), role: "user", content: "", attachment: att },
        {
          id: newId(),
          role: "assistant",
          content: `**${att.name}** is indexed${att.pages ? ` (${att.pages} pages)` : ""}. Ask me anything about it.`,
        },
      ]);
      return;
    }

    const placeholderId = newId();
    setMessages((prev) => [
      ...prev,
      { id: newId(), role: "user", content: query, attachment: att },
      { id: placeholderId, role: "assistant", content: "", isLoading: true },
    ]);
    setBusy(true);

    try {
      const result = await askQuestion(query);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === placeholderId
            ? { ...m, content: result.answer, sources: result.sources, isLoading: false }
            : m,
        ),
      );
      if (speakReply) void speak(placeholderId, result.answer);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Backend not reachable";
      setMessages((prev) =>
        prev.map((m) =>
          m.id === placeholderId
            ? { ...m, isLoading: false, error: `Could not get an answer. ${detail}` }
            : m,
        ),
      );
      toast.error("Chat request failed", { description: detail });
    } finally {
      setBusy(false);
      textareaRef.current?.focus();
    }
  }, [busy, input, uploading, readyAttachment]);

  const handleUpload = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      toast.error("Only PDF files are supported");
      return;
    }
    const token = ++uploadToken.current;
    setAttachment({ name: file.name, state: "uploading" });
    try {
      const result = await uploadDocument(file);
      if (token !== uploadToken.current) return;
      setAttachment({
        name: result.name,
        state: "ready",
        pages: result.pages,
        chunks: result.chunks,
      });
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: ["health"] });
    } catch (error) {
      if (token !== uploadToken.current) return;
      const msg = error instanceof Error ? error.message : "Unknown error";
      if (/already exists/i.test(msg)) {
        setAttachment({ name: file.name, state: "ready" });
        return;
      }
      setAttachment({ name: file.name, state: "error", error: msg });
      toast.error("Upload failed", { description: msg });
    } finally {
      textareaRef.current?.focus();
    }
  };

  const removeAttachment = () => {
    uploadToken.current++;
    setAttachment(null);
  };

  const canSend = !busy && !uploading && (Boolean(input.trim()) || Boolean(readyAttachment));

  const sendRef = useRef(send);
  sendRef.current = send;
  const onVoiceText = useCallback((text: string) => void sendRef.current(text, true), []);
  const onVoiceError = useCallback((msg: string) => toast.error(msg), []);
  const voice = useVoiceInput(onVoiceText, onVoiceError);

  return (
    <AppShell title="Chat">
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-4 py-6">
            {messages.length === 0 ? (
              <div className="flex min-h-[55vh] flex-col items-center justify-center text-center">
                <span className="grid size-10 place-items-center rounded-lg border border-border bg-card text-primary">
                  <Sparkle className="size-4" />
                </span>
                <h2 className="mt-3 text-base font-semibold">Ask your documents anything</h2>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">
                  Upload a PDF and ask questions about it. Answers include source file, page number,
                  and confidence score.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {messages.map((m) => (
                  <ChatMessageItem key={m.id} message={m} />
                ))}
              </div>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        <div className="shrink-0 border-t border-border bg-card/70 backdrop-blur">
          <div className="mx-auto w-full max-w-3xl px-4 py-3">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void handleUpload(e.dataTransfer.files?.[0]);
              }}
              className={cn(
                "rounded-lg border border-border bg-card p-2 transition-colors focus-within:border-ring",
                dragging && "border-primary bg-accent/40",
              )}
            >
              {attachment && (
                <div className="px-1 pt-1 pb-1">
                  <div className="max-w-sm">
                    <AttachmentCard
                      name={attachment.name}
                      state={attachment.state}
                      pages={attachment.pages}
                      chunks={attachment.chunks}
                      error={attachment.error}
                      onRemove={removeAttachment}
                    />
                  </div>
                </div>
              )}
              <Textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={
                  dragging
                    ? "Drop the PDF to attach it…"
                    : attachment
                      ? "Ask a question about this document…"
                      : "Ask a question about your documents…"
                }
                rows={1}
                className="max-h-40 min-h-11 resize-none border-0 bg-transparent px-2 py-2 text-sm shadow-none focus-visible:ring-0"
              />
              <div className="flex items-center justify-between gap-2 px-1 pt-1">
                <input
                  ref={fileRef}
                  type="file"
                  accept="application/pdf"
                  className="sr-only"
                  onChange={(e) => void handleUpload(e.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 rounded-md px-2.5 text-xs text-muted-foreground"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <FileUp className="size-3.5" />
                  )}
                  {uploading ? "Indexing…" : "Attach PDF"}
                </Button>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant={voice.state === "recording" ? "destructive" : "ghost"}
                    size="icon"
                    aria-label={voice.state === "recording" ? "Stop recording" : "Ask by voice"}
                    className="size-8 rounded-md"
                    disabled={busy || uploading || voice.state === "transcribing"}
                    onClick={() => {
                      if (voice.state === "recording") voice.stop();
                      else {
                        stopSpeaking();
                        void voice.start();
                      }
                    }}
                  >
                    {voice.state === "transcribing" ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : voice.state === "recording" ? (
                      <Square className="size-3.5 animate-pulse" />
                    ) : (
                      <Mic className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    aria-label="Send message"
                    className="size-8 rounded-md"
                    disabled={!canSend}
                    onClick={() => void send()}
                  >
                    {busy ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <ArrowUp className="size-3.5" />
                    )}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
