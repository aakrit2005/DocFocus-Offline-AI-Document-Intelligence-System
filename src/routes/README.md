# DocFocus routes

| Path | File | Purpose |
| --- | --- | --- |
| `/` | [index.tsx](index.tsx) | Attach a PDF, ask questions, and review answers with page references. |
| `/documents` | [documents.tsx](documents.tsx) | Upload PDFs, inspect indexed documents, and check the watch folder. |

[`__root.tsx`](__root.tsx) provides the shared layout, query client, and error screen. TanStack Router generates [the route tree](../routeTree.gen.ts) from the files in this directory.

On desktop, [FastAPI](../../backend/serve_frontend.py) serves the same HTML for both routes so that reloading `/documents` opens the document list directly.
