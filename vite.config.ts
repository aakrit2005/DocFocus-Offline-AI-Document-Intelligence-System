import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

const desktop = process.env["DESKTOP_BUILD"] === "1";

export default defineConfig(({ command }) => ({
  server: { port: 8080 },
  css: { transformer: "lightningcss" },
  resolve: {
    tsconfigPaths: true,
    dedupe: ["react", "react-dom", "@tanstack/react-query", "@tanstack/query-core"],
  },
  plugins: [
    tailwindcss(),
    tanstackStart({
      server: { entry: "server" },
      // FastAPI serves the desktop client as a static app, including on deep links.
      ...(desktop && {
        spa: { enabled: true, prerender: { outputPath: "/index.html", crawlLinks: false } },
      }),
    }),
    command === "build" && !desktop && nitro({ defaultPreset: "cloudflare-module" }),
    react(),
  ],
}));
