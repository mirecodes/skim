/** Job queue. State lives in .cache/queue.json so a restart continues where it stopped. */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { Issue } from "../../../packages/schema/check-digest.js";
import { LimitError, noUsage, type Usage } from "./claude.js";
import { loadAll, readPaper, restorePaper, writePaper } from "./library.js";
import { STAGES, analyze, check, crop, extractStage, finish, identify, metadata, translate, verify, type JobCtx, type Question, type Stage } from "./pipeline.js";
import { REPO, loadSettings, writeJson } from "./store.js";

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
  createdAt: string;
  updatedAt: string;
};
type Saved = { paused: boolean; pauseReason: string | null; jobs: Job[] };

export const CACHE = process.env.SKIM_CACHE_DIR ?? path.join(REPO, ".cache");
const FILE = () => path.join(CACHE, "queue.json");
const BATCH_LIMIT = 5;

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
      this.make("analyze", paper.local.pdfFile, id, "queued");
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
      if (j.paperId && j.kind === "analyze") this.setPaperState(j.paperId, "none", null);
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
    for (const j of this.jobs) {
      if (this.running.size >= max) break;
      if (j.state === "queued" && !this.running.has(j.id)) void this.run(j);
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
        this.emit("library");
      } else {
        if (j.paperId) this.setPaperState(j.paperId, "running", null);
        if (!fs.existsSync(ctx.pdf)) throw new Error(`PDF not found: ${j.pdf ?? "none"}`);
        for (let i = Math.max(0, STAGES.indexOf((j.stage ?? "identify") as (typeof STAGES)[number])); i < STAGES.length; i++) {
          j.stage = STAGES[i];
          this.touch(j);
          if (ctrl.signal.aborted) throw new Error("Cancelled");
          switch (j.stage) {
            case "identify": {
              const r = await identify(ctx, j.answers);
              if (r && "reanalyse" in r) ctx.paperId = j.paperId = r.reanalyse;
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
            case "finish": {
              const r = finish(ctx, j.paperId);
              j.paperId = r.paperId;
              j.pdf = r.pdfFile;
              j.result = r.state;
              j.issues = JSON.parse(fs.readFileSync(path.join(jobDir, "issues.json"), "utf8"));
              this.emit("library");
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
        if (j.paperId && j.kind === "analyze") this.setPaperState(j.paperId, "none", null);
      } else {
        j.state = "failed";
        j.error = (e as Error).message;
        if (j.paperId && j.kind === "analyze") this.setPaperState(j.paperId, "failed", j.error);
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
