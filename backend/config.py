"""Central paths. Override with DATA_DIR / MODELS_DIR / VOICES_DIR env vars.

Dev run: data lives next to the code (same place your current relative paths use
if you start the server from this folder). Frozen exe: ~/OfflineDocumentIntelligence/data.
"""
import os
import sys
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)
BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))


def _data_dir() -> Path:
    env = os.getenv("DATA_DIR")
    if env:
        return Path(env).expanduser().resolve()
    if FROZEN:
        return Path.home() / "OfflineDocumentIntelligence" / "data"
    return Path(__file__).resolve().parent


DATA_DIR = _data_dir()
DB_PATH = DATA_DIR / "knowledge_base.db"
IDX_PATH = DATA_DIR / "faiss.index"
UPLOAD_DIR = DATA_DIR / "uploads"
LOG_DIR = DATA_DIR / "logs"
MODELS_DIR = Path(os.getenv("MODELS_DIR", BASE_DIR / "models"))
VOICES_DIR = Path(os.getenv("VOICES_DIR", BASE_DIR / "voices"))

for _d in (DATA_DIR, UPLOAD_DIR, LOG_DIR):
    _d.mkdir(parents=True, exist_ok=True)
