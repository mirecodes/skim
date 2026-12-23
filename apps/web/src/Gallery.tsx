import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { LOCAL, authorsShort, dateLabel, figUrl, galleryOrder, linksOf, tldrOf, useApp, type Item } from "./data";
import { Header, Inline, StarIcon } from "./ui";

const plain = (s?: string) => (s ?? "").replace(/==(?:\w+):(.+?)==/g, "$1");

export function Gallery() {
  const { index, failed, papers, prefs: S, setPrefs, t, patch } = useApp();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const nav = useNavigate();
  const loaded = !!index;
  const projects = useMemo(() => [...(index?.library.projects ?? [])].sort((a, b) => a.order - b.order), [index]);
  const tags = index?.library.tags ?? [];
  const tname = (id: string) => tags.find((g) => g.id === id)?.name ?? id;
  const known = (p: Item) => p.tags.filter((x) => tags.some((g) => g.id === x));

  const proj = projects.some((p) => p.id === S.proj) ? S.proj : "all";
  const inP = papers.filter((p) => proj === "all" || p.projects.includes(proj));
  const pj = projects.find((p) => p.id === proj);
  const years = inP.map((p) => (p.date ?? "").slice(0, 4)).filter(Boolean).sort();
  const selTags = S.tags.filter((x) => tags.some((g) => g.id === x));

  const list = useMemo(() => {
    const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const r = inP.filter(
      (p) =>
        (!S.star || p.starred) &&
        (!LOCAL || !S.status || p.local?.readingStatus === S.status) &&
        selTags.every((x) => known(p).includes(x)) &&
        w.every((x) => [p.title, p.authors.join(" "), p.venue, plain(p.tldr.en), plain(p.tldr.ko), known(p).map(tname).join(" "), p.links.arxiv].join(" ").toLowerCase().includes(x)),
    );
    const c = (a: Item, b: Item) => (b.date ?? "").localeCompare(a.date ?? "") || a.title.localeCompare(b.title);
    return r.sort(S.order === "old" ? (a, b) => c(b, a) : S.order === "added" ? (a, b) => b.addedAt.localeCompare(a.addedAt) : c);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inP, q, S.star, S.status, S.order, selTags.join(), tags]);

  const tagCounts = tags
    .map((g) => ({ ...g, n: inP.filter((p) => known(p).includes(g.id)).length }))
    .filter((g) => g.n || selTags.includes(g.id))
    .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));

  type Group = { head: string; items: Item[]; key: string };
  const groups: Group[] = [];
  if (S.view === "tag") {
    for (const g of tagCounts) {
      const items = list.filter((p) => known(p).includes(g.id));
      if (items.length) groups.push({ head: g.name, items, key: `t${g.id}` });
    }
    const none = list.filter((p) => !known(p).length);
    if (none.length) groups.push({ head: t.noTag, items: none, key: "t" });
  } else if (S.order === "added") groups.push({ head: t.recent, items: list, key: "" });
  else {
    const m = new Map<string, Item[]>();
    for (const p of list) {
      const y = (p.date ?? "").slice(0, 4) || t.noDate;
      if (!m.has(y)) m.set(y, []);
      m.get(y)!.push(p);
    }
    for (const [head, items] of m) groups.push({ head, items, key: "" });
  }

  useEffect(() => galleryOrder.set([...new Set(groups.flatMap((g) => g.items.map((p) => p.id)))]));

  // Come back to the same place after reading a paper.
  useEffect(() => {
    if (!loaded) return;
    const y = Number(sessionStorage.getItem("skim:galleryY") ?? 0);
    requestAnimationFrame(() => window.scrollTo(0, y));
    const save = () => sessionStorage.setItem("skim:galleryY", String(window.scrollY));
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, [loaded]);

  const toggleTag = (id: string) => setPrefs({ tags: selTags.includes(id) ? selTags.filter((x) => x !== id) : [...selTags, id] });
  const none = (a: string, b: string) => <div className="none"><b>{a}</b>{b}</div>;
  const read = (id: string) => nav(`/read/${id}`);

  return (
    <div className="wrap">
      <Header />
      <div className="hero">
        <div className="eye">{pj ? t.project : t.library}</div>
        <h1>{pj ? pj.name : t.all}</h1>
        <p>{loaded ? t.papers(inP.length) + (years.length ? `, ${years[0]}–${years.at(-1)}` : "") : ""}</p>
      </div>
      <div className="tools">
        <div className="row">
          {[{ id: "all", name: t.all }, ...projects].map((p) => (
            <button key={p.id} className="pill" aria-pressed={p.id === proj} onClick={() => setPrefs({ proj: p.id })}>{p.name}</button>
          ))}
        </div>
        <span className="sep" />
        <button className="pill" aria-pressed={S.star} onClick={() => setPrefs({ star: !S.star })}>★ {t.starred} {inP.filter((p) => p.starred).length}</button>
        {LOCAL && (
          <select className="pill" aria-label={t.anyStatus} value={S.status} onChange={(e) => setPrefs({ status: e.target.value })}>
            <option value="">{t.anyStatus}</option>
            {Object.entries(t.st).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        )}
        <span className="sep" />
        <button className="pill" aria-pressed={S.view === "time"} onClick={() => setPrefs({ view: "time" })}>{t.byTime}</button>
        <button className="pill" aria-pressed={S.view === "tag"} onClick={() => setPrefs({ view: "tag" })}>{t.byTag}</button>
        <select className="pill" aria-label={t.ord.new} value={S.order} onChange={(e) => setPrefs({ order: e.target.value as typeof S.order })}>
          {Object.entries(t.ord).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input className="find" type="search" placeholder={t.find} aria-label={t.find} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="tagrow">
        <div className="row tight">
          {tagCounts.map((g) => (
            <button key={g.id} className="chip" aria-pressed={selTags.includes(g.id)} onClick={() => toggleTag(g.id)}>{g.name} {g.n}</button>
          ))}
        </div>
        {LOCAL && <Link className="textb" to="/manage/tags">{t.editTags}</Link>}
      </div>
      <div className="bar">
        <span aria-live="polite">{loaded ? t.papers(list.length) : ""}</span>
        <span className="row">
          <mark className="mk m-new legend">{t.new}</mark>
          <mark className="mk m-result legend">{t.result}</mark>
          <mark className="mk m-caveat legend">{t.caveat}</mark>
          <button className="textb" onClick={() => setPrefs({ skim: !S.skim })}>{S.skim ? t.full : t.skim}</button>
        </span>
      </div>
      <main className={S.skim ? "skim" : ""}>
        {!loaded
          ? failed ? none(t.fail, t.fail2) : none(t.loading, "")
          : !list.length
            ? inP.length ? none(t.noMatch, t.noMatch2) : none(t.empty, t.empty2)
            : groups.map((g) => {
                const cut = !!g.key && !open[g.key] && g.items.length > 6;
                return (
                  <section className="day" key={g.key + g.head}>
                    <div>
                      <h2 className={/^\d{4}$/.test(g.head) ? "" : "tag"}>{g.head}</h2>
                      <div className="cnt">{t.papers(g.items.length)}</div>
                    </div>
                    <div>
                      <div className="cards">
                        {(cut ? g.items.slice(0, 6) : g.items).map((p) => (
                          <Card key={p.id} p={p} onRead={read} onTag={toggleTag} tname={tname} known={known(p)} onStar={(v) => void patch(p.id, { starred: v })} />
                        ))}
                      </div>
                      {cut && <button className="pill more" onClick={() => setOpen({ ...open, [g.key]: true })}>{t.more(g.items.length - 6)}</button>}
                    </div>
                  </section>
                );
              })}
      </main>
    </div>
  );
}

function Card({ p, onRead, onTag, onStar, tname, known }: { p: Item; onRead: (id: string) => void; onTag: (id: string) => void; onStar: (v: boolean) => void; tname: (id: string) => string; known: string[] }) {
  const { t, prefs } = useApp();
  const status = LOCAL ? t.st[p.local?.readingStatus ?? ""] : undefined;
  return (
    <article className="card">
      <button className="fig" onClick={() => onRead(p.id)} aria-label={p.title}>
        {p.hero && p.figures ? <img loading="lazy" alt="" src={figUrl(p.id, p.hero)} /> : <span>{t.noFig}</span>}
      </button>
      {LOCAL ? (
        <button className="star" aria-pressed={p.starred} aria-label={`${t.star}: ${p.title}`} onClick={() => onStar(!p.starred)}><StarIcon /></button>
      ) : (
        p.starred && <span className="star" aria-label={t.starred} data-on="true"><StarIcon /></span>
      )}
      <div className="meta"><b>{p.venue}</b><span>{dateLabel(p.date)}</span>{status && <span>{status}</span>}</div>
      <h3><button onClick={() => onRead(p.id)}>{p.title}</button></h3>
      <p className="tl"><Inline text={tldrOf(p, prefs.lang)} /></p>
      <p className="au">{authorsShort(p.authors)}</p>
      <div className="chips">{known.map((x) => <button key={x} className="chip s" onClick={() => onTag(x)}>{tname(x)}</button>)}</div>
      <div className="lk">
        <button className="go" onClick={() => onRead(p.id)}>{t.details}</button>
        {linksOf(p, t).map((l) => <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>)}
      </div>
    </article>
  );
}
