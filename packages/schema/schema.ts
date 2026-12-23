/**
 * Single source of truth for all data in Paper Library.
 * The server, the web app, the publisher and the Claude job all use these types.
 * Requires zod 4 (z.toJSONSchema is used to build digest.schema.json).
 */
import { z } from "zod";

/* ---------- inline highlights ----------
 * Written inside any prose string:
 *   ==new:phrase==      what earlier work did not have
 *   ==result:phrase==   an outcome together with what it is compared to
 *   ==caveat:phrase==   a condition that changes how the result should be read
 * Store the kind, never a colour. Colours belong to the UI.
 */
export const MARK_KINDS = ["new", "result", "caveat"] as const;
export type MarkKind = (typeof MARK_KINDS)[number];
export const MARK_RE = /==(new|result|caveat):(.+?)==/g;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{1,80}$/);
const FigureKey = z.string().regex(/^F\d+[a-z]?$/).describe('Figure number in the paper, for example "F2"');
const YearMonth = z.string().regex(/^\d{4}(-\d{2})?$/);

export const Source = z.object({
  section: z.string().optional().describe('Paper\'s own numbering, for example "IV-B"'),
  figure: z.string().optional(),
  table: z.string().optional(),
  equation: z.string().optional(),
  page: z.number().int().positive().optional(),
});

/* ---------- digest: the summary Claude writes ---------- */

export const Figure = z.object({
  key: FigureKey,
  role: z.enum(["overview", "mechanism", "setup", "result", "scene"]),
  page: z.number().int().positive(),
  crop: z
    .object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() })
    .describe("Fractions of the page, origin top left, figure only, without its caption"),
  what: z.string().describe("What the figure is, one sentence"),
  howToRead: z.string().describe("Axes, colours, panels and what to compare"),
  finding: z.string().describe("What it shows; may carry one highlight"),
  originalCaption: z.string(),
  captionCheck: z.enum(["pending", "match", "mismatch"]).describe('Always "pending" when first written'),
});

export const Block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subheading"), number: z.string().optional(), text: z.string() }),
  z.object({ type: z.literal("text"), md: z.string().describe("One paragraph or one list"), sources: z.array(Source).optional() }),
  z.object({ type: z.literal("figure"), key: FigureKey }),
  z.object({
    type: z.literal("equation"),
    tex: z.string(),
    number: z.string().optional().describe("Equation number in the paper"),
    symbols: z.array(z.object({ symbol: z.string(), meaning: z.string() })),
    purpose: z.string(),
  }),
  z.object({
    type: z.literal("conditions"),
    rows: z.array(z.object({ name: z.string(), definition: z.string() })).min(1),
    source: Source.optional(),
  }),
  z.object({
    type: z.literal("results"),
    title: z.string(),
    columns: z.array(z.string()).min(2),
    rows: z.array(z.array(z.string())).min(1),
    marks: z
      .array(z.object({ row: z.number().int().min(0), col: z.number().int().min(0), kind: z.enum(MARK_KINDS) }))
      .max(2)
      .optional(),
    source: Source,
  }),
]);

export const Chapter = z.object({
  number: z.string().describe('Exactly as in the paper: "II", "3", or "" when unnumbered'),
  originalHeading: z.string(),
  heading: z.string().describe("The section's question or conclusion, one line"),
  kind: z.enum(["intro", "related", "background", "method", "experiment", "conclusion", "appendix"]),
  lead: z.string().describe("Two sentences that give the chapter's conclusion"),
  blocks: z.array(Block).min(1),
});

export const Digest = z.object({
  schemaVersion: z.literal(1),
  lang: z.enum(["en", "ko"]),
  tldr: z.string().describe("Two sentences: what, how, and one result"),
  heroFigure: FigureKey.nullable(),
  overview: z.object({ problem: z.string(), proposal: z.string(), validation: z.string() }),
  contributions: z.array(z.string()).min(1).max(5),
  terms: z.array(z.object({ term: z.string(), definition: z.string() })).max(12),
  figures: z.array(Figure).max(8),
  chapters: z.array(Chapter).min(1),
  takeaways: z.array(z.string()).min(1).max(5),
  limitations: z.array(z.object({ text: z.string(), by: z.enum(["author", "reading"]) })).min(1).max(6),
  paperIssues: z.array(z.string()).describe("Inconsistencies found inside the paper itself; empty if none"),
});

/** What `claude -p --json-schema` must return for a new PDF. */
export const AnalysisResult = z.object({
  metadata: z.object({
    title: z.string(),
    authors: z.array(z.string()).min(1),
    venue: z.string(),
    date: YearMonth.nullable(),
    arxiv: z.string().nullable(),
    doi: z.string().nullable(),
    projectPage: z.string().nullable(),
    code: z.string().nullable(),
    video: z.string().nullable(),
  }),
  shortTitle: z.string().max(60).describe("For the PDF file name; letters, digits, spaces and hyphens"),
  suggestedTags: z.array(z.string()).max(3).describe("Only names from the given tag list"),
  digest: Digest,
});

/** What the verification pass must return. */
export const VerificationResult = z.object({
  figures: z.array(
    z.object({
      key: FigureKey,
      captionCheck: z.enum(["match", "mismatch"]),
      cropOk: z.boolean(),
      betterCrop: z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).nullable(),
      note: z.string(),
    }),
  ),
  claims: z.array(
    z.object({
      path: z.string().describe('Where the claim is, for example "chapters[3].blocks[2]"'),
      verdict: z.enum(["supported", "wrong", "not-found"]),
      evidence: z.string().describe("Page and a short reference to where it is stated"),
      fix: z.string().nullable().describe("Corrected full text of that string, or null"),
    }),
  ),
  overall: z.enum(["pass", "needs-review"]),
});

/** The quick last pass over what the checks still flag. */
export const FixResult = z.object({
  fixes: z.array(
    z.object({
      path: z.string().describe("The path from problems.json"),
      fix: z.string().nullable().describe("Corrected full text; for a table row a JSON array of cells; null removes it"),
      note: z.string().describe("What was wrong, in a few words"),
    }),
  ),
});

/* ---------- library records ---------- */

export const Links = z.object({
  arxiv: z.string().optional(),
  doi: z.string().optional(),
  project: z.url().optional(),
  code: z.url().optional(),
  video: z.url().optional(),
  data: z.url().optional(),
});

export const Paper = z.object({
  schemaVersion: z.literal(1),
  id: Id,
  title: z.string().min(1),
  authors: z.array(z.string()),
  venue: z.string(),
  date: YearMonth.nullable(),
  links: Links,
  projects: z.array(Id),
  tags: z.array(Id),
  tldr: z.object({ en: z.string(), ko: z.string().optional() }),
  /** SHA-256 of the digest.en.json that digest.ko.json was translated from; differs = "translated from an earlier version". */
  koSource: z.string().nullable().optional(),
  hero: z.string().nullable().describe('File in figures/, for example "hero.webp"'),
  starred: z.boolean(),
  visibility: z.enum(["active", "hidden", "trashed"]),
  trashedAt: z.string().nullable(),
  addedAt: z.string(),
  /** Local only from here on. The publisher must never copy these. */
  local: z.object({
    pdfFile: z.string().nullable(),
    pdfSha256: z.string().nullable(),
    readingStatus: z.enum(["unset", "to-read", "reading", "done"]),
    license: z.string().nullable().describe("License URL from arXiv or the publisher, when known"),
    analysis: z.object({
      state: z.enum(["none", "queued", "running", "ready", "needs-review", "failed"]),
      model: z.string().nullable(),
      effort: z.string().nullable(),
      finishedAt: z.string().nullable(),
      message: z.string().nullable(),
    }),
  }),
});

export const Library = z.object({
  schemaVersion: z.literal(1),
  projects: z.array(z.object({ id: Id, name: z.string(), order: z.number() })),
  tags: z.array(z.object({ id: Id, name: z.string() })),
});

export const Settings = z.object({
  pdfDir: z.string(),
  dataDir: z.string(),
  model: z.string(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  /** The quick pass that fixes what the checks still flag after verification; runs at medium effort. */
  fixModel: z.string().default("sonnet"),
  /** Translates each new summary into Korean right after its analysis; runs at medium effort. */
  translateModel: z.string().default("sonnet"),
  maxConcurrentJobs: z.number().int().min(1).max(4),
  autoAnalyzeNewPdfs: z.boolean(),
  /** false: ANTHROPIC_API_KEY is removed from Claude jobs so they use the Claude Code login, never API billing. */
  useApiKey: z.boolean().default(false),
  publish: z.object({
    repo: z.string().nullable(),
    branch: z.string(),
    basePath: z.string(),
    auto: z.boolean(),
    /** null means the user has not chosen yet, and publishing must refuse to run. */
    figures: z.enum(["all", "open-license-only", "none"]).nullable(),
    /** Keep stars and read marks in step with the site, through the private repository <repo>-marks. */
    syncMarks: z.boolean().default(false),
  }),
});

/** marks.json in the private repository <repo>-marks: what the owner marked, by paper id. Never published. */
export const Marks = z.record(Id, z.object({ star: z.boolean().optional(), read: z.boolean().optional() }));
export type Marks = z.infer<typeof Marks>;

/** The only paper fields that may reach GitHub Pages. An allowlist, not a blocklist. */
export const PublishedPaper = Paper.pick({
  schemaVersion: true, id: true, title: true, authors: true, venue: true, date: true, links: true,
  projects: true, tags: true, tldr: true, hero: true, starred: true, addedAt: true,
}).strict();

/** One row of the published data/index.json: allowlisted fields plus what the reader needs to know. */
export const PublishedEntry = PublishedPaper.extend({
  digests: z.object({ en: z.boolean(), ko: z.boolean(), koStale: z.boolean() }).strict(),
  figures: z.boolean().describe("false when the figure policy kept this paper's images off the site"),
}).strict();

export const PublishedIndex = z.object({
  mode: z.literal("public"),
  publishedAt: z.string(),
  library: Library,
  papers: z.array(PublishedEntry),
}).strict();

export type PublishedEntry = z.infer<typeof PublishedEntry>;
export type PublishedIndex = z.infer<typeof PublishedIndex>;
export type Paper = z.infer<typeof Paper>;
export type Digest = z.infer<typeof Digest>;
export type Library = z.infer<typeof Library>;
export type Settings = z.infer<typeof Settings>;
export type PublishedPaper = z.infer<typeof PublishedPaper>;
export type AnalysisResult = z.infer<typeof AnalysisResult>;
export type VerificationResult = z.infer<typeof VerificationResult>;
export type FixResult = z.infer<typeof FixResult>;
