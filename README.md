# DocFocus — Offline AI Document Intelligence System

DocFocus is a local-first document question-answering application for working with sensitive PDFs without relying on a hosted language-model API. It combines document extraction, OCR, hybrid retrieval and local language-model inference with a React interface and an Electron desktop shell.

The application is designed to retrieve relevant passages from an indexed document collection, generate answers using those passages, and expose the supporting document names, page numbers and snippets for human review. It is a retrieval-augmented generation (RAG) system, not a knowledge-graph engine or a guarantee of factual accuracy.

## Windows installer

The Windows x64 setup executable, `DocFocus_setup.exe`, is intended to be distributed through [GitHub Releases](https://github.com/aakrit2005/DocFocus-Offline-AI-Document-Intelligence-System/releases). A release has not yet been published.

**Internet access is required during initial installation.** Setup downloads required runtimes, OCR language data, Ollama and the local AI models. Once installation and model provisioning are complete, core PDF extraction, OCR, document indexing, retrieval and answer generation are designed to run locally without a hosted AI API.

The installer has been reported working by the project owner. Independent clean-machine and disconnected-network testing remains outstanding. See the privacy and limitations section for strict offline deployment caveats.

For developers who prefer a manual installation, follow the source setup instructions below.

## Features

- **PDF ingestion:** Upload PDFs or drop them into a monitored inbox for automatic indexing.
- **OCR fallback:** PyMuPDF extracts embedded text, pdfplumber provides a fallback, and Tesseract processes pages with fewer than 40 extracted characters using parallel workers.
- **Structure-aware chunking:** Sentence/paragraph-aware overlapping chunks, page metadata, and optional document outline chunks.
- **Hybrid retrieval:** Normalized MiniLM embeddings and FAISS inner-product search combined with BM25 keyword matching through reciprocal rank fusion (RRF).
- **Retrieval controls:** Semantic relevance gates, document coverage sampling for broad questions, low-confidence fallback passages, and optional cross-encoder reranking.
- **Local generation:** Ollama with `qwen2.5:3b` by default, context budgeting, evidence-oriented prompts, conversational query rewriting, connection retries and a circuit breaker.
- **Source inspection:** Answers include retrieved filenames, page numbers, snippets, cosine similarity and RRF scores. These scores are retrieval signals, not calibrated probabilities of answer correctness.
- **Persistent indexing:** SQLite stores documents and chunks; FAISS indexes are saved atomically. Startup checks can rebuild missing, unreadable or count-mismatched indexes. Duplicate documents are checked by filename and SHA-256 content hash.
- **Desktop experience:** Chat history stored in browser local storage, document management, backend settings, and an Electron window connected to the local FastAPI service.
- **Voice interaction:** Optional local speech recognition with faster-whisper and speech synthesis with Piper or Kokoro; the UI can fall back to browser speech synthesis.

## Architecture

```mermaid
flowchart TD
    A[PDF upload or watched inbox] --> B[PyMuPDF / pdfplumber]
    B --> C[Tesseract OCR for sparse pages]
    C --> D[Clean text, chunk and attach page metadata]
    D --> E[SQLite document and chunk store]
    D --> F[MiniLM embeddings]
    F --> G[FAISS vector index]
    D --> H[BM25 keyword index]
    Q[React / Electron chat] --> I[FastAPI]
    I --> J[Contextual query rewriting via Ollama]
    J --> K[Hybrid retrieval and RRF]
    G --> K
    H --> K
    E --> K
    K --> L[Relevance filtering / optional reranking]
    L --> M[Ollama evidence-conditioned generation]
    M --> N[Answer and retrieved source metadata]
    N --> Q
```

### Ingestion and persistence

`backend/main.py` coordinates ingestion, serializing index writes while allowing searches to use a consistent in-memory snapshot. Text is normalized, split into overlapping chunks (600 characters with 100-character overlap by default), and embedded using `all-MiniLM-L6-v2`. SQLite registers the document and its chunks in a transaction; the FAISS index is written to a temporary file before replacement. BM25 is rebuilt from the chunk collection. At startup, the backend removes empty document records and rebuilds the vector index if it cannot be loaded or its vector count differs from the stored chunk count.

### Retrieval and generation

A follow-up question can be rewritten into a standalone search query. Dense FAISS and lexical BM25 rankings are fused using RRF (`k=60`). Candidates pass cosine/keyword gates, and broad questions can include outline and coverage-sampled chunks. If no candidates pass, the nearest retrieved passages may be marked low-confidence. An optional cross-encoder reranks candidates. Ollama receives selected excerpts within a context budget and is instructed to distinguish supported facts from interpretations and acknowledge missing evidence. The API returns the generated answer and the retrieval results separately; it does not independently verify every claim against a citation.

## Technology stack

| Layer | Technologies |
| --- | --- |
| Interface | React 19, TypeScript, TanStack Start/Router/Query, Tailwind CSS, Radix UI |
| Desktop | Electron, electron-builder, PyInstaller packaging instructions |
| API | Python, FastAPI, Uvicorn, Pydantic |
| Extraction | PyMuPDF, pdfplumber, Tesseract, Pillow |
| Retrieval | Sentence Transformers, FAISS, rank-bm25, NumPy |
| Generation | Ollama, Qwen2.5 3B (configurable) |
| Storage | SQLite, FAISS, local filesystem, browser local storage |
| Voice (optional) | faster-whisper, Piper, Kokoro ONNX |

## Getting started

### Prerequisites

- Python 3.10+ (use a virtual environment; Python 3.11 is a reasonable starting point).
- A Node.js version compatible with the Vite 8 toolchain; Node.js 22.12+ is a reasonable starting point, with npm.
- Git, Ollama, and Tesseract OCR (on PATH or in a standard Windows installation directory).
- A local copy of the `all-MiniLM-L6-v2` Sentence Transformers model.
- Sufficient memory and disk space for the selected Ollama model and document index.

Initial dependency and model acquisition normally requires internet access or an offline transfer of the required packages and model files. The models themselves are not included in this repository.

### 1. Clone and install dependencies

```bash
git clone https://github.com/aakrit2005/DocFocus-Offline-AI-Document-Intelligence-System.git
cd DocFocus-Offline-AI-Document-Intelligence-System
python -m venv .venv
```

Activate the environment using `.venv\Scripts\Activate.ps1` in Windows PowerShell or `source .venv/bin/activate` on Linux/macOS.

```bash
python -m pip install -r backend/requirements.txt
python -m pip install pymupdf pdfplumber pybreaker tenacity
npm ci
```

The second pip command compensates for imports missing from the supplied requirements file. `npm ci` is necessary only to rebuild or develop the frontend; the archive also includes a built UI.

### 2. Provision local models

Download or transfer the complete `sentence-transformers/all-MiniLM-L6-v2` model into `backend/models/all-MiniLM-L6-v2/`, or populate the local Hugging Face cache before starting the backend. The ingestion module forces Hugging Face and Transformers offline mode, so a missing model prevents startup.

With Ollama installed, acquire the default generation model while online:

```bash
ollama pull qwen2.5:3b
```

Ensure Ollama is running locally (`ollama serve` if it is not already running). The default generation endpoint is `http://localhost:11434/api/generate`.

### 3. Start the application

From the repository root, build the current frontend if needed:

```bash
npm run desktop:build
```

Start FastAPI in a terminal with the virtual environment active:

```bash
cd backend
python main.py
```

Open `http://127.0.0.1:8000` for the bundled web UI, or `http://127.0.0.1:8000/docs` for the interactive API documentation. In a second terminal at the repository root, run `npm run desktop:dev` to open the Electron app against the running backend. For frontend development, run `npm run dev` and configure the API URL in the UI if needed.

### 4. Index and query documents

Upload a PDF from the Documents page, or place it in the watch folder (default `~/Documents/OfflineDocumentIntelligence/Inbox`). The folder is polled approximately every three seconds. Once indexing finishes, ask a question in chat and inspect the returned source passages. Start with a small PDF containing known text and verify the cited pages yourself.

## Configuration

Set these environment variables before starting the backend. Defaults are taken from the source code.

| Variable | Default / purpose |
| --- | --- |
| `APP_HOST`, `APP_PORT` | `127.0.0.1`, `8000` — API bind address and port |
| `APP_ALLOWED_ORIGINS` | Additional comma-separated permitted browser origins |
| `DATA_DIR` | Backend directory in development; `~/OfflineDocumentIntelligence/data` when frozen |
| `MODELS_DIR`, `VOICES_DIR` | `backend/models`, `backend/voices` in development |
| `WATCH_FOLDER` | `~/Documents/OfflineDocumentIntelligence/Inbox` |
| `OCR_DPI` | `150` |
| `OLLAMA_URL` | `http://localhost:11434/api/generate` |
| `OLLAMA_MODEL` | `qwen2.5:3b` |
| `OLLAMA_NUM_CTX`, `OLLAMA_NUM_PREDICT` | `4096`, `512` |
| `OLLAMA_TIMEOUT` | `120` seconds |
| `USE_RERANKER` | `0`; set to `1` to enable optional reranking |
| `RERANK_MODEL` | `cross-encoder/ms-marco-MiniLM-L-6-v2`; must be available locally for offline use |
| `WHISPER_MODEL`, `WHISPER_DEVICE` | Local `faster-whisper-base.en` folder or cached `base.en`; `cpu` |
| `KOKORO_MODEL`, `KOKORO_VOICES` | Optional model and voice filenames within `VOICES_DIR` |
| `APP_FRONTEND_DIR` | Bundled `frontend/` directory; override static UI location |
| `VITE_API_URL` | Optional frontend API base URL at build time |

For optional voice support, provision a local faster-whisper model and a Piper `.onnx` voice with its matching `.onnx.json`, or install `kokoro-onnx` and provide compatible Kokoro model and voices files. The voice status endpoint checks availability, but a successful transcription or synthesis is the actual runtime check.

## API reference

| Method | Endpoint | Purpose |
| --- | --- | --- |
| GET | `/api/health` | Backend status, knowledge-base flag and document count |
| GET | `/api/documents` | Indexed document metadata |
| GET | `/api/watch-folder` | Inbox path, pending/failed files and watcher status |
| POST | `/api/documents/upload` | Multipart PDF upload (`file`) |
| POST | `/api/chat` | JSON query, optional `top_k` (1–30, default 8) and history |
| GET | `/api/voice/status` | Speech feature availability |
| POST | `/api/stt` | Multipart audio transcription (`audio`) |
| POST | `/api/tts` | JSON text-to-speech request |
| POST | `/api/wipe` | Destructive reset of index, database and uploaded files |

Example query after indexing a document:

```bash
curl -X POST http://127.0.0.1:8000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"query":"What is the main purpose of this document?","top_k":8,"history":[]}'
```

**Warning:** Wiping the knowledge base can delete stored PDF copies and resets watcher state. PDFs remaining in the inbox can be indexed again. Keep backups of original documents.

## Repository layout

```text
backend/
  main.py             FastAPI service and indexing lifecycle
  ingestion.py        PDF extraction, OCR, chunking and embeddings
  search.py           Hybrid retrieval and optional reranking
  llm.py              Ollama integration and evidence-oriented prompts
  store.py            SQLite and FAISS persistence
  config.py           Local storage and model paths
  watch_folder.py     Automatic inbox indexing
  voice.py            Optional STT and TTS endpoints
  serve_frontend.py   Static frontend and SPA route serving
  frontend/           Prebuilt UI assets
  cli.py              Legacy terminal interface
  Dockerfile.py       Legacy Dockerfile text (not Python code)
electron/             Desktop process and preload bridge
src/                  React interface, routes, hooks and API client
public/               Logo, favicon and static assets
scripts/              SPA export and backend UI copy scripts
DESKTOP.md            Earlier desktop build notes
```

## Windows packaging

The intended distribution uses a PyInstaller backend sidecar and an Electron NSIS installer. Build the UI with `npm run desktop:build`; package the Python backend into `backend/dist/OfflineDocumentIntelligence/` with the frontend assets and required dependencies; then run `npx electron-builder --win --x64`. See `DESKTOP.md` and `electron-builder.yml` for the original packaging commands and expected paths. `npm run dist:win` does not itself create the Python executable. Packaging has not been verified here, and the target machine needs separately provisioned local models and Ollama/Tesseract. Some notes in `DESKTOP.md` predate the current backend integration and model default.

## Privacy, limitations and project status

- The backend defaults to loopback, and embedding/generation can run locally with provisioned models. It is not a certified air-gapped system: the UI references Google Fonts, browser TTS may use platform services, and a configurable Ollama endpoint could be remote. Disable network egress and audit dependencies and UI assets before handling sensitive material.
- There is no application-level authentication, encryption-at-rest implementation, role-based access control or independent citation verification in the supplied source. The upload/wipe origin guard is not authentication. Do not expose the service to an untrusted network.
- PDF is the supported upload format. OCR quality, complex layouts, scanned handwriting, retrieval coverage and language-model errors can affect results. Source snippets must be checked against original documents.
- The legacy CLI calls removed storage/search APIs and imports a removed search constant; use the FastAPI/UI entry point instead. The Dockerfile text targets that legacy CLI and is not a verified container deployment path.
- `requirements.txt` omits several required imports (the setup commands above cover the main backend). Kokoro and legacy CLI's Rich dependency are optional/separate. Model files, runtime data and installers are not included.
- No automated test suite, measured retrieval benchmark, license file or reproducible installer evidence was present in the supplied archive. Runtime behavior, offline operation and packaging still require end-to-end validation.

DocFocus is an offline-oriented RAG application under development. Its goal is to make local document search and evidence review useful without overstating the reliability of generated answers.
