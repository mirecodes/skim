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
export function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) out.push(<span className="p" key={last}>{text.slice(last, m.index)}</span>);
    if (m[1]) out.push(<mark className={`mk m-${m[1]}`} data-kind={m[1]} key={m.index}><MathOnly text={m[2]} /></mark>);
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

export function LangSwitch() {
  const { prefs, setPrefs } = useApp();
  return (
    <div className="lang" role="group" aria-label="Language">
      <button aria-pressed={prefs.lang === "en"} onClick={() => setPrefs({ lang: "en" })}>EN</button>
      <button aria-pressed={prefs.lang === "ko"} onClick={() => setPrefs({ lang: "ko" })}>한국어</button>
    </div>
  );
}

export function Header() {
  const { t } = useApp();
  return (
    <header className="nav">
      <Link className="brand" to="/">{t.brand}</Link>
      <div className="row">
        <LangSwitch />
        {LOCAL && <Link className="pill" to="/manage">{t.manage}</Link>}
        {LOCAL && <AddButton />}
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
      if (r.status === "duplicate") msgs.push(t.duplicate(title(r.paperId)));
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
      <button className="pill solid" onClick={() => input.current?.click()}>{ctx.t.add}</button>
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
