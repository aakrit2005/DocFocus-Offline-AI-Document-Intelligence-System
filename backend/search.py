import os
import re
from functools import lru_cache

import faiss  # noqa: F401  (index objects come from ingestion)
import numpy as np

from ingestion import embedding_model, tokenize
from logging_config import logger

RRF_K = 60
SIMILARITY_THRESHOLD = 0.28  # cosine >= this: semantically relevant
BM25_MIN_SCORE = 2.0         # keyword-only hits must score at least this...
COSINE_FLOOR = 0.15          # ...AND not be semantically unrelated
MAX_OUTLINE_CHUNKS = 2
MAX_OVERVIEW_CHUNKS = 3
OUTLINE_TYPES = ("overview", "summary")  # both tags mark TOC/outline chunks
FALLBACK_CHUNKS = 3          # closest chunks handed to the LLM when nothing passes the gates

# Optional cross-encoder reranker (off by default). Enable with USE_RERANKER=1.
# The model downloads on first use, so bundle it for offline installs (set RERANK_MODEL to a local path).
USE_RERANKER = os.getenv("USE_RERANKER", "0") == "1"
RERANK_MODEL = os.getenv("RERANK_MODEL", "cross-encoder/ms-marco-MiniLM-L-6-v2")
_reranker = None
_reranker_failed = False

# ---------------------------------------------------------------------------
# Query routing: "what is this book about?" / "summarize" need whole-document
# context, not the passages that happen to share words with the question.
# ---------------------------------------------------------------------------
_DOC = (
    r"(?:book|document|doc|pdf|paper|file|text|report|handbook|story|novel|article|"
    r"contract|agreement|policy|manual|thesis|essay|notes)"
)
_BROAD_RE = re.compile(
    rf"\b(?:summari[sz]e|summary|overview|outline|table of contents|gist|tl;?dr"
    rf"|main (?:topics|points|ideas|themes?)|key (?:topics|points|takeaways|themes?)"
    rf"|tell me about (?:this|the) {_DOC})\b"
)
# "what is this book about", "what's the document about", "what does this contract cover"
# Anchored to the end so "what does the report say about revenue" is NOT treated as broad.
_ABOUT_RE = re.compile(
    rf"\bwhat(?:'s|s| is| does| do)?\b.{{0,40}}\b{_DOC}\b.{{0,25}}\b(?:about|cover|covers|contain|contains)\s*[?.!]*\s*$"
)
_THIS_ABOUT_RE = re.compile(r"\bwhat(?:'s|s| is)\s+(?:this|it|that)\s+(?:all\s+)?about\s*[?.!]*\s*$")
# "summarize section 4.2", "what does chapter 3 say", "the termination clause": scoped, not broad.
_SCOPED_RE = re.compile(
    r"\b(?:(?:section|clause|article|chapter|paragraph|page|schedule|annex|appendix)s?\s+"
    r"(?:\d+(?:\.\d+)*|[ivxlc]+\b|[a-z]\b)|clauses?|provisions?)"
)


def is_broad_query(query: str) -> bool:
    """'What is this book about?' / 'summarize' - questions no single passage answers."""
    q = query.lower().strip()
    if _SCOPED_RE.search(q):
        return False
    return bool(_BROAD_RE.search(q) or _ABOUT_RE.search(q) or _THIS_ABOUT_RE.search(q))


@lru_cache(maxsize=128)
def _get_query_embedding(query: str):
    return np.ascontiguousarray(
        embedding_model.encode([query], convert_to_numpy=True, normalize_embeddings=True),
        dtype="float32",
    )


def reciprocal_rank_fusion(ranked_lists, k=RRF_K):
    fused = {}
    for ranked_list in ranked_lists:
        for rank, chunk_id in enumerate(ranked_list, start=1):
            fused[chunk_id] = fused.get(chunk_id, 0.0) + 1.0 / (k + rank)
    return sorted(fused.items(), key=lambda x: x[1], reverse=True)


def _cosine(index, q_emb, cid: int) -> float:
    """True cosine for a chunk FAISS didn't return (BM25-only hit)."""
    try:
        return float(np.dot(q_emb[0], index.reconstruct(int(cid))))
    except Exception:
        return 0.0


def _result(cid: int, chunks: list, cos: float, rrf: float = 0.0, **extra) -> dict:
    return {
        **chunks[cid],
        "chunk_id": cid,
        "rrf_score": rrf,
        "confidence": max(0.0, min(1.0, cos)),
        **extra,
    }


def _target_sources(query: str, chunks: list) -> list:
    """Which document a broad question is about: any file named in the query,
    otherwise the most recently ingested one (assumes chunks are appended in ingest order)."""
    seen = list(dict.fromkeys(c.get("source") for c in chunks))
    q = query.lower()
    named = []
    for s in seen:
        stem = os.path.splitext(str(s))[0].lower() if s else ""
        if len(stem) >= 4 and stem in q:
            named.append(s)
    return named or seen[-1:]


def _coverage_sample(chunks: list, targets: list, n: int, skip: set) -> list:
    """Evenly spaced body chunks across the target document(s): a representative
    sample of the whole text instead of whichever passages match the question's words."""
    if n <= 0:
        return []
    body = {}
    for cid, c in enumerate(chunks):
        if cid in skip or c.get("source") not in targets:
            continue
        if c.get("chunk_type") in OUTLINE_TYPES:
            continue
        body.setdefault(c.get("source"), []).append(cid)
    if not body:
        return []
    per_doc = max(1, n // len(body))
    picks = []
    for ids in body.values():
        k = min(per_doc, len(ids))
        if k == len(ids):
            sel = ids
        elif k == 1:
            sel = [ids[0]]
        else:
            sel = [ids[round(i * (len(ids) - 1) / (k - 1))] for i in range(k)]
        picks.extend(sel)
    return picks[:n]


def _rerank(query: str, candidates: list) -> list:
    """Reorder candidates with a cross-encoder. Never raises; falls back to RRF order."""
    global _reranker, _reranker_failed
    if not USE_RERANKER or _reranker_failed or len(candidates) < 2:
        return candidates
    try:
        if _reranker is None:
            from sentence_transformers import CrossEncoder

            _reranker = CrossEncoder(RERANK_MODEL)
        scores = _reranker.predict([(query, c.get("text", "")) for c in candidates])
        for c, s in zip(candidates, scores):
            c["rerank_score"] = float(s)
        return sorted(candidates, key=lambda c: c["rerank_score"], reverse=True)
    except Exception as e:
        _reranker_failed = True  # don't retry (and re-attempt a download) on every query
        logger.warning(f"Reranker disabled: {e}")
        return candidates


def hybrid_search(query: str, chunks: list, faiss_index, bm25_index, top_k: int = 8):
    """Returns up to top_k chunk dicts.

    Extra keys on results:
      sampled=True         coverage-sampled body chunk (broad questions)
      low_confidence=True  nothing passed the relevance gates; these are just the closest chunks
    """
    if not chunks or faiss_index is None or bm25_index is None:
        return []
    if faiss_index.ntotal != len(chunks):
        logger.error(f"Index/chunk mismatch ({faiss_index.ntotal} vs {len(chunks)}); restart to rebuild.")
        return []

    q_emb = _get_query_embedding(query.strip())
    num_to_search = min(len(chunks), max(top_k * 4, 20))

    # 1. Dense (cosine) search
    scores, ids = faiss_index.search(q_emb, num_to_search)
    faiss_scores, faiss_ranked = {}, []
    for score, idx in zip(scores[0].tolist(), ids[0].tolist()):
        if 0 <= idx < len(chunks):
            faiss_scores[idx] = float(score)
            faiss_ranked.append(idx)

    # 2. BM25 search
    tokens = tokenize(query) or query.lower().split()
    bm25_scores = np.asarray(bm25_index.get_scores(tokens))
    order = np.argsort(bm25_scores)[::-1][:num_to_search]
    bm25_ranked = [int(i) for i in order if bm25_scores[i] > 0]

    def cos_of(cid: int) -> float:
        c = faiss_scores.get(cid)
        return c if c is not None else _cosine(faiss_index, q_emb, cid)

    results, used, targets = [], set(), None

    # 3. Broad questions: overview chunk(s) + an even sample across the document, no relevance gate.
    #    Two slots stay free for genuinely relevant hits.
    if is_broad_query(query):
        targets = _target_sources(query, chunks)
        for cid, chunk in enumerate(chunks):
            if chunk.get("chunk_type") in OUTLINE_TYPES and chunk.get("source") in targets:
                results.append(_result(cid, chunks, cos_of(cid)))
                used.add(cid)
                if len(results) >= MAX_OVERVIEW_CHUNKS:
                    break
        reserve = max(3, top_k - 2)
        for cid in sorted(_coverage_sample(chunks, targets, reserve - len(results), used)):
            results.append(_result(cid, chunks, cos_of(cid), sampled=True))
            used.add(cid)

    # 4. Fuse dense + keyword rankings, then gate on real relevance
    fused = reciprocal_rank_fusion([faiss_ranked, bm25_ranked])
    slots = max(0, top_k - len(results))
    if slots:
        pool = slots * 2 if (USE_RERANKER and not _reranker_failed) else slots
        candidates, outline_count = [], 0
        for cid, rrf_score in fused:
            if cid in used:
                continue
            if targets is not None and chunks[cid].get("source") not in targets:
                continue  # broad question about one document: don't pad with other documents
            cosine_sim = cos_of(cid)
            semantic_ok = cosine_sim >= SIMILARITY_THRESHOLD
            keyword_ok = float(bm25_scores[cid]) >= BM25_MIN_SCORE and cosine_sim >= COSINE_FLOOR
            if not (semantic_ok or keyword_ok):
                continue
            if chunks[cid].get("chunk_type") in OUTLINE_TYPES:
                if outline_count >= MAX_OUTLINE_CHUNKS:
                    continue
                outline_count += 1
            candidates.append(_result(cid, chunks, cosine_sim, rrf_score))
            if len(candidates) >= pool:
                break
        results.extend(_rerank(query, candidates)[:slots])

    # 5. Never hand the LLM nothing: fall back to the closest chunks, flagged low-confidence,
    #    so it can say what the document does cover instead of refusing outright.
    if not results:
        for cid, rrf_score in fused[:FALLBACK_CHUNKS]:
            results.append(_result(cid, chunks, cos_of(cid), rrf_score, low_confidence=True))

    return results[:top_k]