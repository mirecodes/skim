import { defineConfig } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// A throwaway copy of data/, so UI tests never touch the real library.
const tmp = path.join(os.tmpdir(), "skim-ui");
if (!process.env.SKIM_UI_READY) {
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(path.join(repo, "data"), path.join(tmp, "data"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "pdfs"), { recursive: true });
  process.env.SKIM_UI_READY = "1";
}
const PORT = 4392;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  workers: 1,
  use: { baseURL: `http://127.0.0.1:${PORT}/` },
  webServer: {
    command: `npx vite build --config apps/web/vite.config.ts && node --import tsx apps/server/src/server.ts`,
    cwd: repo,
    url: `http://127.0.0.1:${PORT}/data/index.json`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { SKIM_PORT: String(PORT), SKIM_DATA_DIR: path.join(tmp, "data"), SKIM_PDF_DIR: path.join(tmp, "pdfs"), SKIM_CACHE_DIR: path.join(tmp, "cache") },
  },
});
