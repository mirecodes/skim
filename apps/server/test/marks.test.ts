/** Marks made on the site and in the app end up the same on both sides. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Marks } from "../../../packages/schema/schema.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skim-marks-"));
process.env.SKIM_CACHE_DIR = path.join(tmp, "cache");
const { mergeMarks, syncMarks } = await import("../src/marks.js");
const { patchPaper, readPaper } = await import("../src/library.js");
const { HANDOFF } = await import("../src/store.js");

test("merge: the side that changed since last time wins", () => {
  const m = (l: boolean, b: boolean | undefined, r: boolean | undefined) => mergeMarks({ a: { star: l } }, b === undefined ? {} : { a: { star: b } }, r === undefined ? {} : { a: { star: r } }).a.star;
  assert.equal(m(true, false, false), true, "starred here");
  assert.equal(m(false, true, true), false, "unstarred here");
  assert.equal(m(false, false, true), true, "starred on the site");
  assert.equal(m(true, true, false), false, "unstarred on the site");
  assert.equal(m(true, false, true), true, "both");
  assert.equal(m(false, undefined, true), true, "first sync keeps a mark from either side");
  assert.equal(m(true, undefined, undefined), true);
  assert.deepEqual(mergeMarks({}, {}, { gone: { read: true } }), { gone: { read: true } }, "papers unknown here are left alone");
});

test("sync applies marks from the site, sends local ones, and retries when the file changed", async () => {
  const id = "2017-focchi-slip-detection-and-recovery", dataDir = path.join(tmp, "data");
  fs.mkdirSync(path.join(dataDir, "papers", id), { recursive: true });
  fs.copyFileSync(path.join(HANDOFF, "seed/papers", id, "paper.json"), path.join(dataDir, "papers", id, "paper.json"));
  patchPaper(dataDir, id, { starred: false, readingStatus: "reading" });
  let file: Marks = {}, puts = 0, conflicts = 0;
  const remote = {
    get: async () => ({ marks: structuredClone(file), sha: String(puts) }),
    put: async (m: Marks) => { if (conflicts-- > 0) { file = { ...file, [id]: { ...file[id], read: true } }; return false; } puts++; file = structuredClone(m); return true; },
  };
  const paper = () => { const { paper: p } = readPaper(dataDir, id); return [p.starred, p.local.readingStatus]; };

  assert.equal(await syncMarks({ dataDir }, remote), 0);
  assert.deepEqual(file[id], { star: false, read: false });
  assert.deepEqual(paper(), [false, "reading"], "a status the site does not know is kept");
  assert.equal(await syncMarks({ dataDir }, remote), 0);
  assert.equal(puts, 1, "nothing changed, nothing written");

  file[id] = { star: true, read: true }; // on the phone
  assert.equal(await syncMarks({ dataDir }, remote), 1);
  assert.deepEqual(paper(), [true, "done"]);

  file[id] = { star: true, read: false };
  await syncMarks({ dataDir }, remote);
  assert.deepEqual(paper(), [true, "unset"]);

  patchPaper(dataDir, id, { starred: false }); // on the computer, while the phone marks it read
  conflicts = 1;
  await syncMarks({ dataDir }, remote);
  assert.deepEqual(file[id], { star: false, read: true });
  assert.deepEqual(paper(), [false, "done"]);
  fs.rmSync(tmp, { recursive: true, force: true });
});
