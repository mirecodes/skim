/** Checks what Skim needs on this machine. Changes nothing. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PROMPTS, REPO, getPaths, readLocal } from "../src/store.js";

let failed = false;
const report = (ok: boolean | "warn", name: string, detail: string) => {
  if (ok === false) failed = true;
  console.log(`${ok === true ? "ok  " : ok === "warn" ? "warn" : "FAIL"}  ${name.padEnd(14)} ${detail}`);
};
const run = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 20_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};
const atLeast = (v: string, min: number[]) => {
  const n = v.split(".").map(Number);
  for (let i = 0; i < min.length; i++) if ((n[i] ?? 0) !== min[i]) return (n[i] ?? 0) > min[i];
  return true;
};

const node = process.versions.node;
report(atLeast(node, [22]), "Node", node);

for (const tool of ["pdftotext", "pdftoppm"]) {
  const r = run(tool, ["-v"]);
  report(r.ok, tool, r.ok ? r.out.split("\n")[0] : "not found. Install with: brew install poppler");
}

const cv = run("claude", ["--version"]);
const version = cv.out.match(/\d+\.\d+\.\d+/)?.[0];
if (!cv.ok || !version) report(false, "Claude Code", "not found");
else {
  // --permission-prompts needs 2.1.259; the flags were verified on 2.1.356.
  report(atLeast(version, [2, 1, 259]) ? (atLeast(version, [2, 1, 356]) ? true : "warn") : false, "Claude Code",
    `${version}${atLeast(version, [2, 1, 356]) ? "" : " (flags verified on 2.1.356; older versions may reject some)"}`);
  let auth: { loggedIn?: boolean; authMethod?: string; subscriptionType?: string } = {};
  try { auth = JSON.parse(run("claude", ["auth", "status"]).out); } catch {}
  report(!!auth.loggedIn, "Claude login", auth.loggedIn ? `${auth.authMethod} (${auth.subscriptionType ?? "no subscription"})` : "not logged in. Run: claude auth login");
}
if (process.env.ANTHROPIC_API_KEY) report("warn", "API key", "ANTHROPIC_API_KEY is set; Skim removes it from analysis jobs unless enabled in settings");

const p = getPaths();
if (!p.confirmed) report("warn", "Folders", "not confirmed yet. Run: npm run import:seed -- --dry-run");
for (const [name, dir] of [["dataDir", p.dataDir], ["pdfDir", p.pdfDir]] as const) {
  let probe = dir;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  try {
    fs.accessSync(probe, fs.constants.W_OK);
    report(true, name, `${dir}${probe === dir ? "" : " (will be created)"}`);
  } catch {
    report(false, name, `${probe} is not writable`);
  }
}
report(fs.existsSync(PROMPTS), "docs/", fs.existsSync(PROMPTS) ? "specs and prompts present" : "missing. docs/ is not in git; restore it from the backupDir in skim.local.json");
const backupDir = readLocal().backupDir;
report(backupDir && fs.existsSync(backupDir) ? true : "warn", "docs backup", backupDir ?? 'no "backupDir" in skim.local.json');
if (REPO.includes("Mobile Documents")) report("warn", "Repository", "is inside iCloud Drive; keep the git repository outside it");

process.exit(failed ? 1 : 0);
