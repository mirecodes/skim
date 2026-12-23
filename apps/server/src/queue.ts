/** Job queue. State lives in .cache/queue.json so a restart continues where it stopped. */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Issue } from "../../../packages/schema/check-digest.js";
import { LimitError, noUsage, type Usage } from "./claude.js";
import { loadAll, readPaper, restorePaper, writePaper } from "./library.js";
import { STAGES, analyze, check, crop, extractStage, finish, fix, identify, metadata, translate, verify, type JobCtx, type Question, type Stage } from "./pipeline.js";
import { REPO, loadSettings, sha256File, writeJson } from "./store.js";

export type JobState = "waiting" | "queued" | "running" | "ask" | "done" | "skipped" | "failed" | "cancelled";
export type Job = {
  id: string;
  kind: "analyze" | "translate";
  pdf: string | null; // file name inside pdfDir
  paperId: string | null;
  state: JobState;
  stage: Stage | null;
  question: (Omit<Question, "kind"> & { kind: Question["kind"] | "batch" }) | null;
  answers: { version?: "replace" | "separate"; restore?: boolean };
  result: "ready" | "needs-review" | null;
  issues: Issue[];
  error: string | null;
  log: string[];
  usage: Usage;
  sha?: string; // the PDF's hash, set at identify
  before?: Paper["local"]["analysis"]["state"]; // the paper's state before this job; cancelling goes back to it
  createdAt: string;
  updatedAt: string;
};
type Saved = { paused: boolean; pauseReason: string | null; jobs: Job[] };

export const CACHE = process.env.SKIM_CACHE_DIR ?? path.join(REPO, ".cache");
const FILE = () => path.join(CACHE, "queue.json");
const FINISHED: JobState[] = ["done", "skipped", "failed", "cancelled"];
const WEEK = 7 * 24 * 3_600_000;
const BATCH_LIMIT = 5;
const MAX_TRANSLATIONS = 4;
/** Translating is a light extra: it runs beside the analyses and takes none of their slots. */
const translating = (j: Job) => j.kind === "translate" || j.stage === "translate";

export class Queue extends EventEmitter {
  paused = false;
  pauseReason: string | null = null;
  jobs: Job[] = [];
  private running = new Map<string, AbortController>();

  constructor() {
    super();
    try {
      const s: Saved = JSON.parse(fs.readFileSync(FILE(), "utf8"));
      Object.assign(this, { paused: s.paused, pauseReason: s.pauseReason, jobs: s.jobs });
      for (const j of this.jobs) if (j.state === "running") j.state = "queued"; // interrupted: resume at the same stage
    } catch {}
    this.prune();
    setInterval(() => this.prune(), 3_600_000).unref();
  }

  /** Finished jobs leave the history after a week. */
  prune(now = Date.now()) {
    const old = this.jobs.filter((j) => FINISHED.includes(j.state) && now - Date.parse(j.updatedAt) > WEEK);
    if (old.length) this.drop(old);
  }

  /** Deletes finished jobs from the history (all of them without ids), with their working files. */
  remove(ids?: string[]) {
    this.drop(this.jobs.filter((j) => FINISHED.includes(j.state) && (!ids || ids.includes(j.id))));
  }

  private drop(gone: Job[]) {
    for (const j of gone) fs.rmSync(path.join(CACHE, "jobs", j.id), { recursive: true, force: true });
    this.jobs = this.jobs.filter((j) => !gone.includes(j));
    this.save();
  }

  snapshot() {
    const cost = this.jobs.reduce((s, j) => s + j.usage.costUsd, 0);
    return { paused: this.paused, pauseReason: this.pauseReason, totalCostUsd: cost, jobs: this.jobs.slice(-300) };
  }

  private save() {
    writeJson(FILE(), { paused: this.paused, pauseReason: this.pauseReason, jobs: this.jobs } satisfies Saved);
    this.emit("change");
  }

  private job(id: string) {
    const j = this.jobs.find((j) => j.id === id);
    if (!j) throw new Error(`No job ${id}`);
    return j;
  }

  private make(kind: Job["kind"], pdf: string | null, paperId: string | null, state: JobState): Job {
    const now = new Date().toISOString();
    const j: Job = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind, pdf, paperId, state, stage: null, question: null, answers: {}, result: null, issues: [], error: null, log: [], usage: noUsage(), createdAt: now, updatedAt: now };
    this.jobs.push(j);
    return j;
  }

  /** PDFs that arrived together. More than five wait for one confirmation. */
  addFiles(files: string[]) {
    const auto = loadSettings().autoAnalyzeNewPdfs;
    for (const f of files) {
      const j = this.make("analyze", f, null, files.length > BATCH_LIMIT ? "ask" : auto ? "queued" : "waiting");
      if (files.length > BATCH_LIMIT) j.question = { kind: "batch", paperId: "", text: `${files.length} new PDFs arrived at once. Analyse all of them?` };
    }
    this.save();
    this.tick();
  }

  analyzePapers(ids: string[]) {
    const { dataDir } = loadSettings();
    for (const id of ids) {
      if (this.active(id)) continue;
      const { paper } = readPaper(dataDir, id);
      this.make("analyze", paper.local.pdfFile, id, "queued").before = paper.local.analysis.state;
      this.setPaperState(id, "queued", null);
    }
    this.save();
    this.tick();
  }

  translatePapers(ids: string[]) {
    for (const id of ids) if (!this.active(id, "translate")) this.make("translate", null, id, "queued");
    this.save();
    this.tick();
  }

  private active(paperId: string, kind: Job["kind"] = "analyze") {
    return this.jobs.some((j) => j.paperId === paperId && j.kind === kind && ["queued", "running", "ask", "waiting"].includes(j.state));
  }

  /** Hashes of PDFs that already have a job, so the watcher does not add them twice. */
  knownPdfs() {
    return new Set(this.jobs.filter((j) => j.state !== "cancelled" && j.pdf).map((j) => j.pdf!));
  }

  pause(reason: string | null = null) {
    this.paused = true;
    this.pauseReason = reason;
    this.save();
  }
  resume() {
    this.paused = false;
    this.pauseReason = null;
    this.save();
    this.tick();
  }

  cancel(id: string) {
    const j = this.job(id);
    this.running.get(id)?.abort();
    if (j.state !== "running") {
      j.state = "cancelled";
      if (j.paperId && !translating(j)) this.setPaperState(j.paperId, j.before ?? "none", null);
    }
    this.touch(j);
  }

  retry(id: string) {
    const j = this.job(id);
    if (!["failed", "cancelled", "waiting", "done"].includes(j.state)) return;
    if (j.state === "done") j.stage = null; // a full re-run
    Object.assign(j, { state: "queued", error: null });
    this.touch(j);
    this.tick();
  }

  answer(id: string, value: string) {
    const j = this.job(id);
    const q = j.question;
    if (!q) return;
    if (q.kind === "batch") {
      for (const x of this.jobs.filter((x) => x.question?.kind === "batch" && x.state === "ask")) {
        x.question = null;
        x.state = value === "all" ? "queued" : "waiting";
      }
    } else if (q.kind === "version") {
      if (value === "cancel") j.state = "cancelled";
      else Object.assign(j, { state: "queued", question: null, answers: { ...j.answers, version: value === "replace" ? "replace" : "separate" } });
    } else if (q.kind === "restore") {
      if (value === "restore") {
        const s = loadSettings();
        restorePaper(s.dataDir, s.pdfDir, q.paperId);
        Object.assign(j, { state: "skipped", question: null, paperId: q.paperId, error: null });
        this.emit("library");
      } else if (value === "analyze") Object.assign(j, { state: "queued", question: null, answers: { ...j.answers, restore: true } });
      else j.state = "cancelled";
    }
    this.save();
    this.tick();
  }

  private touch(j: Job) {
    j.updatedAt = new Date().toISOString();
    this.save();
  }

  private setPaperState(id: string, state: Paper["local"]["analysis"]["state"], message: string | null) {
    try {
      const { dataDir } = loadSettings();
      const { paper } = readPaper(dataDir, id);
      writePaper(dataDir, { ...paper, local: { ...paper.local, analysis: { ...paper.local.analysis, state, message } } });
      this.emit("library");
    } catch {}
  }

  tick() {
    if (this.paused) return;
    const max = loadSettings().maxConcurrentJobs;
    const count = (light: boolean) => this.jobs.filter((j) => this.running.has(j.id) && translating(j) === light).length;
    for (const j of this.jobs) {
      if (j.state !== "queued" || this.running.has(j.id)) continue;
      const light = translating(j);
      if (count(light) < (light ? MAX_TRANSLATIONS : max)) void this.run(j);
    }
  }

  private async run(j: Job) {
    const ctrl = new AbortController();
    this.running.set(j.id, ctrl);
    j.state = "running";
    this.touch(j);
    const settings = loadSettings();
    const jobDir = path.join(CACHE, "jobs", j.id);
    fs.mkdirSync(jobDir, { recursive: true });
    const ctx: JobCtx = {
      jobDir,
      pdf: j.pdf ? path.join(settings.pdfDir, path.basename(j.pdf)) : "",
      paperId: j.paperId,
      settings,
      signal: ctrl.signal,
      addUsage: (u) => {
        j.usage.inputTokens += u.inputTokens;
        j.usage.outputTokens += u.outputTokens;
        j.usage.costUsd += u.costUsd;
      },
      log: (m) => j.log.push(`${new Date().toISOString().slice(11, 19)} ${m}`),
    };
    try {
      if (j.kind === "translate") {
        j.stage = "translate";
        this.touch(j);
        await translate(ctx, j.paperId!);
        j.state = "done";
        this.emit("finished", j);
      } else {
        if (j.paperId && !translating(j)) this.setPaperState(j.paperId, "running", null);
        if (!translating(j) && !fs.existsSync(ctx.pdf)) throw new Error(`PDF not found: ${j.pdf ?? "none"}`);
        for (let i = Math.max(0, STAGES.indexOf((j.stage ?? "identify") as (typeof STAGES)[number])); i < STAGES.length; i++) {
          j.stage = STAGES[i];
          this.touch(j);
          if (ctrl.signal.aborted) throw new Error("Cancelled");
          switch (j.stage) {
            case "identify": {
              // Jobs run in parallel, so the same file can arrive twice before either is in the library.
              // This runs synchronously up to the await below, so of two twins only the later one sees the other.
              j.sha = sha256File(ctx.pdf);
              const twin = j.paperId ? undefined : this.jobs.find((o) => o.id !== j.id && o.sha === j.sha && !o.paperId && ["running", "ask"].includes(o.state));
              if (twin) {
                Object.assign(j, { state: "skipped", error: `Same file as ${twin.pdf}, which is already being analyzed.` });
                return;
              }
              const r = await identify(ctx, j.answers);
              if (r && "reanalyse" in r) {
                ctx.paperId = j.paperId = r.reanalyse;
                j.before ??= readPaper(settings.dataDir, r.reanalyse).paper.local.analysis.state;
              }
              else if (r?.kind === "duplicate") {
                Object.assign(j, { state: "skipped", paperId: r.paperId, error: r.text });
                return;
              } else if (r) {
                Object.assign(j, { state: "ask", question: r });
                return;
              }
              break;
            }
            case "metadata": await metadata(ctx); break;
            case "extract": await extractStage(ctx); break;
            case "analyze": await analyze(ctx); break;
            case "crop": await crop(ctx); break;
            case "check": check(ctx); break;
            case "verify": await verify(ctx); break;
            case "fix": await fix(ctx); break;
            case "finish": {
              const r = finish(ctx, j.paperId);
              j.paperId = r.paperId;
              j.pdf = r.pdfFile;
              j.result = r.state;
              j.issues = JSON.parse(fs.readFileSync(path.join(jobDir, "issues.json"), "utf8"));
              this.emit("library");
              this.emit("finished", j);
              break;
            }
            case "translate": {
              this.tick(); // the paper is saved, so its slot goes to the next analysis
              await translate(ctx, j.paperId!);
              this.emit("finished", j);
            }
          }
        }
        j.state = "done";
      }
    } catch (e) {
      if (e instanceof LimitError) {
        j.state = "queued"; // not a failure: resumes at the same stage after the user resumes
        this.paused = true;
        this.pauseReason = `Claude usage limit: ${e.message.slice(0, 300)}`;
      } else if (ctrl.signal.aborted) {
        j.state = "cancelled";
        if (j.paperId && !translating(j)) this.setPaperState(j.paperId, j.before ?? "none", null);
      } else {
        // A failed translation leaves the finished English summary as it is; Retry translates again.
        j.state = "failed";
        j.error = `${translating(j) ? "Translation: " : ""}${(e as Error).message}`;
        if (j.paperId && !translating(j)) this.setPaperState(j.paperId, "failed", j.error);
      }
    } finally {
      this.running.delete(j.id);
      this.touch(j);
      this.tick();
    }
  }

  /** For tests and shutdown. */
  idle() {
    return this.running.size === 0 && !this.jobs.some((j) => j.state === "queued" && !this.paused);
  }

  /** Every paper hash known to the library, for the watcher. */
  static libraryHashes(dataDir: string) {
    const m = new Map<string, { id: string; trashed: boolean }>();
    for (const p of loadAll(dataDir).papers) if (p.local.pdfSha256) m.set(p.local.pdfSha256, { id: p.id, trashed: p.visibility === "trashed" });
    return m;
  }
}

type Paper = import("../../../packages/schema/schema.js").Paper;
