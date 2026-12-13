import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FolderOpen, FolderSync, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { getDesktopBridge, getWatchFolder, type WatchFolderStatus } from "@/lib/api";

export function WatchFolderCard() {
  const queryClient = useQueryClient();
  const status = useQuery<WatchFolderStatus | null>({
    queryKey: ["watch-folder"],
    queryFn: getWatchFolder,
    refetchInterval: 4000,
    retry: false,
  });
  const lastProcessed = useRef<number | null>(null);

  // When the folder indexes something new, refresh the documents table.
  useEffect(() => {
    const n = status.data?.processed;
    if (n === undefined) return;
    if (lastProcessed.current !== null && n !== lastProcessed.current) {
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: ["health"] });
    }
    lastProcessed.current = n;
  }, [status.data?.processed, queryClient]);

  if (status.isPending || status.isError || !status.data) return null;
  const data = status.data;
  const desktop = getDesktopBridge();
  const pending = data.pending.length;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-soft sm:flex-row sm:items-center">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground">
        {pending > 0 ? <Loader2 className="size-5 animate-spin" /> : <FolderSync className="size-5" />}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Watch folder</p>
        <p className="text-xs text-muted-foreground">
          {pending > 0
            ? `Indexing ${pending} file${pending > 1 ? "s" : ""}: ${data.pending.join(", ")}`
            : "Any PDF saved into this folder is indexed automatically."}
        </p>
        <code className="mt-1.5 block truncate rounded-md bg-secondary px-2 py-1 text-xs" title={data.path}>
          {data.path}
        </code>
        {data.last_error && (
          <p className="mt-1 truncate text-xs text-destructive" title={data.last_error}>
            Last error: {data.last_error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2">
        <Button
          variant="outline"
          size="sm"
          className="rounded-xl"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(data.path);
              toast.success("Folder path copied");
            } catch {
              toast.error("Could not copy path");
            }
          }}
        >
          <Copy className="size-3.5" /> Copy path
        </Button>
        {desktop?.openFolder && (
          <Button
            size="sm"
            className="rounded-xl"
            onClick={async () => {
              const err = await desktop.openFolder?.(data.path);
              if (err) toast.error("Could not open folder", { description: err });
            }}
          >
            <FolderOpen className="size-3.5" /> Open
          </Button>
        )}
      </div>
    </div>
  );
}
