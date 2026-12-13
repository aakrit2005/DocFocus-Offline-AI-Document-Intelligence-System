import inspect
import os
import shutil
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import config
import store
from ingestion import (
    TESSERACT_CMD,
    build_bm25,
    chunk_pages,
    embed_texts,
    extend_faiss_index,
    extract_pages,
    get_file_hash,
    new_faiss_index,
)
from logging_config import logger
from search import hybrid_search
from store import DuplicateDocument
from watch_folder import WatchFolder, default_watch_dir

# Import LLM functions with fallback if rewrite_query_for_search isn't in llm.py yet
try:
    from llm import NO_INFO, generate_answer, rewrite_query_for_search
except ImportError:
    from llm import NO_INFO, generate_answer

    def rewrite_query_for_search(query: str, history: list) -> str:
        return query


UPLOAD_DIR: Path = config.UPLOAD_DIR

# ingest_lock serializes ingest / wipe / rebuild (slow). state_lock only guards the
# reference swap (instant), so /api/chat is never blocked by an ingest in progress.
ingest_lock = threading.RLock()
state_lock = threading.Lock()
state = {"chunks": [], "faiss_index": None, "bm25": None}


def _snapshot():
    with state_lock:
        return state["chunks"], state["faiss_index"], state["bm25"]


def _publish(chunks, index, bm25):
    with state_lock:
        state["chunks"], state["faiss_index"], state["bm25"] = chunks, index, bm25


# ------------------------------------------------------------------ models
class MessageTurn(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    top_k: int = Field(default=8, ge=1, le=30)
    history: List[MessageTurn] = Field(default_factory=list)


class SourceOut(BaseModel):
    chunk_id: int
    source: str
    page: int
    confidence: float
    rrf_score: float
    snippet: str


class ChatResponse(BaseModel):
    answer: str
    sources: List[SourceOut]


# ------------------------------------------------------------------ origin guard
def _allowed_origins() -> list[str]:
    port = os.getenv("APP_PORT", "8000")
    origins = {
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
        "http://127.0.0.1:8080",
        "http://localhost:8080",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    }
    origins.update(o.strip() for o in os.getenv("APP_ALLOWED_ORIGINS", "").split(",") if o.strip())
    return sorted(origins)


ALLOWED_ORIGINS = _allowed_origins()


def require_local_origin(request: Request):
    """CORS doesn't stop a cross-site form POST from executing; this does. No Origin header (curl, scripts) is allowed."""
    origin = request.headers.get("origin")
    if origin and origin not in ALLOWED_ORIGINS:
        raise HTTPException(status_code=403, detail="Cross-origin request blocked")


# ------------------------------------------------------------------ state
def rebuild_memory_state():
    """Load SQLite chunks + FAISS + BM25; re-embed if the index is missing, unreadable or out of sync."""
    with ingest_lock:
        purged = store.purge_empty_documents()
        if purged:
            logger.warning(f"Removed {purged} document record(s) that had no chunks")

        chunks = store.load_chunks() if os.path.exists(store.DB_PATH) else []
        if not chunks:
            _publish([], None, None)
            return

        index = None
        if os.path.exists(store.IDX_PATH):
            try:
                index = store.load_faiss()
            except Exception as e:
                logger.warning(f"Could not read FAISS index: {e}")
        if index is None or index.ntotal != len(chunks):
            logger.warning("FAISS index missing/out of sync with database - re-embedding all chunks")
            index = new_faiss_index(embed_texts([c["text"] for c in chunks]))
            store.save_faiss(index)

        _publish(chunks, index, build_bm25(chunks))


def ingest_pdf_file(file_path: Path, filename: str) -> dict:
    """Atomic: DB write is one transaction, and live state is swapped only after everything succeeded."""
    with ingest_lock:
        file_hash = get_file_hash(str(file_path))
        if store.document_exists(filename) or store.document_exists_by_hash(file_hash):
            raise DuplicateDocument(f"Document already ingested: {filename}")

        t0 = time.perf_counter()
        pages = extract_pages(str(file_path))
        t_extract = time.perf_counter() - t0

        chunks = chunk_pages(pages, source=filename, pdf_path=str(file_path))
        if not chunks:
            raise ValueError(
                "No extractable text found in PDF"
                + ("" if TESSERACT_CMD else " (looks scanned, and Tesseract is not installed)")
            )

        t0 = time.perf_counter()
        embeddings = embed_texts([c["text"] for c in chunks])
        t_embed = time.perf_counter() - t0
        t0 = time.perf_counter()

        old_chunks, old_index, _ = _snapshot()
        new_index = extend_faiss_index(old_index, embeddings)  # copy; old one stays valid for searches
        new_chunks = old_chunks + chunks

        store.add_document_with_chunks(filename, str(file_path), len(pages), file_hash, chunks)  # one transaction
        new_bm25 = build_bm25(new_chunks)
        try:
            store.save_faiss(new_index)
        except Exception as e:  # DB is committed; startup integrity check repairs the on-disk index
            logger.warning(f"Could not persist FAISS index (will rebuild on next start): {e}")

        _publish(new_chunks, new_index, new_bm25)
        logger.info(
            f"Ingested {filename}: {len(pages)} pages, {len(chunks)} chunks | "
            f"extract+OCR {t_extract:.1f}s | embed {t_embed:.1f}s | db+index {time.perf_counter() - t0:.1f}s"
        )
        return {"name": filename, "pages": len(pages), "chunks": len(chunks), "status": "ingested"}


def _discard_upload(dest: Path, filename: str):
    """Delete a failed upload - but never the file of a document that IS registered."""
    try:
        if dest.exists() and not store.document_exists(filename):
            dest.unlink()
    except OSError:
        pass


def process_watch_pdf(source_path: Path) -> dict:
    filename = source_path.name
    if store.document_exists(filename):
        raise DuplicateDocument(f"Document already ingested: {filename}")
    dest = UPLOAD_DIR / filename
    copied = dest.resolve() != source_path.resolve()
    if copied:
        shutil.copy2(source_path, dest)
    try:
        return ingest_pdf_file(dest, filename)
    except Exception:
        if copied:
            _discard_upload(dest, filename)
        raise


# ------------------------------------------------------------------ app
try:
    watcher: WatchFolder | None = WatchFolder(default_watch_dir(), process_watch_pdf)
except Exception:
    logger.exception("Watch folder disabled")
    watcher = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    rebuild_memory_state()  # 1. index fully loaded first
    if watcher:
        watcher.reconcile(store.document_exists)
        watcher.start()  # 2. then start watching
    yield
    if watcher:
        watcher.stop()


app = FastAPI(title="Offline Document Intelligence API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "knowledge_base": store.has_knowledge_base(),
        "documents": len(store.list_documents()),
    }


@app.get("/api/documents")
def documents():
    return [
        {"name": r[0], "path": r[1], "pages": r[2], "chunks": r[3], "added": r[4]}
        for r in store.list_documents()
    ]


# Registered here (before the frontend catch-all is mounted) so it never 404s.
@app.get("/api/watch-folder")
def watch_folder_status():
    if watcher is None:
        return {"path": "", "enabled": False, "processed": 0, "pending": [], "failed": [], "last_error": "disabled"}
    return watcher.status()


@app.post("/api/documents/upload", dependencies=[Depends(require_local_origin)])
def upload_document(file: UploadFile = File(...)):
    if not file.filename:
        raise HTTPException(status_code=400, detail="No file provided")
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")

    safe_name = os.path.basename(file.filename)
    if store.document_exists(safe_name):
        raise HTTPException(status_code=409, detail="Document already exists")

    dest = UPLOAD_DIR / safe_name
    with dest.open("wb") as f:
        shutil.copyfileobj(file.file, f)

    try:
        return ingest_pdf_file(dest, safe_name)
    except DuplicateDocument as e:
        _discard_upload(dest, safe_name)
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        _discard_upload(dest, safe_name)
        msg = str(e)
        raise HTTPException(status_code=422 if "No extractable text" in msg else 400, detail=msg)
    except Exception as e:
        logger.exception("Ingestion failed")
        _discard_upload(dest, safe_name)
        raise HTTPException(status_code=500, detail=f"Ingestion failed: {e}")


@app.post("/api/chat", response_model=ChatResponse)
def chat(req: ChatRequest):
    chunks, index, bm25 = _snapshot()  # consistent set of references; ingest swaps, never mutates
    if not chunks or index is None or bm25 is None:
        return ChatResponse(
            answer="No documents have been indexed yet. Upload a PDF or drop one into your watch folder.",
            sources=[],
        )

    history_dicts = [{"role": h.role, "content": h.content} for h in req.history]

    # 1. Rewrite follow-up questions if recent conversation exists
    search_query = req.query
    if history_dicts:
        search_query = rewrite_query_for_search(req.query, history_dicts)
        if search_query != req.query:
            logger.info(f"Rewrote query for retrieval: '{req.query}' -> '{search_query}'")

    # 2. Search FAISS and BM25 with the contextualized search query
    results = hybrid_search(search_query, chunks, index, bm25, top_k=req.top_k)
    if not results:
        return ChatResponse(answer=NO_INFO, sources=[])

    # 3. Generate answer (gracefully handles generate_answer with or without history arg)
    sig = inspect.signature(generate_answer)
    if "history" in sig.parameters:
        answer = generate_answer(req.query, results, history=history_dicts)
    else:
        answer = generate_answer(req.query, results)

    sources = [
        SourceOut(
            chunk_id=int(r.get("chunk_id", -1)),
            source=str(r.get("source", "Unknown")),
            page=int(r.get("page", 0)),
            confidence=float(r.get("confidence", 0.0)),
            rrf_score=float(r.get("rrf_score", 0.0)),
            snippet=str(r.get("text", ""))[:350].strip(),
        )
        for r in results
    ]
    return ChatResponse(answer=answer, sources=sources)


@app.post("/api/wipe", dependencies=[Depends(require_local_origin)])
def wipe():
    with ingest_lock:
        store.wipe()
        for f in UPLOAD_DIR.glob("*"):
            if f.is_file():
                try:
                    f.unlink()
                except OSError:
                    pass
        if watcher:
            watcher.reset()  # in-memory AND on-disk state, so Inbox PDFs can be indexed again
        _publish([], None, None)
    return {"status": "wiped"}


try:
    from voice import router as voice_router
    app.include_router(voice_router)
except Exception:
    logger.exception("Voice features disabled")

# Must stay LAST: the catch-all route swallows anything registered after it.
from serve_frontend import mount_frontend

mount_frontend(app)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.getenv("APP_HOST", "127.0.0.1"),
        port=int(os.getenv("APP_PORT", "8000")),
    )
