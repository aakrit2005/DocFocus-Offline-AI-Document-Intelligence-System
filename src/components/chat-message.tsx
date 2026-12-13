import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Check, Copy, ShieldCheck, Square, Volume2 } from "lucide-react";
import { speak, speakingId, stopSpeaking, ttsSupported, TTS_EVENT } from "@/lib/tts";
import { toast } from "sonner";

import { AttachmentCard } from "@/components/attachment-card";
import { SourcePanel } from "@/components/source-panel";
import { cn } from "@/lib/utils";
import type { ChatMessage as Message } from "@/lib/api";

function TypingDots() {
  return (
    <div className="flex items-center gap-1 py-1">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="size-2 animate-bounce rounded-full bg-muted-foreground/50"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error("Could not copy to clipboard");
        }
      }}
      aria-label="Copy answer"
      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function ListenButton({ id, text }: { id: string; text: string }) {
  const [playing, setPlaying] = useState(false);
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    setSupported(ttsSupported());
    const sync = () => setPlaying(speakingId() === id);
    sync();
    window.addEventListener(TTS_EVENT, sync);
    return () => window.removeEventListener(TTS_EVENT, sync);
  }, [id]);
  if (!supported) return null;
  return (
    <button
      type="button"
      onClick={() => (playing ? stopSpeaking() : speak(id, text))}
      aria-label={playing ? "Stop reading" : "Read answer aloud"}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        playing ? "text-primary" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {playing ? <Square className="size-3.5 animate-pulse" /> : <Volume2 className="size-3.5" />}
      {playing ? "Stop" : "Listen"}
    </button>
  );
}


export function ChatMessageItem({ message }: { message: Message }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="flex max-w-[85%] flex-col gap-2 rounded-2xl rounded-br-md bg-primary px-3 py-2.5 text-sm leading-relaxed text-primary-foreground shadow-soft">
          {message.attachment && (
            <AttachmentCard
              variant="message"
              name={message.attachment.name}
              pages={message.attachment.pages}
              chunks={message.attachment.chunks}
            />
          )}
          {message.content && <p className="px-1 whitespace-pre-wrap">{message.content}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3">
      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl border bg-card text-primary shadow-soft">
        <ShieldCheck className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            "rounded-2xl rounded-tl-md border bg-card px-4 py-3 text-sm shadow-soft",
            message.error && "border-destructive/30 bg-destructive/5",
          )}
        >
          {message.isLoading ? (
            <TypingDots />
          ) : message.error ? (
            <p className="flex items-start gap-2 text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{message.error}</span>
            </p>
          ) : (
            <div className="markdown-body">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
            </div>
          )}
        </div>

        {!message.isLoading && !message.error && (
          <div className="mt-1">
            <div className="flex items-center gap-1">
              <ListenButton id={message.id} text={message.content} />
              <CopyButton text={message.content} />
            </div>
            {message.sources && message.sources.length > 0 && (
              <SourcePanel sources={message.sources} />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
