import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, PlugZap } from "lucide-react";
import { toast } from "sonner";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DEFAULT_API_URL, checkHealth, getApiUrl, setApiUrl } from "@/lib/api";

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [url, setUrl] = useState(DEFAULT_API_URL);
  const [testing, setTesting] = useState(false);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (open) setUrl(getApiUrl());
  }, [open]);

  const testConnection = async () => {
    setTesting(true);
    try {
      const health = await checkHealth(url.trim().replace(/\/+$/, ""));
      toast.success("Backend reachable", {
        description: `Status ${health.status} · ${health.documents} document(s) indexed`,
      });
    } catch (error) {
      toast.error("Connection failed", {
        description: error instanceof Error ? error.message : "Backend not reachable",
      });
    } finally {
      setTesting(false);
    }
  };

  const save = () => {
    setApiUrl(url);
    queryClient.invalidateQueries();
    toast.success("Backend URL saved");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-2xl sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>
            Point the app at your local RAG backend. Nothing leaves your machine.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="api-url">Backend API URL</Label>
          <Input
            id="api-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={DEFAULT_API_URL}
            spellCheck={false}
            className="rounded-xl"
          />
          <p className="text-xs text-muted-foreground">
            Saved in this browser only. Default is {DEFAULT_API_URL}.
          </p>
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            onClick={testConnection}
            disabled={testing || !url.trim()}
            className="rounded-xl"
          >
            {testing ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <PlugZap className="size-4" />
            )}
            Test connection
          </Button>
          <Button type="button" onClick={save} disabled={!url.trim()} className="rounded-xl">
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
