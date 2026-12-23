/** Queue history: finished jobs can be deleted, and leave by themselves after a week. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

test("finished jobs are pruned after a week and can be deleted", async () => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "skim-queue-"));
  process.env.SKIM_CACHE_DIR = cache;
  const day = 24 * 3_600_000;
  const job = (id: string, state: string, age: number) => ({ id, kind: "analyze", pdf: `${id}.pdf`, paperId: null, state, stage: null, question: null, answers: {}, result: null, issues: [], error: null, log: [], usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, createdAt: new Date(Date.now() - age).toISOString(), updatedAt: new Date(Date.now() - age).toISOString() });
  fs.writeFileSync(path.join(cache, "queue.json"), JSON.stringify({ paused: true, pauseReason: null, jobs: [job("old", "done", 8 * day), job("recent", "failed", day), job("waiting", "waiting", 30 * day), job("other", "skipped", day)] }));
  fs.mkdirSync(path.join(cache, "jobs", "old"), { recursive: true });

  const { Queue } = await import("../src/queue.js");
  const q = new Queue();
  assert.deepEqual(q.jobs.map((j) => j.id), ["recent", "waiting", "other"], "a week-old finished job is gone; unfinished ones stay however old");
  assert.ok(!fs.existsSync(path.join(cache, "jobs", "old")), "its working files too");

  q.remove(["recent", "waiting"]);
  assert.deepEqual(q.jobs.map((j) => j.id), ["waiting", "other"], "only finished jobs can be deleted");
  q.remove();
  assert.deepEqual(q.jobs.map((j) => j.id), ["waiting"], "clear finished");
  fs.rmSync(cache, { recursive: true, force: true });
});
