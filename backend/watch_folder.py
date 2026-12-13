"""Watch folder: any PDF dropped into the Inbox is indexed automatically.

Created and wired in main.py (route is registered at import time, the thread is
started from lifespan after the index has loaded).

Folder: WATCH_FOLDER env var, default ~/Documents/OfflineDocumentIntelligence/Inbox
"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any, Callable

from logging_config import logger
from store import DuplicateDocument

POLL_SECONDS = 3.0
STATE_FILE = ".indexed.json"


def default_watch_dir() -> Path:
    env = os.getenv("WATCH_FOLDER")
    if env:
        return Path(env).expanduser()
    return Path.home() / "Documents" / "OfflineDocumentIntelligence" / "Inbox"


class WatchFolder:
    def __init__(self, folder: Path, ingest: Callable[[Path], Any]):
        self.folder = folder
        self.ingest = ingest
        self.state_path = folder / STATE_FILE
        self.lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.pending: list[str] = []
        self.failed: dict[str, str] = {}
        self.last_error: str | None = None
        self._sizes: dict[str, int] = {}
        self.folder.mkdir(parents=True, exist_ok=True)
        self.done: dict[str, str] = self._load()

    # ------------------------------------------------------------ state file
    def _load(self) -> dict[str, str]:
        try:
            return json.loads(self.state_path.read_text("utf-8"))
        except Exception:
            return {}

    def _save(self) -> None:
        try:
            tmp = self.state_path.with_suffix(".tmp")
            with self.lock:
                payload = json.dumps(self.done, indent=2)
            tmp.write_text(payload, "utf-8")
            os.replace(tmp, self.state_path)
        except Exception as e:  # folder may be read-only
            self.last_error = f"Could not save state: {e}"

    def reset(self) -> None:
        """Forget everything (called on wipe) so Inbox PDFs are indexed again."""
        with self.lock:
            self.done.clear()
            self.failed.clear()
            self.pending = []
            self.last_error = None
        self._sizes.clear()
        try:
            self.state_path.unlink(missing_ok=True)
        except OSError:
            pass

    def reconcile(self, exists: Callable[[str], bool]) -> None:
        """Drop 'done' entries whose document is no longer in the knowledge base."""
        with self.lock:
            self.done = {n: s for n, s in self.done.items() if exists(n)}
        self._save()

    # ------------------------------------------------------------ scanning
    def scan_once(self) -> None:
        try:
            entries = [
                p for p in self.folder.iterdir()
                if p.is_file() and p.suffix.lower() == ".pdf" and not p.name.startswith((".", "~$"))
            ]
        except OSError as e:
            self.last_error = f"Cannot read folder: {e}"
            return

        names = {p.name for p in entries}
        self._sizes = {k: v for k, v in self._sizes.items() if k in names}
        waiting: list[str] = []

        for p in sorted(entries):
            if self._stop.is_set():
                break
            try:
                st = p.stat()
            except OSError:
                continue
            sig = f"{st.st_size}:{int(st.st_mtime)}"
            with self.lock:
                if self.done.get(p.name) == sig or self.failed.get(p.name) == sig:
                    continue

            # Only ingest once the file stopped growing (copy finished).
            if self._sizes.get(p.name) != st.st_size:
                self._sizes[p.name] = st.st_size
                waiting.append(p.name)
                continue

            waiting.append(p.name)
            with self.lock:
                self.pending = waiting[:]
            try:
                logger.info(f"[watch] indexing {p.name}")
                self.ingest(p)
                with self.lock:
                    self.done[p.name] = sig
                    self.failed.pop(p.name, None)
                self._save()
                logger.info(f"[watch] indexed {p.name}")
            except DuplicateDocument:
                with self.lock:
                    self.done[p.name] = sig
                    self.failed.pop(p.name, None)
                self._save()
            except Exception as e:
                msg = str(e) or e.__class__.__name__
                with self.lock:
                    self.failed[p.name] = sig
                self.last_error = f"{p.name}: {msg}"
                logger.warning(f"[watch] failed {p.name}: {msg}")
            waiting.remove(p.name)

        with self.lock:
            self.pending = waiting

    # ------------------------------------------------------------ lifecycle
    def run(self) -> None:
        while not self._stop.is_set():
            try:
                self.scan_once()
            except Exception as e:
                self.last_error = str(e)
            self._stop.wait(POLL_SECONDS)

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self.run, name="watch-folder", daemon=True)
        self._thread.start()
        logger.info(f"[watch] watching {self.folder}")

    def stop(self) -> None:
        self._stop.set()

    def status(self) -> dict[str, Any]:
        with self.lock:
            return {
                "path": str(self.folder.resolve()),
                "enabled": True,
                "processed": len(self.done),
                "pending": list(self.pending),
                "failed": list(self.failed.keys()),
                "last_error": self.last_error,
            }