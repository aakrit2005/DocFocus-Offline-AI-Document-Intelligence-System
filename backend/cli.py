import os
import shutil
import requests
from rich import box
from rich.console import Console
from rich.markdown import Markdown
from rich.panel import Panel
from rich.prompt import Prompt
from rich.table import Table
import store
from ingestion import (build_bm25, chunk_pages, embed_texts, extract_pages,
                       new_faiss_index, tokenize, get_file_hash)
from llm import generate_answer
from search import hybrid_search, MAX_RRF as RRF_MAX
from logging_config import logger

console = Console()
DEFAULT_PDF = "sample_technical_manual.pdf"

REFUSAL_MARKERS = (
    "do not contain an answer", "do not contain the answer",
    "does not contain an answer", "does not contain the answer",
    "topic is mentioned", "mentioned in the documents",
    "but the answer is not provided", "answer is not provided",
    "can only answer based on", "cannot answer", "unable to answer",
)

# Fix 3: Startup Health Checks
def run_health_checks():
    console.print("[bold cyan]Running System Health Checks...[/bold cyan]")
    checks_passed = True
    
    # 1. Tesseract
    if shutil.which("tesseract") or os.path.exists(r"C:\Program Files\Tesseract-OCR\tesseract.exe"):
        console.print("  [green]✔[/green] Tesseract OCR found")
    else:
        console.print("  [red]✗[/red] Tesseract OCR NOT found (OCR will fail)")
        checks_passed = False

    # 2. Ollama
    try:
        resp = requests.get("http://localhost:11434/api/tags", timeout=5)
        if resp.status_code == 200:
            console.print("  [green]✔[/green] Ollama service reachable")
        else:
            raise Exception("Bad status")
    except Exception:
        console.print("  [yellow]⚠[/yellow] Ollama service NOT reachable (Q&A will fail, ingestion will work)")

    # 3. Database
    try:
        store._connect().close()
        console.print("  [green]✔[/green] SQLite database writable")
    except Exception:
        console.print("  [red]✗[/red] SQLite database error")
        checks_passed = False

    # 4. FAISS
    if store.has_knowledge_base():
        console.print("  [green]✔[/green] Existing FAISS index detected")
    
    console.print()
    return checks_passed

def refusal_kind(answer, query, results):
    low = answer.lower()
    if not any(m in low for m in REFUSAL_MARKERS):
        return None
    q_tokens = tokenize(query)
    if not q_tokens:
        return "total"
    evidence = " ".join(r["text"].lower() for r in results)
    hits = sum(1 for t in q_tokens if t in evidence)
    return "topic" if hits >= min(2, len(q_tokens)) else "total"

def banner():
    console.print()
    console.print(Panel(
        "[bold cyan]AIR-GAPPED INTELLIGENT DOCUMENT EXTRACTION PLATFORM[/bold cyan]\n"
        "[dim]Offline AI-powered document intelligence for secure organizations[/dim]\n"
        "[dim]Aakrit Singh • Abhinav Jha • Anubhav Tiwari | Mentor: Dr. Adarsh Malviya[/dim]",
        border_style="cyan", box=box.DOUBLE,
    ))
    console.print("  [green]●[/green] [bold green]OFFLINE MODE[/bold green] [dim]— all processing local, zero external API calls[/dim]\n")

# Fix 5 & 8: Atomic Ingestion & Backpressure (Sequential processing)
def upload_pdf(path, faiss_idx):
    name = os.path.basename(path)
    
    # FIX: Use document_exists(name) instead of document_exists_by_hash
    if store.document_exists(name):
        console.print(f"[yellow]{name} is already indexed. Use 'rebuild' to reprocess.[/yellow]")
        return None

    with console.status(f"[bold cyan]Extracting {name}..."):
        pages = extract_pages(path)
        rows = chunk_pages(pages, source=name)
        if not rows:
            console.print(f"[yellow]No text could be extracted from {name}.[/yellow]")
            return None

    with console.status("[bold cyan]Embedding new chunks..."):
        vectors = embed_texts([r["text"] for r in rows])
        if faiss_idx is None:
            faiss_idx = new_faiss_index(vectors)
        else:
            faiss_idx.add(vectors)

    store.add_chunks(rows)
    store.register_document(name, path, len(pages), len(rows))
    store.save_faiss(faiss_idx)

    console.print(f"  [green]✔[/green] [bold]{name}[/bold]: +{len(rows)} chunks "
                  f"from {len(pages)} pages added.\n")
    return faiss_idx

def rebuild_all(paths):
    store.wipe()
    all_rows, docs = [], []
    # Fix 8: Backpressure - process sequentially to avoid memory exhaustion
    for path in paths:
        name = os.path.basename(path)
        console.print(f"  [cyan]Extracting[/cyan] {name}...")
        pages = extract_pages(path)
        rows = chunk_pages(pages, source=name)
        file_hash = get_file_hash(path)
        docs.append((name, path, len(pages), len(rows), file_hash))
        all_rows.extend(rows)

    if not all_rows:
        console.print("[yellow]No extractable text found.[/yellow]")
        return None, None, []

    console.print("  [cyan]Embedding and indexing...[/cyan]")
    faiss_idx = new_faiss_index(embed_texts([r["text"] for r in all_rows]))
    
    conn = store._connect()
    try:
        conn.execute("BEGIN")
        start = conn.execute("SELECT COUNT(*) FROM chunks").fetchone()[0]
        conn.executemany(
            "INSERT INTO chunks (id, text, source, page) VALUES (?,?,?,?)",
            [(start + i, r["text"], r["source"], r["page"]) for i, r in enumerate(all_rows)]
        )
        for d in docs:
            conn.execute(
                "INSERT OR REPLACE INTO documents (name, path, pages, chunks, added, hash) VALUES (?,?,?,?,?,?)", d
            )
        conn.commit()
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        conn.close()
        
    store.save_faiss(faiss_idx)
    chunks = store.load_chunks()
    return faiss_idx, build_bm25(chunks), chunks

def load_or_build():
    if store.has_knowledge_base() and len(store.load_chunks()) > 0:
        with console.status("[bold green]Loading knowledge base from disk..."):
            chunks = store.load_chunks()
            return store.load_faiss(), build_bm25(chunks), chunks
    if os.path.exists(DEFAULT_PDF):
        console.print(f"[yellow]First run — building from {DEFAULT_PDF}...[/yellow]")
        return rebuild_all([DEFAULT_PDF])
    console.print("[yellow]No knowledge base yet. Add a PDF with: upload <path>[/yellow]")
    return None, None, []

def show_documents():
    rows = store.list_documents()
    if not rows:
        console.print("[yellow]No documents indexed yet.[/yellow]")
        return
    table = Table(title="📚 Indexed Documents", title_style="bold cyan", box=box.ROUNDED, border_style="dim")
    table.add_column("Document", style="green")
    table.add_column("Pages", justify="right", style="yellow")
    table.add_column("Chunks", justify="right", style="cyan")
    table.add_column("Added", justify="right", style="dim")
    for name, _path, pages, n_chunks, added in rows:
        table.add_row(name, str(pages), str(n_chunks), added)
    console.print(table)

def show_sources(results):
    table = Table(title="📎 Backend-Verified Sources", title_style="bold cyan", box=box.ROUNDED, border_style="dim")
    table.add_column("#", style="bold", width=2)
    table.add_column("Source", style="green", max_width=30)
    table.add_column("Page", justify="right", style="yellow")
    table.add_column("Confidence", style="magenta")
    table.add_column("Excerpt", overflow="fold")
    for i, r in enumerate(results, 1):
        conf = r.get("confidence", min(1.0, r["rrf_score"] / RRF_MAX))
        filled = round(conf * 10)
        bar = "█" * filled + "░" * (10 - filled)
        excerpt = " ".join(r["text"].split())[:140] + "..."
        table.add_row(str(i), r.get("source", "-"), str(r.get("page", "-")), f"{conf:.0%} {bar}", excerpt)
    console.print(table)

def answer_query(query, chunks, faiss_idx, bm25_idx, allowed_ids=None):
    with console.status("[bold cyan]🔍 Hybrid search (BM25 + FAISS + RRF)..."):
        results = hybrid_search(query, chunks, faiss_idx, bm25_idx, top_k=10, allowed_ids=allowed_ids)
    
    with console.status("[bold cyan]🧠 Local LLM generating grounded answer..."):
        answer = generate_answer(query, results)
        
    kind = refusal_kind(answer, query, results)
    if answer.startswith("Error") or kind is not None:
        logger.warning(f"Query refused or failed: {query[:50]}...")
        if kind == "topic":
            console.print(Panel(
                "[bold]Answer to the query not found, although the query is mentioned in a different context.[/bold]\n"
                "[dim]Hallucination guard active — the local LLM is restricted to retrieved evidence only.[/dim]",
                title="[bold red]💡 Answer[/bold red]", border_style="red", box=box.ROUNDED))
        else:
            console.print(Panel(
                "[bold]The indexed documents do not contain an answer to this query.[/bold]\n"
                "[dim]Hallucination guard active — the local LLM is restricted to retrieved evidence only.[/dim]",
                title="[bold red]💡 Answer[/bold red]", border_style="red", box=box.ROUNDED))
        show_sources(results)
        return
        
    logger.info(f"Successfully answered query: {query[:50]}...")
    console.print(Panel(Markdown(answer), title="[bold green]💡 Grounded Answer[/bold green]", border_style="green", box=box.ROUNDED))
    show_sources(results)

def main():
    banner()
    run_health_checks()
    faiss_idx, bm25_idx, chunks = load_or_build()
    if chunks:
        console.print(f"  [green]✔[/green] [bold]{len(chunks)}[/bold] chunks across [bold]{len(store.list_documents())}[/bold] document(s) ready.\n")
    
    active_source, allowed_ids = None, None
    while True:
        try:
            query = Prompt.ask("[bold yellow]❓ query[/bold yellow] [dim](help | docs | use | upload | stats | rebuild | quit)[/dim]").strip()
        except (KeyboardInterrupt, EOFError):
            console.print("\n[dim]Session ended — stay secure.[/dim]")
            break
            
        if not query:
            continue
        cmd = query.lower()
        
        if cmd in ("quit", "exit", "q"):
            console.print("[dim]Session ended — stay secure.[/dim]")
            break
        if cmd == "help":
            console.print("\n  [bold]Commands:[/bold]\n"
                          "  • [cyan]upload <path>[/cyan] — add a new PDF\n"
                          "  • [cyan]use <doc> / use all[/cyan] — restrict search scope\n"
                          "  • [cyan]docs[/cyan] — list indexed documents\n"
                          "  • [cyan]stats[/cyan] — knowledge base statistics\n"
                          "  • [cyan]rebuild[/cyan] — reprocess all documents\n"
                          "  • [cyan]quit[/cyan] — exit\n")
            continue
        if cmd == "docs":
            show_documents()
            continue
        if cmd == "stats":
            scope = active_source or "all documents"
            console.print(f"\n  [bold]Documents:[/bold] {len(store.list_documents())} | [bold]Chunks:[/bold] {len(chunks)} | [bold]Scope:[/bold] {scope}\n")
            continue
        if cmd == "use" or cmd.startswith("use "):
            target = query[len("use"):].strip().lower()
            if target in ("all", ""):
                active_source, allowed_ids = None, None
                console.print("[cyan]Search scope: ALL documents.[/cyan]")
            else:
                match = [n for (n, _p, _pg, _c, _a) in store.list_documents() if target in n.lower()]
                if not match:
                    console.print(f"[red]No indexed document matching '{target}'.[/red]")
                else:
                    active_source = match[0]
                    allowed_ids = [i for i, c in enumerate(chunks) if c["source"] == active_source]
                    console.print(f"[cyan]Search scope: {active_source} ({len(allowed_ids)} chunks).[/cyan]")
            continue
        if cmd == "rebuild":
            docs = store.list_documents()
            paths = [p for (_n, p, _pg, _c, _a) in docs if os.path.exists(p)]
            if not paths:
                console.print("[red]Nothing to rebuild — no source PDFs found.[/red]")
                continue
            faiss_idx, bm25_idx, chunks = rebuild_all(paths)
            active_source, allowed_ids = None, None
            console.print(f"  [green]✔[/green] Rebuilt: [bold]{len(chunks)}[/bold] chunks.\n")
            continue
        if cmd == "upload" or cmd.startswith("upload "):
            path = query[len("upload"):].strip().strip('"')
            if not path:
                path = Prompt.ask("PDF path").strip().strip('"')
            if not path.lower().endswith(".pdf"):
                console.print("[red]Only PDF files are supported.[/red]")
                continue
            if not os.path.exists(path):
                console.print(f"[red]File not found:[/red] {path}")
                continue
            new_idx = upload_pdf(path, faiss_idx)
            if new_idx is not None:
                faiss_idx = new_idx
                chunks = store.load_chunks()
                bm25_idx = build_bm25(chunks)
                active_source, allowed_ids = None, None
            continue
            
        if faiss_idx is None or not chunks:
            console.print("[yellow]Knowledge base is empty — upload a PDF first.[/yellow]")
            continue
            
        console.print()
        try:
            answer_query(query, chunks, faiss_idx, bm25_idx, allowed_ids=allowed_ids)
        except KeyboardInterrupt:
            console.print("\n[yellow]⚠ Query cancelled.[/yellow]")
        console.print()

if __name__ == "__main__":
    main()