import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Digest } from "../../../packages/schema/schema.js";
import { checkDigest } from "../../../packages/schema/check-digest.js";
import { CAPTION_RE } from "../src/extract.js";
import { applyFixes, applyVerification, cleanPath, fix, restoreMarks, textAt, verifiedRows, type JobCtx } from "../src/pipeline.js";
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

test("numbers of a table that is an image pass only in rows the verifier found in the paper", () => {
  const d = example();
  d.chapters = [{ ...d.chapters[0], kind: "method", blocks: [{ type: "results", title: "T", columns: ["Method", "Error"], rows: [["A", "0.111"], ["B", "0.222"], ["C", "0.333"], ["D", "0.444"]], source: { table: "I", page: 1 } }] }];
  const at = (n: number) => `chapters[0].blocks[0].rows[${n}]`;
  const claim = (path: string, verdict: "supported" | "wrong" | "not-found", fix: string | null = null) => ({ path, verdict, evidence: "", fix });
  const flagged = (claims: ReturnType<typeof claim>[]) => {
    const v = { figures: [], claims, overall: "pass" as const };
    const rows = new Set(verifiedRows(d, v));
    return checkDigest(applyVerification(d, v).digest, "no numbers", rows).filter((i) => i.where.includes(".rows[")).map((i) => i.message.match(/0\.\d+/)![0]);
  };
  assert.deepEqual(flagged([]), ["0.111", "0.222", "0.333", "0.444"]);
  // Row A is removed, so C moves up; it is still the one that was verified.
  assert.deepEqual(flagged([claim(at(0), "not-found"), claim(at(2), "supported")]), ["0.222", "0.444"]);
  // A whole table can be supported, but not a row in it that was reported wrong.
  assert.deepEqual(flagged([claim("chapters[0].blocks[0]", "supported"), claim(at(1), "wrong", '["B","0.999"]')]), ["0.999"]);
});

test("a remark after the verifier's path is dropped", () => {
  assert.deepEqual(["tldr (result: 29 N m)", "chapters[1].blocks[5] (new)", "figures.F2.finding"].map(cleanPath), ["tldr", "chapters[1].blocks[5]", "figures.F2.finding"]);
});

test("prose may quote a verified row", () => {
  const d = example();
  d.tldr = "==result:Error falls to 0.111 from 0.222==.";
  const errs = (rows: string[]) => checkDigest(d, "no numbers", new Set(rows)).filter((i) => i.where === "tldr").map((i) => i.message);
  assert.deepEqual(errs([JSON.stringify(["T 0.222", "A", "0.111"])]), ["Number 0.222 is not in the paper's text"]); // the title is not evidence
});

test("translation: dropped highlight kinds come back, everything else stays", () => {
  const en = { a: "==new:x== and ==result:y==", b: ["==caveat:z=="], c: "==new:x== and ==result:y==" };
  assert.deepEqual(restoreMarks(en, { a: "==와이== 그리고 ==new:엑스==", b: ["==제트=="], c: "==엑스==" }), { a: "==result:와이== 그리고 ==new:엑스==", b: ["==caveat:제트=="], c: "==엑스==" });
});

test("captions are found without a full stop and in the right column", () => {
  for (const s of ["Fig. 1. A robot", "Fig. 1 Slip recovery pipeline", "      TABLE IV", "left column text    Figure 3: Results"]) assert.ok(CAPTION_RE.test(s), s);
  for (const s of ["as shown in Fig. 1. This", "Fig. 7 we magnify one slip", "Figure 4(left) shows"]) assert.ok(!CAPTION_RE.test(s), s);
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
