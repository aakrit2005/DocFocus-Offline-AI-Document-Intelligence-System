import hashlib
import io
import os
import re
import shutil
import unicodedata
from concurrent.futures import ThreadPoolExecutor

# Offline env vars MUST be set before transformers / sentence_transformers import.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"

import faiss
import numpy as np
import pdfplumber
import pymupdf
import pytesseract
from PIL import Image
from rank_bm25 import BM25Okapi
from sentence_transformers import SentenceTransformer

import config
from logging_config import logger

# ---------------------------------------------------------------- Tesseract
TESSERACT_CMD = shutil.which("tesseract")
if not TESSERACT_CMD and os.name == "nt":
    for _cand in (
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ):
        if os.path.exists(_cand):
            TESSERACT_CMD = _cand
            break
if TESSERACT_CMD:
    pytesseract.pytesseract.tesseract_cmd = TESSERACT_CMD
else:
    logger.warning("Tesseract not found - scanned pages will not be OCR'd.")
if hasattr(pytesseract.pytesseract, "environ"):
    pytesseract.pytesseract.environ = {**os.environ, "OMP_THREAD_LIMIT": "1"}

# ---------------------------------------------------------------- Embeddings
def _load_embedding_model():
    local = config.MODELS_DIR / "all-MiniLM-L6-v2"
    if local.is_dir():
        return SentenceTransformer(str(local))
    try:  # works only if already in the local HF cache (offline mode is on)
        return SentenceTransformer("all-MiniLM-L6-v2")
    except Exception as e:
        raise RuntimeError(
            f"Embedding model not found. Place all-MiniLM-L6-v2 at: {local}"
        ) from e


embedding_model = _load_embedding_model()
logger.info(f"Embedding model device: {getattr(embedding_model, 'device', 'unknown')}")

OCR_DPI = int(os.getenv("OCR_DPI", "150"))
OCR_MIN_CHARS = 40  # a page with fewer digital chars than this gets OCR'd
OCR_WORKERS = max(1, (os.cpu_count() or 4) - 1)

STOPWORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "what", "which", "who", "whom", "how", "when", "where", "why",
    "of", "in", "on", "at", "to", "for", "and", "or", "but", "with", "by",
    "from", "as", "it", "its", "this", "that", "these", "those", "there",
    "here", "do", "does", "did", "can", "could", "will", "would", "should",
    "may", "might", "about", "into", "over", "after", "before", "between",
    "out", "up", "down", "off", "than", "then", "so", "such", "no", "not",
    "only", "own", "same", "some", "any", "each", "few", "more", "most",
    "other", "also", "have", "has", "had", "if", "you", "your", "we", "our",
    "us", "he", "him", "his", "she", "her", "they", "them", "their", "i",
}

# \w misses combining vowel signs (matras) used by Hindi and other Indic scripts, so
# they're added explicitly (U+0900-U+0DFF minus the danda marks U+0964/0965).
_TOKEN_RE = re.compile(r"[\w\u0300-\u036f\u0900-\u0963\u0966-\u0dff]+")
_CONTROL_RE = re.compile(r"[\ufffd\u00ad\ue000-\uf8ff\x00-\x08\x0b\x0c\x0e-\x1f]")


def get_file_hash(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while block := f.read(65536):
            h.update(block)
    return h.hexdigest()


def clean_text(text: str) -> str:
    if not text:
        return ""
    text = unicodedata.normalize("NFKC", text)  # also expands ligatures (fi, fl, ...)
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", text)  # re-join words hyphenated across lines
    text = _CONTROL_RE.sub(" ", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def tokenize(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text).lower()
    tokens = []
    for t in _TOKEN_RE.findall(text):
        t = t.strip("_")
        if not t or t in STOPWORDS:
            continue
        if len(t) == 1 and t.isascii() and not t.isdigit():
            continue
        if t.isascii() and len(t) > 4 and t.endswith("s") and not t.endswith("ss"):
            t = t[:-1]
        tokens.append(t)
    return tokens


# ---------------------------------------------------------------- Extraction
def _ocr_page(pdf_path: str, page_index: int) -> str:
    """Each worker opens its own handle (PyMuPDF documents aren't thread-safe)."""
    try:
        doc = pymupdf.open(pdf_path)
        try:
            pix = doc[page_index].get_pixmap(dpi=OCR_DPI, colorspace=pymupdf.csGRAY)
            img = Image.frombytes("L", (pix.width, pix.height), pix.samples)
        finally:
            doc.close()
        if img.getextrema()[0] > 245:  # visually blank page: nothing to recognise
            return ""
        return clean_text(pytesseract.image_to_string(img, timeout=60))
    except Exception as e:
        logger.warning(f"OCR failed on page {page_index + 1}: {e}")
        return ""


def _extract_with_pdfplumber(pdf_path: str) -> list[str]:
    try:
        with pdfplumber.open(pdf_path) as pdf:
            return [clean_text(p.extract_text() or "") for p in pdf.pages]
    except Exception as e:
        raise ValueError(f"Could not read PDF: {e}") from e


def extract_pages(pdf_path: str) -> list[str]:
    """PyMuPDF text for every page; sparse pages (scans/diagrams) are OCR'd in parallel."""
    pages: list[str] = []
    need_ocr: list[int] = []
    try:
        doc = pymupdf.open(pdf_path)
        try:
            for i, page in enumerate(doc):
                text = clean_text(page.get_text("text"))
                pages.append(text)
                if len(text) < OCR_MIN_CHARS:
                    need_ocr.append(i)
        finally:
            doc.close()
    except Exception as e:
        logger.warning(f"PyMuPDF failed on {os.path.basename(pdf_path)}: {e}; trying pdfplumber")
        pages = _extract_with_pdfplumber(pdf_path)
        need_ocr = [i for i, t in enumerate(pages) if len(t) < OCR_MIN_CHARS]

    if need_ocr and TESSERACT_CMD:
        logger.info(f"OCR on {len(need_ocr)}/{len(pages)} sparse pages ({OCR_WORKERS} workers, {OCR_DPI} dpi)")
        with ThreadPoolExecutor(max_workers=min(OCR_WORKERS, len(need_ocr))) as ex:
            for i, txt in zip(need_ocr, ex.map(lambda i: _ocr_page(pdf_path, i), need_ocr)):
                if len(txt) > len(pages[i]):
                    pages[i] = txt
    return pages


# ---------------------------------------------------------------- Chunking
_UNIT_SPLIT = re.compile(r"(?<=[.!?\u0964])\s+|\n\s*\n")


def _split_long(unit: str, size: int) -> list[str]:
    out = []
    while len(unit) > size:
        cut = unit.rfind(" ", 0, size)
        if cut < size // 2:
            cut = size
        out.append(unit[:cut].strip())
        unit = unit[cut:].strip()
    if unit:
        out.append(unit)
    return out


def split_text(text: str, chunk_size: int = 600, overlap: int = 100) -> list[str]:
    """Pack whole sentences/paragraphs into chunks <= chunk_size, with sentence-level overlap."""
    units = []
    for u in _UNIT_SPLIT.split(text):
        u = " ".join(u.split())
        if u:
            units.extend(_split_long(u, chunk_size))

    chunks, cur, cur_len = [], [], 0
    for u in units:
        if cur and cur_len + len(u) + 1 > chunk_size:
            chunks.append(" ".join(cur))
            carry, n = [], 0
            for prev in reversed(cur):
                if n + len(prev) + 1 > overlap:
                    break
                carry.insert(0, prev)
                n += len(prev) + 1
            cur, cur_len = carry, n
            if cur_len + len(u) + 1 > chunk_size:
                cur, cur_len = [], 0
        cur.append(u)
        cur_len += len(u) + 1
    if cur:
        chunks.append(" ".join(cur))
    return chunks


def extract_document_outline(pdf_path: str, source: str, max_chars: int = 1500) -> list:
    """Bookmarks/TOC as 'summary' chunks, split on whole lines."""
    try:
        doc = pymupdf.open(pdf_path)
        try:
            toc = doc.get_toc()
            n_pages = len(doc)
        finally:
            doc.close()
        entries = [(lvl, title.strip(), page) for lvl, title, page in toc if title.strip()]
        lines = [f"- {'  ' * (lvl - 1)}{title} (page {page})" for lvl, title, page in entries]
        if not lines:
            return []

        # One compact "what is this document about" chunk: top-level chapter titles only.
        top = min(e[0] for e in entries)
        heads = [e for e in entries if e[0] == top]
        if len(heads) < 4:  # flat/short TOC: include one more level
            heads = [e for e in entries if e[0] <= top + 1]
        items, size = [], 0
        for _, title, page in heads:
            item = f"{title} (p.{page})"
            if size + len(item) > 1800:
                break
            items.append(item)
            size += len(item) + 2
        overview = {
            "text": f"OVERVIEW of '{source}' ({n_pages} pages). What this document covers - its main chapters and topics: "
                    + "; ".join(items),
            "source": source,
            "page": 1,
            "chunk_type": "overview",
        }

        blocks, cur, n = [], [], 0
        for line in lines:
            if cur and n + len(line) + 1 > max_chars:
                blocks.append("\n".join(cur))
                cur, n = [], 0
            cur.append(line)
            n += len(line) + 1
        if cur:
            blocks.append("\n".join(cur))

        return [overview] + [
            {
                "text": f"TABLE OF CONTENTS & OUTLINE for '{source}' (Section {i}):\n\n{b}",
                "source": source,
                "page": 1,
                "chunk_type": "summary",
            }
            for i, b in enumerate(blocks, start=1)
        ]
    except Exception as e:
        logger.warning(f"TOC extraction failed for {source}: {e}")
        return []


def chunk_pages(pages, source, chunk_size=600, overlap=100, pdf_path=None):
    rows = []
    if pdf_path and os.path.exists(pdf_path):
        rows.extend(extract_document_outline(pdf_path, source))
    for page_no, text in enumerate(pages, start=1):
        if not text.strip():
            continue
        for piece in split_text(text, chunk_size, overlap):
            rows.append({"text": piece, "source": source, "page": page_no, "chunk_type": "detail"})
    return rows


# ---------------------------------------------------------------- Indexes
def embed_texts(texts: list[str]) -> np.ndarray:
    emb = embedding_model.encode(
        texts,
        batch_size=64,
        show_progress_bar=False,
        convert_to_numpy=True,
        normalize_embeddings=True,
    )
    return np.ascontiguousarray(emb, dtype="float32")


def new_faiss_index(embeddings: np.ndarray) -> faiss.IndexFlatIP:
    index = faiss.IndexFlatIP(embeddings.shape[1])
    index.add(embeddings)
    return index


def extend_faiss_index(index, embeddings: np.ndarray):
    """Return a NEW index = old + embeddings. The old one is untouched, so concurrent searches stay safe."""
    if index is None:
        return new_faiss_index(embeddings)
    new_index = faiss.clone_index(index)
    new_index.add(embeddings)
    return new_index


def build_bm25(chunks: list[dict]) -> BM25Okapi:
    return BM25Okapi([tokenize(c["text"]) or ["_"] for c in chunks])