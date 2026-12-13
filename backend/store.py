import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime

import faiss

import config

DB_PATH = str(config.DB_PATH)
IDX_PATH = str(config.IDX_PATH)


class DuplicateDocument(ValueError):
    """Raised when a document (by name or content hash) is already ingested."""


@contextmanager
def _db():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    try:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS documents ("
            "name TEXT PRIMARY KEY, path TEXT, pages INTEGER, chunks INTEGER, added TEXT, hash TEXT DEFAULT '')"
        )
        conn.execute(
            "CREATE TABLE IF NOT EXISTS chunks ("
            "id INTEGER PRIMARY KEY, text TEXT, source TEXT, page INTEGER, chunk_type TEXT DEFAULT 'detail')"
        )
        # Migrations for databases created by older versions
        doc_cols = {r[1] for r in conn.execute("PRAGMA table_info(documents)")}
        if "hash" not in doc_cols:
            conn.execute("ALTER TABLE documents ADD COLUMN hash TEXT DEFAULT ''")
        chunk_cols = {r[1] for r in conn.execute("PRAGMA table_info(chunks)")}
        if "chunk_type" not in chunk_cols:
            conn.execute("ALTER TABLE chunks ADD COLUMN chunk_type TEXT DEFAULT 'detail'")
        conn.execute("CREATE INDEX IF NOT EXISTS idx_documents_hash ON documents(hash)")
        conn.commit()
        yield conn
    finally:
        conn.close()


def has_knowledge_base():
    return os.path.exists(IDX_PATH) and os.path.exists(DB_PATH)


def document_exists(name: str) -> bool:
    with _db() as conn:
        return conn.execute("SELECT 1 FROM documents WHERE name=?", (name,)).fetchone() is not None


def document_exists_by_hash(file_hash: str) -> bool:
    if not file_hash:
        return False
    with _db() as conn:
        return conn.execute("SELECT 1 FROM documents WHERE hash=?", (file_hash,)).fetchone() is not None


def add_document_with_chunks(name: str, path: str, pages: int, file_hash: str, rows: list):
    """Register the document AND its chunks in ONE transaction (all or nothing)."""
    with _db() as conn:
        try:
            conn.execute("BEGIN IMMEDIATE")
            with conn:
                start = conn.execute("SELECT COALESCE(MAX(id) + 1, 0) FROM chunks").fetchone()[0]
                conn.execute(
                    "INSERT INTO documents (name, path, pages, chunks, added, hash) VALUES (?,?,?,?,?,?)",
                    (name, path, pages, len(rows), datetime.now().strftime("%Y-%m-%d %H:%M"), file_hash),
                )
                conn.executemany(
                    "INSERT INTO chunks (id, text, source, page, chunk_type) VALUES (?,?,?,?,?)",
                    [
                        (start + i, r["text"], r["source"], r["page"], r.get("chunk_type", "detail"))
                        for i, r in enumerate(rows)
                    ],
                )
        except sqlite3.IntegrityError as e:
            raise DuplicateDocument(f"Document already ingested: {name}") from e


def purge_empty_documents() -> int:
    """Remove documents registered with no chunks (left by failed ingests in older versions)."""
    with _db() as conn:
        with conn:
            cur = conn.execute("DELETE FROM documents WHERE name NOT IN (SELECT DISTINCT source FROM chunks)")
            return cur.rowcount


def list_documents():
    with _db() as conn:
        return conn.execute("SELECT name, path, pages, chunks, added FROM documents ORDER BY added").fetchall()


def load_chunks():
    with _db() as conn:
        rows = conn.execute("SELECT text, source, page, chunk_type FROM chunks ORDER BY id").fetchall()
    return [{"text": t, "source": s, "page": p, "chunk_type": ct} for t, s, p, ct in rows]


def save_faiss(index):
    tmp = IDX_PATH + ".tmp"
    faiss.write_index(index, tmp)
    os.replace(tmp, IDX_PATH)  # atomic: never leaves a half-written index


def load_faiss():
    return faiss.read_index(IDX_PATH)


def wipe():
    for f in (DB_PATH, IDX_PATH, IDX_PATH + ".tmp"):
        if os.path.exists(f):
            try:
                os.remove(f)
            except OSError:
                pass