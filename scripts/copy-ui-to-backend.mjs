// Copies the static UI into backend/frontend so FastAPI can serve it.
// Accepts either dist/client or .output/public as the build output.
import { cpSync, rmSync, existsSync, mkdirSync, readdirSync } from "node:fs";

const src = ["dist/client", ".output/public"].find((d) => existsSync(`${d}/index.html`));
if (!src) throw new Error("No built UI found. Run npm run build:desktop-ui first");
if (!existsSync(`${src}/assets`) || readdirSync(`${src}/assets`).length === 0) {
  throw new Error(`${src}/assets is missing or empty — the UI build is incomplete`);
}

const dest = "backend/frontend";
mkdirSync("backend", { recursive: true });
rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
for (const f of ["favicon.ico", "robots.txt"]) {
  if (!existsSync(`${dest}/${f}`) && existsSync(`public/${f}`)) cpSync(`public/${f}`, `${dest}/${f}`);
}
console.log(`Copied ${src} -> ${dest} (${readdirSync(`${dest}/assets`).length} asset files)`);
