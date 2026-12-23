import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkDigest } from "./check-digest.js";
import { Digest, Library, MARK_RE, Paper, PublishedPaper } from "./schema.js";

const handoff = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../docs/paper-library-handoff");
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(handoff, f), "utf8"));
const example = () => Digest.parse(json("examples/2023-sun-learning-slip-detection/digest.en.json"));

test("all seed records parse", () => {
  Library.parse(json("seed/library.json"));
  const dirs = fs.readdirSync(path.join(handoff, "seed/papers")).filter((d) => !d.startsWith("."));
  assert.equal(dirs.length, 55);
  for (const d of dirs) assert.equal(Paper.parse(json(`seed/papers/${d}/paper.json`)).id, d);
});

test("example digest passes checkDigest without errors", () => {
  assert.deepEqual(checkDigest(example()).filter((i) => i.level === "error"), []);
});

test("checkDigest catches broken rules", () => {
  const d = example();
  d.tldr = "==result:a== and ==result:b== and ==oops";
  d.heroFigure = "F99";
  const msgs = checkDigest(d, "no numbers here").map((i) => i.message);
  assert.ok(msgs.includes("Broken highlight syntax"));
  assert.ok(msgs.includes('More than one "result" highlight in one paragraph'));
  assert.ok(msgs.includes("F99 is not in figures"));
  assert.ok(msgs.some((m) => /^Number .* is not in the paper's text$/.test(m)));
});

test("values read from a plot pass when they name their figure", () => {
  const d = example();
  const errs = (tldr: string) => checkDigest({ ...d, tldr }, "Fig. 3 shows 100% success").filter((i) => i.where === "tldr" && i.level === "error").map((i) => i.message);
  assert.deepEqual(errs("==result:100% success against ~92% (Fig. 3) without context=="), []);
  assert.deepEqual(errs("==result:100% success against ~92% without context=="), ["Estimate ~92 does not say which figure it was read from"]);
  assert.deepEqual(errs("==result:100% success against 92% without context== (Fig. 3)"), ["Number 92 is not in the paper's text"]); // no ~: a printed number
});

test("a figure panel counts as a mention of the figure, a longer number does not", () => {
  const errs = (md: string) => {
    const d = example();
    const key = d.figures[0].key;
    d.chapters = [{ ...d.chapters[0], lead: "", blocks: [{ type: "text", md: md.replace("N", key.slice(1)) }, { type: "figure", key }] }];
    return checkDigest(d).filter((i) => i.message.includes("is not mentioned")).length;
  };
  assert.equal(errs("as shown in Fig. NA."), 0);
  assert.equal(errs("as shown in Fig. N."), 0);
  assert.equal(errs("as shown in Fig. N1."), 1);
});

test("highlight syntax", () => {
  const m = [..."a ==new:x y== b ==caveat:z==".matchAll(MARK_RE)].map((x) => [x[1], x[2]]);
  assert.deepEqual(m, [["new", "x y"], ["caveat", "z"]]);
});

test("PublishedPaper rejects local fields", () => {
  const p = Paper.parse(json("seed/papers/2017-focchi-slip-detection-and-recovery/paper.json"));
  assert.throws(() => PublishedPaper.parse(p));
});
