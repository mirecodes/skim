import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Digest } from "../../../packages/schema/schema";
import { LOCAL, api, dateLabel, figUrl, galleryOrder, isRead, linksOf, loadDigest, tldrOf, useApp, type Item } from "./data";
import { store } from "./store";
import { EYE, EYE_OFF,Inline, Prose, READ, Seg, StarIcon, Svg, TRASH, Tex, usePaperActions } from "./ui";

type Block = Digest["chapters"][number]["blocks"][number];
type Fig = Digest["figures"][number];

export function Reader() {
  const { id = "" } = useParams();
  const { index, prefs, setPrefs, star, canMark, t, toast } = useApp();
  const { bulk, move } = usePaperActions();
  const nav = useNavigate();
  const p = index?.papers.find((x) => x.id === id);
  const [digest, setDigest] = useState<Digest | null | undefined>(undefined);
  const [shownLang, setShownLang] = useState<"en" | "ko">("en");
  const [zoom, setZoom] = useState<Fig | null>(null);
  const [hideBar, setHideBar] = useState(false);
  const [active, setActive] = useState("");
  const wantKo = prefs.lang === "ko";

  useEffect(() => {
    if (!p) return;
    let gone = false;
    setDigest(undefined);
    const lang = wantKo && p.digests.ko ? "ko" : "en";
    (p.digests.en || p.digests.ko ? loadDigest(id, lang) : Promise.resolve(null)).then((d) => {
      if (gone) return;
      setShownLang(lang);
      setDigest(d);
    });
    return () => void (gone = true);
  }, [id, p?.digests.en, p?.digests.ko, wantKo, p?.rev]);

  // Restore the reading position once the digest is on screen; save it while scrolling.
  useEffect(() => {
    if (digest === undefined) return;
    const y = store.get<number>(`skim:pos:${id}`, 0);
    requestAnimationFrame(() => window.scrollTo(0, y));
    let last = window.scrollY, tm = 0;
    const onScroll = () => {
      const yy = window.scrollY;
      setHideBar(yy > 120 && yy > last);
      last = yy;
      clearTimeout(tm);
      tm = window.setTimeout(() => store.set(`skim:pos:${id}`, yy), 200);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [digest, id]);

  const sections = useMemo(() => {
    if (!digest) return [] as { id: string; label: string; chapter: boolean }[];
    return [
      { id: "big", label: t.bigPicture, chapter: false },
      { id: "new", label: t.whatsNew, chapter: false },
      ...(digest.terms.length ? [{ id: "terms", label: t.terms, chapter: false }] : []),
      ...digest.chapters.map((c, i) => ({ id: `ch${i}`, label: `${c.number ? c.number + ". " : ""}${c.heading}`, chapter: true })),
      { id: "take", label: t.takeaways, chapter: false },
      { id: "limits", label: t.limitations, chapter: false },
    ];
  }, [digest, t]);

  // Current section for the table of contents.
  useEffect(() => {
    if (!sections.length) return;
    const io = new IntersectionObserver(
      (es) => {
        const vis = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (vis[0]) setActive(vis[0].target.id);
      },
      { rootMargin: "-10% 0px -75% 0px" },
    );
    for (const s of sections) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [sections]);

  // j/k chapters, h highlights, Esc back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(tag) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") {
        if (zoom) setZoom(null);
        else nav("/");
        return;
      }
      if (e.key === "h") setPrefs({ skim: !prefs.skim });
      if (e.key === "j" || e.key === "k") {
        const heads = [...document.querySelectorAll<HTMLElement>(".chapter")];
        const y = window.scrollY + 90;
        const target = e.key === "j" ? heads.find((h) => h.offsetTop > y + 4) : [...heads].reverse().find((h) => h.offsetTop < y - 4);
        target?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav, prefs.skim, setPrefs, zoom]);

  if (!index) return <div className="wrap"><div className="none"><b>{t.loading}</b></div></div>;
  if (!p) return <div className="wrap"><div className="none"><b>{t.noMatch}</b><Link to="/">← {t.back}</Link></div></div>;

  const papers = index.papers.filter((q) => q.visibility !== "trashed"); // the gallery's order decides whether hidden ones take part
  const order = galleryOrder.get().filter((x) => papers.some((q) => q.id === x));
  const at = order.indexOf(id);
  const prev = at > 0 ? papers.find((q) => q.id === order[at - 1]) : undefined;
  const next = at >= 0 && at < order.length - 1 ? papers.find((q) => q.id === order[at + 1]) : undefined;
  const links = linksOf(p, t);
  const primary = links.find((l) => l.key === "arxiv") ?? links.find((l) => l.key === "doi");
  const primaryLabel = primary?.key === "arxiv" ? t.readArxiv : t.readDoi;
  const figs = new Map((digest?.figures ?? []).map((f) => [f.key, f]));
  const heroFig = digest?.heroFigure ? figs.get(digest.heroFigure) : undefined;
  const heroFile = heroFig ? `${heroFig.key}.webp` : p.hero;
  const tldr = digest?.tldr ?? tldrOf(p, prefs.lang);
  const koMissing = wantKo && (digest ? shownLang !== "ko" : !p.tldr.ko);

  return (
    <div className={`reader ${prefs.skim ? "skim" : ""}`} style={{ ["--fs" as string]: `${prefs.font}px` }}>
      <div className={`toolbar ${hideBar ? "away" : ""}`}>
        <div className="toolbar-in">
          <Link className="back" to="/">← {t.back}</Link>
          <div className="row">
            {canMark && (
              <>
                <button className="ib star-f" aria-label={t.star} title={t.star} aria-pressed={p.starred} onClick={() => star(p.id, !p.starred)}><StarIcon /><span className="tx">{t.star}</span></button>
                <button className="ib read-f" aria-label={t.reads.read} title={t.reads.read} aria-pressed={isRead(p)} onClick={() => void bulk([p.id], "status", isRead(p) ? "unset" : "done")}><Svg d={READ} /><span className="tx">{t.reads.read}</span></button>
                {!LOCAL ? null : p.visibility === "hidden" ? (
                  <button className="ib" aria-label={t.unhide} title={t.unhide} onClick={() => void move([p.id], "unhide")}><Svg d={EYE} /><span className="tx">{t.unhide}</span></button>
                ) : (
                  <button className="ib" aria-label={t.hide} title={t.hide} onClick={() => void move([p.id], "hide", () => nav("/"))}><Svg d={EYE_OFF} /><span className="tx">{t.hide}</span></button>
                )}
                {LOCAL && <button className="ib bad" aria-label={t.del} title={t.del} onClick={() => void move([p.id], "trash", () => nav("/"))}><Svg d={TRASH} /><span className="tx">{t.del}</span></button>}
                <span className="sep" />
              </>
            )}
            <Seg label={t.summaryLang} value={prefs.lang} options={{ en: "EN", ko: "한국어" }} onChange={(lang) => setPrefs({ lang })} />
            <div className="seg" role="group" aria-label={t.textSize} title={t.textSize}>
              <button aria-label={`${t.textSize} -`} disabled={prefs.font <= 14} onClick={() => setPrefs({ font: prefs.font - 1 })}>A−</button>
              <output className="fsz">{prefs.font}</output>
              <button aria-label={`${t.textSize} +`} disabled={prefs.font >= 22} onClick={() => setPrefs({ font: prefs.font + 1 })}>A+</button>
            </div>
            <button className="ib" aria-label={t.skim} title={`${t.skim} (h)`} aria-pressed={prefs.skim} onClick={() => setPrefs({ skim: !prefs.skim })}><Svg d="M15 4l5 5-9 9H6v-5zM4 21.5h16" /><span className="tx">{t.skim}</span></button>
            {primary && <a className="ib go" href={primary.href} target="_blank" rel="noopener noreferrer" aria-label={primaryLabel} title={primaryLabel}><Svg d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" /><span className="tx">{primaryLabel}</span></a>}
          </div>
        </div>
      </div>

      <div className="read-grid">
        <article className="paper">
          <div className="meta"><b>{p.venue}</b><span>{dateLabel(p.date)}</span>{p.links.arxiv && <span>arXiv {p.links.arxiv}</span>}</div>
          <h1>{p.title}</h1>
          <p className="au">{p.authors.join(", ")}</p>
          <div className="lk">
            {links.map((l) => <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>)}
            {LOCAL && p.local?.pdfFile && <a href={`api/papers/${p.id}/pdf`} target="_blank" rel="noopener">{t.pdfLocal}</a>}
          </div>

          <div className="breath">
            <div className="eye">{t.inShort}</div>
            <Prose md={tldr} className="tl" />
            {koMissing && <p className="note">{t.noKo}</p>}
            {wantKo && shownLang === "ko" && p.digests.koStale && <p className="note">{t.koStale}</p>}
          </div>

          {heroFig ? (
            <Figure id="hero" f={heroFig} p={p} onZoom={setZoom} />
          ) : (
            heroFile && p.figures && <button className="fig big" onClick={() => window.open(figUrl(p.id, heroFile), "_blank")}><img alt="" src={figUrl(p.id, heroFile)} /></button>
          )}

          {digest === undefined ? null : digest === null ? (
            <NoDigest p={p} />
          ) : (
            <>
              <section id="big" className="block-sec">
                <h2>{t.bigPicture}</h2>
                <dl className="overview">
                  <dt>{t.problem}</dt><dd><Prose md={digest.overview.problem} /></dd>
                  <dt>{t.proposal}</dt><dd><Prose md={digest.overview.proposal} /></dd>
                  <dt>{t.validation}</dt><dd><Prose md={digest.overview.validation} /></dd>
                </dl>
              </section>
              <section id="new" className="block-sec">
                <h2>{t.whatsNew}</h2>
                <ul className="items">{digest.contributions.map((c, i) => <li key={i} className="prose"><Inline text={c} /></li>)}</ul>
              </section>
              {digest.terms.length > 0 && (
                <section id="terms" className="block-sec">
                  <h2>{t.terms}</h2>
                  <dl className="terms">{digest.terms.map((x, i) => <div key={i}><dt>{x.term}</dt><dd><Inline text={x.definition} /></dd></div>)}</dl>
                </section>
              )}
              {digest.chapters.map((c, i) => (
                <section id={`ch${i}`} key={i} className="block-sec chapter">
                  <div className="ch-kicker">{c.number && <span className="ch-num">{c.number}</span>}<span>{c.originalHeading || t.sections[c.kind]}</span></div>
                  <h2>{c.heading}</h2>
                  <div className="lead"><Prose md={c.lead} /></div>
                  {c.blocks.map((b, j) => <BlockView key={j} b={b} figs={figs} hero={digest.heroFigure} p={p} onZoom={setZoom} />)}
                </section>
              ))}
              <section id="take" className="block-sec">
                <h2>{t.takeaways}</h2>
                <ul className="items">{digest.takeaways.map((c, i) => <li key={i} className="prose"><Inline text={c} /></li>)}</ul>
              </section>
              <section id="limits" className="block-sec">
                <h2>{t.limitations}</h2>
                <ul className="items limits">
                  {digest.limitations.map((l, i) => (
                    <li key={i} className="prose"><span className={`by by-${l.by}`}>{l.by === "author" ? t.byAuthor : t.byReading}</span> <Inline text={l.text} /></li>
                  ))}
                </ul>
                {digest.paperIssues.length > 0 && (
                  <>
                    <h3>{t.paperIssues}</h3>
                    <ul className="items">{digest.paperIssues.map((x, i) => <li key={i} className="prose"><Inline text={x} /></li>)}</ul>
                  </>
                )}
              </section>
            </>
          )}

          {LOCAL && <Notes id={p.id} onError={() => toast(t.err)} />}

          <nav className="pn">
            {prev ? <Link to={`/read/${prev.id}`} className="pn-l"><small>← {t.prev}</small>{prev.title}</Link> : <span />}
            {next ? <Link to={`/read/${next.id}`} className="pn-r"><small>{t.next} →</small>{next.title}</Link> : <span />}
          </nav>
          <p className="keys note">{t.keys}</p>
        </article>

        {sections.length > 0 && (
          <aside className="toc" aria-label={t.contents}>
            <div className="eye">{t.contents}</div>
            <ol>
              {sections.map((s) => (
                <li key={s.id} className={s.chapter ? "c" : ""}>
                  <a href={`#${s.id}`} aria-current={active === s.id ? "true" : undefined} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: "smooth" }); }}>{s.label}</a>
                </li>
              ))}
            </ol>
          </aside>
        )}
      </div>

      {zoom && (
        <div className="zoom" role="dialog" aria-modal="true" aria-label={zoom.what} onClick={() => setZoom(null)}>
          <img alt={zoom.what} src={figUrl(p.id, `${zoom.key}.webp`)} />
          <p>{zoom.what}</p>
        </div>
      )}
    </div>
  );
}

function Figure({ f, p, onZoom, id }: { f: Fig; p: Item; onZoom: (f: Fig) => void; id?: string }) {
  const { t } = useApp();
  const num = f.key.replace(/^F/, "Fig. ");
  const link = linksOf(p, t).find((l) => l.key === "arxiv" || l.key === "doi");
  return (
    <figure className="figure" id={id}>
      {p.figures ? (
        <button className="fig big" onClick={() => onZoom(f)} aria-label={`${num}: ${f.what}`}><img alt="" loading="lazy" src={figUrl(p.id, `${f.key}.webp`)} /></button>
      ) : (
        <div className="fig big off"><span><b>{num}</b>{t.figureOff}{link && <a href={link.href} target="_blank" rel="noopener noreferrer">{t.openSource} ↗</a>}</span></div>
      )}
      <figcaption>
        <p className="what"><b>{num}.</b> <Inline text={f.what} /></p>
        <p><span className="lbl">{t.howToRead}</span> <Inline text={f.howToRead} /></p>
        <p className="prose"><span className="lbl">{t.finding}</span> <Inline text={f.finding} /></p>
        <details><summary>{t.original}</summary><p>{f.originalCaption}</p></details>
      </figcaption>
    </figure>
  );
}

function BlockView({ b, figs, hero, p, onZoom }: { b: Block; figs: Map<string, Fig>; hero: string | null; p: Item; onZoom: (f: Fig) => void }) {
  const { t } = useApp();
  switch (b.type) {
    case "subheading":
      return <h3 className="sub">{b.number && <span className="ch-num">{b.number}</span>}{b.text}</h3>;
    case "text":
      return <div className="text"><Prose md={b.md} /></div>;
    case "figure": {
      const f = figs.get(b.key);
      if (!f) return null;
      if (b.key === hero)
        return (
          <p className="up">
            <button className="textb" onClick={() => document.getElementById("hero")?.scrollIntoView({ behavior: "smooth", block: "center" })}>↑ {t.shownAbove(b.key.replace(/^F/, "Fig. "))}</button>
          </p>
        );
      return <Figure f={f} p={p} onZoom={onZoom} />;
    }
    case "equation":
      return (
        <div className="equation">
          <div className="eq-row"><Tex tex={b.tex} display />{b.number && <span className="eq-no">({b.number})</span>}</div>
          <p className="purpose"><span className="lbl">{t.equationFor}</span> <Inline text={b.purpose} /></p>
          {b.symbols.length > 0 && (
            <table className="symbols">
              <tbody>{b.symbols.map((s, i) => <tr key={i}><td><Tex tex={s.symbol} /></td><td><Inline text={s.meaning} /></td></tr>)}</tbody>
            </table>
          )}
        </div>
      );
    case "conditions":
      return (
        <div className="table-wrap">
          <table className="conditions">
            <tbody>{b.rows.map((r, i) => <tr key={i}><th scope="row">{r.name}</th><td><Inline text={r.definition} /></td></tr>)}</tbody>
          </table>
        </div>
      );
    case "results": {
      const mark = (r: number, c: number) => b.marks?.find((m) => m.row === r && m.col === c)?.kind;
      const src = [b.source.table && `Table ${b.source.table}`, b.source.figure && `Fig. ${b.source.figure}`, b.source.section && `§${b.source.section}`, b.source.page && `p. ${b.source.page}`].filter(Boolean).join(", ");
      return (
        <div className="table-wrap">
          <table className="results">
            <caption>{b.title}{src && <span className="src"> · {src}</span>}</caption>
            <thead><tr>{b.columns.map((c, i) => <th key={i} scope="col">{c}</th>)}</tr></thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((cell, j) => {
                    const k = mark(i, j);
                    const Tag = j === 0 ? "th" : "td";
                    return <Tag key={j} scope={j === 0 ? "row" : undefined} className={k ? `cell-${k}` : undefined}>{k ? <mark className={`mk m-${k}`}>{cell}</mark> : cell}</Tag>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
  }
}

function NoDigest({ p }: { p: Item }) {
  const { t, toast, reload } = useApp();
  const state = p.local?.analysis.state;
  const busy = state === "queued" || state === "running";
  return (
    <div className="nodigest">
      <p className="note">{busy ? t.analyzing : t.noDigest}</p>
      {LOCAL && !busy && (
        <button className="pill solid" onClick={async () => {
          try {
            await api("POST", "api/papers/bulk", { ids: [p.id], action: "analyze" });
            await reload();
          } catch (e) {
            toast((e as Error).message);
          }
        }}>{t.analyze}</button>
      )}
    </div>
  );
}

function Notes({ id, onError }: { id: string; onError: () => void }) {
  const { t } = useApp();
  const [text, setText] = useState<string | null>(null);
  const saved = useRef("");
  const load = () => {
    if (text !== null) return;
    api<{ text: string }>("GET", `api/papers/${id}/notes`).then((r) => { saved.current = r.text; setText(r.text); }).catch(onError);
  };
  useEffect(() => setText(null), [id]);
  return (
    <details className="notes" onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && load()}>
      <summary>{t.notes}</summary>
      <textarea
        className="in"
        rows={6}
        placeholder={t.notesPh}
        value={text ?? ""}
        disabled={text === null}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text === null || text === saved.current) return;
          api("PUT", `api/papers/${id}/notes`, { text }).then(() => (saved.current = text)).catch(onError);
        }}
      />
    </details>
  );
}
