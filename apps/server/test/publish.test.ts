/** Leak test: build the public site from data that has notes, hidden and trashed papers and PDFs, then search it. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Paper, PublishedIndex } from "../../../packages/schema/schema.js";
import { trashPaper, writeNotes } from "../src/library.js";
import { autoPublish, buildSite, leakCheck } from "../src/publish.js";
import { HANDOFF, defaultSettings, writeJson } from "../src/store.js";

const read = (id: string) => Paper.parse(JSON.parse(fs.readFileSync(path.join(HANDOFF, "seed/papers", id, "paper.json"), "utf8")));

test("the public build contains no private data", { timeout: 120_000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skim-pub-"));
  const data = path.join(tmp, "data"), pdfs = path.join(tmp, "pdfs"), out = path.join(tmp, "site");
  fs.mkdirSync(pdfs, { recursive: true });
  const visible = read("2017-focchi-slip-detection-and-recovery");
  const hidden = { ...read("2025-liu-locoformer"), visibility: "hidden" as const };
  const trashed = read("2022-yang-safe-rl-for-legged-locomotion");
  for (const p of [visible, hidden, trashed]) {
    writeJson(path.join(data, "papers", p.id, "paper.json"), { ...p, local: { ...p.local, pdfSha256: "a".repeat(64), readingStatus: "reading" } });
    fs.writeFileSync(path.join(pdfs, p.local.pdfFile!), "%PDF-1.4");
  }
  fs.mkdirSync(path.join(data, "papers", visible.id, "figures"), { recursive: true });
  fs.writeFileSync(path.join(data, "papers", visible.id, "figures", "hero.webp"), "img");
  writeJson(path.join(data, "papers", visible.id, "paper.json"), { ...visible, hero: "hero.webp", local: { ...visible.local, readingStatus: "reading" } });
  fs.copyFileSync(path.join(HANDOFF, "seed/library.json"), path.join(data, "library.json"));
  writeNotes(data, visible.id, "My private thought about this paper and my thesis.\n");
  trashPaper(data, pdfs, trashed.id, false);

  const s = { ...defaultSettings({ dataDir: data, pdfDir: pdfs }), publish: { ...defaultSettings({ dataDir: data, pdfDir: pdfs }).publish, figures: "none" as const } };
  process.env.NODE_ENV = "development"; // as in npm run dev
  const site = await buildSite(s, out);
  assert.deepEqual(site.problems, []);
  const index = PublishedIndex.parse(JSON.parse(fs.readFileSync(path.join(out, "data/index.json"), "utf8")));
  assert.deepEqual(index.papers.map((p) => p.id), [visible.id]);
  assert.equal(index.papers[0].hero, null, "figures: none");

  const all = fs.readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => fs.statSync(path.join(out, f)).isFile());
  const text = all.map((f) => fs.readFileSync(path.join(out, f), "latin1")).join("\n");
  for (const secret of ["My private thought", hidden.id, trashed.id, visible.local.pdfFile!, '"pdfSha256"', '"readingStatus"', os.homedir(), "skim-manage-view", "agentation", "Agentation", "localhost:4747"])
    assert.ok(!text.includes(secret), `leaked: ${secret}`);
  assert.ok(!all.some((f) => /\.(pdf|md)$/.test(f)));
  assert.ok(fs.existsSync(path.join(out, "robots.txt")));
  assert.match(fs.readFileSync(path.join(out, "index.html"), "utf8"), /noindex/);

  // The check itself must catch a leak.
  fs.appendFileSync(path.join(out, "data/index.json"), hidden.id);
  assert.ok(leakCheck(out, s, [hidden]).some((x) => x.includes("hidden")));
  fs.rmSync(tmp, { recursive: true });
});

test("automatic publishing: once after a batch, and never two close together", async () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  let busy = true;
  const runs: number[] = [];
  const changed = autoPublish({ idle: () => !busy, run: async () => void runs.push(Date.now()), quiet: 40, gap: 400 });
  const keep = setInterval(() => {}, 1000); // the timer alone does not keep the process alive
  for (let i = 0; i < 3; i++) { changed(); await wait(60); }
  assert.equal(runs.length, 0, "papers finished, but the queue still has work");
  busy = false;
  await wait(120);
  assert.equal(runs.length, 1, "one publish for the whole batch");
  changed();
  await wait(120);
  assert.equal(runs.length, 1, "too soon after the last one");
  await wait(400);
  assert.equal(runs.length, 2);
  assert.ok(runs[1] - runs[0] >= 395);
  clearInterval(keep);
});

test("publishing refuses until a figure policy is chosen", async () => {
  const s = defaultSettings({ dataDir: "/nonexistent", pdfDir: "/nonexistent" });
  await assert.rejects(buildSite(s, path.join(os.tmpdir(), "never")), /Choose which figures/);
});
