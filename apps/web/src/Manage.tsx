/** Local only. Never part of the public build (see vite.config.ts and the leak check in publish.ts). */
import { useEffect, useMemo, useState } from "react";
import { Link, NavLink, useParams } from "react-router";
import type { Settings } from "../../../packages/schema/schema";
import { api, dateLabel, useApp, type Item, type JobView } from "./data";
import { Header } from "./ui";

const TABS = ["papers", "queue", "tags", "projects", "publish", "hidden", "trash", "settings"] as const;
type Tab = (typeof TABS)[number];
const L = {
  en: { papers: "Papers", queue: "Queue", tags: "Tags", projects: "Projects", publish: "Publish", hidden: "Hidden", trash: "Trash", settings: "Settings" },
  ko: { papers: "논문", queue: "대기열", tags: "태그", projects: "프로젝트", publish: "발행", hidden: "숨김", trash: "휴지통", settings: "설정" },
};

export default function Manage() {
  const { tab = "papers" } = useParams();
  const { prefs, queue, index } = useApp();
  const names = L[prefs.lang];
  const asking = queue?.jobs.filter((j) => j.state === "ask").length ?? 0;
  const current = (TABS as readonly string[]).includes(tab) ? (tab as Tab) : "papers";
  return (
    <div className="wrap skim-manage-view">
      <Header />
      <nav className="tabs row" aria-label="Manage">
        {TABS.map((k) => (
          <NavLink key={k} to={`/manage/${k}`} className="pill" aria-current={current === k ? "page" : undefined}>
            {names[k]}{k === "queue" && asking ? ` · ${asking}` : ""}
          </NavLink>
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
  const ko = prefs.lang === "ko";
  const lib = index?.library;
  const rows = papers
    .filter((p) => !q || `${p.title} ${p.authors.join(" ")} ${p.id}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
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
  const translate = () => {
    if (n > 1 && !confirm(ko ? `${n}편을 번역합니다. 편마다 Claude 사용량이 듭니다.` : `Translate ${n} papers? Each one uses Claude tokens.`)) return;
    void act(() => bulk(sel, "translate"), ko ? "번역을 대기열에 넣었습니다" : "Translation queued");
  };

  return (
    <section>
      <div className="tools">
        <input className="find" type="search" placeholder={ko ? "제목, 저자 검색" : "Search title, author"} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="bulk row" aria-live="polite">
        <span className="cnt">{ko ? `${n}편 선택` : `${n} selected`}</span>
        <select className="pill" disabled={!n} value="" onChange={(e) => { const [a, v] = e.target.value.split(":"); if (a) void act(() => bulk(sel, a, { value: v })); }}>
          <option value="">{ko ? "프로젝트 / 태그…" : "Project / tag…"}</option>
          {lib?.projects.map((p) => <option key={`ap${p.id}`} value={`addProject:${p.id}`}>+ {p.name}</option>)}
          {lib?.projects.map((p) => <option key={`rp${p.id}`} value={`removeProject:${p.id}`}>− {p.name}</option>)}
          {lib?.tags.map((t) => <option key={`at${t.id}`} value={`addTag:${t.id}`}>+ #{t.name}</option>)}
          {lib?.tags.map((t) => <option key={`rt${t.id}`} value={`removeTag:${t.id}`}>− #{t.name}</option>)}
        </select>
        <select className="pill" disabled={!n} value="" onChange={(e) => e.target.value && void act(() => bulk(sel, "status", { value: e.target.value }))}>
          <option value="">{ko ? "읽기 상태…" : "Reading status…"}</option>
          {["unset", "to-read", "reading", "done"].map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <button className="pill" disabled={!n} onClick={analyze}>{ko ? "분석" : "Analyze"}</button>
        <button className="pill" disabled={!n} onClick={translate}>{ko ? "번역" : "Translate"}</button>
        <button className="pill" disabled={!n} onClick={() => { const ids = sel; void act(() => bulk(ids, "hide"), ko ? "숨겼습니다" : "Hidden", () => bulk(ids, "unhide")).then((ok) => ok && setSel([])); }}>{ko ? "숨기기" : "Hide"}</button>
        <button className="pill bad" disabled={!n} onClick={trash}>{ko ? "삭제" : "Delete"}</button>
      </div>
      <div className="table-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? [] : rows.map((p) => p.id))} /></th>
              <th>{ko ? "제목" : "Title"}</th><th>{ko ? "날짜" : "Date"}</th><th>{ko ? "분석" : "Analysis"}</th><th>{ko ? "요약" : "Digest"}</th><th>{ko ? "프로젝트" : "Projects"}</th><th>{ko ? "태그" : "Tags"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} aria-selected={sel.includes(p.id)}>
                <td><input type="checkbox" aria-label={p.title} checked={sel.includes(p.id)} onChange={() => toggle(p.id)} /></td>
                <td><Link to={`/read/${p.id}`}>{p.title}</Link></td>
                <td className="nowrap">{dateLabel(p.date)}</td>
                <td><span className={`state s-${p.local?.analysis.state}`}>{p.local?.analysis.state}</span></td>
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

const STAGES = ["identify", "metadata", "extract", "analyze", "crop", "check", "verify", "finish"];

function Queue() {
  const { queue, prefs, index } = useApp();
  const act = useAct();
  const ko = prefs.lang === "ko";
  if (!queue) return <p className="note">…</p>;
  const jobs = [...queue.jobs].reverse();
  const title = (j: JobView) => (j.paperId && index?.papers.find((p) => p.id === j.paperId)?.title) || j.pdf || j.paperId || j.id;
  return (
    <section>
      <div className="row qhead">
        {queue.paused ? (
          <button className="pill solid" onClick={() => void act(() => api("POST", "api/queue/resume"))}>{ko ? "재개" : "Resume"}</button>
        ) : (
          <button className="pill" onClick={() => void act(() => api("POST", "api/queue/pause"))}>{ko ? "멈춤" : "Pause"}</button>
        )}
        <span className="cnt">{ko ? "총 추정 비용" : "Estimated cost so far"}: ${queue.totalCostUsd.toFixed(2)}</span>
      </div>
      {queue.paused && <div className="warnbox">{queue.pauseReason ?? (ko ? "대기열을 멈췄습니다." : "The queue is paused.")}</div>}
      {!jobs.length && <p className="note">{ko ? "작업이 없습니다. PDF를 끌어다 놓거나 PDF 폴더에 넣으세요." : "No jobs. Drop PDFs here or copy them into the PDF folder."}</p>}
      <ul className="jobs">
        {jobs.map((j) => (
          <li key={j.id} className={`job j-${j.state}`}>
            <div className="job-top">
              <b>{j.kind === "translate" ? (ko ? "번역: " : "Translate: ") : ""}{title(j)}</b>
              <span className={`state s-${j.state}`}>{j.state}{j.result ? ` · ${j.result}` : ""}</span>
            </div>
            {j.kind === "analyze" && (
              <ol className="stages" aria-label="Stages">
                {STAGES.map((s) => {
                  const i = STAGES.indexOf(s), cur = STAGES.indexOf(j.stage ?? "");
                  const st = j.state === "done" || i < cur ? "done" : i === cur ? (j.state === "running" ? "now" : j.state === "failed" ? "fail" : "at") : "";
                  return <li key={s} data-s={st}>{s}</li>;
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
                <summary>{ko ? "검토할 문제" : "Problems to review"} ({j.issues.filter((x) => x.level === "error").length})</summary>
                <ul className="issues">{j.issues.map((x, i) => <li key={i} className={x.level}><code>{x.where}</code> {x.message}</li>)}</ul>
              </details>
            )}
            <div className="row job-foot">
              <span className="cnt">{j.usage.inputTokens + j.usage.outputTokens > 0 ? `${(j.usage.inputTokens / 1000).toFixed(0)}k in · ${(j.usage.outputTokens / 1000).toFixed(1)}k out · $${j.usage.costUsd.toFixed(2)}` : ""}</span>
              {["failed", "cancelled", "waiting"].includes(j.state) && <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/retry`))}>{j.state === "waiting" ? (ko ? "분석" : "Analyse") : ko ? "재시도" : "Retry"}</button>}
              {["queued", "running", "ask", "waiting"].includes(j.state) && <button className="pill" onClick={() => void act(() => api("POST", `api/jobs/${j.id}/cancel`))}>{ko ? "취소" : "Cancel"}</button>}
              {j.log.length > 0 && <details className="log"><summary>log</summary><pre>{j.log.join("\n")}</pre></details>}
            </div>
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
  const ko = prefs.lang === "ko";
  const [name, setName] = useState("");
  const tags = useMemo(
    () => (index?.library.tags ?? []).map((t) => ({ ...t, n: papers.filter((p) => p.tags.includes(t.id)).length })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    [index, papers],
  );
  return (
    <section className="narrow">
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
  const ko = prefs.lang === "ko";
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
    <section className="narrow">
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
  const ko = prefs.lang === "ko";
  const rows = (index?.papers ?? []).filter((p) => p.visibility === kind);
  const old = (p: Item) => !!p.trashedAt && Date.now() - Date.parse(p.trashedAt) > 30 * 864e5;
  const olds = rows.filter(old);
  return (
    <section className="narrow">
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

type Status = { lastPublishedAt: string | null; commit: string | null; pushedAt: string | null; url: string | null; papers: number };
type Preview = { changes: { added: string[]; changed: string[]; removed: string[] }; problems: string[]; papers: number; excluded: number };

function Publish() {
  const { prefs, toast } = useApp();
  const ko = prefs.lang === "ko";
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
    <section className="narrow">
      <p className="note">{ko ? "GitHub Pages 주소를 아는 사람은 누구나 볼 수 있습니다. 숨긴 논문, 메모, PDF, 읽기 상태는 나가지 않습니다." : "Anyone with the GitHub Pages address can read it. Hidden papers, notes, PDFs and reading status never leave this machine."}</p>
      <dl className="kv">
        <dt>{ko ? "저장소" : "Repository"}</dt><dd>{s?.publish.repo ?? (ko ? "설정에서 정하세요" : "set it in Settings")}</dd>
        <dt>{ko ? "그림 공개 범위" : "Figures"}</dt><dd>{s?.publish.figures ?? (ko ? "아직 안 정함 (정해야 발행 가능)" : "not chosen yet (required)")}</dd>
        <dt>{ko ? "마지막 발행" : "Last published"}</dt><dd>{st?.lastPublishedAt ? `${st.lastPublishedAt.slice(0, 16).replace("T", " ")} · ${st.papers}` : "—"}{st?.pushedAt ? (ko ? " · GitHub에 올림" : " · pushed") : ""}</dd>
        <dt>URL</dt><dd>{st?.url ? <a href={st.url} target="_blank" rel="noopener noreferrer">{st.url}</a> : "—"}</dd>
      </dl>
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
  const ko = prefs.lang === "ko";
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => void api<Settings>("GET", "api/settings").then(setS), []);
  if (!s) return <p className="note">…</p>;
  const set = (p: Partial<Settings>) => setS({ ...s, ...p });
  const pub = (p: Partial<Settings["publish"]>) => setS({ ...s, publish: { ...s.publish, ...p } });
  return (
    <form className="narrow g" onSubmit={async (e) => {
      e.preventDefault();
      try { setS(await api<Settings>("PUT", "api/settings", s)); toast(ko ? "저장했습니다" : "Saved"); } catch (err) { toast((err as Error).message); }
    }}>
      <label className="full"><span className="lab">{ko ? "PDF 폴더" : "PDF folder"}</span><input className="in" value={s.pdfDir} onChange={(e) => set({ pdfDir: e.target.value })} /></label>
      <label className="full"><span className="lab">{ko ? "데이터 폴더" : "Data folder"}</span><input className="in" value={s.dataDir} onChange={(e) => set({ dataDir: e.target.value })} /></label>
      <label><span className="lab">{ko ? "모델" : "Model"}</span><input className="in" value={s.model} onChange={(e) => set({ model: e.target.value })} /></label>
      <label><span className="lab">Effort</span>
        <select className="in" value={s.effort} onChange={(e) => set({ effort: e.target.value as Settings["effort"] })}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option key={x}>{x}</option>)}</select>
      </label>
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
      <div className="full row"><button className="pill solid">{ko ? "저장" : "Save"}</button></div>
    </form>
  );
}
