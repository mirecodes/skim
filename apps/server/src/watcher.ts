/** Watches pdfDir. Files added while the server was off are found by the initial scan. */
import chokidar from "chokidar";
import fs from "node:fs";
import path from "node:path";
import { isPdf } from "./extract.js";
import { Queue, CACHE } from "./queue.js";
import { sha256File, writeJson } from "./store.js";

const SKIP = /(^\.)|\.(crdownload|part|icloud|download|tmp)$/i;

export function watchPdfs(dir: string, dataDir: string, queue: Queue, notice: (msg: string) => void) {
  fs.mkdirSync(dir, { recursive: true });
  // name|size|mtime -> sha, so iCloud files are not re-read on every start
  const cacheFile = path.join(CACHE, "hashes.json");
  let cache: Record<string, string> = {};
  try { cache = JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch {}
  const hashOf = (file: string) => {
    const st = fs.statSync(file);
    const key = `${path.basename(file)}|${st.size}|${st.mtimeMs}`;
    return (cache[key] ??= sha256File(file));
  };

  let batch: string[] = [];
  let timer: NodeJS.Timeout | undefined;
  let ready = false;
  const flush = () => {
    writeJson(cacheFile, cache);
    if (batch.length) queue.addFiles(batch);
    batch = [];
  };

  const onFile = async (file: string) => {
    const name = path.basename(file);
    if (SKIP.test(name) || path.dirname(file) !== dir) return;
    if (!/\.pdf$/i.test(name)) {
      if (ready) notice(`Not a PDF, ignored: ${name}`);
      return;
    }
    if (queue.knownPdfs().has(name) || queue.jobs.some((j) => j.state !== "cancelled" && j.pdf === name)) return; // e.g. uploaded: queued already
    try {
      if (!(await isPdf(file))) return notice(`Not a valid PDF, ignored: ${name}`);
      const sha = hashOf(file);
      const known = Queue.libraryHashes(dataDir);
      if (known.has(sha) && !known.get(sha)!.trashed) return; // already in the library
      batch.push(name);
      clearTimeout(timer);
      timer = setTimeout(flush, 3000); // files dropped together count as one batch
    } catch (e) {
      notice(`Could not read ${name}: ${(e as Error).message}`);
    }
  };

  const w = chokidar.watch(dir, {
    depth: 0,
    ignoreInitial: false,
    awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 300 }, // copy is done when the size holds for 2 s
    ignored: (p) => p !== dir && SKIP.test(path.basename(p)),
  });
  w.on("add", onFile);
  w.on("ready", () => {
    ready = true;
    writeJson(cacheFile, cache);
  });
  return w;
}
