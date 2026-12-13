const { contextBridge, ipcRenderer } = require("electron");

// Minimal, safe bridge for the splash/error screens and the watch folder.
contextBridge.exposeInMainWorld("desktop", {
  isDesktop: true,
  retry: () => ipcRenderer.send("backend:retry"),
  quit: () => ipcRenderer.send("app:quit"),
  openFolder: (dir) => ipcRenderer.invoke("folder:open", String(dir)),
});
