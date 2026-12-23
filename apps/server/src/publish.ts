/**
 * GitHub Pages build. Only allowlisted fields leave the machine: each PublishedEntry is built field by field
 * and checked with .strict(), then the finished site is searched for anything private before it is committed.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Digest, PublishedEntry, PublishedIndex, type Paper, type Settings } from "../../../packages/schema/schema.js";
import { loadAll, loadLibrary, readNotes, type Entry } from "./library.js";
import { CACHE } from "./queue.js";
import { REPO, paperDir, readJson, sha256, writeJson } from "./store.js";

const git = promisify(execFile);
const PUB = () => path.join(CACHE, "publish");
const SITE = () => path.join(PUB(), "site");
export const MANAGE_MARKER = "skim-manage-view"; // present only in the Manage screen's code

const isOpenLicense = (l: string | null) => !!l && /creativecommons\.org/i.test(l);

export function selectPapers(all: Entry[]) {
  const out = all.filter((p) => p.visibility === "active" && p.local.analysis.state !== "needs-review");
  const excluded = all.filter((p) => !out.includes(p));
  return { out, excluded };
}

/** Field by field, never copy-then-delete. */
export function toPublished(p: Entry, figures: Settings["publish"]["figures"], digestReady: boolean): PublishedEntry {
  const showFigures = figures === "all" || (figures === "open-license-only" && isOpenLicense(p.local.license));
  return PublishedEntry.parse({
    schemaVersion: p.schemaVersion,
    id: p.id,
    title: p.title,
    authors: p.authors,
    venue: p.venue,
    date: p.date,
    links: p.links,
    projects: p.projects,
    tags: p.tags,
    tldr: p.tldr,
    hero: showFigures ? p.hero : null,
    starred: p.starred,
    addedAt: p.addedAt,
    digests: { en: digestReady && p.digests.en, ko: digestReady && p.digests.ko, koStale: digestReady && p.digests.koStale },
    figures: showFigures,
  });
}

export type Plan = {
  index: PublishedIndex;
  files: [string, string][]; // [site path, source]
  hashes: Record<string, string>;
  changes: { added: string[]; changed: string[]; removed: string[]; library: boolean }; // library: tag or project names
  excluded: Entry[];
};
export const hasChanges = ({ changes: c }: Pick<Plan, "changes">) => c.library || c.added.length + c.changed.length + c.removed.length > 0;

export function plan(s: Settings): Plan {
  if (!s.publish.figures) throw new Error("Choose which figures may be published (Settings → Publish) before publishing.");
  const { papers, errors } = loadAll(s.dataDir);
  if (errors.length) throw new Error(`Fix broken files first:\n${errors.join("\n")}`);
  const { out, excluded } = selectPapers(papers);
  const lib = loadLibrary(s.dataDir);
  const files: [string, string][] = [];
  const hashes: Record<string, string> = {};
  const entries = out.map((p) => {
    const dir = paperDir(s.dataDir, p.id);
    const ready = p.local.analysis.state === "ready" || p.local.analysis.state === "none";
    const e = toPublished(p, s.publish.figures, ready);
    let h = JSON.stringify(e);
    for (const lang of ["en", "ko"] as const)
      if (e.digests[lang]) {
        const f = path.join(dir, `digest.${lang}.json`);
        readJson(f, Digest); // must be valid to go out
        files.push([`data/papers/${p.id}/digest.${lang}.json`, f]);
        h += fs.readFileSync(f, "utf8");
      }
    if (e.figures) {
      const keys = new Set<string>(e.hero ? [e.hero] : []);
      if (e.digests.en) for (const f of readJson(path.join(dir, "digest.en.json"), Digest).figures) keys.add(`${f.key}.webp`);
      for (const k of keys) {
        const f = path.join(dir, "figures", path.basename(k));
        if (fs.existsSync(f)) {
          files.push([`data/papers/${p.id}/figures/${path.basename(k)}`, f]);
          h += sha256(fs.readFileSync(f));
        }
      }
    }
    hashes[p.id] = sha256(h);
    return e;
  });
  const index = PublishedIndex.parse({ mode: "public", publishedAt: new Date().toISOString(), library: lib, papers: entries });
  let saved: Record<string, string> = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(PUB(), "last.json"), "utf8")); } catch {}
  const { library, ...last } = saved;
  const libraryHash = sha256(JSON.stringify(lib));
  const changes = {
    added: Object.keys(hashes).filter((id) => !(id in last)),
    changed: Object.keys(hashes).filter((id) => id in last && last[id] !== hashes[id]),
    removed: Object.keys(last).filter((id) => !(id in hashes)),
    library: library !== libraryHash,
  };
  return { index, files, hashes: { ...hashes, library: libraryHash }, changes, excluded };
}

async function viteBuild(outDir: string) {
  await new Promise<void>((resolve, reject) => {
    const p = spawn(path.join(REPO, "node_modules/.bin/vite"), ["build", "--config", path.join(REPO, "apps/web/vite.config.ts"), "--mode", "public", "--outDir", outDir, "--emptyOutDir"], {
      cwd: REPO,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "production" }, // npm run dev sets "development", which puts source paths into the bundle
    });
    let log = "";
    p.stdout.on("data", (d) => (log += d));
    p.stderr.on("data", (d) => (log += d));
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`vite build failed:\n${log.slice(-2000)}`))));
  });
}

/** Builds the site into .cache/publish/site and returns the plan. */
export async function buildSite(s: Settings, outDir = SITE()) {
  const p = plan(s);
  await viteBuild(outDir);
  writeJson(path.join(outDir, "data/index.json"), p.index);
  for (const [to, from] of p.files) {
    fs.mkdirSync(path.dirname(path.join(outDir, to)), { recursive: true });
    fs.copyFileSync(from, path.join(outDir, to));
  }
  fs.writeFileSync(path.join(outDir, "robots.txt"), "User-agent: *\nDisallow: /\n");
  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");
  const problems = leakCheck(outDir, s, p.excluded);
  return { ...p, outDir, problems };
}

/** Anything private found in the built site. Any hit stops the publish. */
export function leakCheck(outDir: string, s: Settings, excluded: Pick<Paper, "id">[]) {
  const needles: [string, string][] = [
    [os.homedir(), "home folder path"],
    ["notes.md", "notes file name"],
    [MANAGE_MARKER, "Manage screen code"],
    ["agentation", "dev feedback toolbar code"],
    ["localhost:4747", "dev feedback toolbar endpoint"],
  ];
  // Field names are only a leak inside data; the app code may name them in local-only branches.
  const dataNeedles: [string, string][] = [['"local"', "local field"], ['"pdfSha256"', "local field"], ['"readingStatus"', "local field"], ['"pdfFile"', "local field"]];
  const { papers } = loadAll(s.dataDir);
  for (const p of papers) {
    if (p.local.pdfFile && p.local.pdfFile.length > 8) needles.push([p.local.pdfFile, `PDF name of ${p.id}`]);
    for (const line of readNotes(s.dataDir, p.id).split("\n").map((l) => l.trim()).filter((l) => l.length >= 12)) needles.push([line, `notes of ${p.id}`]);
  }
  for (const p of excluded) needles.push([p.id, "id of a hidden, trashed or unreviewed paper"]);
  const problems: string[] = [];
  for (const rel of fs.readdirSync(outDir, { recursive: true, encoding: "utf8" })) {
    const f = path.join(outDir, rel);
    if (!fs.statSync(f).isFile()) continue;
    if (/\.(pdf|md)$/i.test(rel)) { problems.push(`${rel}: file type must not be published`); continue; }
    if (!/\.(html|js|css|json|txt|map|svg)$/i.test(rel)) continue;
    const text = fs.readFileSync(f, "utf8");
    for (const [n, why] of rel.endsWith(".json") ? [...needles, ...dataNeedles] : needles) if (text.includes(n)) problems.push(`${rel}: contains ${why}`);
  }
  return [...new Set(problems)];
}

export type PublishStatus = { lastPublishedAt: string | null; commit: string | null; pushedAt: string | null; url: string | null; papers: number };
export function status(): PublishStatus {
  try { return JSON.parse(fs.readFileSync(path.join(PUB(), "status.json"), "utf8")); } catch { return { lastPublishedAt: null, commit: null, pushedAt: null, url: null, papers: 0 }; }
}

export const pagesUrl = (repo: string | null) => {
  const m = repo?.match(/^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/);
  return m ? `https://${m[1].toLowerCase()}.github.io/${m[2]}/` : null;
};
const remoteUrl = (repo: string) => (/^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}.git` : repo);

/**
 * Decides when an automatic publish runs. Call the returned function after every change: `run` starts once nothing
 * has changed for `quiet` ms and the queue is idle, so a batch goes out once, after its last paper. Runs are at least
 * `gap` ms apart: GitHub Pages allows about 10 builds an hour, and this stays at 6.
 */
export function autoPublish(o: { idle: () => boolean; run: () => Promise<void>; quiet?: number; gap?: number }) {
  const { quiet = 60_000, gap = 600_000 } = o;
  let timer: NodeJS.Timeout | undefined;
  let last = -Infinity;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!o.idle()) return arm();
      last = Date.now();
      void o.run();
    }, Math.max(quiet, last + gap - Date.now()));
    timer.unref();
  };
  return arm;
}

/** Builds, refuses on any leak, then replaces the gh-pages branch with one parentless commit. Pushes only when asked. */
export async function publish(s: Settings, o: { push: boolean }) {
  const site = await buildSite(s);
  if (site.problems.length) throw new Error(`Publishing stopped. The site would contain private data:\n${site.problems.join("\n")}`);
  const env = { ...process.env, GIT_DIR: path.join(REPO, ".git"), GIT_WORK_TREE: site.outDir, GIT_INDEX_FILE: path.join(PUB(), "git-index") };
  fs.rmSync(env.GIT_INDEX_FILE, { force: true });
  await git("git", ["add", "-A", "-f", "."], { env, cwd: site.outDir });
  const tree = (await git("git", ["write-tree"], { env, cwd: site.outDir })).stdout.trim();
  const msg = `Publish ${site.index.papers.length} papers`;
  const commit = (await git("git", ["-c", "user.name=Skim", "-c", "user.email=skim@localhost", "commit-tree", tree, "-m", msg], { env, cwd: site.outDir })).stdout.trim();
  await git("git", ["update-ref", `refs/heads/${s.publish.branch}`, commit], { cwd: REPO });
  let pushedAt: string | null = status().pushedAt;
  if (o.push) {
    if (!s.publish.repo) throw new Error("Set the GitHub repository in Settings → Publish first.");
    await git("git", ["push", "--force", remoteUrl(s.publish.repo), `${s.publish.branch}:${s.publish.branch}`], { cwd: REPO, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }); // fail instead of waiting for a password
    pushedAt = new Date().toISOString();
  }
  writeJson(path.join(PUB(), "last.json"), site.hashes);
  const st: PublishStatus = { lastPublishedAt: new Date().toISOString(), commit, pushedAt, url: pagesUrl(s.publish.repo), papers: site.index.papers.length };
  writeJson(path.join(PUB(), "status.json"), st);
  return { ...st, changes: site.changes };
}
