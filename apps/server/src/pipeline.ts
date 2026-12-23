/** The analysis stages for one PDF, and the translation job. Claude never writes files; this module does. */
import fs from "node:fs";
import path from "node:path";
import { checkDigest, rowKey, type Issue } from "../../../packages/schema/check-digest.js";
import sharp from "sharp";
import { AnalysisResult, Digest, FixResult, MARK_RE, Paper, VerificationResult, type Settings } from "../../../packages/schema/schema.js";
import { runClaude, type Usage } from "./claude.js";
import { extract, fetchMeta, findIds, pdfText, renderPage, type ExternalMeta } from "./extract.js";
import { compressFigure, cropFraction } from "./images.js";
import { assertId, loadAll, loadLibrary, slug, writePaper } from "./library.js";
import { HANDOFF, PROMPTS, REPO, paperDir, readJson, sha256File, writeJson } from "./store.js";

export const STAGES = ["identify", "metadata", "extract", "analyze", "crop", "check", "verify", "fix", "finish", "translate"] as const;
export type Stage = (typeof STAGES)[number];

const SCHEMA_DIR = path.join(REPO, "packages/schema");
const schemaFile = (n: string) => JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, `${n}.schema.json`), "utf8"));
const EXAMPLE = path.join(HANDOFF, "examples/2023-sun-learning-slip-detection/digest.en.json");

/* ---------- names ---------- */

const ascii = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
export const lastName = (author: string) => {
  const parts = ascii(author).replace(/\(.*?\)/g, "").trim().split(/\s+/);
  return parts.at(-1) ?? "unknown";
};

/** `year-firstauthor-short-title`, fixed once chosen. */
export function makeId(date: string | null, firstAuthor: string, shortTitle: string, taken: Set<string>) {
  const base = [date?.slice(0, 4) ?? "undated", slug(lastName(firstAuthor)) || "unknown", slug(shortTitle) || "paper"].join("-").slice(0, 76).replace(/-+$/, "");
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return assertId(id);
}

/** `Year Author - Short Title.pdf` */
export function pdfName(date: string | null, firstAuthor: string, shortTitle: string) {
  const clean = (s: string) => s.replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  return `${date?.slice(0, 4) ?? "Undated"} ${clean(lastName(firstAuthor))} - ${clean(shortTitle).slice(0, 80)}.pdf`;
}

/* ---------- job context ---------- */

export type JobCtx = {
  jobDir: string;
  pdf: string; // absolute path in pdfDir
  paperId: string | null; // set when re-analysing an existing paper
  settings: Settings;
  signal: AbortSignal;
  addUsage: (u: Usage) => void;
  log: (msg: string) => void;
};

export type Question = { kind: "duplicate" | "version" | "restore"; paperId: string; text: string };

/** identify: returns a question when the user has to decide, or null to go on. */
export async function identify(c: JobCtx, answered: { version?: "replace" | "separate"; restore?: boolean }): Promise<Question | { reanalyse: string } | null> {
  const sha = sha256File(c.pdf);
  const ids = findIds(await pdfText(c.pdf, 1, 2));
  writeJson(path.join(c.jobDir, "ids.json"), { sha, ...ids });
  if (c.paperId) return null;
  const all = loadAll(c.settings.dataDir).papers;
  const same = all.find((p) => p.local.pdfSha256 === sha);
  if (same?.visibility === "trashed" && !answered.restore) return { kind: "restore", paperId: same.id, text: `This PDF belongs to "${same.title}", which is in Trash.` };
  if (same && same.visibility !== "trashed") return { kind: "duplicate", paperId: same.id, text: `Already in the library as "${same.title}".` };
  const version = all.find((p) => p.visibility !== "trashed" && ((ids.arxiv && p.links.arxiv === ids.arxiv) || (ids.doi && p.links.doi?.toLowerCase() === ids.doi.toLowerCase())));
  if (version && !answered.version) return { kind: "version", paperId: version.id, text: `Same ${ids.arxiv ? "arXiv number" : "DOI"} as "${version.title}". Is this a new version of it?` };
  if (version && answered.version === "replace") return { reanalyse: version.id };
  return null;
}

export async function metadata(c: JobCtx) {
  const ids = JSON.parse(fs.readFileSync(path.join(c.jobDir, "ids.json"), "utf8"));
  const meta = await fetchMeta(ids);
  writeJson(path.join(c.jobDir, "meta.json"), meta);
  c.log(meta ? `Metadata from ${meta.source}` : "No arXiv or Crossref record found; Claude's values will be used");
}

export async function extractStage(c: JobCtx) {
  const r = await extract(c.pdf, c.jobDir);
  c.log(`${r.pageCount} pages, ${fs.readdirSync(path.join(c.jobDir, "pages")).length} page images`);
}

export async function analyze(c: JobCtx) {
  const lib = loadLibrary(c.settings.dataDir);
  writeJson(path.join(c.jobDir, "context.json"), {
    allowedTags: lib.tags.map((t) => t.name),
    bibliographic: JSON.parse(fs.readFileSync(path.join(c.jobDir, "meta.json"), "utf8")),
  });
  fs.copyFileSync(EXAMPLE, path.join(c.jobDir, "example.json"));
  const { output, usage } = await runClaude({
    cwd: c.jobDir,
    prompt: fs.readFileSync(path.join(PROMPTS, "analyze.md"), "utf8"),
    schema: schemaFile("analysis"),
    settings: c.settings,
    signal: c.signal,
  });
  c.addUsage(usage);
  const r = AnalysisResult.safeParse(output);
  if (!r.success) throw new Error(`Analysis did not match the schema: ${r.error.issues.slice(0, 5).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
  writeJson(path.join(c.jobDir, "analysis.json"), r.data);
}

/** Crops each figure from a 300 dpi render, stores WebP for the site and PNG for the verifier. */
export async function crop(c: JobCtx, only?: Set<string>) {
  const a = readJson(path.join(c.jobDir, "analysis.json"), AnalysisResult);
  const out = path.join(c.jobDir, "figures"), png = path.join(c.jobDir, "figures-png"), tmp = path.join(c.jobDir, "render");
  for (const d of [out, png, tmp]) fs.mkdirSync(d, { recursive: true });
  for (const f of a.digest.figures) {
    if (only && !only.has(f.key)) continue;
    const page = path.join(tmp, `p${f.page}.png`);
    if (!fs.existsSync(page)) await renderPage(c.pdf, f.page, 300, path.join(tmp, `p${f.page}`));
    const buf = await cropFraction(page, f.crop);
    await compressFigure(buf, path.join(out, `${f.key}.webp`));
    await sharp(buf).resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true }).png().toFile(path.join(png, `${f.key}.png`));
  }
}

export function check(c: JobCtx) {
  const a = readJson(path.join(c.jobDir, "analysis.json"), AnalysisResult);
  const issues = checkDigest(a.digest, fs.readFileSync(path.join(c.jobDir, "text.md"), "utf8"));
  writeJson(path.join(c.jobDir, "issues.json"), issues);
  c.log(`checkDigest: ${issues.filter((i) => i.level === "error").length} errors, ${issues.filter((i) => i.level === "warn").length} warnings`);
}

/** Second Claude pass, then one round of fixes. Whatever is still wrong goes to needs-review. */
export async function verify(c: JobCtx) {
  const aFile = path.join(c.jobDir, "analysis.json");
  const a = readJson(aFile, AnalysisResult);
  const vdir = path.join(c.jobDir, "verify");
  fs.rmSync(vdir, { recursive: true, force: true });
  fs.mkdirSync(vdir);
  writeJson(path.join(vdir, "digest.json"), a.digest);
  fs.copyFileSync(path.join(c.jobDir, "text.md"), path.join(vdir, "text.md"));
  fs.copyFileSync(path.join(c.jobDir, "issues.json"), path.join(vdir, "issues.json"));
  fs.cpSync(path.join(c.jobDir, "pages"), path.join(vdir, "pages"), { recursive: true });
  fs.cpSync(path.join(c.jobDir, "figures-png"), path.join(vdir, "figures"), { recursive: true });

  const { output, usage } = await runClaude({ cwd: vdir, prompt: fs.readFileSync(path.join(PROMPTS, "verify.md"), "utf8"), schema: schemaFile("verification"), settings: c.settings, signal: c.signal });
  c.addUsage(usage);
  const v = VerificationResult.parse(output);
  for (const cl of v.claims) cl.path = cleanPath(cl.path);
  writeJson(path.join(c.jobDir, "verification.json"), v);

  const verified = verifiedRows(a.digest, v);
  writeJson(path.join(c.jobDir, "verified-rows.json"), verified); // the fix stage checks again
  const { digest, remaining } = applyVerification(a.digest, v);
  a.digest = digest;
  writeJson(aFile, a);
  const recrop = new Set(v.figures.filter((f) => f.betterCrop && digest.figures.some((d) => d.key === f.key)).map((f) => f.key));
  if (recrop.size) await crop(c, recrop);

  const issues: Issue[] = [...remaining, ...checkDigest(digest, fs.readFileSync(path.join(c.jobDir, "text.md"), "utf8"), new Set(verified))];
  writeJson(path.join(c.jobDir, "issues.json"), issues);
  c.log(`verify: ${v.overall}; ${issues.filter((i) => i.level === "error").length} problems left after fixes`);
}

/** The verifier sometimes adds a remark, as in "tldr (result)"; with it the fix would find no place to go. */
export const cleanPath = (p: string) => p.replace(/\s*\(.*$/s, "").trim();

/** Results rows the verifier found in the paper, named one by one or as a whole table, with nothing in them reported wrong. */
export function verifiedRows(d: Digest, v: VerificationResult): string[] {
  const supported = new Set(v.claims.filter((c) => c.verdict === "supported").map((c) => c.path));
  const bad = v.claims.filter((c) => c.verdict !== "supported").map((c) => c.path);
  return d.chapters.flatMap((ch, ci) =>
    ch.blocks.flatMap((b, bi) => {
      if (b.type !== "results") return [];
      const table = `chapters[${ci}].blocks[${bi}]`;
      return b.rows.flatMap((r, ri) => {
        const row = `${table}.rows[${ri}]`;
        const ok = [row, table, `${table}.rows`].some((p) => supported.has(p)) && !bad.some((p) => p.startsWith(row));
        return ok ? [rowKey(b.title, r)] : [];
      });
    }),
  );
}

/** Applies caption checks, better crops and text fixes. Returns what could not be fixed. */
export function applyVerification(d: Digest, v: VerificationResult) {
  const digest: Digest = structuredClone(d);
  const remaining: Issue[] = [];
  for (const f of v.figures) {
    const fig = digest.figures.find((x) => x.key === f.key);
    if (!fig) continue;
    fig.captionCheck = f.captionCheck;
    if (f.betterCrop) fig.crop = f.betterCrop;
  }
  // Figures whose image does not match the caption are not shown at all.
  const dropped = new Set(digest.figures.filter((f) => f.captionCheck === "mismatch").map((f) => f.key));
  if (dropped.size) {
    digest.figures = digest.figures.filter((f) => !dropped.has(f.key));
    for (const ch of digest.chapters) ch.blocks = ch.blocks.filter((b) => !(b.type === "figure" && dropped.has(b.key)));
    if (digest.heroFigure && dropped.has(digest.heroFigure)) digest.heroFigure = digest.figures.find((f) => f.role === "overview")?.key ?? null;
  }
  for (const f of digest.figures) if (f.captionCheck === "pending") f.captionCheck = "match";

  for (const cl of v.claims) {
    if (cl.verdict === "supported") continue;
    const before = structuredClone(digest);
    const ok = setAt(digest, cl.path, cl.fix);
    if (!ok || !Digest.safeParse(digest).success) {
      Object.assign(digest, before);
      remaining.push({ level: "error", where: cl.path, message: `Verifier: ${cl.verdict}. ${cl.evidence}` });
    }
  }
  return { digest, remaining };
}

/** Finds a path such as "chapters[3].blocks[2]", "contributions[1]" or "figures.F2.finding". */
function locate(root: unknown, p: string): { parent: any; last: string | number } | null {
  const keys = [...p.matchAll(/([A-Za-z_]\w*)|\[(\d+)\]/g)].map((m) => (m[2] !== undefined ? Number(m[2]) : m[1]));
  if (!keys.length) return null;
  let parent: any = root;
  for (const k of keys.slice(0, -1)) {
    parent = Array.isArray(parent) && typeof k === "string" ? parent.find((x: any) => x?.key === k) : parent?.[k];
    if (parent == null) return null;
  }
  return { parent, last: keys.at(-1)! };
}
const TEXT_FIELDS = ["md", "text", "definition", "finding"];
const isRow = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** The text a fix replaces: a string, a block's text, or a table row as a JSON array. */
export function textAt(root: unknown, p: string): string | null {
  const at = locate(root, p);
  const t = at?.parent[at.last];
  if (typeof t === "string") return t;
  if (isRow(t)) return JSON.stringify(t);
  if (t && typeof t === "object") for (const f of TEXT_FIELDS) if (typeof t[f] === "string") return t[f];
  return null;
}

/** Replaces the text at a path (see textAt); null removes an array item. */
function setAt(root: unknown, p: string, fix: string | null) {
  const at = locate(root, p);
  if (!at) return false;
  const { parent, last } = at;
  const target = parent[last];
  if (fix === null) {
    if (Array.isArray(parent) && typeof last === "number") { parent.splice(last, 1); return true; }
    return false;
  }
  if (typeof target === "string") { parent[last] = fix; return true; }
  if (isRow(target)) {
    try {
      const row = JSON.parse(fix);
      if (isRow(row) && row.length === target.length) { parent[last] = row; return true; }
    } catch {}
    return false;
  }
  if (target && typeof target === "object") {
    for (const field of TEXT_FIELDS) if (typeof target[field] === "string") { target[field] = fix; return true; }
  }
  return false;
}

/** Last pass: a faster model fixes only the spots the checks still flag. Whatever stays wrong goes to needs-review. */
export async function fix(c: JobCtx) {
  const aFile = path.join(c.jobDir, "analysis.json"), iFile = path.join(c.jobDir, "issues.json");
  const a = readJson(aFile, AnalysisResult);
  const issues: Issue[] = JSON.parse(fs.readFileSync(iFile, "utf8"));
  const byPath = new Map<string, string[]>();
  for (const i of issues) if (i.level === "error") byPath.set(i.where, [...(byPath.get(i.where) ?? []), i.message]);
  const problems = [...byPath].map(([p, msgs]) => ({ path: p, problems: msgs, text: textAt(a.digest, p) })).filter((x) => x.text !== null);
  if (!problems.length) return c.log(byPath.size ? `fix: ${byPath.size} problems, none in text that can be rewritten` : "fix: nothing to fix");

  const fdir = path.join(c.jobDir, "fix");
  fs.rmSync(fdir, { recursive: true, force: true });
  fs.mkdirSync(fdir);
  writeJson(path.join(fdir, "problems.json"), problems);
  fs.copyFileSync(path.join(c.jobDir, "text.md"), path.join(fdir, "text.md"));
  fs.cpSync(path.join(c.jobDir, "figures-png"), path.join(fdir, "figures"), { recursive: true });
  const { output, usage } = await runClaude({
    cwd: fdir,
    prompt: fs.readFileSync(path.join(PROMPTS, "fix.md"), "utf8"),
    schema: schemaFile("fix"),
    settings: { ...c.settings, model: c.settings.fixModel, effort: "medium" },
    signal: c.signal,
  });
  c.addUsage(usage);
  const r = FixResult.parse(output);
  writeJson(path.join(c.jobDir, "fix.json"), r);

  const { digest, applied } = applyFixes(a.digest, r);
  a.digest = digest;
  writeJson(aFile, a);
  const vFile = path.join(c.jobDir, "verified-rows.json");
  const verified = new Set<string>(fs.existsSync(vFile) ? JSON.parse(fs.readFileSync(vFile, "utf8")) : []);
  const left = [...issues.filter((i) => i.message.startsWith("Verifier:") && !applied.has(i.where)), ...checkDigest(digest, fs.readFileSync(path.join(c.jobDir, "text.md"), "utf8"), verified)];
  writeJson(iFile, left);
  c.log(`fix (${c.settings.fixModel}): ${applied.size} of ${problems.length} spots rewritten; ${left.filter((i) => i.level === "error").length} problems left`);
}

/** Applies the fix pass. Removals go last and from the end, so they do not shift the other paths. */
export function applyFixes(d: Digest, r: FixResult) {
  const digest: Digest = structuredClone(d);
  const applied = new Set<string>();
  const order = [...r.fixes.filter((f) => f.fix !== null), ...r.fixes.filter((f) => f.fix === null).sort((a, b) => b.path.localeCompare(a.path, undefined, { numeric: true }))];
  for (const f of order) {
    const before = structuredClone(digest);
    if (setAt(digest, f.path, f.fix) && Digest.safeParse(digest).success) applied.add(f.path);
    else Object.assign(digest, before);
  }
  return { digest, applied };
}

/** Saves the paper. External metadata wins over Claude's. Projects, tags, star and notes of an existing paper are kept. */
export function finish(c: JobCtx, existingId: string | null): { paperId: string; state: "ready" | "needs-review"; pdfFile: string } {
  const a = readJson(path.join(c.jobDir, "analysis.json"), AnalysisResult);
  const meta: ExternalMeta | null = JSON.parse(fs.readFileSync(path.join(c.jobDir, "meta.json"), "utf8"));
  const { sha } = JSON.parse(fs.readFileSync(path.join(c.jobDir, "ids.json"), "utf8"));
  const issues: Issue[] = JSON.parse(fs.readFileSync(path.join(c.jobDir, "issues.json"), "utf8"));
  const state = issues.some((i) => i.level === "error") ? "needs-review" : "ready";
  const dataDir = c.settings.dataDir;
  const all = loadAll(dataDir).papers;
  const old = existingId ? all.find((p) => p.id === existingId) : undefined;

  const m = a.metadata;
  const title = meta?.title || m.title;
  const authors = meta?.authors.length ? meta.authors : m.authors;
  const date = meta?.date ?? m.date;
  const venue = meta?.source === "crossref" && meta.venue ? meta.venue : m.venue || meta?.venue || "";
  const id = old?.id ?? makeId(date, authors[0] ?? "unknown", a.shortTitle, new Set(all.map((p) => p.id)));

  // New PDFs get the standard name. An existing paper keeps its file name (the seed manifest and the user rely on it).
  let pdfFile = path.basename(c.pdf);
  const wanted = pdfName(date, authors[0] ?? "Unknown", a.shortTitle);
  if (!old && pdfFile !== wanted && !fs.existsSync(path.join(c.settings.pdfDir, wanted)) && fs.existsSync(c.pdf)) {
    fs.renameSync(c.pdf, path.join(c.settings.pdfDir, wanted));
    pdfFile = wanted;
  }

  const dir = paperDir(dataDir, id);
  const figDir = path.join(dir, "figures");
  fs.mkdirSync(figDir, { recursive: true });
  for (const f of fs.readdirSync(figDir)) if (/^F\d+[a-z]?\.webp$/.test(f)) fs.rmSync(path.join(figDir, f));
  for (const f of a.digest.figures) {
    const src = path.join(c.jobDir, "figures", `${f.key}.webp`);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(figDir, `${f.key}.webp`));
  }
  writeJson(path.join(dir, "digest.en.json"), Digest.parse(a.digest));

  const lib = loadLibrary(dataDir);
  const tagIds = a.suggestedTags.map((n) => lib.tags.find((t) => t.name === n || t.id === n)?.id).filter((x): x is string => !!x);
  const link = (u: string | null) => (u && /^https:\/\//.test(u) ? u : undefined);
  const hero = a.digest.heroFigure && fs.existsSync(path.join(figDir, `${a.digest.heroFigure}.webp`)) ? `${a.digest.heroFigure}.webp` : old?.hero ?? null;
  if (old?.hero && old.hero !== hero && !/^F\d/.test(old.hero)) fs.rmSync(path.join(figDir, path.basename(old.hero)), { force: true }); // the seed's hero image, now replaced
  const paper: Paper = {
    schemaVersion: 1,
    id,
    title,
    authors,
    venue,
    date,
    links: {
      ...old?.links,
      ...(meta?.arxiv ?? m.arxiv ? { arxiv: (meta?.arxiv ?? m.arxiv)! } : {}),
      ...(meta?.doi ?? m.doi ? { doi: (meta?.doi ?? m.doi)! } : {}),
      ...(link(m.projectPage) ? { project: link(m.projectPage) } : {}),
      ...(link(m.code) ? { code: link(m.code) } : {}),
      ...(link(m.video) ? { video: link(m.video) } : {}),
    },
    projects: old?.projects ?? [],
    tags: [...new Set([...(old?.tags ?? []), ...tagIds])], // the user's tags stay; Claude's picks are added
    // A digest that still needs review does not replace a summary that was already there.
    tldr: { ...old?.tldr, en: state === "ready" || !old ? a.digest.tldr : old.tldr.en },
    koSource: old?.koSource ?? null,
    hero,
    starred: old?.starred ?? false,
    visibility: old?.visibility === "hidden" ? "hidden" : "active",
    trashedAt: null,
    addedAt: old?.addedAt ?? new Date().toISOString(),
    local: {
      pdfFile,
      pdfSha256: sha,
      readingStatus: old?.local.readingStatus ?? "unset",
      license: meta?.license ?? old?.local.license ?? null,
      analysis: { state, model: c.settings.model, effort: c.settings.effort, finishedAt: new Date().toISOString(), message: state === "ready" ? null : `${issues.filter((i) => i.level === "error").length} problems to review` },
    },
  };
  writePaper(dataDir, paper); // notes.md is never touched by analysis
  return { paperId: id, state, pdfFile };
}

/* ---------- translation ---------- */

/** Puts back highlight kinds a translation dropped ("==x==" for "==result:x=="), using the English string at the same place. */
export function restoreMarks<T>(en: unknown, ko: T): T {
  if (typeof en === "string" && typeof ko === "string") {
    const left = [...en.matchAll(MARK_RE)].map((m) => m[1]);
    const any = /==(?:(new|result|caveat):)?(.+?)==/g;
    const found = [...ko.matchAll(any)].map((m) => m[1]);
    if (found.length !== left.length || !found.includes(undefined as never)) return ko;
    for (const k of found) if (k && left.includes(k)) left.splice(left.indexOf(k), 1);
    // ponytail: several dropped kinds in one string are put back in English order; Korean could in theory swap them
    return ko.replace(any, (all, k, text) => (k ? all : `==${left.shift()}:${text}==`)) as T;
  }
  if (Array.isArray(ko)) return ko.map((x, i) => restoreMarks((en as unknown[] | undefined)?.[i], x)) as T;
  if (ko && typeof ko === "object") return Object.fromEntries(Object.entries(ko).map(([k, x]) => [k, restoreMarks((en as Record<string, unknown> | undefined)?.[k], x)])) as T;
  return ko;
}

export async function translate(c: Omit<JobCtx, "pdf">, id: string) {
  const dir = paperDir(c.settings.dataDir, assertId(id));
  const en = readJson(path.join(dir, "digest.en.json"), Digest);
  const tdir = path.join(c.jobDir, "translate"); // only the digest, not the PDF's text and pages
  fs.mkdirSync(tdir, { recursive: true });
  writeJson(path.join(tdir, "digest.json"), en);
  const { output, usage } = await runClaude({
    cwd: tdir,
    prompt: fs.readFileSync(path.join(PROMPTS, "translate.md"), "utf8"),
    schema: schemaFile("digest"),
    settings: { ...c.settings, model: c.settings.translateModel, effort: "medium" },
    signal: c.signal,
  });
  c.addUsage(usage);
  const ko = restoreMarks(en, Digest.parse(output));
  const same = (x: unknown[], y: unknown[]) => x.length === y.length;
  if (ko.lang !== "ko" || !same(ko.chapters, en.chapters) || !same(ko.figures, en.figures) || ko.figures.some((f, i) => f.key !== en.figures[i].key))
    throw new Error("Translation changed the structure of the digest");
  writeJson(path.join(dir, "digest.ko.json"), ko);
  const pFile = path.join(dir, "paper.json");
  const p = readJson(pFile, Paper);
  writePaper(c.settings.dataDir, { ...p, tldr: { ...p.tldr, ko: ko.tldr }, koSource: sha256File(path.join(dir, "digest.en.json")) });
}
