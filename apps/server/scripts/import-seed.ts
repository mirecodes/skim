/**
 * Copies the 55 seed papers, the example digest and the PDFs into dataDir/pdfDir.
 * Never writes to the source folders. Safe to run again: existing papers and PDFs are skipped.
 *   npm run import:seed -- --dry-run          show what would happen
 *   npm run import:seed -- --confirm-paths    save the shown folders as yours and import
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Digest, Library, Paper, Settings } from "../../../packages/schema/schema.js";
import { compressFigure } from "../src/images.js";
import { HANDOFF, confirmPaths, defaultSettings, getPaths, paperDir, readJson, sha256File, writeJson } from "../src/store.js";

type Manifest = { sourceRoot: string; files: { id: string; from: string; to: string }[] };

export type ImportOptions = {
  dataDir: string;
  pdfDir: string;
  seedDir?: string;
  examplesDir?: string;
  sourceRoot?: string; // overrides the manifest's root, for tests
  dryRun?: boolean;
};

export type ImportReport = {
  papersAdded: string[];
  papersSkipped: string[];
  digestsAdded: string[];
  libraryAdded: string[];
  pdfsCopied: { to: string; bytes: number }[];
  pdfsSkipped: string[];
  pdfsMissing: string[];
  hashesWritten: string[];
};

const expandHome = (p: string) => p.replace(/^~(?=\/)/, os.homedir());
const webpName = (f: string) => f.replace(/\.(png|jpe?g|webp)$/i, ".webp");

async function compressFigures(from: string, to: string) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)))
    if (!fs.existsSync(path.join(to, webpName(f)))) await compressFigure(path.join(from, f), path.join(to, webpName(f)));
}

export async function importSeed(o: ImportOptions): Promise<ImportReport> {
  const seedDir = o.seedDir ?? path.join(HANDOFF, "seed");
  const examplesDir = o.examplesDir ?? path.join(HANDOFF, "examples");
  const r: ImportReport = { papersAdded: [], papersSkipped: [], digestsAdded: [], libraryAdded: [], pdfsCopied: [], pdfsSkipped: [], pdfsMissing: [], hashesWritten: [] };
  const write = (fn: () => void) => { if (!o.dryRun) fn(); };

  // Validate every seed file before touching anything.
  const seedLib = readJson(path.join(seedDir, "library.json"), Library);
  const seedPapers = fs.readdirSync(path.join(seedDir, "papers")).filter((d) => !d.startsWith(".")).map((d) => {
    const p = readJson(path.join(seedDir, "papers", d, "paper.json"), Paper);
    if (p.id !== d) throw new Error(`seed/papers/${d}: id is ${p.id}`);
    return p;
  });

  // library.json: create, or add projects and tags that are missing by id.
  const libFile = path.join(o.dataDir, "library.json");
  const lib = fs.existsSync(libFile) ? readJson(libFile, Library) : { schemaVersion: 1 as const, projects: [], tags: [] };
  for (const key of ["projects", "tags"] as const)
    for (const item of seedLib[key] as { id: string }[])
      if (!(lib[key] as { id: string }[]).some((x) => x.id === item.id)) {
        (lib[key] as unknown[]).push(item);
        r.libraryAdded.push(`${key}:${item.id}`);
      }
  if (r.libraryAdded.length || !fs.existsSync(libFile)) write(() => writeJson(libFile, lib));

  const settingsFile = path.join(o.dataDir, "settings.json");
  if (!fs.existsSync(settingsFile)) write(() => writeJson(settingsFile, Settings.parse(defaultSettings(o))));
  else readJson(settingsFile, Settings);

  // Papers: paper.json plus figures re-encoded as WebP; skip ids that already exist.
  for (const p of seedPapers) {
    const dst = paperDir(o.dataDir, p.id);
    if (fs.existsSync(dst)) { r.papersSkipped.push(p.id); continue; }
    r.papersAdded.push(p.id);
    if (o.dryRun) continue;
    await compressFigures(path.join(seedDir, "papers", p.id, "figures"), path.join(dst, "figures"));
    writeJson(path.join(dst, "paper.json"), { ...p, hero: p.hero && webpName(p.hero) });
  }

  // The example digest and its figures go into the matching paper.
  for (const id of fs.readdirSync(examplesDir).filter((d) => !d.startsWith("."))) {
    const dst = paperDir(o.dataDir, id);
    if (fs.existsSync(path.join(dst, "digest.en.json"))) continue;
    if (!fs.existsSync(dst) && !r.papersAdded.includes(id)) continue;
    const digest = readJson(path.join(examplesDir, id, "digest.en.json"), Digest);
    r.digestsAdded.push(id);
    if (o.dryRun) continue;
    await compressFigures(path.join(examplesDir, id, "figures"), path.join(dst, "figures"));
    writeJson(path.join(dst, "digest.en.json"), digest);
    const paper = readJson(path.join(dst, "paper.json"), Paper);
    paper.local.analysis = { state: "ready", model: null, effort: null, finishedAt: null, message: "Imported example digest" };
    writeJson(path.join(dst, "paper.json"), paper);
  }

  // PDFs: copy (never move) under the new name, then record the hash so the watcher skips them.
  const manifest = JSON.parse(fs.readFileSync(path.join(seedDir, "pdf-manifest.json"), "utf8")) as Manifest;
  const root = expandHome(o.sourceRoot ?? manifest.sourceRoot);
  for (const f of manifest.files) {
    const src = path.join(root, f.from);
    const dst = path.join(o.pdfDir, f.to);
    if (fs.existsSync(dst)) r.pdfsSkipped.push(f.to);
    else if (!fs.existsSync(src)) { r.pdfsMissing.push(f.from); continue; }
    else {
      r.pdfsCopied.push({ to: f.to, bytes: fs.statSync(src).size });
      write(() => {
        fs.mkdirSync(o.pdfDir, { recursive: true });
        const tmp = path.join(o.pdfDir, `.${f.to}.${process.pid}.tmp`);
        fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
        fs.renameSync(tmp, dst);
      });
    }
    if (o.dryRun) continue;
    const pFile = path.join(paperDir(o.dataDir, f.id), "paper.json");
    if (!fs.existsSync(pFile)) continue;
    const paper = readJson(pFile, Paper);
    const hash = sha256File(dst);
    if (paper.local.pdfSha256 !== hash || paper.local.pdfFile !== f.to) {
      paper.local.pdfSha256 = hash;
      paper.local.pdfFile = f.to;
      writeJson(pFile, paper);
      r.hashesWritten.push(f.id);
    }
  }
  return r;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  const paths = getPaths();
  const dryRun = args.has("--dry-run") || (!paths.confirmed && !args.has("--confirm-paths"));
  console.log(`dataDir: ${paths.dataDir}\npdfDir:  ${paths.pdfDir}${paths.confirmed ? "" : "  (not confirmed yet)"}\n`);
  const r = await importSeed({ ...paths, dryRun });
  const mb = (r.pdfsCopied.reduce((s, x) => s + x.bytes, 0) / 1e6).toFixed(0);
  console.log(`${dryRun ? "Would add" : "Added"} ${r.papersAdded.length} papers, skipped ${r.papersSkipped.length} existing`);
  console.log(`${dryRun ? "Would add" : "Added"} example digest: ${r.digestsAdded.join(", ") || "none"}`);
  console.log(`${dryRun ? "Would add" : "Added"} library entries: ${r.libraryAdded.length}`);
  console.log(`${dryRun ? "Would copy" : "Copied"} ${r.pdfsCopied.length} PDFs (${mb} MB), skipped ${r.pdfsSkipped.length} existing`);
  if (!dryRun) console.log(`Wrote SHA-256 into ${r.hashesWritten.length} papers`);
  if (r.pdfsMissing.length) console.log(`Missing at source (not downloaded from iCloud?):\n  ${r.pdfsMissing.join("\n  ")}`);
  if (dryRun && !paths.confirmed) console.log(`\nFolders not confirmed. To use the folders above, run: npm run import:seed -- --confirm-paths`);
  if (!dryRun && !paths.confirmed) confirmPaths(paths);
}
