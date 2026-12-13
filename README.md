# DocFocus

DocFocus is a Windows desktop app that answers questions about your PDFs using a local AI model. Each supporting passage includes the file name and page number so you can check the answer against the original document.

## Install on Windows

[Download DocFocus_setup.exe](https://github.com/aakrit2005/DocFocus-Offline-AI-Document-Intelligence-System/releases/download/v0.1.0/DocFocus_setup.exe) · [View the v0.1.0 pre-release](https://github.com/aakrit2005/DocFocus-Offline-AI-Document-Intelligence-System/releases/tag/v0.1.0)

**Initial installation requires internet access.** Run the installer while connected so it can download the dependencies and AI models. After setup, PDF processing, search, and answer generation are designed to work offline.

## Ask your first question

1. Open DocFocus and import a PDF, or save it to the watch folder shown under **Documents**.
2. Once indexing finishes, ask a question in plain language. For example, if you imported a lease, ask *“How much notice do I need to give before moving out?”*
3. Review the passages beside the answer and check the cited pages. OCR can misread scans, and the model can make mistakes.

## How it works

- **PDF extraction** — [The ingestion pipeline](backend/ingestion.py) reads embedded text and uses Tesseract OCR for pages with little or no text.
- **Hybrid search** — [The search engine](backend/search.py) combines BM25 keyword matches with FAISS results for passages that express similar ideas in different words.
- **Local answers** — [The language model](backend/llm.py) runs through Ollama and uses the retrieved passages to answer your question.

The [React interface](src/) runs inside [Electron](electron/). A [Python backend](backend/main.py) handles indexing, search, and chat.
