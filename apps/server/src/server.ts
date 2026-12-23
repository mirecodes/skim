/**
 * Local server: 127.0.0.1 only. Serves the app, the data in dataDir, the PDFs, and the API.
 *   tsx apps/server/src/server.ts           serve the built app (npm start)
 *   tsx apps/server/src/server.ts --dev     also run the Vite dev server (npm run dev)
 */
import { serve } from "@hono/node-server";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { Settings } from "../../../packages/schema/schema.js";
import { isPdf } from "./extract.js";
import * as lib from "./library.js";
import { githubMarks, syncMarks } from "./marks.js";
import { autoPublish, buildSite, hasChanges, plan, publish, status as publishStatus } from "./publish.js";
import { Queue } from "./queue.js";
import { REPO, getPaths, loadSettings, saveSettings, sha256, sha256File } from "./store.js";
import { watchPdfs } from "./watcher.js";

export const PORT = Number(process.env.SKIM_PORT ?? 4317);
const DEV_PORT = 5173;
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain", ".pdf": "application/pdf", ".ico": "image/x-icon" };

const PaperPatch = z.object({
  starred: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  projects: z.array(z.string()).optional(),
  readingStatus: z.enum(["unset", "to-read", "reading", "done"]).optional(),
  visibility: z.enum(["active", "hidden"]).optional(),
}).strict();
const Bulk = z.object({
  ids: z.array(z.string()).min(1),
  action: z.enum(["hide", "unhide", "trash", "restore", "analyze", "translate", "addTag", "removeTag", "addProject", "removeProject", "status"]),
  value: z.string().optional(),
  movePdf: z.boolean().optional(),
});

function sendFile(c: Context, file: string) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return c.text("Not found", 404);
  return new Response(fs.readFileSync(file), { headers: { "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream", "Cache-Control": "no-cache" } });
}

export function createApp(queue: Queue, o: { staticDir?: string; port?: number } = {}) {
  const app = new Hono();
  const events = new EventTarget();
  const fire = (type: string, data: unknown = null) => events.dispatchEvent(Object.assign(new Event("sse"), { payload: { type, data } }));
  queue.on("change", () => fire("queue", queue.snapshot()));
  queue.on("library", () => fire("library"));
  const notice = (msg: string) => fire("notice", msg);
  const port = o.port ?? PORT;

  // Only this machine, only our own pages. Blocks DNS rebinding and cross-site requests.
  const hosts = new Set([port, DEV_PORT].flatMap((p) => [`127.0.0.1:${p}`, `localhost:${p}`]));
  const origins = new Set([...hosts].map((h) => `http://${h}`));
  app.use("*", async (c, next) => {
    if (!hosts.has(c.req.header("host") ?? "")) return c.text("Forbidden host", 403);
    const origin = c.req.header("origin");
    if (origin && !origins.has(origin)) return c.text("Forbidden origin", 403);
    if (c.req.method !== "GET" && c.req.header("x-skim") !== "1") return c.text("Missing X-Skim header", 403);
    await next();
  });

  app.onError((e, c) => {
    const status = e instanceof lib.Conflict ? 409 : e instanceof lib.NotFound ? 404 : e instanceof z.ZodError ? 400 : 500;
    return c.json({ error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") : e.message }, status);
  });

  const S = () => loadSettings();
  // Previews and publishes share one build folder, so they run one after another.
  let building: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(f: () => Promise<T>): Promise<T> => {
    const r = building.then(f);
    building = r.catch(() => {});
    return r;
  };
  let autoError: string | null = null; // shown on the Publish tab until a publish works
  const autoRun = autoPublish({
    idle: () => queue.idle(),
    run: () =>
      inTurn(async () => {
        const s = S();
        // Only after a first publish by hand, and only when something public changed (a reading status is not).
        if (!s.publish.auto || !publishStatus().lastPublishedAt || !hasChanges(plan(s))) return;
        const r = await publish(s, { push: !!s.publish.repo });
        autoError = null;
        notice(`Published ${r.papers} papers${s.publish.repo ? " to GitHub Pages" : ""}`);
      }).catch((e: Error) => {
        autoError = e.message;
        notice(`Automatic publish failed: ${e.message}`);
      }),
  });
  // Stars and read marks made on the site: fetched now, every two minutes, and a moment after a change here.
  let marksError: string | null = null, marksAt: string | null = null, marksBusy = false;
  let marksTimer: NodeJS.Timeout | undefined;
  const marksIn = (ms: number) => {
    clearTimeout(marksTimer);
    marksTimer = setTimeout(async () => {
      const s = S();
      if (marksBusy || !s.publish.syncMarks || !s.publish.repo) return marksIn(120_000);
      marksBusy = true;
      try {
        if (await syncMarks(s, githubMarks(s.publish.repo))) {
          fire("library");
          autoRun();
        }
        marksError = null;
        marksAt = new Date().toISOString();
      } catch (e) {
        marksError = (e as Error).message; // often just offline; shown on the Publish tab
      } finally {
        marksBusy = false;
        marksIn(120_000);
      }
    }, ms);
    marksTimer.unref();
  };
  const changed = () => {
    fire("library");
    autoRun();
    marksIn(marksBusy ? 6_000 : 3_000);
  };
  queue.on("finished", changed);
  autoRun(); // whatever changed just before the app was closed
  marksIn(1_000);

  /* ---------- data, read by the app in the same shape as on GitHub Pages ---------- */

  app.get("/data/index.json", (c) => {
    const s = S();
    const { papers, errors } = lib.loadAll(s.dataDir);
    return c.json({ mode: "local", library: lib.loadLibrary(s.dataDir), papers, errors });
  });
  app.get("/data/papers/:id/:file{digest\\.(?:en|ko)\\.json}", (c) => {
    const { dir } = lib.readPaper(S().dataDir, c.req.param("id"));
    return sendFile(c, path.join(dir, c.req.param("file")));
  });
  app.get("/data/papers/:id/figures/:file{[\\w.-]+\\.(?:webp|png|jpe?g)}", (c) => {
    const { dir } = lib.readPaper(S().dataDir, c.req.param("id"));
    return sendFile(c, path.join(dir, "figures", path.basename(c.req.param("file"))));
  });
  app.get("/api/papers/:id/pdf", (c) => {
    const s = S();
    const { paper, dir } = lib.readPaper(s.dataDir, c.req.param("id"));
    const name = paper.local.pdfFile && path.basename(paper.local.pdfFile);
    if (!name) return c.text("No PDF", 404);
    const inTrash = path.join(dir, "pdf", name);
    return sendFile(c, fs.existsSync(inTrash) ? inTrash : path.join(s.pdfDir, name));
  });

  /* ---------- papers ---------- */

  app.patch("/api/papers/:id", async (c) => {
    const body = z.object({ rev: z.string().optional(), patch: PaperPatch }).parse(await c.req.json());
    const rev = lib.patchPaper(S().dataDir, c.req.param("id"), body.patch, body.rev);
    changed();
    return c.json({ rev });
  });
  app.get("/api/papers/:id/notes", (c) => c.json({ text: lib.readNotes(S().dataDir, c.req.param("id")) }));
  app.put("/api/papers/:id/notes", async (c) => {
    const { text } = z.object({ text: z.string().max(200_000) }).parse(await c.req.json());
    lib.writeNotes(S().dataDir, c.req.param("id"), text);
    return c.json({ ok: true });
  });
  app.post("/api/papers/bulk", async (c) => {
    const b = Bulk.parse(await c.req.json());
    const s = S();
    const each = (fn: (id: string) => void) => b.ids.forEach(fn);
    const edit = (id: string, f: (p: ReturnType<typeof lib.readPaper>["paper"]) => lib.PaperPatch) => lib.patchPaper(s.dataDir, id, f(lib.readPaper(s.dataDir, id).paper));
    const v = b.value ?? "";
    switch (b.action) {
      case "hide": each((id) => lib.patchPaper(s.dataDir, id, { visibility: "hidden" })); break;
      case "unhide": each((id) => lib.patchPaper(s.dataDir, id, { visibility: "active" })); break;
      case "trash": each((id) => lib.trashPaper(s.dataDir, s.pdfDir, id, !!b.movePdf)); break;
      case "restore": each((id) => lib.restorePaper(s.dataDir, s.pdfDir, id)); break;
      case "analyze": queue.analyzePapers(b.ids); break;
      case "translate": queue.translatePapers(b.ids.filter((id) => fs.existsSync(path.join(s.dataDir, "papers", lib.assertId(id), "digest.en.json")))); break;
      case "addTag": each((id) => edit(id, (p) => ({ tags: [...new Set([...p.tags, v])] }))); break;
      case "removeTag": each((id) => edit(id, (p) => ({ tags: p.tags.filter((t) => t !== v) }))); break;
      case "addProject": each((id) => edit(id, (p) => ({ projects: [...new Set([...p.projects, v])] }))); break;
      case "removeProject": each((id) => edit(id, (p) => ({ projects: p.projects.filter((t) => t !== v) }))); break;
      case "status": each((id) => lib.patchPaper(s.dataDir, id, { readingStatus: z.enum(["unset", "to-read", "reading", "done"]).parse(v) })); break;
    }
    changed();
    return c.json({ ok: true });
  });
  app.post("/api/trash/empty", async (c) => {
    const { ids } = z.object({ ids: z.array(z.string()) }).parse(await c.req.json());
    lib.emptyTrash(S().dataDir, ids);
    changed();
    return c.json({ ok: true });
  });

  /* ---------- tags and projects ---------- */

  app.post("/api/tags", async (c) => { const id = lib.addTag(S().dataDir, z.object({ name: z.string() }).parse(await c.req.json()).name); changed(); return c.json({ id }); });
  app.patch("/api/tags/:id", async (c) => { lib.renameTag(S().dataDir, c.req.param("id"), z.object({ name: z.string() }).parse(await c.req.json()).name); changed(); return c.json({ ok: true }); });
  app.post("/api/tags/:id/merge", async (c) => { lib.mergeTag(S().dataDir, c.req.param("id"), z.object({ into: z.string() }).parse(await c.req.json()).into); changed(); return c.json({ ok: true }); });
  app.delete("/api/tags/:id", (c) => { const r = lib.deleteTag(S().dataDir, c.req.param("id")); changed(); return c.json(r); });
  app.post("/api/tags/restore", async (c) => {
    const b = z.object({ tag: z.object({ id: z.string(), name: z.string() }), papers: z.array(z.string()) }).parse(await c.req.json());
    lib.restoreTag(S().dataDir, b.tag, b.papers);
    changed();
    return c.json({ ok: true });
  });
  app.post("/api/projects", async (c) => { const id = lib.addProject(S().dataDir, z.object({ name: z.string().min(1) }).parse(await c.req.json()).name); changed(); return c.json({ id }); });
  app.patch("/api/projects/:id", async (c) => { lib.updateProject(S().dataDir, c.req.param("id"), z.object({ name: z.string().optional(), order: z.number().optional() }).parse(await c.req.json())); changed(); return c.json({ ok: true }); });
  app.delete("/api/projects/:id", (c) => { lib.deleteProject(S().dataDir, c.req.param("id")); changed(); return c.json({ ok: true }); });

  /* ---------- adding PDFs ---------- */

  app.post("/api/upload", async (c) => {
    const s = S();
    const body = await c.req.parseBody({ all: true });
    const files = ([] as unknown[]).concat(body.files ?? []).filter((f): f is File => f instanceof File);
    const known = Queue.libraryHashes(s.dataDir);
    const results: { name: string; status: "added" | "duplicate" | "trashed" | "rejected"; paperId?: string; reason?: string }[] = [];
    fs.mkdirSync(s.pdfDir, { recursive: true });
    for (const f of files) {
      const buf = Buffer.from(await f.arrayBuffer());
      if (!/\.pdf$/i.test(f.name) || buf.subarray(0, 5).toString("latin1") !== "%PDF-") {
        results.push({ name: f.name, status: "rejected", reason: "Not a PDF" });
        continue;
      }
      const sha = sha256(buf);
      const hit = known.get(sha);
      if (hit && !hit.trashed) { results.push({ name: f.name, status: "duplicate", paperId: hit.id }); continue; }
      // The watcher picks the file up from pdfDir, the same path as a file copied in by hand.
      const base = path.basename(f.name).replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, " ").replace(/^\.+/, "").trim() || "paper.pdf";
      let name = base;
      let same = false; // the very same file is already waiting in the folder (dropped twice)
      for (let n = 2; fs.existsSync(path.join(s.pdfDir, name)); n++) {
        if (sha256File(path.join(s.pdfDir, name)) === sha) { same = true; break; }
        name = base.replace(/\.pdf$/i, ` (${n}).pdf`);
      }
      if (same) { results.push({ name: f.name, status: "duplicate" }); continue; }
      const tmp = path.join(s.pdfDir, `.${name}.upload`);
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, path.join(s.pdfDir, name));
      results.push({ name, status: hit?.trashed ? "trashed" : "added", paperId: hit?.id });
    }
    // Queue them now, so they show up at once; the watcher then sees a job for the file and leaves it alone.
    const added = results.filter((r) => r.status === "added" || r.status === "trashed").map((r) => r.name);
    if (added.length) queue.addFiles(added);
    return c.json({ results });
  });

  /* ---------- queue ---------- */

  app.get("/api/queue", (c) => c.json(queue.snapshot()));
  app.post("/api/queue/pause", (c) => { queue.pause(); return c.json({ ok: true }); });
  app.post("/api/queue/resume", (c) => { queue.resume(); return c.json({ ok: true }); });
  app.post("/api/jobs/:id/:action{retry|cancel}", (c) => { c.req.param("action") === "retry" ? queue.retry(c.req.param("id")) : queue.cancel(c.req.param("id")); return c.json({ ok: true }); });
  app.post("/api/jobs/remove", async (c) => { queue.remove(z.object({ ids: z.array(z.string()).optional() }).parse(await c.req.json()).ids); return c.json({ ok: true }); });
  app.post("/api/jobs/:id/answer", async (c) => { queue.answer(c.req.param("id"), z.object({ value: z.string() }).parse(await c.req.json()).value); return c.json({ ok: true }); });

  app.get("/api/events", (c) =>
    streamSSE(c, async (stream) => {
      const on = (e: Event) => void stream.writeSSE({ event: (e as any).payload.type, data: JSON.stringify((e as any).payload.data) });
      events.addEventListener("sse", on);
      await stream.writeSSE({ event: "queue", data: JSON.stringify(queue.snapshot()) });
      while (!stream.aborted && !stream.closed) await stream.sleep(25_000).then(() => stream.writeSSE({ event: "ping", data: "" }));
      events.removeEventListener("sse", on);
    }),
  );

  /* ---------- settings and publishing ---------- */

  app.get("/api/settings", (c) => c.json(S()));
  app.put("/api/settings", async (c) => {
    const next = Settings.parse(await c.req.json());
    const before = S();
    saveSettings(next);
    if (next.pdfDir !== before.pdfDir) fire("restart-watcher", next.pdfDir);
    queue.tick();
    autoRun(); // it may just have been switched on
    marksIn(1_000);
    return c.json(S());
  });
  app.get("/api/publish", (c) => c.json({ ...publishStatus(), auto: S().publish.auto, autoError, marks: { on: S().publish.syncMarks, at: marksAt, error: marksError } }));
  app.post("/api/publish/preview", async (c) => {
    const r = await inTurn(() => buildSite(S()));
    return c.json({ changes: r.changes, problems: r.problems, papers: r.index.papers.length, excluded: r.excluded.length });
  });
  app.post("/api/publish", async (c) => {
    const { push } = z.object({ push: z.boolean() }).parse(await c.req.json());
    const r = await inTurn(() => publish(S(), { push }));
    autoError = null;
    return c.json(r);
  });

  /* ---------- the app itself ---------- */

  if (o.staticDir) {
    const dir = o.staticDir;
    app.get("*", (c) => {
      const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
      const file = path.resolve(dir, rel || "index.html");
      if (!file.startsWith(path.resolve(dir))) return c.text("Not found", 404);
      return fs.existsSync(file) && fs.statSync(file).isFile() ? sendFile(c, file) : sendFile(c, path.join(dir, "index.html"));
    });
  } else {
    // Dev mode: Vite serves the app on DEV_PORT; send a browser that opened this port there.
    app.get("/", (c) => c.redirect(`http://localhost:${DEV_PORT}/`));
  }
  return { app, notice, events };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dev = process.argv.includes("--dev");
  const queue = new Queue();
  const staticDir = path.join(REPO, "dist/local");
  const { app, notice, events } = createApp(queue, { staticDir: dev ? undefined : staticDir });
  const portTaken = (port: number) => (e: NodeJS.ErrnoException) => {
    if (e.code !== "EADDRINUSE" && !/already in use/.test(e.message)) throw e;
    console.error(`\nPort ${port} is in use: Skim is probably already running (npm start, npm run dev or the Run Skim shortcut).\nStop it with Ctrl+C in its terminal, or run: kill $(lsof -t -iTCP:${port} -sTCP:LISTEN)\n`);
    process.exit(1);
  };
  serve({ fetch: app.fetch, port: PORT, hostname: "127.0.0.1" }, () => console.log(`Skim server on http://127.0.0.1:${PORT}`)).on("error", portTaken(PORT));

  const paths = getPaths();
  let watcher = watchPdfs(paths.pdfDir, paths.dataDir, queue, notice);
  events.addEventListener("sse", (e) => {
    const p = (e as any).payload;
    if (p.type !== "restart-watcher") return;
    void watcher.close();
    watcher = watchPdfs(p.data, getPaths().dataDir, queue, notice);
  });
  queue.tick();

  let url = `http://127.0.0.1:${PORT}/`;
  if (dev) {
    const { createServer } = await import("vite");
    const vite = await createServer({ configFile: path.join(REPO, "apps/web/vite.config.ts") });
    await vite.listen(DEV_PORT).catch(portTaken(DEV_PORT));
    url = `http://localhost:${DEV_PORT}/`;
    console.log(`App (dev) on ${url}`);
  } else if (!fs.existsSync(path.join(staticDir, "index.html"))) {
    console.error("The app is not built. Run: npm start");
  }
  if (process.argv.includes("--open")) spawn("open", [url], { stdio: "ignore", detached: true }).unref();
}
