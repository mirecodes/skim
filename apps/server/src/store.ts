import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { z } from "zod";
import { Settings } from "../../../packages/schema/schema.js";

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
/** Specs, prompts and seed live in docs/, which is gitignored and backed up with `npm run backup:docs`. */
export const HANDOFF = path.join(REPO, "docs/paper-library-handoff");
export const PROMPTS = path.join(HANDOFF, "prompts");
/** Generic default only; the user's real folders live in the gitignored skim.local.json. */
export const DEFAULT_ROOT = path.join(os.homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Paper Library");
const LOCAL_CONFIG = path.join(REPO, "skim.local.json");

type LocalConfig = { dataDir?: string; pdfDir?: string; backupDir?: string };
export function readLocal(): LocalConfig {
  try { return JSON.parse(fs.readFileSync(LOCAL_CONFIG, "utf8")); } catch { return {}; }
}

export class CorruptFileError extends Error {}

/** Read JSON and validate it. A broken file is reported, never overwritten. */
export function readJson<T extends z.ZodType>(file: string, schema: T): z.infer<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") throw e;
    throw new CorruptFileError(`${file}: not valid JSON`);
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new CorruptFileError(`${file}: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  return r.data;
}

/** Write to a temp file in the same folder, then rename, so readers never see half a file. */
export function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

export type Paths = { dataDir: string; pdfDir: string; confirmed: boolean };

/** Env vars win (tests), then skim.local.json (confirmed by the user), then defaults: data/ in this repo. */
export function getPaths(): Paths {
  const local = readLocal();
  const dataDir = process.env.SKIM_DATA_DIR ?? local.dataDir;
  const pdfDir = process.env.SKIM_PDF_DIR ?? local.pdfDir;
  return {
    dataDir: dataDir ?? path.join(REPO, "data"),
    pdfDir: pdfDir ?? path.join(DEFAULT_ROOT, "pdfs"),
    confirmed: !!(dataDir && pdfDir),
  };
}

export function confirmPaths(p: { dataDir: string; pdfDir: string }) {
  writeJson(LOCAL_CONFIG, { ...readLocal(), dataDir: p.dataDir, pdfDir: p.pdfDir });
}

export function defaultSettings(p: { dataDir: string; pdfDir: string }): Settings {
  return {
    pdfDir: p.pdfDir,
    dataDir: p.dataDir,
    model: "claude-opus-5-6",
    effort: "medium",
    fixModel: "sonnet",
    translateModel: "sonnet",
    maxConcurrentJobs: 4,
    autoAnalyzeNewPdfs: true,
    useApiKey: false,
    publish: { repo: null, branch: "gh-pages", basePath: "./", auto: false, figures: null, syncMarks: false },
  };
}

/** settings.json in dataDir; folder fields always come from getPaths(). */
export function loadSettings(p: { dataDir: string; pdfDir: string } = getPaths()): Settings {
  const file = path.join(p.dataDir, "settings.json");
  const s = fs.existsSync(file) ? readJson(file, Settings) : defaultSettings(p);
  return { ...s, dataDir: p.dataDir, pdfDir: p.pdfDir };
}

export function saveSettings(s: Settings) {
  writeJson(path.join(s.dataDir, "settings.json"), Settings.parse(s));
  const local = readLocal();
  if (!process.env.SKIM_DATA_DIR && (local.dataDir !== s.dataDir || local.pdfDir !== s.pdfDir)) confirmPaths(s);
}

export const sha256 = (buf: Buffer | string) => crypto.createHash("sha256").update(buf).digest("hex");
export const sha256File = (file: string) => sha256(fs.readFileSync(file));

export const paperDir = (dataDir: string, id: string) => path.join(dataDir, "papers", id);
