# Windows desktop app (Electron)

The app opens in its own window (never a browser tab). Electron starts the Python
backend, waits for `GET /api/health` (every 500 ms, 90 s timeout), then loads
`http://127.0.0.1:8000`, which the backend serves together with the UI.

## 1. Put the backend in `backend/`
Copy `main.py, ingestion.py, llm.py, search.py, store.py, logging_config.py`
(and `requirements.txt`) into `backend/`, next to `serve_frontend.py`.
Append to the end of `backend/main.py`:

```python
from serve_frontend import mount_frontend
mount_frontend(app)

if __name__ == "__main__":
    import os, uvicorn
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("APP_PORT", "8000")))
```

## 2. Development
```powershell
npm install
npm run desktop:build            # builds UI into backend/frontend
cd backend; python main.py       # terminal 1
npm run desktop:dev              # terminal 2 (connects to running backend)
# or let Electron start it:
$env:ODI_START_BACKEND="1"; npm run desktop:dev
```

## 3. Package for Windows (run on Windows)
```powershell
npm run desktop:build
cd backend
pip install -r requirements.txt pyinstaller
pyinstaller main.py --name OfflineDocumentIntelligence --noconfirm --noconsole `
  --add-data "frontend;frontend" --collect-all faiss --collect-all rank_bm25
cd ..
npx electron-builder --win --x64    # or: npm run dist:win (does all UI steps)
```
Installer: `release/Offline Document Intelligence Setup *.exe`.
The PyInstaller folder becomes `resources/backend/` in the installed app.

Runtime requirements on the target PC: Tesseract OCR and Ollama (`llama3.2`)
installed locally. No internet is needed.

## Watch folder (auto-indexing)

`backend/watch_folder.py` indexes any PDF saved into a folder automatically.
Add this to `main.py`, before `mount_frontend(app)`:

```python
from watch_folder import start_watch_folder
start_watch_folder(app, lambda path: ingest_pdf(path))  # use your existing ingestion function
```

Default folder: `Documents\OfflineDocumentIntelligence\Inbox` (override with the `WATCH_FOLDER` env var).
The Documents page shows the folder path with Copy / Open buttons.
