/** Local only. Never part of the public build (see vite.config.ts and the leak check in publish.ts). */
import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import type { Settings } from "../../../packages/schema/schema";
import { api, dateLabel, useApp, type Item, type JobView } from "./data";
import { EYE_OFF, Header, SPARK, Svg, TRASH } from "./ui";

const TABS = ["papers", "queue", "tags", "projects", "publish", "hidden", "trash", "settings"] as const;
type Tab = (typeof TABS)[number];
const names = { papers: "Papers", queue: "Queue", tags: "Tags", projects: "Projects", publish: "Publish", hidden: "Hidden", trash: "Trash", settings: "Settings" };
const I = {
  doc: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  queue: "M4 6h16M4 12h16M4 18h9M17 16l3 2-3 2z",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8.5h.01",
  folder: "M3 6h6l2 2h10v11H3z",
  upload: "M12 16V4M7 9l5-5 5 5M4 16v4h16v-4",
  eyeOff: EYE_OFF,
  trash: TRASH,
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.07-.4.1-.8.1-1.2z",
  spark: SPARK,
  retry: "M4 12a8 8 0 1 0 2.3-5.7L4 8.6M4 4v4.6h4.6",
  cancel: "M6 6l12 12M18 6 6 18",
  term: "M3 5h18v14H3zM7 9l3 3-3 3M12 15h5",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  pause: "M8 5v14M16 5v14",
  play: "M7 5l12 7-12 7z",
};
const TAB_ICONS: Record<Tab, string> = { papers: I.doc, queue: I.queue, tags: I.tag, projects: I.folder, publish: I.upload, hidden: I.eyeOff, trash: I.trash, settings: I.gear };

/** Sort keys for the papers table: each returns a string to compare. */
const SORTS = {
  title: (p: Item) => p.title,
  date: (p: Item) => p.date ?? "",
  analysis: (p: Item) => String(Object.keys(ANALYSIS).indexOf(p.local?.analysis.state ?? "none")),
  digest: (p: Item) => `${p.digests.en ? 1 : 0}${p.digests.ko ? 1 : 0}`,
  projects: (p: Item) => p.projects.join(","),
  tags: (p: Item) => p.tags.join(","),
};

/** A paper's analysis state, in words; the legend above the table explains each. */
const ANALYSIS: Record<string, { label: string; cls: string; means: string }> = {
  none: { label: "Not analysed", cls: "none", means: "No chapter-by-chapter summary yet." },
  queued: { label: "Queued", cls: "queued", means: "Waiting in the queue." },
  running: { label: "Running", cls: "running", means: "Being analysed now." },
  ready: { label: "Ready", cls: "done", means: "Summary written and checked." },
  "needs-review": { label: "Needs review", cls: "you", means: "Summary written, but the checks found problems. Not published." },
  failed: { label: "Failed", cls: "failed", means: "The last analysis stopped with an error." },
};

export default function Manage() {
  const { tab = "papers" } = useParams();
  const { queue, index } = useApp();
  const asking = queue?.jobs.filter((j) => j.state === "ask").length ?? 0;
  const current = (TABS as readonly string[]).includes(tab) ? (tab as Tab) : "papers";
  return (
    <div className="wrap skim-manage-view mgr">
      <Header manage />
      <div className="hero">
        <h1>Management</h1>
      </div>
      <nav className="mtabs" aria-label="Manage">
        {TABS.map((k) => (
          <Link key={k} to={`/manage/${k}`} aria-current={current === k ? "page" : undefined}>
            <Svg d={TAB_ICONS[k]} /><span>{names[k]}{k === "queue" && asking ? ` · ${asking}` : ""}</span>
          </Link>
        ))}
      </nav>
      {index?.errors?.length ? <div className="warnbox">{index.errors.map((e) => <p key={e}>Broken file, not overwritten: {e}</p>)}</div> : null}
      {current === "papers" && <Papers />}
      {current === "queue" && <Queue />}
      {current === "tags" && <Tags />}
      {current === "projects" && <Projects />}
      {current === "publish" && <Publish />}
      {current === "hidden" && <HiddenOrTrash kind="hidden" />}
      {current === "trash" && <HiddenOrTrash kind="trashed" />}
      {current === "settings" && <SettingsTab />}
    </div>
  );
}

function useAct() {
  const { toast, reload } = useApp();
  return async (fn: () => Promise<unknown>, ok?: string, undo?: () => Promise<unknown>) => {
    try {
      await fn();
      await reload();
      if (ok) toast(ok, undo && (() => void undo().then(reload).catch((e) => toast((e as Error).message))));
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  };
}
const bulk = (ids: string[], action: string, extra: Record<string, unknown> = {}) => api("POST", "api/papers/bulk", { ids, action, ...extra });

/* ---------- Papers ---------- */

function Papers() {
  const { papers, index, prefs } = useApp();
  const act = useAct();
  const [sel, setSel] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const lib = index?.library;
  const [sort, setSort] = useState<{ key: keyof typeof SORTS; dir: 1 | -1 }>({ key: "date", dir: -1 });
  const rows = papers
    .filter((p) => !q || `${p.title} ${p.authors.join(" ")} ${p.id}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => sort.dir * SORTS[sort.key](a).localeCompare(SORTS[sort.key](b)) || a.title.localeCompare(b.title));
  const th = (key: keyof typeof SORTS, label: string) => (
    <th aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button onClick={() => setSort({ key, dir: sort.key === key ? (-sort.dir as 1 | -1) : 1 })}>
        {label}{sort.key === key ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
      </button>
    </th>
  );
  const all = rows.length > 0 && rows.every((p) => sel.includes(p.id));
  const toggle = (id: string) => setSel(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const n = sel.length;

  const trash = async () => {
    const movePdf = confirm(ko ? `${n}편을 휴지통으로 옮깁니다. PDF도 함께 옮길까요? (취소 = PDF는 그대로)` : `Move ${n} paper(s) to Trash. Move their PDFs too? (Cancel keeps the PDFs where they are)`);
    const ids = sel;
    if (await act(() => bulk(ids, "trash", { movePdf }), ko ? "휴지통으로 옮겼습니다" : "Moved to Trash", () => bulk(ids, "restore"))) setSel([]);
  };
  const analyze = () => {
    if (n > 1 && !confirm(ko ? `${n}편을 분석합니다. 편마다 Claude 사용량이 듭니다. 계속할까요?` : `Analyse ${n} papers? Each one uses Claude tokens.`)) return;
    void act(() => bulk(sel, "analyze"), ko ? "대기열에 넣었습니다" : "Queued");
  };

  return (
    <section>
      <div className="tools">
        <input className="find" type="search" placeholder={ko ? "제목, 저자 검색" : "Search title, author"} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="bulk" aria-live="polite">
        <select className="sel" aria-label="Project or tag" disabled={!n} value="" onChange={(e) => { const [a, v] = e.target.value.split(":"); if (a) void act(() => bulk(sel, a, { value: v })); }}>
          <option value="">{ko ? "프로젝트 / 태그…" : "Project / tag…"}</option>
          {lib?.projects.map((p) => <option key={`ap${p.id}`} value={`addProject:${p.id}`}>+ {p.name}</option>)}
          {lib?.projects.map((p) => <option key={`rp${p.id}`} value={`removeProject:${p.id}`}>− {p.name}</option>)}
          {lib?.tags.map((t) => <option key={`at${t.id}`} value={`addTag:${t.id}`}>+ #{t.name}</option>)}
          {lib?.tags.map((t) => <option key={`rt${t.id}`} value={`removeTag:${t.id}`}>− #{t.name}</option>)}
        </select>
        <select className="sel" aria-label="Reading status" disabled={!n} value="" onChange={(e) => e.target.value && void act(() => bulk(sel, "status", { value: e.target.value }))}>
          <option value="">Reading status…</option>
          {["unset", "to-read", "reading", "done"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="act" disabled={!n} onClick={analyze}><Svg d={I.spark} />Analyze</button>
        <button className="act" disabled={!n} onClick={() => { const ids = sel; void act(() => bulk(ids, "hide"), "Hidden", () => bulk(ids, "unhide")).then((ok) => ok && setSel([])); }}><Svg d={I.eyeOff} />Hide</button>
        <button className="act bad" disabled={!n} onClick={trash}><Svg d={I.trash} />Delete</button>
        <span className="cnt">{n} selected</span>
      </div>
      <dl className="legend-q">
        {Object.values(ANALYSIS).map((v) => <div key={v.label}><dt><span className={`state s-${v.cls}`}>{v.label}</span></dt><dd>{v.means}</dd></div>)}
      </dl>
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? [] : rows.map((p) => p.id))} /></th>
              {th("title", "Title")}{th("date", "Date")}{th("analysis", "Analysis")}{th("digest", "Digest")}{th("projects", "Projects")}{th("tags", "Tags")}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} aria-selected={sel.includes(p.id)}>
                <td><input type="checkbox" aria-label={p.title} checked={sel.includes(p.id)} onChange={() => toggle(p.id)} /></td>
                <td><Link to={`/read/${p.id}`}>{p.title}</Link></td>
                <td className="nowrap">{dateLabel(p.date)}</td>
                <td className="nowrap">{(() => { const a = ANALYSIS[p.local?.analysis.state ?? "none"]; return <span className={`state s-${a.cls}`}>{a.label}</span>; })()}</td>
                <td className="nowrap">{p.digests.en ? "EN" : "—"}{p.digests.ko ? (p.digests.koStale ? " · KO (old)" : " · KO") : ""}</td>
                <td>{p.projects.map((x) => lib?.projects.find((y) => y.id === x)?.name ?? x).join(", ")}</td>
                <td>{p.tags.map((x) => lib?.tags.find((y) => y.id === x)?.name ?? x).join(", ")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ---------- Queue ---------- */

const STAGES = ["identify", "metadata", "extract", "analyze", "crop", "check", "verify", "fix", "finish", "translate"];

/** One status per job, from a short list; the legend at the top of the queue explains each. */
const STATUS = {
  queued: { label: "Queued", means: "Waiting for its turn." },
  running: { label: "Running", means: "Being analysed or translated now." },
  you: { label: "Needs you", means: "Answer the question, or review the problems the checks found." },
  done: { label: "Done", means: "The summary is ready." },
  failed: { label: "Failed", means: "Stopped with an error. Retry when ready." },
  skipped: { label: "Skipped", means: "Cancelled, or the same PDF is already in the library." },
};
const FINISHED = ["done", "skipped", "failed", "cancelled"];
function statusOf(j: JobView): keyof typeof STATUS {
  if (j.state === "ask" || (j.state === "done" && j.result === "needs-review")) return "you";
  if (j.state === "waiting") return "queued";
  if (j.state === "cancelled") return "skipped";
  return j.state as keyof typeof STATUS;
}

function Queue() {
  const { queue, prefs, index, toast } = useApp();
  const act = useAct();
  const [logs, setLogs] = useState<string[]>([]); // jobs whose log is open
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  if (!queue) return <p className="note">…</p>;
  const jobs = [...queue.jobs].reverse();
  const title = (j: JobView) => (j.paperId && index?.papers.find((p) => p.id === j.paperId)?.title) || j.pdf || j.paperId || j.id;
  const finished = jobs.filter((j) => FINISHED.includes(j.state));
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast("Log copied"), () => toast("Could not copy the log"));
  return (
    <section>
      {/* Hover, focus or tap a status to read what it means. */}
      <div className="tips" role="group" aria-label="What each status means">
        {Object.entries(STATUS).map(([k, v]) => (
          <span key={k} className="has-tip" tabIndex={0} aria-describedby={`tip-${k}`}>
            <span className={`state s-${k}`}>{v.label}</span>
            <span className="tip" role="tooltip" id={`tip-${k}`}>{v.means}</span>
          </span>
        ))}
      </div>
      <div className="row qhead">
        <span className="cnt">Estimated cost so far: ${queue.totalCostUsd.toFixed(2)}</span>
        {queue.paused ? (
          <button className="ib" onClick={() => void act(() => api("POST", "api/queue/resume"))}><Svg d={I.play} />Resume</button>
        ) : (
          <button className="ib" onClick={() => void act(() => api("POST", "api/queue/pause"))}><Svg d={I.pause} />Pause</button>
        )}
        <button className="ib" disabled={!finished.length} title={finished.length ? "Finished jobs also leave this list by themselves after a week" : "No finished jobs"} onClick={() => void act(() => api("POST", "api/jobs/remove", {}))}><Svg d={I.trash} />Clear finished ({finished.length})</button>
      </div>
      {queue.paused && <div className="warnbox">{queue.pauseReason ?? (ko ? "대기열을 멈췄습니다." : "The queue is paused.")}</div>}
      {!jobs.length && <p className="note">{ko ? "작업이 없습니다. PDF를 끌어다 놓거나 PDF 폴더에 넣으세요." : "No jobs. Drop PDFs here or copy them into the PDF folder."}</p>}
      <ul className="jobs">
        {jobs.map((j) => (
          <li key={j.id} className={`job j-${j.state}`}>
            <div className="job-top">
              <b>{j.kind === "translate" ? (ko ? "번역: " : "Translate: ") : ""}{title(j)}</b>
              <span className={`state s-${statusOf(j)}`}>{STATUS[statusOf(j)].label}</span>
            </div>
            {j.kind === "analyze" && (
              <ol className="stages" aria-label="Stages">
                {STAGES.map((s) => {
                  const i = STAGES.indexOf(s), cur = STAGES.indexOf(j.stage ?? "");
                  const st = i === cur && j.state !== "done" ? (j.state === "running" ? "now" : j.state === "failed" ? "fail" : "at") : "";
                  return <li key={s} data-s={st} aria-current={st ? "step" : undefined}>{s}</li>;
                })}
              </ol>
            )}
            {j.question && j.state === "ask" && (
              <div className="ask">
                <p>{j.question.text}</p>
                <div className="row">
                  {j.question.kind === "batch" && <>
                    <button className="pill solid" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "all" }))}>{ko ? "모두 분석" : "Analyse all"}</button>
                    <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "none" }))}>{ko ? "나중에" : "Not now"}</button>
                  </>}
                  {j.question.kind === "version" && <>
                    <button className="pill solid" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "replace" }))}>{ko ? "새 판본: 기존 논문을 다시 분석" : "New version: re-analyse that paper"}</button>
                    <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "separate" }))}>{ko ? "다른 논문으로 추가" : "Add as a separate paper"}</button>
                    <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "cancel" }))}>{ko ? "취소" : "Cancel"}</button>
                  </>}
                  {j.question.kind === "restore" && <>
                    <button className="pill solid" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "restore" }))}>{ko ? "휴지통에서 되살리기" : "Restore from Trash"}</button>
                    <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "analyze" }))}>{ko ? "새로 분석" : "Analyse as new"}</button>
                    <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/answer`, { value: "cancel" }))}>{ko ? "취소" : "Cancel"}</button>
                  </>}
                </div>
              </div>
            )}
            {j.error && <p className={j.state === "skipped" ? "note" : "err"}>{j.error}</p>}
            {j.state === "skipped" && j.paperId && <Link to={`/read/${j.paperId}`}>{ko ? "기존 논문 열기" : "Open the existing paper"}</Link>}
            {j.issues.filter((x) => x.level === "error").length > 0 && (
              <details>
                <summary>Problems to review: {j.issues.filter((x) => x.level === "error").length} errors{j.issues.some((x) => x.level !== "error") ? `, ${j.issues.filter((x) => x.level !== "error").length} warnings` : ""}</summary>
                <ul className="issues">{j.issues.map((x, i) => <li key={i} className={x.level}><code>{x.where}</code> {x.message}</li>)}</ul>
              </details>
            )}
            <div className="row job-foot">
              <span className="cnt">{j.usage.inputTokens + j.usage.outputTokens > 0 ? `${(j.usage.inputTokens / 1000).toFixed(0)}k in · ${(j.usage.outputTokens / 1000).toFixed(1)}k out · $${j.usage.costUsd.toFixed(2)}` : ""}</span>
              {/* Always the same four buttons in the same order; the ones that do not apply now are greyed out. */}
              {(() => {
                const canRetry = ["failed", "cancelled", "waiting"].includes(j.state);
                const canCancel = ["queued", "running", "ask", "waiting"].includes(j.state);
                const canDelete = FINISHED.includes(j.state);
                const open = logs.includes(j.id);
                return <>
                  <button className="act" disabled={!canRetry} title={canRetry ? undefined : "Only failed, cancelled or waiting jobs can run again"} onClick={() => void act(() => api("POST", `api/jobs/${j.id}/retry`))}><Svg d={I.retry} />Retry</button>
                  <button className="act" disabled={!canCancel} title={canCancel ? undefined : "This job is not running or waiting"} onClick={() => void act(() => api("POST", `api/jobs/${j.id}/cancel`))}><Svg d={I.cancel} />Cancel</button>
                  <button className="act bad" disabled={!canDelete} title={canDelete ? undefined : "Cancel it first; only finished jobs can be deleted"} onClick={() => void act(() => api("POST", "api/jobs/remove", { ids: [j.id] }))}><Svg d={I.trash} />Delete</button>
                  <button className="act" disabled={!j.log.length} aria-pressed={open} aria-expanded={open} title={j.log.length ? undefined : "No log yet"} onClick={() => setLogs(open ? logs.filter((x) => x !== j.id) : [...logs, j.id])}><Svg d={I.term} />Log</button>
                </>;
              })()}
            </div>
            {logs.includes(j.id) && j.log.length > 0 && (
              <div className="term">
                <button className="act" onClick={() => void copy(j.log.join("\n"))}><Svg d={I.copy} />Copy</button>
                <pre>{j.log.join("\n")}</pre>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- Tags ---------- */

function Tags() {
  const { index, papers, prefs } = useApp();
  const act = useAct();
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const [name, setName] = useState("");
  const tags = useMemo(
    () => (index?.library.tags ?? []).map((t) => ({ ...t, n: papers.filter((p) => p.tags.includes(t.id)).length })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    [index, papers],
  );
  return (
    <section>
      <p className="note">{ko ? "이름을 바꾸면 모든 논문에 반영됩니다. 합치면 논문이 다른 태그로 옮겨집니다. 태그를 지워도 논문은 남습니다." : "Renaming a tag updates every paper. Merging moves its papers to another tag. Deleting a tag never deletes a paper."}</p>
      <form className="row addrow" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void act(() => api("POST", "api/tags", { name })).then((ok) => ok && setName("")); }}>
        <input className="in" required placeholder={ko ? "새 태그 이름" : "New tag name"} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="pill solid">{ko ? "추가" : "Add"}</button>
      </form>
      {tags.map((t) => (
        <div className="tm" key={t.id}>
          <input className="in" defaultValue={t.name} aria-label={t.name} onBlur={(e) => e.target.value !== t.name && void act(() => api("PATCH", `api/tags/${t.id}`, { name: e.target.value }), ko ? "태그 이름을 바꿨습니다" : "Tag renamed")} />
          <span className="cnt">{t.n}</span>
          <select className="pill" value="" aria-label={ko ? "합칠 태그" : "Merge into"} onChange={(e) => e.target.value && void act(() => api("POST", `api/tags/${t.id}/merge`, { into: e.target.value }), ko ? "태그를 합쳤습니다" : "Tags merged")}>
            <option value="">{ko ? "합칠 태그…" : "Merge into…"}</option>
            {tags.filter((x) => x.id !== t.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <button className="pill bad" onClick={() => {
            let undo: { tag: unknown; papers: string[] } | null = null;
            void act(async () => { undo = await api("DELETE", `api/tags/${t.id}`); }, ko ? "태그를 지웠습니다" : "Tag deleted", () => api("POST", "api/tags/restore", undo));
          }}>{ko ? "삭제" : "Delete"}</button>
        </div>
      ))}
    </section>
  );
}

/* ---------- Projects ---------- */

function Projects() {
  const { index, papers, prefs } = useApp();
  const act = useAct();
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const [name, setName] = useState("");
  const projects = [...(index?.library.projects ?? [])].sort((a, b) => a.order - b.order);
  const move = (i: number, d: number) => {
    const a = projects[i], b = projects[i + d];
    if (!a || !b) return;
    void act(async () => {
      await api("PATCH", `api/projects/${a.id}`, { order: b.order });
      await api("PATCH", `api/projects/${b.id}`, { order: a.order });
    });
  };
  return (
    <section>
      <p className="note">{ko ? "프로젝트를 지워도 논문은 남습니다. 논문 하나를 여러 프로젝트에 넣을 수 있습니다." : "Deleting a project keeps its papers. One paper can belong to several projects."}</p>
      <form className="row addrow" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void act(() => api("POST", "api/projects", { name })).then((ok) => ok && setName("")); }}>
        <input className="in" required placeholder={ko ? "새 프로젝트 이름" : "New project name"} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="pill solid">{ko ? "추가" : "Add"}</button>
      </form>
      {projects.map((p, i) => (
        <div className="tm pj" key={p.id}>
          <input className="in" defaultValue={p.name} aria-label={p.name} onBlur={(e) => e.target.value !== p.name && void act(() => api("PATCH", `api/projects/${p.id}`, { name: e.target.value }))} />
          <span className="cnt">{papers.filter((x) => x.projects.includes(p.id)).length}</span>
          <span className="row">
            <button className="pill" aria-label="Up" disabled={!i} onClick={() => move(i, -1)}>↑</button>
            <button className="pill" aria-label="Down" disabled={i === projects.length - 1} onClick={() => move(i, 1)}>↓</button>
            <button className="pill bad" onClick={() => confirm(ko ? `"${p.name}" 프로젝트를 지울까요? 논문은 남습니다.` : `Delete project "${p.name}"? Its papers stay.`) && void act(() => api("DELETE", `api/projects/${p.id}`))}>{ko ? "삭제" : "Delete"}</button>
          </span>
        </div>
      ))}
    </section>
  );
}

/* ---------- Hidden and Trash ---------- */

function HiddenOrTrash({ kind }: { kind: "hidden" | "trashed" }) {
  const { index, prefs } = useApp();
  const act = useAct();
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const rows = (index?.papers ?? []).filter((p) => p.visibility === kind);
  const old = (p: Item) => !!p.trashedAt && Date.now() - Date.parse(p.trashedAt) > 30 * 864e5;
  const olds = rows.filter(old);
  return (
    <section>
      <p className="note">
        {kind === "hidden"
          ? ko ? "숨긴 논문은 갤러리와 GitHub Pages에서 빠집니다. 데이터와 PDF는 그대로 있습니다." : "Hidden papers are left out of the gallery and GitHub Pages. Data and PDF stay as they are."
          : ko ? "지운 논문은 data/trash에 있습니다. 30일이 지나도 자동으로 지우지 않습니다." : "Deleted papers are kept in data/trash. Nothing is removed automatically, even after 30 days."}
      </p>
      {kind === "trashed" && olds.length > 0 && (
        <div className="warnbox row">
          <span>{ko ? `30일이 지난 논문이 ${olds.length}편 있습니다. 영구히 지울까요?` : `${olds.length} paper(s) have been in Trash for over 30 days. Remove them for good?`}</span>
          <button className="pill bad" onClick={() => confirm(ko ? "되돌릴 수 없습니다. 지울까요?" : "This cannot be undone. Remove?") && void act(() => api("POST", "api/trash/empty", { ids: olds.map((p) => p.id) }))}>{ko ? "비우기" : "Empty"}</button>
        </div>
      )}
      {!rows.length && <p className="note">{ko ? "없습니다." : "Nothing here."}</p>}
      {rows.map((p) => (
        <div className="tm pj" key={p.id}>
          <span>{p.title}{p.trashedAt && <small className="cnt"> · {p.trashedAt.slice(0, 10)}</small>}</span>
          <span />
          <button className="pill" onClick={() => void act(() => bulk([p.id], kind === "hidden" ? "unhide" : "restore"), ko ? "되돌렸습니다" : "Restored")}>{ko ? "되돌리기" : "Restore"}</button>
        </div>
      ))}
    </section>
  );
}

/* ---------- Publish ---------- */

type Status = { lastPublishedAt: string | null; commit: string | null; pushedAt: string | null; url: string | null; papers: number; auto: boolean; autoError: string | null; marks: { on: boolean; at: string | null; error: string | null } };
type Preview = { changes: { added: string[]; changed: string[]; removed: string[] }; problems: string[]; papers: number; excluded: number };

function Publish() {
  const { prefs, toast } = useApp();
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const [st, setSt] = useState<Status | null>(null);
  const [s, setS] = useState<Settings | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => { void api<Status>("GET", "api/publish").then(setSt); void api<Settings>("GET", "api/settings").then(setS); };
  useEffect(load, []);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  };
  const firstTime = !st?.lastPublishedAt;
  return (
    <section>
      <p className="note">{ko ? "GitHub Pages 주소를 아는 사람은 누구나 볼 수 있습니다. 숨긴 논문, 메모, PDF, 읽기 상태는 나가지 않습니다." : "Anyone with the GitHub Pages address can read it. Hidden papers, notes, PDFs and reading status never leave this machine."}</p>
      <dl className="kv">
        <dt>{ko ? "저장소" : "Repository"}</dt><dd>{s?.publish.repo ?? (ko ? "설정에서 정하세요" : "set it in Settings")}</dd>
        <dt>{ko ? "그림 공개 범위" : "Figures"}</dt><dd>{s?.publish.figures ?? (ko ? "아직 안 정함 (정해야 발행 가능)" : "not chosen yet (required)")}</dd>
        <dt>{ko ? "마지막 발행" : "Last published"}</dt><dd>{st?.lastPublishedAt ? `${st.lastPublishedAt.slice(0, 16).replace("T", " ")} · ${st.papers}` : "—"}{st?.pushedAt ? (ko ? " · GitHub에 올림" : " · pushed") : ""}</dd>
        <dt>Automatic</dt><dd>{st?.auto ? "On: about a minute after the last analysis, translation or edit, at most every 10 minutes" : "Off: switch it on in Settings"}</dd>
        <dt>Stars and read marks</dt><dd>{!st?.marks.on ? "Not synced: switch it on in Settings" : st.marks.error ? `Could not sync: ${st.marks.error}` : `Synced with the site through ${s?.publish.repo}-marks (private)`}</dd>
        <dt>URL</dt><dd>{st?.url ? <a href={st.url} target="_blank" rel="noopener noreferrer">{st.url}</a> : "—"}</dd>
      </dl>
      {st?.autoError && <div className="warnbox"><b>The last automatic publish failed</b><p>{st.autoError}</p></div>}
      <div className="row">
        <button className="pill" disabled={busy} onClick={() => run(async () => setPv(await api<Preview>("POST", "api/publish/preview")))}>{busy ? "…" : ko ? "바뀔 내용 미리보기" : "Preview changes"}</button>
      </div>
      {pv && (
        <div className="preview">
          <p>{ko ? `발행할 논문 ${pv.papers}편, 제외 ${pv.excluded}편` : `${pv.papers} papers to publish, ${pv.excluded} left out`}</p>
          <ChangeList label={ko ? "추가" : "Added"} ids={pv.changes.added} />
          <ChangeList label={ko ? "변경" : "Changed"} ids={pv.changes.changed} />
          <ChangeList label={ko ? "삭제" : "Removed"} ids={pv.changes.removed} />
          {pv.problems.length ? (
            <div className="warnbox"><b>{ko ? "비공개 정보가 들어 있어 발행할 수 없습니다" : "Cannot publish: private data found"}</b><ul>{pv.problems.map((x) => <li key={x}>{x}</li>)}</ul></div>
          ) : (
            <div className="row">
              <button className="pill" disabled={busy} onClick={() => run(async () => { await api("POST", "api/publish", { push: false }); toast(ko ? "gh-pages 브랜치에 커밋했습니다 (아직 올리지 않음)" : "Committed to the gh-pages branch (not pushed)"); load(); })}>{ko ? "로컬 커밋만" : "Commit locally"}</button>
              <button className="pill solid" disabled={busy || !s?.publish.repo} onClick={() => run(async () => {
                if (!confirm(ko ? `${s?.publish.repo}의 gh-pages 브랜치를 덮어씁니다. 발행할까요?` : `This overwrites the gh-pages branch of ${s?.publish.repo}. Publish?`)) return;
                await api("POST", "api/publish", { push: true });
                toast(ko ? "발행했습니다" : "Published");
                if (firstTime && s && confirm(ko ? "앞으로 분석이 끝나거나 논문을 고칠 때마다 자동으로 발행할까요?" : "Publish automatically from now on, whenever an analysis finishes or a paper changes?"))
                  await api("PUT", "api/settings", { ...s, publish: { ...s.publish, auto: true } });
                load();
              })}>{ko ? "GitHub Pages에 발행" : "Publish to GitHub Pages"}</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ChangeList({ label, ids }: { label: string; ids: string[] }) {
  if (!ids.length) return null;
  return <details><summary>{label} ({ids.length})</summary><ul>{ids.map((i) => <li key={i}><code>{i}</code></li>)}</ul></details>;
}

/* ---------- Settings ---------- */

function SettingsTab() {
  const { prefs, toast } = useApp();
  const ko = false; // ponytail: the interface is English only; the Korean branches here are dead and can be stripped
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => void api<Settings>("GET", "api/settings").then(setS), []);
  if (!s) return <p className="note">…</p>;
  const set = (p: Partial<Settings>) => setS({ ...s, ...p });
  const pub = (p: Partial<Settings["publish"]>) => setS({ ...s, publish: { ...s.publish, ...p } });
  return (
    <form className="g" onSubmit={async (e) => {
      e.preventDefault();
      try { setS(await api<Settings>("PUT", "api/settings", s)); toast(ko ? "저장했습니다" : "Saved"); } catch (err) { toast((err as Error).message); }
    }}>
      <label className="full"><span className="lab">{ko ? "PDF 폴더" : "PDF folder"}</span><input className="in" value={s.pdfDir} onChange={(e) => set({ pdfDir: e.target.value })} /></label>
      <label className="full"><span className="lab">{ko ? "데이터 폴더" : "Data folder"}</span><input className="in" value={s.dataDir} onChange={(e) => set({ dataDir: e.target.value })} /></label>
      <label><span className="lab">{ko ? "모델" : "Model"}</span><input className="in" value={s.model} onChange={(e) => set({ model: e.target.value })} /></label>
      <label><span className="lab">Effort</span>
        <select className="in" value={s.effort} onChange={(e) => set({ effort: e.target.value as Settings["effort"] })}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option key={x}>{x}</option>)}</select>
      </label>
      <label><span className="lab">Model for the last fix pass</span><input className="in" value={s.fixModel} onChange={(e) => set({ fixModel: e.target.value })} /></label>
      <label><span className="lab">Model for the Korean translation</span><input className="in" value={s.translateModel} onChange={(e) => set({ translateModel: e.target.value })} /></label>
      <label><span className="lab">{ko ? "동시 실행 수" : "Jobs at once"}</span>
        <select className="in" value={s.maxConcurrentJobs} onChange={(e) => set({ maxConcurrentJobs: Number(e.target.value) })}>{[1, 2, 3, 4].map((x) => <option key={x}>{x}</option>)}</select>
      </label>
      <label className="check"><input type="checkbox" checked={s.autoAnalyzeNewPdfs} onChange={(e) => set({ autoAnalyzeNewPdfs: e.target.checked })} /> {ko ? "새 PDF를 바로 분석 (5개 넘게 들어오면 묻기)" : "Analyse new PDFs right away (asks when more than 5 arrive)"}</label>
      <label className="check full"><input type="checkbox" checked={s.useApiKey} onChange={(e) => set({ useApiKey: e.target.checked })} /> {ko ? "ANTHROPIC_API_KEY 사용 (끄면 Claude Code 로그인만 쓰고 API 과금이 없음)" : "Use ANTHROPIC_API_KEY (off: only the Claude Code login, no API billing)"}</label>
      <h3 className="full">{ko ? "발행" : "Publishing"}</h3>
      <label><span className="lab">{ko ? "GitHub 저장소 (사용자/이름)" : "GitHub repository (user/name)"}</span><input className="in" placeholder="user/skim" value={s.publish.repo ?? ""} onChange={(e) => pub({ repo: e.target.value.trim() || null })} /></label>
      <label><span className="lab">{ko ? "브랜치" : "Branch"}</span><input className="in" value={s.publish.branch} onChange={(e) => pub({ branch: e.target.value })} /></label>
      <label><span className="lab">{ko ? "그림 공개 범위" : "Figures to publish"}</span>
        <select className="in" value={s.publish.figures ?? ""} onChange={(e) => pub({ figures: (e.target.value || null) as Settings["publish"]["figures"] })}>
          <option value="">{ko ? "정하지 않음" : "Not chosen"}</option>
          <option value="all">{ko ? "모두" : "All"}</option>
          <option value="open-license-only">{ko ? "CC 라이선스 논문만" : "Open-licence papers only"}</option>
          <option value="none">{ko ? "없음" : "None"}</option>
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={s.publish.auto} onChange={(e) => pub({ auto: e.target.checked })} /> {ko ? "자동 발행" : "Publish automatically"}</label>
      <label className="check full"><input type="checkbox" checked={s.publish.syncMarks} onChange={(e) => pub({ syncMarks: e.target.checked })} /> Sync stars and read marks with the site (needs the private repository {s.publish.repo ?? "user/skim"}-marks)</label>
      <div className="full row"><button className="pill solid">{ko ? "저장" : "Save"}</button></div>
    </form>
  );
}
