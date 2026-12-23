import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Paper } from "../../../packages/schema/schema.js";
import * as lib from "../src/library.js";
import { makeId, pdfName } from "../src/pipeline.js";
import { HANDOFF, readJson, writeJson } from "../src/store.js";

const seedPaper = () => Paper.parse(JSON.parse(fs.readFileSync(path.join(HANDOFF, "seed/papers/2017-focchi-slip-detection-and-recovery/paper.json"), "utf8")));

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skim-lib-"));
  const data = path.join(tmp, "data"), pdfs = path.join(tmp, "pdfs");
  fs.mkdirSync(pdfs, { recursive: true });
  const p = seedPaper();
  writeJson(path.join(data, "papers", p.id, "paper.json"), p);
  writeJson(path.join(data, "library.json"), { schemaVersion: 1, projects: [{ id: "rsl", name: "RSL", order: 1 }], tags: [{ id: "slip", name: "slip" }, { id: "failure-detection", name: "failure-detection" }] });
  fs.writeFileSync(path.join(pdfs, p.local.pdfFile!), "%PDF-1.4 x");
  return { tmp, data, pdfs, p };
}

test("file names and ids", () => {
  assert.equal(makeId("2023-12", "Peng Sün", "Learning Slip Detection!", new Set()), "2023-sun-learning-slip-detection");
  assert.equal(makeId("2023", "Peng Sun", "Learning Slip Detection", new Set(["2023-sun-learning-slip-detection"])), "2023-sun-learning-slip-detection-2");
  assert.equal(makeId(null, "Meng Yee (Michael) Chuah", "X", new Set()), "undated-chuah-x");
  assert.equal(pdfName("2023-12", "Peng Sun", "Learning: Slip/Detection"), "2023 Sun - Learning Slip Detection.pdf");
});

test("hide and delete can be undone, and the state is on disk", () => {
  const { tmp, data, pdfs, p } = fixture();
  lib.patchPaper(data, p.id, { visibility: "hidden" });
  assert.equal(readJson(path.join(data, "papers", p.id, "paper.json"), Paper).visibility, "hidden");
  lib.patchPaper(data, p.id, { visibility: "active" });

  lib.trashPaper(data, pdfs, p.id, true);
  assert.ok(!fs.existsSync(path.join(data, "papers", p.id)), "moved out of papers/");
  assert.ok(fs.existsSync(path.join(data, "trash", p.id, "pdf", p.local.pdfFile!)), "PDF moved along when asked");
  assert.ok(!fs.existsSync(path.join(pdfs, p.local.pdfFile!)));
  const trashed = lib.loadAll(data).papers.find((x) => x.id === p.id)!; // as a restarted server would read it
  assert.equal(trashed.visibility, "trashed");
  assert.ok(trashed.trashedAt);

  lib.restorePaper(data, pdfs, p.id);
  const back = readJson(path.join(data, "papers", p.id, "paper.json"), Paper);
  assert.equal(back.visibility, "active");
  assert.equal(back.trashedAt, null);
  assert.ok(fs.existsSync(path.join(pdfs, p.local.pdfFile!)), "PDF back in pdfDir");
  fs.rmSync(tmp, { recursive: true });
});

test("tags: rename keeps ids, merge moves papers, delete keeps papers and can be undone", () => {
  const { tmp, data, p } = fixture();
  lib.renameTag(data, "slip", "Slipping");
  assert.equal(lib.loadLibrary(data).tags.find((t) => t.id === "slip")!.name, "slipping");
  lib.mergeTag(data, "slip", "failure-detection");
  assert.deepEqual(lib.readPaper(data, p.id).paper.tags, ["failure-detection"]);
  const undo = lib.deleteTag(data, "failure-detection");
  assert.deepEqual(lib.readPaper(data, p.id).paper.tags, []);
  assert.ok(lib.readPaper(data, p.id), "paper survives");
  lib.restoreTag(data, undo.tag!, undo.papers);
  assert.deepEqual(lib.readPaper(data, p.id).paper.tags, ["failure-detection"]);
  lib.deleteProject(data, "rsl");
  assert.deepEqual(lib.readPaper(data, p.id).paper.projects, []);
  fs.rmSync(tmp, { recursive: true });
});

test("a stale revision is refused (two windows)", () => {
  const { tmp, data, p } = fixture();
  const { rev } = lib.readPaper(data, p.id);
  lib.patchPaper(data, p.id, { starred: true }, rev);
  assert.throws(() => lib.patchPaper(data, p.id, { starred: false }, rev), lib.Conflict);
  fs.rmSync(tmp, { recursive: true });
});

test("broken files are reported, not overwritten", () => {
  const { tmp, data, p } = fixture();
  const f = path.join(data, "papers", p.id, "paper.json");
  fs.writeFileSync(f, "{ broken");
  const { papers, errors } = lib.loadAll(data);
  assert.equal(papers.length, 0);
  assert.match(errors[0], /not valid JSON/);
  assert.equal(fs.readFileSync(f, "utf8"), "{ broken");
  fs.rmSync(tmp, { recursive: true });
});
