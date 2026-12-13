import { useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2, UploadCloud } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { WatchFolderCard } from "@/components/watch-folder-card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { listDocuments, uploadDocument, type DocumentInfo } from "@/lib/api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/documents")({
  head: () => ({
    meta: [
      { title: "Documents · DOCFOCUS" },
      {
        name: "description",
        content:
          "Upload and manage the PDFs in your offline knowledge base, with page and chunk counts for each ingested file.",
      },
      { property: "og:title", content: "Documents · DOCFOCUS" },
      {
        property: "og:description",
        content: "Upload PDFs into your private offline knowledge base and review ingestion status.",
      },
    ],
  }),
  component: DocumentsPage,
});

function DocumentsPage() {
  const queryClient = useQueryClient();
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const documents = useQuery<DocumentInfo[]>({
    queryKey: ["documents"],
    queryFn: listDocuments,
    retry: false,
  });

  const upload = useMutation({
    mutationFn: uploadDocument,
    onSuccess: (result) => {
      toast.success("Document ingested successfully", {
        description: `${result.name} · ${result.pages} pages · ${result.chunks} chunks`,
      });
      void queryClient.invalidateQueries({ queryKey: ["documents"] });
      void queryClient.invalidateQueries({ queryKey: ["health"] });
    },
    onError: (error) => {
      toast.error("Upload failed", {
        description: error instanceof Error ? error.message : "Unknown error",
      });
    },
  });

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      toast.error("Only PDF files are supported");
      return;
    }
    upload.mutate(file);
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <AppShell title="Documents">
      <div className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
          <div>
            <h2 className="text-lg font-semibold">Knowledge base</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              PDFs are parsed, chunked and indexed locally by your backend.
            </p>
          </div>

          <WatchFolderCard />


          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleFiles(e.dataTransfer.files);
            }}
            className={cn(
              "rounded-2xl border border-dashed bg-card p-8 text-center transition-colors",
              dragging ? "border-primary bg-accent/50" : "border-border",
            )}
          >
            <span className="mx-auto grid size-11 place-items-center rounded-xl bg-accent text-accent-foreground">
              {upload.isPending ? (
                <Loader2 className="size-5 animate-spin" />
              ) : (
                <UploadCloud className="size-5" />
              )}
            </span>
            <p className="mt-3 text-sm font-medium">
              {upload.isPending ? "Ingesting document…" : "Drag and drop a PDF here"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">PDF files only</p>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf"
              className="sr-only"
              onChange={(e) => handleFiles(e.target.files)}
            />
            <Button
              type="button"
              variant="outline"
              className="mt-4 rounded-xl"
              disabled={upload.isPending}
              onClick={() => fileRef.current?.click()}
            >
              Choose file
            </Button>
          </div>

          <div className="overflow-hidden rounded-2xl border bg-card shadow-soft">
            {documents.isLoading ? (
              <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" /> Loading documents…
              </div>
            ) : documents.isError ? (
              <div className="p-10 text-center text-sm text-muted-foreground">
                Backend not reachable. Please make sure the API is running.
              </div>
            ) : documents.data && documents.data.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>File</TableHead>
                    <TableHead className="text-right">Pages</TableHead>
                    <TableHead className="text-right">Chunks</TableHead>
                    <TableHead>Added</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {documents.data.map((doc) => (
                    <TableRow key={doc.name}>
                      <TableCell className="max-w-[16rem]">
                        <span className="flex items-center gap-2">
                          <FileText className="size-4 shrink-0 text-primary" />
                          <span className="truncate font-medium">{doc.name}</span>
                        </span>
                      </TableCell>
                      <TableCell className="text-right">{doc.pages}</TableCell>
                      <TableCell className="text-right">{doc.chunks}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {doc.added || "—"}
                      </TableCell>
                      <TableCell>
                        <span className="rounded-full border border-success/30 bg-success/12 px-2 py-0.5 text-xs font-medium text-success">
                          Indexed
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <div className="p-10 text-center">
                <p className="text-sm font-medium">No documents ingested yet.</p>
                <p className="mt-1 text-sm text-muted-foreground">Upload a PDF to begin.</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
