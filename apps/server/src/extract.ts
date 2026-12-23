/** Code-only stages: identifiers, external metadata, text, captions and page images. */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gridPage } from "./images.js";

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

export async function pdfText(pdf: string, first?: number, last?: number) {
  const args = ["-layout", "-enc", "UTF-8"];
  if (first) args.push("-f", String(first));
  if (last) args.push("-l", String(last));
  const { stdout } = await run("pdftotext", [...args, pdf, "-"], { maxBuffer: MAX_BUFFER });
  return stdout;
}

export async function isPdf(file: string) {
  const fd = await fs.promises.open(file, "r");
  try {
    const b = Buffer.alloc(5);
    await fd.read(b, 0, 5, 0);
    return b.toString("latin1") === "%PDF-";
  } finally {
    await fd.close();
  }
}

export function findIds(text: string) {
  const arxiv = text.match(/arXiv:\s*(\d{4}\.\d{4,5})(v\d+)?/i)?.[1] ?? text.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/i)?.[1] ?? null;
  const doi = text.match(/\b(10\.\d{4,9}\/[^\s"<>]+[^\s"<>.,;)\]])/)?.[1] ?? null;
  return { arxiv, doi };
}

export type ExternalMeta = {
  source: "arxiv" | "crossref";
  title: string | null;
  authors: string[];
  date: string | null;
  venue: string | null;
  license: string | null;
  arxiv: string | null;
  doi: string | null;
};

const UA = { "User-Agent": "Skim paper library (local tool)" };
const xml = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();

export async function fetchMeta(ids: { arxiv: string | null; doi: string | null }): Promise<ExternalMeta | null> {
  try {
    if (ids.arxiv) {
      const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(ids.arxiv)}`, { headers: UA, signal: AbortSignal.timeout(20_000) });
      const body = await res.text();
      const entry = body.split("<entry>")[1];
      if (res.ok && entry && !/<title>Error<\/title>/.test(entry)) {
        const tag = (t: string) => entry.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1];
        return {
          source: "arxiv",
          title: tag("title") ? xml(tag("title")!) : null,
          authors: [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => xml(m[1])),
          date: tag("published")?.slice(0, 7) ?? null,
          venue: "arXiv",
          license: entry.match(/<arxiv:license[^>]*>([^<]+)</)?.[1]?.trim() ?? entry.match(/rel="license"[^>]*href="([^"]+)"/)?.[1] ?? null,
          arxiv: ids.arxiv,
          doi: tag("arxiv:doi") ? xml(tag("arxiv:doi")!) : ids.doi,
        };
      }
    }
    if (ids.doi) {
      const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(ids.doi)}`, { headers: UA, signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        const m = (await res.json()).message;
        const parts: number[] = m.issued?.["date-parts"]?.[0] ?? [];
        return {
          source: "crossref",
          title: m.title?.[0] ?? null,
          authors: (m.author ?? []).map((a: { given?: string; family?: string; name?: string }) => a.name ?? [a.given, a.family].filter(Boolean).join(" ")),
          date: parts[0] ? `${parts[0]}${parts[1] ? "-" + String(parts[1]).padStart(2, "0") : ""}` : null,
          venue: m["container-title"]?.[0] ?? null,
          license: m.license?.[0]?.URL ?? null,
          arxiv: ids.arxiv,
          doi: ids.doi,
        };
      }
    }
  } catch {
    // Offline or slow: Claude's values are used instead.
  }
  return null;
}

/** Also "Fig. 1 Slip recovery", a bare "TABLE IV", and captions in the right column. A false hit only costs a page image. */
export const CAPTION_RE = /(?:^|\s{2,})(Fig\.?|FIG\.?|Figure|FIGURE|Table|TABLE|Algorithm)\s*([IVX\d]+[a-z]?)\s*(?:[.:|]|$|\s[A-Z(])/;

/** Writes text.md, captions.md and pages/pNN.png (only pages with captions, with a grid). */
export async function extract(pdf: string, jobDir: string) {
  const full = await pdfText(pdf);
  const pages = full.split("\f");
  if (pages.at(-1)?.trim() === "") pages.pop();
  fs.writeFileSync(path.join(jobDir, "text.md"), pages.map((p, i) => `=== page ${i + 1} ===\n${p.trimEnd()}`).join("\n\n") + "\n");

  const captions: string[] = [];
  const figurePages = new Set<number>();
  pages.forEach((p, i) => {
    const lines = p.split("\n");
    lines.forEach((line, li) => {
      if (!CAPTION_RE.test(line)) return;
      let text = line.trim();
      for (let k = li + 1; k < lines.length && lines[k].trim() && text.length < 600; k++) text += " " + lines[k].trim();
      captions.push(`- page ${i + 1}: ${text.replace(/\s+/g, " ")}`);
      figurePages.add(i + 1);
    });
  });
  fs.writeFileSync(path.join(jobDir, "captions.md"), `# Captions found by a script (may contain mistakes)\n\n${captions.join("\n")}\n`);

  const dir = path.join(jobDir, "pages");
  fs.mkdirSync(dir, { recursive: true });
  for (const n of [...figurePages].sort((a, b) => a - b).slice(0, 30)) {
    const out = path.join(dir, `p${String(n).padStart(2, "0")}.png`);
    if (fs.existsSync(out)) continue;
    const raw = await renderPage(pdf, n, 110, path.join(dir, `raw-${n}`));
    await gridPage(raw, out);
    fs.rmSync(raw);
  }
  return { pageCount: pages.length, text: fs.readFileSync(path.join(jobDir, "text.md"), "utf8") };
}

/** Renders one page to PNG at the given dpi and returns the file path. */
export async function renderPage(pdf: string, page: number, dpi: number, outPrefix: string) {
  await run("pdftoppm", ["-r", String(dpi), "-png", "-singlefile", "-f", String(page), "-l", String(page), pdf, outPrefix], { maxBuffer: MAX_BUFFER });
  return `${outPrefix}.png`;
}
