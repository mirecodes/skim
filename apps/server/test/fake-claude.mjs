#!/usr/bin/env node
// Stand-in for `claude -p` in tests. FAKE_CLAUDE_MODE: ok | badjson | limit | crash | slow
import fs from "node:fs";

const mode = process.env.FAKE_CLAUDE_MODE ?? "ok";
const args = process.argv.slice(2);
const schema = args[args.indexOf("--json-schema") + 1] ?? "";
const kind = schema.includes('"overall"') ? "verify" : schema.includes('"suggestedTags"') ? "analyze" : schema.includes('"fixes"') ? "fix" : "translate";
fs.readFileSync(0, "utf8"); // the prompt on stdin
if (process.env.FAKE_CLAUDE_LOG) fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${kind} ${process.cwd()} ${args.includes("--restricted") && args.includes("Read") ? "restricted" : "OPEN"} key=${process.env.ANTHROPIC_API_KEY ? "yes" : "no"} model=${args[args.indexOf("--model") + 1]} effort=${args[args.indexOf("--effort") + 1]}\n`);

const done = (structured) => {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output: structured, total_cost_usd: 0.0123, usage: { input_tokens: 1000, output_tokens: 200 } }));
  process.exit(0);
};

if (mode === "crash") process.exit(3);
if (mode === "badjson") { process.stdout.write("{not json"); process.exit(1); }
if (mode === "limit") {
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Claude usage limit reached. Your limit will reset at 5pm.", total_cost_usd: 0 }));
  process.exit(1);
}
if ((mode === "slow" && kind === "analyze") || (mode === "slowko" && kind === "translate")) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_DELAY ?? 4000)));

const digest = {
  schemaVersion: 1,
  lang: "en",
  tldr: "A tiny test method is checked on a toy task. ==result:Accuracy rose from 10 to 20 percent== against the baseline.",
  heroFigure: "F1",
  overview: { problem: "Testing needs a paper.", proposal: "Use a generated one.", validation: "Run the pipeline end to end." },
  contributions: ["==new:A generated paper== for tests."],
  terms: [{ term: "Toy task", definition: "A task made for tests." }],
  figures: [{
    key: "F1", role: "overview", page: 1, crop: { x0: 0.1, y0: 0.3, x1: 0.9, y1: 0.6 },
    what: "A box.", howToRead: "Look at the box.", finding: "The box is there.", originalCaption: "Fig. 1: A box.", captionCheck: "pending",
  }],
  chapters: [
    { number: "I", originalHeading: "Introduction", heading: "Why test?", kind: "intro", lead: "Tests catch bugs. This paper is one.", blocks: [{ type: "text", md: "Fig. 1 shows the box." }, { type: "figure", key: "F1" }] },
    { number: "II", originalHeading: "Results", heading: "Does it work?", kind: "experiment", lead: "It works. Accuracy doubles.", blocks: [
      { type: "conditions", rows: [{ name: "Baseline", definition: "No method." }] },
      { type: "results", title: "Accuracy", columns: ["Method", "Accuracy"], rows: [["Baseline", "10"], ["Ours", "20"]], source: { table: "I", page: 2 } },
    ] },
  ],
  takeaways: ["Generated papers make tests repeatable."],
  limitations: [{ text: "==caveat:Only a toy task==.", by: "reading" }],
  paperIssues: [],
};

if (kind === "analyze")
  done({
    metadata: { title: "A Generated Test Paper", authors: ["Ada Tester", "Bo Check"], venue: "Test Conf", date: "2026-01", arxiv: null, doi: null, projectPage: null, code: "https://example.com/code", video: null },
    shortTitle: "Generated Test Paper",
    suggestedTags: ["slip", "not-a-tag"],
    digest,
  });
if (kind === "verify")
  done({ figures: [{ key: "F1", captionCheck: "match", cropOk: true, betterCrop: null, note: "" }], claims: [{ path: "tldr", verdict: "supported", evidence: "p1", fix: null }], overall: "pass" });
if (kind === "fix") // rewrites every flagged spot with the printed number from the fake paper
  done({ fixes: JSON.parse(fs.readFileSync("problems.json", "utf8")).map((p) => ({ path: p.path, fix: p.text.replace(/\b\d+\b/g, "20"), note: "number" })) });
const input = JSON.parse(fs.readFileSync("digest.json", "utf8"));
done({ ...input, lang: "ko", tldr: "작은 시험 방법을 장난감 과제에서 확인한다. ==result:정확도가 10에서 20 퍼센트로 올랐다==." });
