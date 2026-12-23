import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Paper } from "../../../packages/schema/schema.js";
import { HANDOFF, readJson } from "../src/store.js";
import { importSeed } from "./import-seed.js";

/** name -> sha256 of every file under dir, so two trees can be compared. */
export function treeHash(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    const full = path.join(dir, f);
    if (fs.statSync(full).isFile()) out[f] = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
  }
  return out;
}

test("import:seed copies everything once and is idempotent", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skim-import-"));
  const src = path.join(tmp, "src");
  const manifest = JSON.parse(fs.readFileSync(path.join(HANDOFF, "seed/pdf-manifest.json"), "utf8"));
  // Fake PDFs for the first three entries; the rest are missing at the source.
  for (const f of manifest.files.slice(0, 3)) {
    fs.mkdirSync(path.dirname(path.join(src, f.from)), { recursive: true });
    fs.writeFileSync(path.join(src, f.from), `%PDF-1.4 ${f.id}`);
  }
  const before = treeHash(src);
  const o = { dataDir: path.join(tmp, "data"), pdfDir: path.join(tmp, "pdfs"), sourceRoot: src };

  const dry = await importSeed({ ...o, dryRun: true });
  assert.equal(dry.papersAdded.length, 55);
  assert.ok(!fs.existsSync(o.dataDir), "dry run must not write");

  const first = await importSeed(o);
  assert.equal(first.papersAdded.length, 55);
  assert.deepEqual(first.digestsAdded, ["2023-sun-learning-slip-detection"]);
  assert.equal(first.pdfsCopied.length, 3);
  assert.equal(first.pdfsMissing.length, 52);
  assert.equal(first.hashesWritten.length, 3);
  const afterFirst = treeHash(tmp);

  const second = await importSeed(o);
  assert.equal(second.papersAdded.length, 0);
  assert.equal(second.pdfsCopied.length, 0);
  assert.equal(second.hashesWritten.length, 0);
  assert.deepEqual(treeHash(tmp), afterFirst, "second run changes nothing");
  assert.deepEqual(treeHash(src), before, "source untouched");

  const ids = fs.readdirSync(path.join(o.dataDir, "papers"));
  assert.equal(ids.length, 55);
  for (const id of ids) readJson(path.join(o.dataDir, "papers", id, "paper.json"), Paper);
  const hashed = readJson(path.join(o.dataDir, "papers", manifest.files[0].id, "paper.json"), Paper);
  assert.equal(hashed.local.pdfSha256, crypto.createHash("sha256").update(`%PDF-1.4 ${manifest.files[0].id}`).digest("hex"));
  fs.rmSync(tmp, { recursive: true });
});
