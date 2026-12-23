/**
 * End to end with a fake `claude`: the real server process, a temp pdfDir/dataDir/cache, generated PDFs.
 * Covers both ways in (folder and upload), duplicates, broken files, a kill mid-job, bad JSON, usage limit, translation.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makePdf } from "./make-pdf.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../../..");
const PORT = 4391;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skim-e2e-"));
const dirs = { data: path.join(tmp, "data"), pdfs: path.join(tmp, "pdfs"), cache: path.join(tmp, "cache") };
const fakeLog = path.join(tmp, "claude.log");
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(dirs.data, "library.json"), JSON.stringify({ schemaVersion: 1, projects: [], tags: [{ id: "slip", name: "slip" }] }));

let server: ChildProcess | null = null;
async function start(mode = "ok") {
  // node itself, not the tsx wrapper: a SIGKILL must reach the real server process.
  server = spawn(process.execPath, ["--import", "tsx", path.join(REPO, "apps/server/src/server.ts")], {
    cwd: REPO,
    env: { ...process.env, SKIM_PORT: String(PORT), SKIM_DATA_DIR: dirs.data, SKIM_PDF_DIR: dirs.pdfs, SKIM_CACHE_DIR: dirs.cache, SKIM_CLAUDE_BIN: path.join(here, "fake-claude.mjs"), FAKE_CLAUDE_MODE: mode, FAKE_CLAUDE_LOG: fakeLog, ANTHROPIC_API_KEY: "must-not-reach-claude" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    server!.stdout!.on("data", (d) => String(d).includes("Skim server on") && resolve());
    server!.on("exit", (c) => reject(new Error(`server exited ${c}`)));
  });
}
async function stop(signal: NodeJS.Signals = "SIGTERM") {
  if (!server) return;
  const s = server;
  server = null;
  await new Promise((r) => { s.once("exit", r); s.kill(signal); });
}
const call = async (method: string, p: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { method, headers: { "X-Skim": "1", ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }) }, body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};
type Job = { id: string; kind: string; pdf: string; state: string; stage: string; error: string | null; paperId: string; result: string | null };
const jobs = async () => (await call("GET", "/api/queue")).json as { paused: boolean; pauseReason: string | null; jobs: Job[] };
async function until<T>(fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out; queue: ${JSON.stringify((await jobs()).jobs.map((j) => [j.pdf, j.state, j.stage, j.error]))}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const paper = (id: string) => JSON.parse(fs.readFileSync(path.join(dirs.data, "papers", id, "paper.json"), "utf8"));

test("pipeline end to end with a fake claude", { timeout: 240_000 }, async (t) => {
  try {
    await start();

    await t.test("a PDF copied into the folder is analysed", async () => {
      makePdf(path.join(dirs.pdfs, "dropped.pdf"), "a");
      const j = await until(async () => (await jobs()).jobs.find((x) => x.state === "done"));
      assert.equal(j.result, "ready");
      const p = paper(j.paperId);
      assert.equal(p.title, "A Generated Test Paper");
      assert.equal(p.local.analysis.state, "ready");
      assert.deepEqual(p.tags, ["slip"], "only known tags are kept");
      assert.equal(p.hero, "F1.webp");
      assert.ok(fs.existsSync(path.join(dirs.data, "papers", j.paperId, "figures/F1.webp")));
      assert.ok(fs.existsSync(path.join(dirs.data, "papers", j.paperId, "digest.en.json")));
      assert.equal(p.local.pdfFile, "2026 Tester - Generated Test Paper.pdf");
      assert.ok(fs.existsSync(path.join(dirs.pdfs, p.local.pdfFile)), "PDF renamed in place");
      const log = fs.readFileSync(fakeLog, "utf8");
      assert.match(log, /analyze .* restricted key=no/);
      assert.doesNotMatch(log, /OPEN|key=yes/, "only Read, and no API key in the child");
    });

    await t.test("an uploaded PDF goes the same way", async () => {
      const fd = new FormData();
      const f = path.join(tmp, "up.pdf");
      makePdf(f, "b");
      fd.append("files", new Blob([fs.readFileSync(f)]), "up.pdf");
      fd.append("files", new Blob(["hello"]), "notes.txt");
      const r = await call("POST", "/api/upload", fd);
      assert.deepEqual(r.json.results.map((x: { status: string }) => x.status), ["added", "rejected"]);
      await until(async () => (await jobs()).jobs.filter((x) => x.state === "done").length === 2);
    });

    await t.test("the same file again is not analysed", async () => {
      const done = (await jobs()).jobs.find((x) => x.state === "done")!;
      const bytes = fs.readFileSync(path.join(dirs.pdfs, paper(done.paperId).local.pdfFile));
      const fd = new FormData();
      fd.append("files", new Blob([bytes]), "again.pdf");
      const r = await call("POST", "/api/upload", fd);
      assert.equal(r.json.results[0].status, "duplicate");
      fs.writeFileSync(path.join(dirs.pdfs, "copy of it.pdf"), bytes);
      fs.writeFileSync(path.join(dirs.pdfs, "broken.pdf"), "this is not a pdf");
      fs.writeFileSync(path.join(dirs.pdfs, "partial.pdf.crdownload"), "%PDF-");
      await new Promise((r) => setTimeout(r, 6000));
      assert.equal((await jobs()).jobs.length, 2, "no job for a duplicate, a broken PDF or a download in progress");
    });

    await t.test("a server killed mid-analysis resumes after restart", async () => {
      await stop();
      await start("slow");
      makePdf(path.join(dirs.pdfs, "slow.pdf"), "c");
      const running = await until(async () => (await jobs()).jobs.find((x) => x.pdf === "slow.pdf" && x.state === "running" && x.stage === "analyze"));
      await stop("SIGKILL");
      await start("ok");
      const j = await until(async () => (await jobs()).jobs.find((x) => x.id === running.id && x.state === "done"));
      assert.equal(j.result, "ready");
      assert.ok(fs.existsSync(path.join(dirs.data, "papers", j.paperId, "digest.en.json")));
    });

    await t.test("bad JSON from claude fails the job with a reason", async () => {
      await stop();
      await start("badjson");
      makePdf(path.join(dirs.pdfs, "bad.pdf"), "d");
      const j = await until(async () => (await jobs()).jobs.find((x) => x.pdf === "bad.pdf" && x.state === "failed"));
      assert.match(j.error ?? "", /no JSON result/);
    });

    await t.test("a usage limit pauses the queue instead of failing", async () => {
      await stop();
      await start("limit");
      const bad = (await jobs()).jobs.find((x) => x.pdf === "bad.pdf")!;
      await call("POST", `/api/jobs/${bad.id}/retry`);
      const q = await until(async () => { const s = await jobs(); return s.paused && s; });
      assert.match(q.pauseReason ?? "", /usage limit/i);
      assert.equal(q.jobs.find((x) => x.id === bad.id)!.state, "queued");
      await stop();
      await start("ok");
      await call("POST", "/api/queue/resume");
      await until(async () => (await jobs()).jobs.find((x) => x.id === bad.id && x.state === "done"));
    });

    await t.test("the analysis goes on to translate, and its cost counts", async () => {
      const first = (await jobs()).jobs.find((x) => x.state === "done")!;
      assert.equal(first.stage, "translate");
      assert.equal((first as any).usage.costUsd.toFixed(4), (3 * 0.0123).toFixed(4), "analyze + verify + translate");
      assert.match(fs.readFileSync(fakeLog, "utf8"), /^translate .* model=sonnet effort=medium$/m);
      const p = paper(first.paperId);
      assert.match(p.tldr.ko, /정확도/);
      const ix = (await call("GET", "/data/index.json")).json;
      const e = ix.papers.find((x: { id: string }) => x.id === first.paperId);
      assert.deepEqual(e.digests, { en: true, ko: true, koStale: false });
    });

    await t.test("several PDFs run in parallel; the same file twice is analysed once", async () => {
      await stop();
      await start("slow");
      const before = new Set((await jobs()).jobs.map((x) => x.id));
      const [a, b] = ["par-a.pdf", "par-b.pdf"].map((n, i) => { const f = path.join(tmp, n); makePdf(f, `par${i}`); return f; });
      const fd = new FormData();
      fd.append("files", new Blob([fs.readFileSync(a)]), "par-a.pdf");
      fd.append("files", new Blob([fs.readFileSync(a)]), "par-a.pdf"); // dropped twice in one go
      fd.append("files", new Blob([fs.readFileSync(b)]), "par-b.pdf");
      await call("POST", "/api/queue/pause"); // uploads start at once; hold them until the hand copy below is queued too
      const r = await call("POST", "/api/upload", fd);
      assert.deepEqual(r.json.results.map((x: { status: string }) => x.status), ["added", "duplicate", "added"]);
      const fresh = async () => (await jobs()).jobs.filter((x) => !before.has(x.id));
      assert.equal((await fresh()).length, 2, "uploads are queued right away, not after the watcher's delay");
      fs.copyFileSync(a, path.join(dirs.pdfs, "par-a copy.pdf")); // and once more by hand, under another name
      await until(async () => (await fresh()).length === 3);
      await call("POST", "/api/queue/resume");
      await until(async () => (await fresh()).filter((x) => x.state === "running" && x.stage === "analyze").length === 2);
      const end = await until(async () => { const js = await fresh(); return js.length === 3 && js.every((x) => ["done", "skipped"].includes(x.state)) && js; });
      assert.equal(end.filter((x) => x.state === "done").length, 2);
      assert.match(end.find((x) => x.state === "skipped")!.error ?? "", /Same file as/);
    });

    await t.test("translating takes no analysis slot; cancelling it keeps the summary", async () => {
      await stop();
      await start("slowko");
      const before = new Set((await jobs()).jobs.map((x) => x.id));
      await call("PUT", "/api/settings", { ...(await call("GET", "/api/settings")).json, maxConcurrentJobs: 1 });
      const fd = new FormData();
      for (const n of ["ko-a", "ko-b"]) { const f = path.join(tmp, `${n}.pdf`); makePdf(f, n); fd.append("files", new Blob([fs.readFileSync(f)]), `${n}.pdf`); }
      await call("POST", "/api/upload", fd);
      const fresh = async () => (await jobs()).jobs.filter((x) => !before.has(x.id));
      const both = await until(async () => { const js = await fresh(); return js.length === 2 && js.every((x) => x.state === "running") && js; }); // one slot, two running
      const ko = both.find((x) => x.stage === "translate")!;
      assert.equal(paper(ko.paperId).local.analysis.state, "ready", "the summary is there before its translation");
      await call("POST", `/api/jobs/${ko.id}/cancel`);
      await until(async () => (await fresh()).every((x) => ["done", "cancelled"].includes(x.state)));
      assert.equal(paper(ko.paperId).local.analysis.state, "ready");
      assert.equal(fs.existsSync(path.join(dirs.data, "papers", ko.paperId, "digest.ko.json")), false);
      await call("POST", `/api/jobs/${ko.id}/retry`);
      await until(async () => (await fresh()).every((x) => x.state === "done"));
      assert.equal(fs.existsSync(path.join(dirs.data, "papers", ko.paperId, "digest.ko.json")), true, "Retry only translates again");
    });

    await t.test("cancelling a re-analysis keeps an unreviewed summary unreviewed, so it is not published", async () => {
      const id = (await jobs()).jobs.find((x) => x.result === "ready")!.paperId;
      const p = paper(id);
      fs.writeFileSync(path.join(dirs.data, "papers", id, "paper.json"), JSON.stringify({ ...p, local: { ...p.local, analysis: { ...p.local.analysis, state: "needs-review" } } }));
      await call("POST", "/api/queue/pause");
      await call("POST", "/api/papers/bulk", { ids: [id], action: "analyze" });
      assert.equal(paper(id).local.analysis.state, "queued");
      await call("POST", `/api/jobs/${(await jobs()).jobs.find((x) => x.paperId === id && x.state === "queued")!.id}/cancel`);
      assert.equal(paper(id).local.analysis.state, "needs-review");
      await call("POST", "/api/queue/resume");
    });

    await t.test("requests from other sites are refused", async () => {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/papers/bulk`, { method: "POST", headers: { Origin: "https://evil.example", "X-Skim": "1" } });
      assert.equal(r.status, 403);
      const r2 = await fetch(`http://127.0.0.1:${PORT}/api/queue/pause`, { method: "POST" });
      assert.equal(r2.status, 403, "mutations need the X-Skim header");
    });
  } finally {
    await stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
