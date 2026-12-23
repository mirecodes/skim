import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { LOCAL, api, authorsShort, dateLabel, figUrl, galleryOrder, isRead, linksOf, tldrOf, useApp, type Item, type JobView } from "./data";
import { EYE, EYE_OFF,Header, Inline, READ, ReadIcon, SPARK, SearchIcon, Seg, SortIcon, StarIcon, Svg, TRASH, usePaperActions } from "./ui";

const plain = (s?: string) => (s ?? "").replace(/==(?:\w+):(.+?)==/g, "$1");
/** The Monday that starts a date's week, in local time. */
const weekOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
const SelectIcon = () => <Svg d="M4 4h16v16H4zM8 12l3 3 5-6" />;

export function Gallery() {
  const { index, failed, papers: active, prefs: S, setPrefs, t, star, canMark, queue, toast } = useApp();
  const papers = LOCAL && S.hidden ? (index?.papers ?? []).filter((p) => p.visibility !== "trashed") : active;
  const [q, setQ] = useState("");
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const pick = (id: string) => setPicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const stopPicking = () => { setPicking(false); setPicked([]); };
  const analyzePicked = async () => {
    try {
      await api("POST", "api/papers/bulk", { ids: picked, action: "analyze" });
      toast(t.queuedN(picked.length));
      stopPicking();
    } catch (e) {
      toast((e as Error).message || t.err);
    }
  };
  const { bulk, move } = usePaperActions();
  const allHidden = picked.length > 0 && picked.every((id) => papers.find((p) => p.id === id)?.visibility === "hidden");
  // Marks the picked papers read; when all of them already are, unread.
  const allRead = picked.length > 0 && picked.every((id) => isRead(papers.find((p) => p.id === id)));
  const readPicked = async () => {
    const before = new Map<string, string[]>(); // each earlier status -> its papers, for Undo
    for (const id of picked) {
      const p = papers.find((p) => p.id === id);
      const s = p?.local?.readingStatus ?? (isRead(p) ? "done" : "unset");
      before.set(s, [...(before.get(s) ?? []), id]);
    }
    if (!(await bulk(picked, "status", allRead ? "unset" : "done"))) return;
    toast(t.markedN(picked.length, !allRead), () => void (async () => { for (const [s, ids] of before) await bulk(ids, "status", s); })());
    stopPicking();
  };
  // New PDFs have no paper record until their analysis finishes; show them from the queue meanwhile.
  const pending = (queue?.jobs ?? []).filter((j) => j.kind === "analyze" && !j.paperId && j.state in t.jobState);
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
  const selTags = S.tags.filter((x) => tags.some((g) => g.id === x));

  const list = useMemo(() => {
    const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const r = inP.filter(
      (p) =>
        (!S.star || p.starred) &&
        (!canMark || !S.status || isRead(p) === (S.status === "read")) &&
        selTags.every((x) => known(p).includes(x)) &&
        w.every((x) => [p.title, p.authors.join(" "), p.venue, plain(p.tldr.en), plain(p.tldr.ko), known(p).map(tname).join(" "), p.links.arxiv].join(" ").toLowerCase().includes(x)),
    );
    return r.sort((a, b) => Number(b.starred) - Number(a.starred) || a.title.localeCompare(b.title)); // inside each year or tag: starred first, then A-Z
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inP, q, S.star, S.status, canMark, selTags.join(), tags]);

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
  } else if (S.view === "added") {
    // Newest week first; inside a week starred first, then the latest added.
    const now = weekOf(new Date()), last = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7);
    const name = (w: Date) => {
      if (+w === +now) return t.thisWeek;
      if (+w === +last) return t.lastWeek;
      const end = new Date(w.getFullYear(), w.getMonth(), w.getDate() + 6);
      return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: end.getFullYear() === now.getFullYear() ? undefined : "numeric" }).formatRange(w, end);
    };
    const weeks = new Map<number, Item[]>();
    for (const p of [...list].sort((a, b) => Number(b.starred) - Number(a.starred) || Date.parse(b.addedAt) - Date.parse(a.addedAt))) {
      const w = +weekOf(new Date(p.addedAt));
      weeks.set(w, [...(weeks.get(w) ?? []), p]);
    }
    for (const [w, items] of [...weeks].sort((a, b) => b[0] - a[0])) groups.push({ head: name(new Date(w)), items, key: "" });
  } else {
    const m = new Map<string, Item[]>();
    for (const p of list) {
      const y = (p.date ?? "").slice(0, 4) || t.noDate;
      if (!m.has(y)) m.set(y, []);
      m.get(y)!.push(p);
    }
    const byYear = ([a]: [string, Item[]], [b]: [string, Item[]]) => (a === t.noDate ? 1 : b === t.noDate ? -1 : b.localeCompare(a)); // newest first, no year last
    for (const [head, items] of [...m].sort(byYear)) groups.push({ head, items, key: "" });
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

  const toggleTag = (id: string) => setPrefs({ tags: selTags.includes(id) ? [] : [id] }); // one tag at a time; click it again to clear
  const none = (a: string, b: string) => <div className="none"><b>{a}</b>{b}</div>;
  const read = (id: string) => nav(`/read/${id}`);

  return (
    <div className="wrap">
      <Header>
        {[{ id: "all", name: t.all }, ...projects].map((p) => (
          <button key={p.id} aria-pressed={p.id === proj} onClick={() => setPrefs({ proj: p.id })}>{p.name}</button>
        ))}
      </Header>
      <div className="hero">
        <h1>{t.title}</h1>
      </div>
      <div className="tools">
        <label className="find"><SearchIcon /><input type="search" placeholder={t.find} aria-label={t.find} value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <div className="ctl">
          <button className="ib star-f" aria-pressed={S.star} title={t.starred} aria-label={t.starred} onClick={() => setPrefs({ star: !S.star })}>
            <StarIcon /><span>{inP.filter((p) => p.starred).length}</span>
          </button>
          {LOCAL && <button className="ib all-f" aria-pressed={S.hidden} title={t.showAllHint} onClick={() => setPrefs({ hidden: !S.hidden })}><Svg d={EYE} /><span>{t.showAll}</span></button>}
          {canMark && <Seg label={t.readFilter} icon={<ReadIcon />} value={S.status} options={t.reads} onChange={(status) => setPrefs({ status })} />}
          <Seg label={t.groupBy} icon={<SortIcon />} value={S.view} options={t.groups} onChange={(view) => setPrefs({ view })} />
          {canMark && <button className="ib" aria-pressed={picking} onClick={() => (picking ? stopPicking() : setPicking(true))}><SelectIcon /><span>{t.select}</span></button>}
        </div>
      </div>
      <div className="tagrow">
        {tagCounts.map((g) => (
          <button key={g.id} className="tg" aria-pressed={selTags.includes(g.id)} onClick={() => toggleTag(g.id)}>{g.name} <small>{g.n}</small></button>
        ))}
        {LOCAL && <Link className="textb" to="/manage/tags">{t.editTags}</Link>}
      </div>
      <div className="bar"><span aria-live="polite">{loaded ? t.papers(list.length) : ""}</span></div>
      <main>
        {loaded && pending.length > 0 && !q.trim() && !S.star && !selTags.length && (
          <section className="day">
            <div>
              <h2 className="tag">{t.processing}</h2>
              <div className="cnt">{t.papers(pending.length)}</div>
            </div>
            <div className="cards">{pending.map((j) => <PendingCard key={j.id} j={j} />)}</div>
          </section>
        )}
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
                          <Card key={p.id} p={p} onRead={picking ? pick : read} picked={picking ? picked.includes(p.id) : undefined} onTag={toggleTag} tname={tname} known={known(p)} onStar={(v) => star(p.id, v)} />
                        ))}
                      </div>
                      {cut && <button className="textb more" onClick={() => setOpen({ ...open, [g.key]: true })}>{t.more(g.items.length - 6)}</button>}
                    </div>
                  </section>
                );
              })}
      </main>
      {picking && (
        <div className="pickbar" role="region" aria-label={t.select}>
          <span>{t.selected(picked.length)}</span>
          {LOCAL && <button className="act" disabled={!picked.length} onClick={() => void analyzePicked()}><Svg d={SPARK} />{t.analyze}</button>}
          <button className="act" disabled={!picked.length} onClick={() => void readPicked()}><Svg d={READ} />{allRead ? t.reads.unread : t.reads.read}</button>
          {LOCAL && <button className="act" disabled={!picked.length} onClick={() => void move(picked, allHidden ? "unhide" : "hide", stopPicking)}><Svg d={allHidden ? EYE : EYE_OFF} />{allHidden ? t.unhide : t.hide}</button>}
          {LOCAL && <button className="act bad" disabled={!picked.length} onClick={() => void move(picked, "trash", stopPicking)}><Svg d={TRASH} />{t.del}</button>}
          <button className="act" onClick={stopPicking}>{t.cancel}</button>
        </div>
      )}
    </div>
  );
}

function PendingCard({ j }: { j: JobView }) {
  const { t } = useApp();
  const name = (j.pdf ?? "").replace(/\.pdf$/i, "");
  return (
    <article className="card raw">
      <Link className="fig" to="/manage/queue" aria-label={name}><span>{t.jobState[j.state]}</span></Link>
      <div className="meta"><b>{t.jobState[j.state]}</b>{j.state === "running" && j.stage && <span>{j.stage}</span>}</div>
      <h3>{name}</h3>
    </article>
  );
}

function Card({ p, onRead, onTag, onStar, tname, known, picked }: { p: Item; onRead: (id: string) => void; onTag: (id: string) => void; onStar: (v: boolean) => void; tname: (id: string) => string; known: string[]; picked?: boolean }) {
  const { t, prefs, canMark } = useApp();
  const done = isRead(p);
  const status = LOCAL && !done ? t.st[p.local?.readingStatus ?? ""] : undefined; // read papers carry the badge instead
  const cls = ["card", !p.digests.en && "raw", p.starred && "starred", done && "read", picked && "picked"].filter(Boolean).join(" ");
  return (
    <article className={cls} title={p.digests.en ? undefined : t.noDigest}>
      {picked !== undefined && <input type="checkbox" className="pick" checked={picked} onChange={() => onRead(p.id)} aria-label={`${t.select}: ${p.title}`} />}
      <button className="fig" onClick={() => onRead(p.id)} aria-label={p.title}>
        {p.hero && p.figures ? <img loading="lazy" alt="" src={figUrl(p.id, p.hero)} /> : <span>{t.noFig}</span>}
      </button>
      {canMark ? (
        <button className="star" aria-pressed={p.starred} aria-label={`${t.star}: ${p.title}`} onClick={() => onStar(!p.starred)}><StarIcon /></button>
      ) : (
        p.starred && <span className="star" aria-label={t.starred} data-on="true"><StarIcon /></span>
      )}
      <div className="meta"><b>{p.venue}</b><span>{dateLabel(p.date)}</span>{status && <span>{status}</span>}{p.visibility === "hidden" && <span className="hid"><Svg d={EYE_OFF} />{t.hidden}</span>}</div>
      <h3><button onClick={() => onRead(p.id)}>{done && <svg className="badge" viewBox="0 0 24 24" role="img" aria-label={t.reads.read}><circle cx="12" cy="12" r="11" /><path d="M6.8 12.4l3.5 3.5 7-7.4" /></svg>}{p.title}</button></h3>
      <p className="tl"><Inline text={tldrOf(p, prefs.lang)} marks={["new", "result"]} /></p>
      <p className="au">{authorsShort(p.authors)}</p>
      <div className="chips">{known.map((x) => <button key={x} className="chip s" onClick={() => onTag(x)}>{tname(x)}</button>)}</div>
      <div className="lk">
        <button className="go" onClick={() => onRead(p.id)}>{t.details}</button>
        {linksOf(p, t).map((l) => <a key={l.key} href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>)}
      </div>
    </article>
  );
}
