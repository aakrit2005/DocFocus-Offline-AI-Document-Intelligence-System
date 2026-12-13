// Offline Document Intelligence — Electron desktop shell.
// Starts the local Python backend as a sidecar, waits for /api/health,
// then loads http://127.0.0.1:8000 in a native BrowserWindow (never a browser tab).
const { app, BrowserWindow, Menu, ipcMain, shell } = require("electron");
const { spawn, execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const net = require("node:net");
const http = require("node:http");

const APP_TITLE = "DOCFOCUS";
const HOST = "127.0.0.1";
const PORT = 8000;
const APP_URL = `http://${HOST}:${PORT}`;
const HEALTH_URL = `${APP_URL}/api/health`;
const POLL_MS = 500;
const TIMEOUT_MS = 90_000;
const BG = "#f9fafb";

// Dev options (env):
//   ODI_START_BACKEND=1   also spawn `python main.py` in development
//   ODI_BACKEND_DIR=...   folder containing main.py (default: ./backend)
//   ODI_PYTHON=python     python executable
const isDev = !app.isPackaged;
const PY = process.platform === "win32" ? "python" : "python3";

// Linux: Chromium's sandbox needs a setuid helper. Running as root (or in a
// container that has none) makes Electron refuse to launch, so drop the sandbox.
if (
  process.platform === "linux" &&
  typeof process.getuid === "function" &&
  process.getuid() === 0
) {
  app.commandLine.appendSwitch("no-sandbox");
}

let splashWin = null;
let mainWin = null;
let backend = null;
let backendLog = "";
let quitting = false;

// ---------- single instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const w = mainWin || splashWin;
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
}

// ---------- helpers ----------
function appendLog(chunk) {
  backendLog += chunk.toString();
  if (backendLog.length > 20000) backendLog = backendLog.slice(-20000);
}

function pingHealth() {
  return new Promise((resolve) => {
    const req = http.get(HEALTH_URL, { timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode >= 200 && res.statusCode < 300);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    srv.listen(port, HOST);
  });
}

function resolveBackendCommand() {
  if (!isDev) {
    const dir = path.join(process.resourcesPath, "backend");
    for (const name of ["OfflineDocumentIntelligence.exe", "backend.exe"]) {
      const exe = path.join(dir, name);
      if (fs.existsSync(exe)) return { cmd: exe, args: [], cwd: dir };
    }
    throw new Error(
      `Backend executable not found in ${dir}\n(expected OfflineDocumentIntelligence.exe or backend.exe)`,
    );
  }
  if (process.env.ODI_START_BACKEND !== "1") return null; // connect to existing backend
  const cwd = process.env.ODI_BACKEND_DIR || path.join(__dirname, "..", "backend");
  const py = process.env.ODI_PYTHON || (process.platform === "win32" ? "python" : "python3");
  return { cmd: py, args: ["main.py"], cwd };
}

function startBackend() {
  const spec = resolveBackendCommand();
  if (!spec) return;
  backendLog = "";
  backend = spawn(spec.cmd, spec.args, {
    cwd: spec.cwd,
    env: { ...process.env, APP_HEADLESS: "1", APP_PORT: String(PORT) },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  backend.stdout.on("data", appendLog);
  backend.stderr.on("data", appendLog);
  backend.on("error", (e) => appendLog(`\n[spawn error] ${e.message}\n`));
  backend.on("exit", (code, signal) => {
    appendLog(`\n[backend exited] code=${code} signal=${signal}\n`);
    backend = null;
  });
}

function killBackend() {
  if (!backend || backend.killed) return;
  const pid = backend.pid;
  try {
    if (process.platform === "win32") {
      // /T kills the whole process tree (PyInstaller bootloader + child).
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], () => {});
    } else {
      backend.kill("SIGTERM");
    }
  } catch {
    /* ignore */
  }
  backend = null;
}

async function waitForHealth() {
  const start = Date.now();
  while (Date.now() - start < TIMEOUT_MS) {
    if (await pingHealth()) return true;
    if (!isDev && !backend) return false; // process died
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  return false;
}

// ---------- windows ----------
function screenHtml(body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${APP_TITLE}</title>
<style>
  html,body{margin:0;height:100%;background:${BG};color:#111827;
    font:14px/1.5 "Segoe UI",system-ui,-apple-system,sans-serif;-webkit-user-select:none}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;box-sizing:border-box;text-align:center}
  .spin{width:34px;height:34px;border:3px solid #e0e7ff;border-top-color:#4f46e5;border-radius:50%;animation:s 0.9s linear infinite}
  @keyframes s{to{transform:rotate(360deg)}}
  h1{font-size:17px;font-weight:600;margin:6px 0 0}
  p{margin:0;color:#6b7280;font-size:12.5px}
  pre{width:100%;max-height:220px;overflow:auto;text-align:left;background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:12px;font:11.5px/1.45 Consolas,monospace;color:#374151;white-space:pre-wrap;-webkit-user-select:text}
  .row{display:flex;gap:8px;margin-top:6px}
  button{border:1px solid #e5e7eb;background:#fff;border-radius:10px;padding:8px 18px;font:inherit;cursor:pointer}
  button.primary{background:#4f46e5;border-color:#4f46e5;color:#fff}
</style></head><body><div class="wrap">${body}</div></body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
}

function loadScreen(win, html) {
  return win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function createSplash() {
  splashWin = new BrowserWindow({
    width: 460,
    height: 300,
    resizable: false,
    frame: true,
    title: APP_TITLE,
    backgroundColor: BG,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  splashWin.setMenu(null);
  splashWin.once("ready-to-show", () => splashWin && splashWin.show());
  splashWin.on("closed", () => {
    splashWin = null;
    if (!mainWin && !quitting) app.quit();
  });
  loadScreen(
    splashWin,
    screenHtml(
      `<div class="spin"></div><h1>Starting ${APP_TITLE}...</h1><p>Loading local document engine</p>`,
    ),
  );
}

function showError(message, details) {
  if (!splashWin) createSplash();
  splashWin.setResizable(true);
  splashWin.setSize(640, 460);
  splashWin.center();
  loadScreen(
    splashWin,
    screenHtml(`<h1>${escapeHtml(message)}</h1>
      <p>The local document engine could not be reached at ${APP_URL}.</p>
      <pre>${escapeHtml(details || "No details available.")}</pre>
      <div class="row">
        <button class="primary" onclick="window.desktop.retry()">Retry</button>
        <button onclick="window.desktop.quit()">Quit</button>
      </div>`),
  );
}

function createMainWindow() {
  mainWin = new BrowserWindow({
    title: APP_TITLE,
    width: 1350,
    height: 850,
    minWidth: 1000,
    minHeight: 700,
    backgroundColor: BG,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  mainWin.setMenu(null);

  // Stale cached responses from an earlier broken launch cause a white screen.
  mainWin.webContents.session.clearCache().catch(() => {});

  // Surface renderer errors in the terminal.
  mainWin.webContents.on("console-message", (...args) => {
    const d = args[1] && typeof args[1] === "object" ? args[1] : null;
    const level = d ? d.level : args[1];
    const msg = d ? d.message : args[2];
    if (level === "error" || level === 3 || level === "warning" || level === 2) {
      console.log(`[renderer] ${msg}`);
    }
  });
  mainWin.webContents.on("did-fail-load", (_e, code, desc, url) => {
    console.log(`[renderer] failed to load ${url}: ${desc} (${code})`);
  });

  // F12 / Ctrl+Shift+I = DevTools, Ctrl+R / F5 = hard reload.
  mainWin.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const key = String(input.key).toLowerCase();
    if (key === "f12" || (input.control && input.shift && key === "i")) {
      mainWin.webContents.toggleDevTools();
      event.preventDefault();
    } else if (key === "f5" || (input.control && key === "r")) {
      mainWin.webContents.reloadIgnoringCache();
      event.preventDefault();
    }
  });

  // Keep the page title fixed and never hand navigation to an external browser.
  mainWin.on("page-title-updated", (e) => e.preventDefault());
  mainWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWin.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(APP_URL)) e.preventDefault();
  });

  mainWin.once("ready-to-show", () => {
    mainWin.show();
    if (splashWin) splashWin.destroy();
  });
  mainWin.on("closed", () => {
    mainWin = null;
  });
  mainWin.loadURL(APP_URL);
}

// ---------- boot ----------
async function boot() {
  if (!splashWin) createSplash();
  else
    loadScreen(
      splashWin,
      screenHtml(
        `<div class="spin"></div><h1>Starting ${APP_TITLE}...</h1><p>Loading local document engine</p>`,
      ),
    );

  const willSpawn = !isDev || process.env.ODI_START_BACKEND === "1";
  if (willSpawn) {
    // Something already answering health on 8000? Reuse only in dev.
    const free = await isPortFree(PORT);
    if (!free) {
      if (isDev && (await pingHealth())) return createMainWindow();
      return showError(
        "Backend failed to start",
        `Port ${PORT} is already in use by another program.\nClose the other application using port ${PORT} (or a previous instance of this app) and click Retry.`,
      );
    }
    try {
      startBackend();
    } catch (e) {
      return showError("Backend failed to start", e.message);
    }
  }

  const ok = await waitForHealth();
  if (ok) return createMainWindow();

  killBackend();
  const hint = willSpawn
    ? backendLog || `No response from ${HEALTH_URL} within ${TIMEOUT_MS / 1000}s.`
    : `No backend responded at ${HEALTH_URL} within ${TIMEOUT_MS / 1000}s.\nStart it with: python main.py\n(or set ODI_START_BACKEND=1 to let the app start it).`;
  showError("Backend failed to start", hint);
}

ipcMain.on("backend:retry", () => {
  killBackend();
  if (splashWin) {
    splashWin.setSize(460, 300);
    splashWin.center();
  }
  boot();
});
ipcMain.on("app:quit", () => app.quit());
// Open a local folder (e.g. the watch folder) in Windows Explorer.
ipcMain.handle("folder:open", async (_e, dir) => {
  if (typeof dir !== "string" || !dir) return "Invalid folder";
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* ignore */
  }
  return shell.openPath(dir);
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  boot();
});

app.on("before-quit", () => {
  quitting = true;
  killBackend();
});
app.on("will-quit", killBackend);
app.on("window-all-closed", () => app.quit());
process.on("exit", killBackend);
