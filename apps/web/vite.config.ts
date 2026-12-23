import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const api = "http://127.0.0.1:4317";

// mode "public" is the GitHub Pages build: __LOCAL__ is false, so the Manage screen and every
// local-only branch are removed at build time.
export default defineConfig(({ mode }) => ({
  root: here,
  base: "./",
  plugins: [react()],
  define: { __LOCAL__: JSON.stringify(mode !== "public") },
  build: { outDir: path.join(repo, mode === "public" ? "dist/public" : "dist/local"), emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, strictPort: true, proxy: { "/data": { target: api }, "/api": { target: api } } },
}));
