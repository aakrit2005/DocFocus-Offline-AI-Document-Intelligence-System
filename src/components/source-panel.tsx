import { useState } from "react";
import { ChevronDown, FileText } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Source } from "@/lib/api";

function confidenceClass(pct: number) {
  if (pct >= 70) return "bg-success/10 text-success border-success/30";
  if (pct >= 40) return "bg-warning/10 text-warning-foreground border-warning/30";
  return "bg-muted text-muted-foreground border-border";
}

type Group = {
  key: string;
  source: string;
  page: number;
  confidence: number;
  rrf_score: number;
  items: Source[];
};

function groupSources(sources: Source[]): Group[] {
  const groups = new Map<string, Group>();
  for (const s of sources) {
    const key = `${s.source}::${s.page}`;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(s);
      existing.confidence = Math.max(existing.confidence, s.confidence);
      existing.rrf_score = Math.max(existing.rrf_score, s.rrf_score);
    } else {
      groups.set(key, {
        key,
        source: s.source,
        page: s.page,
        confidence: s.confidence,
        rrf_score: s.rrf_score,
        items: [s],
      });
    }
  }
  return [...groups.values()];
}

function SourceCard({ group }: { group: Group }) {
  const [expanded, setExpanded] = useState(false);
  const pct = Math.round((group.confidence || 0) * 100);
  const snippet = group.items.map((i) => i.snippet).join("\n\n");
  const long = snippet.length > 220;

  return (
    <div className="rounded-md border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <FileText className="size-4 shrink-0 text-primary" />
        <span className="truncate text-sm font-medium">{group.source}</span>
        <span className="text-xs text-muted-foreground">
          {group.page ? `Page ${group.page}` : "Page unknown"}
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              className={cn(
                "ml-auto rounded-md border px-1.5 py-0.5 text-xs font-medium",
                confidenceClass(pct),
              )}
            >
              {pct}% match
            </span>
          </TooltipTrigger>
          <TooltipContent>Retrieval confidence from hybrid backend search</TooltipContent>
        </Tooltip>
      </div>

      {snippet && (
        <p
          className={cn(
            "mt-2 text-xs leading-relaxed whitespace-pre-line text-muted-foreground",
            !expanded && "line-clamp-3",
          )}
        >
          {snippet}
        </p>
      )}

      <div className="mt-2 flex items-center gap-3 text-[11px] text-muted-foreground/80">
        {long && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            {expanded ? "Show less" : "Show more"}
          </button>
        )}
        <span>Chunk {group.items.map((i) => i.chunk_id).join(", ")}</span>
        <span>Score {group.rrf_score.toFixed(4)}</span>
      </div>
    </div>
  );
}

export function SourcePanel({ sources }: { sources: Source[] }) {
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  if (!sources.length) return null;

  const groups = groupSources(sources);
  const visible = showAll ? groups : groups.slice(0, 3);

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        aria-expanded={open}
      >
        See backend sources
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
      </button>

      <div
        className={cn(
          "grid transition-all duration-300 ease-out",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="overflow-hidden">
          <div className="mt-2 space-y-2">
            {visible.map((g) => (
              <SourceCard key={g.key} group={g} />
            ))}
            {groups.length > 3 && (
              <button
                type="button"
                onClick={() => setShowAll((v) => !v)}
                className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {showAll ? "Show fewer sources" : `Show all sources (${groups.length})`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
