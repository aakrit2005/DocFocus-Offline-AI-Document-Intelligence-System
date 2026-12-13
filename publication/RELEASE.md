DocFocus is a Windows desktop application for asking questions about PDFs. This initial pre-release lets you check an answer against the passages and page numbers that informed it.

## Install on Windows

Download **DocFocus_setup.exe** from the release assets and run it. The installer automates setup of the application, dependencies and AI models. **Stay connected to the internet during initial installation.** Once the required components are installed, core PDF processing, search and answer generation are designed to work offline.

To check the download, run `Get-FileHash .\DocFocus_setup.exe -Algorithm SHA256` in PowerShell and compare the result with **SHA256SUMS.txt**.

## What’s included

- Import PDFs in the Electron desktop app. DocFocus extracts embedded text and uses Tesseract OCR on pages with little or no text.
- Search by meaning and exact terms. MiniLM embeddings and FAISS provide semantic search, BM25 ranks keyword matches, and reciprocal rank fusion combines the two lists.
- Ask questions using a local language model through Ollama. Review supporting passages and page references alongside the answer.
- Reopen an indexed library across sessions using local SQLite storage and a persistent FAISS index.
- Optionally dictate questions with Whisper and listen to answers with Kokoro or Piper when the voice models are installed.

OCR can misread scans, and generated answers can contain errors. Check important details against the original PDF.
