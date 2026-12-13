"""Serve the built React UI from FastAPI (same origin as /api/*).

Add to the END of main.py (after all /api routes are registered):

    from serve_frontend import mount_frontend
    mount_frontend(app)

    if __name__ == "__main__":
        import os, uvicorn
        uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("APP_PORT", "8000")))
"""
import mimetypes
import os
import sys
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# Windows often has broken registry entries (e.g. .js / .css -> text/plain or
# text/html). Browsers refuse such scripts/styles, causing a white screen.
mimetypes.init()
for _type, _ext in [
    ("application/javascript", ".js"),
    ("application/javascript", ".mjs"),
    ("text/css", ".css"),
    ("image/svg+xml", ".svg"),
    ("application/json", ".json"),
    ("image/x-icon", ".ico"),
    ("font/woff2", ".woff2"),
]:
    mimetypes.add_type(_type, _ext)


def _frontend_dir() -> Path:
    # PyInstaller unpacks data files into sys._MEIPASS
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    return Path(os.getenv("APP_FRONTEND_DIR", base / "frontend"))


def mount_frontend(app: FastAPI) -> None:
    root = _frontend_dir()
    index = root / "index.html"
    if not index.exists():
        print(f"[frontend] not found at {root}; serving API only")
        return
    if not (root / "assets").exists():
        print(f"[frontend] WARNING: {root / 'assets'} is missing — the UI will not load")
    else:
        app.mount("/assets", StaticFiles(directory=root / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404)
        candidate = (root / full_path).resolve()
        if full_path and candidate.is_file() and root.resolve() in candidate.parents:
            return FileResponse(candidate)
        # Missing files (anything with an extension) must 404, never return HTML.
        if full_path.startswith("assets/") or "." in full_path.rsplit("/", 1)[-1]:
            raise HTTPException(status_code=404, detail="File not found")
        return FileResponse(index)  # client-side routes like /documents
