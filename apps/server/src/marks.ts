/**
 * Keeps stars and read marks in step with the published site, through marks.json in the private repository
 * <repo>-marks. The site's side is apps/web/src/marks.ts. GitHub is reached with the user's own `gh` login.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Marks, type Settings } from "../../../packages/schema/schema.js";
import { loadAll, patchPaper } from "./library.js";
import { CACHE } from "./queue.js";
import { writeJson } from "./store.js";

/**
 * Three-way merge. `base` is what both sides agreed on last time, so the side that differs from it is the one that
 * changed. The values are yes or no: when both changed, they changed to the same thing. Without a base, a mark made
 * on either side counts.
 */
export function mergeMarks(local: Marks, base: Marks, remote: Marks): Marks {
  const out: Marks = { ...remote }; // papers unknown here stay as they are
  for (const [id, l] of Object.entries(local)) {
    out[id] = { ...remote[id] };
    for (const k of ["star", "read"] as const) {
      const mine = !!l[k], was = base[id]?.[k], theirs = remote[id]?.[k];
      out[id][k] = was === undefined ? mine || !!theirs : mine !== was ? mine : theirs ?? mine;
    }
  }
  return out;
}

export type Remote = {
  get: () => Promise<{ marks: Marks; sha: string | null }>;
  /** false: the file changed since `sha`; read it again. */
  put: (marks: Marks, sha: string | null) => Promise<boolean>;
};

function gh(args: string[], input = ""): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("gh", ["api", ...args], { env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (c) => (c === 0 ? resolve(out) : reject(new Error(err.trim() || `gh exited with ${c}`))));
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}
export function githubMarks(repo: string): Remote {
  const file = `repos/${repo}-marks/contents/marks.json`;
  return {
    async get() {
      try {
        const f = JSON.parse(await gh([file])) as { content: string; sha: string };
        return { marks: Marks.parse(JSON.parse(Buffer.from(f.content, "base64").toString("utf8"))), sha: f.sha };
      } catch (e) {
        if (/HTTP 404/.test((e as Error).message)) return { marks: {}, sha: null }; // not written yet; a missing repository fails at put
        throw e;
      }
    },
    async put(marks, sha) {
      const body = { message: "Update marks", content: Buffer.from(JSON.stringify(marks, null, 1)).toString("base64"), ...(sha ? { sha } : {}) };
      try {
        await gh(["-X", "PUT", file, "--input", "-"], JSON.stringify(body));
        return true;
      } catch (e) {
        if (/HTTP 409/.test((e as Error).message)) return false;
        throw e;
      }
    },
  };
}

const BASE = () => path.join(CACHE, "marks.json");

/** Brings both sides to the same marks. Returns how many papers changed here. */
export async function syncMarks(s: Pick<Settings, "dataDir">, remote: Remote): Promise<number> {
  for (let tries = 0; tries < 4; tries++) {
    const { marks: theirs, sha } = await remote.get();
    // Everything local is read after the download and compared in one go.
    let base: Marks = {};
    try { base = Marks.parse(JSON.parse(fs.readFileSync(BASE(), "utf8"))); } catch {}
    const papers = loadAll(s.dataDir).papers.filter((p) => p.visibility !== "trashed");
    const local: Marks = Object.fromEntries(papers.map((p) => [p.id, { star: p.starred, read: p.local.readingStatus === "done" }]));
    const merged = mergeMarks(local, base, theirs);
    const same = Object.keys(merged).every((id) => merged[id].star === theirs[id]?.star && merged[id].read === theirs[id]?.read);
    if (!same && !(await remote.put(merged, sha))) continue;
    let changed = 0;
    for (const [id, l] of Object.entries(local)) {
      const m = merged[id];
      if (m.star === l.star && m.read === l.read) continue;
      patchPaper(s.dataDir, id, {
        ...(m.star !== l.star ? { starred: m.star } : {}),
        ...(m.read !== l.read ? { readingStatus: m.read ? "done" : "unset" } : {}),
      });
      changed++;
    }
    writeJson(BASE(), merged);
    return changed;
  }
  throw new Error("The marks on GitHub kept changing. Trying again later.");
}
