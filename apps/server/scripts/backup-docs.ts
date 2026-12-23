/** Copies docs/ (specs, prompts, seed; not in git), CLAUDE.md and skim.local.json to backupDir. Never deletes at the target. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { REPO, readLocal } from "../src/store.js";

const dir = readLocal().backupDir;
if (!dir) {
  console.error('Set "backupDir" in skim.local.json, for example a folder in iCloud Drive.');
  process.exit(1);
}
fs.mkdirSync(dir, { recursive: true });
const r = spawnSync("rsync", ["-a", "--exclude", ".DS_Store", path.join(REPO, "docs"), path.join(REPO, "CLAUDE.md"), path.join(REPO, "skim.local.json"), dir + "/"], { stdio: "inherit" });
if (r.status === 0) console.log(`docs/ backed up to ${path.join(dir, "docs")}`);
process.exit(r.status ?? 1);
