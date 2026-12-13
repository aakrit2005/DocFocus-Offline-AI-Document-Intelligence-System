// Ensures dist/client/index.html exists so the Python backend can serve the UI
// as static files (no Node/Worker runtime needed on desktop).
//
// Depending on the platform/toolchain, Nitro prerenders "/" into either
// dist/client/index.html or .output/public/index.html. Older setups emitted
// only a server bundle, so we render it manually as a last fallback.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import path from "node:path";

const clientDir = path.resolve("dist/client");
const clientIndex = path.join(clientDir, "index.html");
const outputPublic = path.resolve(".output/public");

if (existsSync(clientIndex)) {
  console.log("dist/client/index.html already prerendered — nothing to do");
  process.exit(0);
}

if (existsSync(path.join(outputPublic, "index.html"))) {
  mkdirSync(clientDir, { recursive: true });
  cpSync(outputPublic, clientDir, { recursive: true });
  console.log("Copied .output/public -> dist/client");
  process.exit(0);
}

const serverEntry = [
  path.resolve("dist/server/index.mjs"),
  path.resolve(".output/server/index.mjs"),
].find((p) => existsSync(p));

if (!serverEntry) {
  throw new Error(
    "No prerendered index.html (dist/client or .output/public) and no server bundle found. Run the UI build first.",
  );
}

const mod = await import(pathToFileURL(serverEntry).href);
const handler = mod.default;
const res = await handler.fetch(
  new Request("http://127.0.0.1:8000/"),
  {},
  { waitUntil() {}, passThroughOnException() {} },
);
if (!res.ok) throw new Error(`SPA export failed: HTTP ${res.status}`);
const html = await res.text();
mkdirSync(clientDir, { recursive: true });
writeFileSync(clientIndex, html);
console.log(`Wrote dist/client/index.html (${html.length} bytes)`);
