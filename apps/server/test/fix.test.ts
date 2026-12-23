import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Digest } from "../../../packages/schema/schema.js";
import { applyFixes, fix, textAt, type JobCtx } from "../src/pipeline.js";
import { HANDOFF, writeJson } from "../src/store.js";

const example = () => Digest.parse(JSON.parse(fs.readFileSync(path.join(HANDOFF, "examples/2023-sun-learning-slip-detection/digest.en.json"), "utf8")));

test("fix pass: reads and rewrites strings and table rows, removals do not shift other paths", () => {
  const d = example();
  d.contributions = ["a", "b", "c"];
  const ch = d.chapters.findIndex((c) => c.blocks.some((b) => b.type === "results"));
  const bi = d.chapters[ch].blocks.findIndex((b) => b.type === "results");
  const row = `chapters[${ch}].blocks[${bi}].rows[0]`;
  const cells = JSON.parse(textAt(d, row)!) as string[];
  const { digest, applied } = applyFixes(d, {
    fixes: [
      { path: "contributions[0]", fix: null, note: "" },
      { path: "contributions[2]", fix: "C", note: "" },
      { path: row, fix: JSON.stringify(cells.map((c, i) => (i ? "x" : c))), note: "" },
      { path: row, fix: '["too short"]', note: "" }, // wrong cell count: refused
    ],
  });
  assert.deepEqual(digest.contributions, ["b", "C"]);
  assert.deepEqual(JSON.parse(textAt(digest, row)!).slice(1), cells.slice(1).map(() => "x"));
  assert.deepEqual([...applied].sort(), ["contributions[0]", "contributions[2]", row].sort());
});

test("fix stage sends only flagged spots to the fix model, then checks again", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skim-fix-"));
  process.env.SKIM_CLAUDE_BIN = path.join(import.meta.dirname, "fake-claude.mjs");
  const log = path.join(dir, "claude.log");
  process.env.FAKE_CLAUDE_LOG = log;
  const d = example();
  d.tldr = "Slip detection ==result:reaches 99 percent== on hardware.";
  const metadata = { title: "t", authors: ["a"], venue: "", date: null, arxiv: null, doi: null, projectPage: null, code: null, video: null };
  writeJson(path.join(dir, "analysis.json"), { metadata, shortTitle: "x", suggestedTags: [], digest: d });
  fs.writeFileSync(path.join(dir, "text.md"), fs.readFileSync(path.join(HANDOFF, "examples/2023-sun-learning-slip-detection/digest.en.json"), "utf8") + " reaches 20 percent");
  writeJson(path.join(dir, "issues.json"), [{ level: "error", where: "tldr", message: "Number 99 is not in the paper's text" }, { level: "warn", where: "figures", message: "x" }]);
  fs.mkdirSync(path.join(dir, "figures-png"));
  const lines: string[] = [];
  const ctx = { jobDir: dir, pdf: "", paperId: null, settings: { fixModel: "sonnet", model: "opus", effort: "high", useApiKey: false }, signal: new AbortController().signal, addUsage: () => {}, log: (m: string) => lines.push(m) } as unknown as JobCtx;
  await fix(ctx);
  const a = JSON.parse(fs.readFileSync(path.join(dir, "analysis.json"), "utf8"));
  assert.equal(a.digest.tldr, "Slip detection ==result:reaches 20 percent== on hardware.");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "issues.json"), "utf8")).filter((i: { level: string }) => i.level === "error").length, 0);
  assert.match(fs.readFileSync(log, "utf8"), /^fix .* restricted .* model=sonnet effort=medium$/m);
  assert.match(lines.join("\n"), /fix \(sonnet\): 1 of 1 spots rewritten; 0 problems left/);
  fs.rmSync(dir, { recursive: true, force: true });
});
