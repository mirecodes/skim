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
  // The tests star papers themselves, so the copy starts without any.
  for (const id of fs.readdirSync(path.join(tmp, "data/papers"))) {
    const f = path.join(tmp, "data/papers", id, "paper.json");
    if (fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, "utf8")), starred: false }));
  }
  // One analysed paper without a translation, for the fallback to English.
  fs.rmSync(path.join(tmp, "data/papers/2023-sun-learning-slip-detection/digest.ko.json"), { force: true });
  // The copy must never publish: it would replace the real site with test data.
  const settings = path.join(tmp, "data/settings.json");
  if (fs.existsSync(settings)) {
    const s = JSON.parse(fs.readFileSync(settings, "utf8"));
    fs.writeFileSync(settings, JSON.stringify({ ...s, publish: { ...s.publish, auto: false, syncMarks: false, repo: null } }));
  }
  fs.mkdirSync(path.join(tmp, "pdfs"), { recursive: true });
  process.env.SKIM_UI_READY = "1";
}
const PORT = 4392;

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  workers: 2, // one per file; the tests inside a file run in order
  use: { baseURL: `http://127.0.0.1:${PORT}/` },
  webServer: [{
    // The published site, for marks.spec.ts. Its data comes from the app below.
    command: `npx vite build --config apps/web/vite.config.ts --mode public --outDir ${path.join(tmp, "site")} && npx vite preview --config apps/web/vite.config.ts --mode public --outDir ${path.join(tmp, "site")} --host 127.0.0.1 --port ${PORT + 1} --strictPort`,
    cwd: repo,
    url: `http://127.0.0.1:${PORT + 1}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  }, {
    command: `npx vite build --config apps/web/vite.config.ts && node --import tsx apps/server/src/server.ts`,
    cwd: repo,
    url: `http://127.0.0.1:${PORT}/data/index.json`,
    reuseExistingServer: false,
    timeout: 120_000,
    // A dropped PDF gets analysed: the fake claude keeps UI tests from spending tokens.
    env: { SKIM_PORT: String(PORT), SKIM_DATA_DIR: path.join(tmp, "data"), SKIM_PDF_DIR: path.join(tmp, "pdfs"), SKIM_CACHE_DIR: path.join(tmp, "cache"), SKIM_CLAUDE_BIN: path.join(repo, "apps/server/test/fake-claude.mjs"), FAKE_CLAUDE_MODE: "ok", ANTHROPIC_API_KEY: "" },
  }],
});
