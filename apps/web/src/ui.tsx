import katex from "katex";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { LOCAL, api, useApp } from "./data";

/** KaTeX is the only HTML we insert; trust:false blocks \href, \url and friends. */
export function Tex({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = katex.renderToString(tex, { trust: false, throwOnError: false, displayMode: display, strict: "ignore", output: "htmlAndMathml" });
  return display ? <div className="tex" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="tex" dangerouslySetInnerHTML={{ __html: html }} />;
}

const TOKEN = /==(new|result|caveat):(.+?)==|\$([^$\n]+)\$/g;

/** Text with ==kind:phrase== highlights and $math$, rendered as text nodes. */
export function Inline({ text, marks }: { text: string; marks?: string[] }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) out.push(<span className="p" key={last}>{text.slice(last, m.index)}</span>);
    if (m[1] && marks && !marks.includes(m[1])) out.push(<span className="p" key={m.index}><MathOnly text={m[2]} /></span>);
    else if (m[1]) out.push(<mark className={`mk m-${m[1]}`} data-kind={m[1]} key={m.index}><MathOnly text={m[2]} /></mark>);
    else out.push(<span className="p" key={m.index}><Tex tex={m[3]} /></span>);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(<span className="p" key={last}>{text.slice(last)}</span>);
  return <>{out}</>;
}

function MathOnly({ text }: { text: string }) {
  const parts = text.split(/\$([^$\n]+)\$/);
  return <>{parts.map((p, i) => (i % 2 ? <Tex key={i} tex={p} /> : <Fragment key={i}>{p}</Fragment>))}</>;
}

/** One paragraph or one list ("- " lines), as the digest's md field allows. */
export function Prose({ md, className = "" }: { md: string; className?: string }) {
  const lines = md.split("\n").filter((l) => l.trim());
  const groups: { list: boolean; lines: string[] }[] = [];
  for (const l of lines) {
    const list = /^\s*[-*]\s+/.test(l);
    const g = groups.at(-1);
    if (g && g.list === list) g.lines.push(list ? l.replace(/^\s*[-*]\s+/, "") : l);
    else groups.push({ list, lines: [list ? l.replace(/^\s*[-*]\s+/, "") : l] });
  }
  return (
    <>
      {groups.map((g, i) =>
        g.list ? (
          <ul key={i} className={`prose ${className}`}>
            {g.lines.map((l, j) => <li key={j}><Inline text={l} /></li>)}
          </ul>
        ) : (
          <p key={i} className={`prose ${className}`}><Inline text={g.lines.join(" ")} /></p>
        ),
      )}
    </>
  );
}

export const StarIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.7 5.7 6.3.8-4.6 4.3 1.2 6.2L12 17l-5.6 3 1.2-6.2L3 9.5l6.3-.8z" /></svg>
);

/** Changes to one or more papers, shared by the gallery's select bar and the reader. */
export function usePaperActions() {
  const { index, t, toast, reload, sync } = useApp();
  /** `done` runs once the server has agreed, before the library reloads. */
  const bulk = async (ids: string[], action: string, value?: string, done?: () => void) => {
    if (!LOCAL) { // the published site can only mark papers read
      if (action === "status") sync.set(Object.fromEntries(ids.map((id) => [id, { read: value === "done" }])));
      done?.();
      return true;
    }
    try {
      await api("POST", "api/papers/bulk", { ids, action, value });
      done?.();
      await reload();
      return true;
    } catch (e) {
      toast((e as Error).message || t.err);
      return false;
    }
  };
  /** Hides or unhides papers or, after a confirmation, moves them to Trash. Undo puts each one back as it was, hidden or not. */
  const move = async (picked: string[], action: "hide" | "unhide" | "trash", done?: () => void) => {
    const hidden = picked.filter((id) => index?.papers.find((p) => p.id === id)?.visibility === "hidden");
    const ids = action === "hide" ? picked.filter((id) => !hidden.includes(id)) : picked;
    if (action === "trash" && !confirm(t.confirmTrash(ids.length))) return;
    if (!(await bulk(ids, action, undefined, done))) return;
    if (action === "hide") toast(t.hiddenN(ids.length), () => void bulk(ids, "unhide"));
    else if (action === "unhide") toast(t.unhiddenN(ids.length), () => void bulk(ids, "hide"));
    else toast(t.trashedN(ids.length), () => void (async () => { if ((await bulk(ids, "restore")) && hidden.length) await bulk(hidden, "hide"); })());
  };
  return { bulk, move };
}

export const Svg = ({ d }: { d: string }) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={d} /></svg>;
/** Shared by the gallery's select bar, the reader's toolbar and the Manage screen. */
export const READ = "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.8 2.8 5.2-5.6";
export const SPARK = "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z";
export const TRASH = "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3";
export const EYE = "M3 12s4-6 9-6 9 6 9 6-4 6-9 6-9-6-9-6zM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6z";
export const EYE_OFF ="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a15.6 15.6 0 0 1-3 3.4M6.1 7.6A15 15 0 0 0 3 12s4 6 9 6a8.6 8.6 0 0 0 3.6-.8M9.9 9.9a3 3 0 0 0 4.2 4.2";
export const SearchIcon =() => <Svg d="M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zM16 16l5 5" />;
export const SortIcon = () => <Svg d="M4 6h16M7 12h10M10 18h4" />;
export const ReadIcon = () => <Svg d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5zM4 20.5A2.5 2.5 0 0 0 6.5 23H20v-5" />;
const GearIcon = () => (
  <Svg d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
);

/** A quiet text switch: the chosen option is darker, no borders. */
export function Seg<K extends string>({ label, icon, value, options, onChange }: { label: string; icon?: ReactNode; value: K; options: Record<string, string>; onChange: (v: K) => void }) {
  return (
    <div className="seg" role="group" aria-label={label} title={label}>
      {icon}
      {Object.entries(options).map(([k, v]) => <button key={k} aria-pressed={k === value} onClick={() => onChange(k as K)}>{v}</button>)}
    </div>
  );
}

/** Settings drops down a small panel: summary language, theme and, in the local app, the Manage screen. */
function SettingsMenu() {
  const { t, prefs, setPrefs, sync } = useApp();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.open && (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current.contains(e.target as Node))) ref.current.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className="ib" aria-label={t.settings}><GearIcon /><span className="lbl">{t.settings}</span></summary>
      <div className="panel">
        <div className="opt"><span>{t.summaryLang}</span><Seg label={t.summaryLang} value={prefs.lang} options={{ en: "EN", ko: "한국어" }} onChange={(lang) => setPrefs({ lang })} /></div>
        <div className="opt"><span>{t.theme}</span><Seg label={t.theme} value={prefs.theme} options={t.themes} onChange={(theme) => setPrefs({ theme })} /></div>
        {!LOCAL && <div className="opt"><span>{t.myMarks}</span><Link className="ib" to="/sync">{sync.signedIn ? t.syncOn : t.signIn}</Link></div>}
      </div>
    </details>
  );
}

const ManageIcon = () => <Svg d="M4 6h16M4 12h16M4 18h10" />;

const BackIcon = () => <Svg d="M15 5l-7 7 7 7" />;
const PlusIcon = () => <Svg d="M12 5v14M5 12h14" />;

/** The gallery puts its project tabs on the left; Manage a way back. Icon buttons on the right. */
export function Header({ manage = false, children }: { manage?: boolean; children?: ReactNode }) {
  const { t } = useApp();
  return (
    <header className="nav">
      {manage ? <Link className="ib back-ib" to="/"><BackIcon /><span>{t.back}</span></Link> : <nav className="proj" aria-label="Projects">{children}</nav>}
      <div className="row">
        {manage && <AddButton />}
        {LOCAL && !manage && <Link className="ib" to="/manage" aria-label={t.manageBtn}><ManageIcon /><span className="lbl">{t.manageBtn}</span></Link>}
        <SettingsMenu /> {/* always the rightmost */}
      </div>
    </header>
  );
}

export async function uploadPdfs(files: File[], ctx: ReturnType<typeof useApp>) {
  const { t, toast, papers } = ctx;
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  try {
    const { results } = await api<{ results: { name: string; status: string; paperId?: string }[] }>("POST", "api/upload", fd);
    const title = (id?: string) => papers.find((p) => p.id === id)?.title ?? id ?? "";
    const msgs: string[] = [];
    const added = results.filter((r) => r.status === "added").length;
    if (added) msgs.push(t.uploaded(added));
    for (const r of results) {
      if (r.status === "duplicate") msgs.push(t.duplicate(title(r.paperId) || r.name));
      if (r.status === "trashed") msgs.push(t.trashedAgain(r.paperId ?? r.name));
      if (r.status === "rejected") msgs.push(t.rejected(r.name));
    }
    toast(msgs.join(" "));
  } catch (e) {
    toast((e as Error).message);
  }
}

function AddButton() {
  const ctx = useApp();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className="ib" aria-label={ctx.t.add} onClick={() => input.current?.click()}><PlusIcon /><span className="lbl">{ctx.t.add}</span></button>
      <input ref={input} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = "";
        if (files.length) void uploadPdfs(files, ctx);
      }} />
    </>
  );
}

/** Local app: PDFs can be dropped on any screen. */
export function DropZone() {
  const ctx = useApp();
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!LOCAL) return;
    let depth = 0;
    const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const enter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setOver(true); } };
    const leave = () => { depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const overFn = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void uploadPdfs(files, ctx);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", overFn);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", overFn);
      window.removeEventListener("drop", drop);
    };
  }, [ctx]);
  return over ? <div className="drop" aria-hidden="true"><span>{ctx.t.dropHere}</span></div> : null;
}
