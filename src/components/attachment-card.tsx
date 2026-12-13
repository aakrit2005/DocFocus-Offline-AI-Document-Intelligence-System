import { AlertTriangle, CheckCircle2, FileText, Loader2, X } from "lucide-react";

import { cn } from "@/lib/utils";

export type AttachmentState = "uploading" | "ready" | "error";

export function AttachmentCard({
  name,
  pages,
  chunks,
  state = "ready",
  error,
  onRemove,
  variant = "composer",
}: {
  name: string;
  pages?: number | undefined;
  chunks?: number | undefined;
  state?: AttachmentState;
  error?: string | undefined;
  onRemove?: () => void;
  variant?: "composer" | "message";
}) {
  const detail =
    state === "uploading"
      ? "Indexing…"
      : state === "error"
        ? error || "Upload failed"
        : [pages ? `${pages} pages` : null, chunks ? `${chunks.toLocaleString()} chunks` : null]
            .filter(Boolean)
            .join(" · ") || "PDF";

  return (
    <div
      className={cn(
        "flex max-w-full items-center gap-2.5 rounded-xl border px-2.5 py-2",
        variant === "message"
          ? "border-primary-foreground/25 bg-primary-foreground/12 text-primary-foreground"
          : "bg-background text-foreground",
        state === "error" && variant === "composer" && "border-destructive/40 bg-destructive/5",
      )}
    >
      <span
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-lg",
          variant === "message"
            ? "bg-primary-foreground/20"
            : "bg-accent text-accent-foreground",
        )}
      >
        <FileText className="size-4" />
      </span>
      <div className="min-w-0 flex-1 text-left">
        <p className="truncate text-sm font-medium" title={name}>
          {name}
        </p>
        <p
          className={cn(
            "flex items-center gap-1 text-xs",
            variant === "message" ? "text-primary-foreground/80" : "text-muted-foreground",
            state === "error" && variant === "composer" && "text-destructive",
          )}
        >
          {state === "uploading" && <Loader2 className="size-3 animate-spin" />}
          {state === "ready" && variant === "composer" && (
            <CheckCircle2 className="size-3 text-success" />
          )}
          {state === "error" && <AlertTriangle className="size-3" />}
          <span className="truncate">{detail}</span>
        </p>
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
