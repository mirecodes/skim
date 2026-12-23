/**
 * Rules a schema cannot express. Run after every analysis, before a digest is shown or published.
 * Errors send the paper to "needs-review". Warnings are shown in the Manage page only.
 */
import { Digest, MARK_RE } from "./schema.js";

export type Issue = { level: "error" | "warn"; where: string; message: string };

const normalize = (s: string) =>
  s.normalize("NFKC").replace(/[\u2212\u2013\u2014]/g, "-").replace(/(\d),(?=\d{3}\b)/g, "$1");
const numbersIn = (s: string) => normalize(s).match(/\d+(?:\.\d+)?/g) ?? [];
const ESTIMATE = /[~≈∼]\s?\d+(?:\.\d+)?/g;
const FIG_REF = /\bFig(?:ure|\.)?\s*\d+/i;

/** Names a results row by its content, so it still matches after other rows or blocks are removed. */
export const rowKey = (title: string, row: string[]) => JSON.stringify([title, ...row]);

/**
 * @param sourceText full text of the PDF; without it the number check is skipped
 * @param verified rowKeys the verifier found in the paper; their numbers may be missing from the text (tables that are images)
 */
export function checkDigest(d: Digest, sourceText?: string, verified?: ReadonlySet<string>): Issue[] {
  const out: Issue[] = [];
  const add = (level: Issue["level"], where: string, message: string) => out.push({ level, where, message });
  // Prose quotes the same tables, so numbers in verified rows count everywhere.
  const inRows = [...(verified ?? [])].flatMap((k) => (JSON.parse(k) as string[]).slice(1).flatMap(numbersIn));
  const known = sourceText ? new Set([...numbersIn(sourceText), ...inRows]) : null;

  /** Printed numbers must be in the text. "~92%" is read from a plot: it need not be, but it must name its figure. */
  const numbers = (where: string, s: string, figSource: boolean) => {
    if (known) for (const n of numbersIn(s.replace(ESTIMATE, ""))) if (!known.has(n)) add("error", where, `Number ${n} is not in the paper's text`);
    const est = s.match(ESTIMATE);
    if (est && !figSource && !FIG_REF.test(s)) add("error", where, `Estimate ${est[0]} does not say which figure it was read from`);
  };

  const prose = (where: string, s: string, figSource = false) => {
    const kinds = [...s.matchAll(MARK_RE)];
    if (s.replace(MARK_RE, "").includes("==")) add("error", where, "Broken highlight syntax");
    for (const k of ["new", "result", "caveat"])
      if (kinds.filter((m) => m[1] === k).length > 1) add("error", where, `More than one "${k}" highlight in one paragraph`);
    for (const m of kinds) {
      if (m[2].length > 120) add("warn", where, "Highlight is longer than a phrase");
      if (m[1] === "result") numbers(where, m[2], figSource || FIG_REF.test(s));
    }
  };

  prose("tldr", d.tldr);
  for (const [k, v] of Object.entries(d.overview)) prose(`overview.${k}`, v);
  d.contributions.forEach((s, i) => prose(`contributions[${i}]`, s));
  d.takeaways.forEach((s, i) => prose(`takeaways[${i}]`, s));
  d.limitations.forEach((l, i) => prose(`limitations[${i}]`, l.text));

  const figs = new Map(d.figures.map((f) => [f.key, f]));
  if (d.heroFigure && !figs.has(d.heroFigure)) add("error", "heroFigure", `${d.heroFigure} is not in figures`);
  for (const f of d.figures) {
    prose(`figures.${f.key}.finding`, f.finding);
    if (f.captionCheck === "mismatch") add("error", `figures.${f.key}`, "Image and original caption do not match");
    if (f.captionCheck === "pending") add("warn", `figures.${f.key}`, "Caption has not been checked against the image");
    const { x0, y0, x1, y1 } = f.crop;
    if (!(x0 >= 0 && y0 >= 0 && x1 <= 1 && y1 <= 1 && x0 < x1 && y0 < y1)) add("error", `figures.${f.key}.crop`, "Crop box is outside the page");
  }

  const used = new Set<string>();
  d.chapters.forEach((c, ci) => {
    const at = `chapters[${ci}]`;
    prose(`${at}.lead`, c.lead);
    let seen = c.lead;
    let conditions = false;
    c.blocks.forEach((b, bi) => {
      const w = `${at}.blocks[${bi}]`;
      if (b.type === "text") { prose(w, b.md, !!b.sources?.some((s) => s.figure)); seen += " " + b.md; }
      if (b.type === "conditions") conditions = true;
      if (b.type === "results") {
        if (c.kind === "experiment" && !conditions) add("error", w, "Results come before the conditions are defined");
        b.rows.forEach((r, ri) => {
          if (r.length !== b.columns.length) add("error", `${w}.rows[${ri}]`, "Row length differs from the header");
          for (const cell of r.slice(1)) numbers(`${w}.rows[${ri}]`, cell, !!b.source.figure || FIG_REF.test(b.title));
        });
        for (const m of b.marks ?? []) if (!b.rows[m.row]?.[m.col]) add("error", w, "Highlight points at a missing cell");
      }
      if (b.type === "figure") {
        used.add(b.key);
        if (!figs.has(b.key)) add("error", w, `${b.key} is not in figures`);
        // (?!\d) and not \b: "Fig. 5A" mentions F5, "Fig. 51" does not.
        if (!new RegExp(`Fig(?:ure|\\.)?\\s*${b.key.slice(1)}(?!\\d)`).test(seen)) add("error", w, `${b.key} is not mentioned in the text before it`);
      }
    });
  });
  for (const k of figs.keys()) if (!used.has(k) && k !== d.heroFigure) add("warn", `figures.${k}`, "Never placed in a chapter");
  if (d.figures.length < 2) add("warn", "figures", "Fewer than two figures");
  return out;
}
