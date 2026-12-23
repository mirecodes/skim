/** Papers, tags and projects on disk. All paths are built here from validated ids. */
import fs from "node:fs";
import path from "node:path";
import { Digest, Library, Paper } from "../../../packages/schema/schema.js";
import { CorruptFileError, paperDir, readJson, sha256, sha256File, writeJson } from "./store.js";

export class Conflict extends Error {}
export class NotFound extends Error {}

const ID = /^[a-z0-9][a-z0-9-]{1,80}$/;
export function assertId(id: string) {
  if (!ID.test(id)) throw new NotFound(`Bad id: ${id}`);
  return id;
}
export const slug = (s: string) =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

const trashDir = (dataDir: string, id: string) => path.join(dataDir, "trash", assertId(id));
const libFile = (dataDir: string) => path.join(dataDir, "library.json");

/** Where a paper lives right now: papers/ or trash/. */
function locate(dataDir: string, id: string) {
  for (const dir of [paperDir(dataDir, assertId(id)), trashDir(dataDir, id)]) if (fs.existsSync(path.join(dir, "paper.json"))) return dir;
  throw new NotFound(`No paper ${id}`);
}

export function readPaper(dataDir: string, id: string) {
  const file = path.join(locate(dataDir, id), "paper.json");
  return { paper: readJson(file, Paper), rev: sha256File(file), dir: path.dirname(file) };
}

/** Saves paper.json; with baseRev, refuses if the file changed since the caller read it (two windows). */
export function writePaper(dataDir: string, paper: Paper, baseRev?: string) {
  const dir = (() => { try { return locate(dataDir, paper.id); } catch { return paperDir(dataDir, paper.id); } })();
  const file = path.join(dir, "paper.json");
  if (baseRev && fs.existsSync(file) && sha256File(file) !== baseRev) throw new Conflict("Changed in another window. Reload and try again.");
  writeJson(file, Paper.parse(paper));
  return sha256File(file);
}

export function loadLibrary(dataDir: string): Library {
  return fs.existsSync(libFile(dataDir)) ? readJson(libFile(dataDir), Library) : { schemaVersion: 1, projects: [], tags: [] };
}
const saveLibrary = (dataDir: string, lib: Library) => writeJson(libFile(dataDir), Library.parse(lib));

export type Digests = { en: boolean; ko: boolean; koStale: boolean };
export type Entry = Paper & { rev: string; digests: Digests };

export function digestInfo(dir: string, p: Paper): Digests {
  const en = path.join(dir, "digest.en.json"), ko = path.join(dir, "digest.ko.json");
  const hasEn = fs.existsSync(en), hasKo = fs.existsSync(ko);
  return { en: hasEn, ko: hasKo, koStale: hasEn && hasKo && !!p.koSource && p.koSource !== sha256File(en) };
}

/** Every paper, including hidden and trashed ones. Broken files are reported, not dropped silently. */
export function loadAll(dataDir: string) {
  const papers: Entry[] = [];
  const errors: string[] = [];
  for (const root of ["papers", "trash"]) {
    const base = path.join(dataDir, root);
    if (!fs.existsSync(base)) continue;
    for (const id of fs.readdirSync(base)) {
      const file = path.join(base, id, "paper.json");
      if (!fs.existsSync(file)) continue;
      try {
        const p = readJson(file, Paper);
        papers.push({ ...p, rev: sha256File(file), digests: digestInfo(path.dirname(file), p) });
      } catch (e) {
        errors.push(e instanceof CorruptFileError ? e.message : `${file}: ${(e as Error).message}`);
      }
    }
  }
  return { papers, errors };
}

export function readDigest(dataDir: string, id: string, lang: "en" | "ko") {
  const file = path.join(locate(dataDir, id), `digest.${lang}.json`);
  return fs.existsSync(file) ? readJson(file, Digest) : null;
}

/* ---------- edits ---------- */

export type PaperPatch = Partial<Pick<Paper, "starred" | "tags" | "projects" | "title" | "venue" | "date" | "authors" | "links">> & {
  readingStatus?: Paper["local"]["readingStatus"];
  visibility?: "active" | "hidden";
};

export function patchPaper(dataDir: string, id: string, patch: PaperPatch, baseRev?: string) {
  const { paper } = readPaper(dataDir, id);
  const { readingStatus, visibility, ...rest } = patch;
  const next: Paper = { ...paper, ...rest, local: { ...paper.local, readingStatus: readingStatus ?? paper.local.readingStatus } };
  if (visibility) {
    if (paper.visibility === "trashed") throw new Conflict("Restore the paper from Trash first.");
    next.visibility = visibility;
  }
  return writePaper(dataDir, next, baseRev);
}

/** Moves the folder to trash/ (not in git, not published). The PDF moves along only if asked. */
export function trashPaper(dataDir: string, pdfDir: string, id: string, movePdf: boolean) {
  const { paper, dir } = readPaper(dataDir, id);
  if (paper.visibility === "trashed") return;
  const to = trashDir(dataDir, id);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(dir, to);
  const pdf = paper.local.pdfFile && path.join(pdfDir, path.basename(paper.local.pdfFile));
  if (movePdf && pdf && fs.existsSync(pdf)) moveFile(pdf, path.join(to, "pdf", path.basename(pdf)));
  writeJson(path.join(to, "paper.json"), { ...paper, visibility: "trashed", trashedAt: new Date().toISOString() });
}

export function restorePaper(dataDir: string, pdfDir: string, id: string) {
  const { paper, dir } = readPaper(dataDir, id);
  if (paper.visibility !== "trashed") return;
  const pdfs = path.join(dir, "pdf");
  if (fs.existsSync(pdfs)) {
    for (const f of fs.readdirSync(pdfs)) if (!fs.existsSync(path.join(pdfDir, f))) moveFile(path.join(pdfs, f), path.join(pdfDir, f));
    fs.rmSync(pdfs, { recursive: true, force: true });
  }
  const to = paperDir(dataDir, id);
  if (fs.existsSync(to)) throw new Conflict(`A paper with id ${id} already exists`);
  fs.renameSync(dir, to);
  writeJson(path.join(to, "paper.json"), { ...paper, visibility: "active", trashedAt: null });
}

/** Only on explicit request from the Trash tab. */
export function emptyTrash(dataDir: string, ids: string[]) {
  for (const id of ids) fs.rmSync(trashDir(dataDir, id), { recursive: true, force: true });
}

function moveFile(from: string, to: string) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    fs.copyFileSync(from, to);
    fs.rmSync(from);
  }
}

export function readNotes(dataDir: string, id: string) {
  const f = path.join(locate(dataDir, id), "notes.md");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
}
export function writeNotes(dataDir: string, id: string, text: string) {
  const f = path.join(locate(dataDir, id), "notes.md");
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, f);
}

/** Apply fn to every paper (active, hidden, trashed) and save the ones it changed. */
function eachPaper(dataDir: string, fn: (p: Paper) => Paper | null) {
  for (const e of loadAll(dataDir).papers) {
    const { rev, digests, ...p } = e;
    const next = fn(p);
    if (next) writePaper(dataDir, next);
  }
}

/* ---------- tags and projects ---------- */

export function addTag(dataDir: string, name: string) {
  const lib = loadLibrary(dataDir);
  const id = slug(name);
  if (!id) throw new Conflict("Empty tag name");
  if (lib.tags.some((t) => t.id === id)) throw new Conflict("That tag already exists");
  lib.tags.push({ id, name: id });
  saveLibrary(dataDir, lib);
  return id;
}

export function renameTag(dataDir: string, id: string, name: string) {
  const lib = loadLibrary(dataDir);
  const t = lib.tags.find((t) => t.id === id);
  if (!t) throw new NotFound(`No tag ${id}`);
  const n = slug(name);
  if (!n) throw new Conflict("Empty tag name");
  if (lib.tags.some((x) => x.name === n && x.id !== id)) throw new Conflict("That tag already exists");
  t.name = n; // ids never change, so papers keep pointing at it
  saveLibrary(dataDir, lib);
}

export function mergeTag(dataDir: string, from: string, into: string) {
  const lib = loadLibrary(dataDir);
  if (!lib.tags.some((t) => t.id === into) || from === into) throw new Conflict("Pick another tag to merge into");
  eachPaper(dataDir, (p) => (p.tags.includes(from) ? { ...p, tags: [...new Set(p.tags.map((t) => (t === from ? into : t)))] } : null));
  lib.tags = lib.tags.filter((t) => t.id !== from);
  saveLibrary(dataDir, lib);
}

/** Returns what undo needs: the tag and the papers that had it. */
export function deleteTag(dataDir: string, id: string) {
  const papers: string[] = [];
  eachPaper(dataDir, (p) => (p.tags.includes(id) ? (papers.push(p.id), { ...p, tags: p.tags.filter((t) => t !== id) }) : null));
  const lib = loadLibrary(dataDir);
  const tag = lib.tags.find((t) => t.id === id);
  lib.tags = lib.tags.filter((t) => t.id !== id);
  saveLibrary(dataDir, lib);
  return { tag, papers };
}

export function addProject(dataDir: string, name: string) {
  const lib = loadLibrary(dataDir);
  let id = slug(name) || "project";
  while (lib.projects.some((p) => p.id === id)) id += "-2";
  lib.projects.push({ id, name: name.trim(), order: Math.max(0, ...lib.projects.map((p) => p.order)) + 1 });
  saveLibrary(dataDir, lib);
  return id;
}

export function updateProject(dataDir: string, id: string, change: { name?: string; order?: number }) {
  const lib = loadLibrary(dataDir);
  const p = lib.projects.find((p) => p.id === id);
  if (!p) throw new NotFound(`No project ${id}`);
  if (change.name !== undefined) p.name = change.name.trim() || p.name;
  if (change.order !== undefined) p.order = change.order;
  saveLibrary(dataDir, lib);
}

export function deleteProject(dataDir: string, id: string) {
  eachPaper(dataDir, (p) => (p.projects.includes(id) ? { ...p, projects: p.projects.filter((x) => x !== id) } : null));
  const lib = loadLibrary(dataDir);
  lib.projects = lib.projects.filter((p) => p.id !== id);
  saveLibrary(dataDir, lib);
}

/** Undo of deleteTag. */
export function restoreTag(dataDir: string, tag: { id: string; name: string }, papers: string[]) {
  const lib = loadLibrary(dataDir);
  if (!lib.tags.some((t) => t.id === tag.id)) lib.tags.push(tag);
  saveLibrary(dataDir, lib);
  eachPaper(dataDir, (p) => (papers.includes(p.id) && !p.tags.includes(tag.id) ? { ...p, tags: [...p.tags, tag.id] } : null));
}

export const hashDigest = (dir: string) => sha256(fs.readFileSync(path.join(dir, "digest.en.json")));
