import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Digest, Library, Paper, PublishedEntry } from "../../../packages/schema/schema";
import { T, type Lang, type Strings } from "./i18n";
import { useMarks, type MarksSync } from "./marks";
import { store } from "./store";

export const LOCAL = __LOCAL__;

/** One paper as the app sees it, in both builds. Local-only fields are optional. */
export type Item = PublishedEntry & {
  rev?: string;
  visibility?: Paper["visibility"];
  trashedAt?: string | null;
  local?: Paper["local"];
  /** Published site, signed in: the owner's own read mark. */
  read?: boolean;
};

type Index = { mode: string; library: Library; papers: Item[]; errors?: string[] };

export type Prefs = {
  lang: Lang;
  proj: string;
  view: "time" | "tag" | "added";
  status: "" | "read" | "unread";
  star: boolean;
  /** Gallery: list hidden papers too. */
  hidden: boolean;
  tags: string[];
  skim: boolean;
  font: number;
  theme: "auto" | "light" | "dark";
};
const DEFAULT_PREFS: Prefs = { lang: "en", proj: "all", view: "time", status: "", star: false, hidden: false, tags: [], skim: false, font: 17, theme: "auto" };

export async function api<R = unknown>(method: string, url: string, body?: unknown): Promise<R> {
  const isForm = body instanceof FormData;
  const res = await fetch(url, {
    method,
    headers: { "X-Skim": "1", ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
    body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return data as R;
}

export const figUrl = (id: string, file: string) => `data/papers/${id}/figures/${encodeURIComponent(file)}`;
export async function loadDigest(id: string, lang: "en" | "ko"): Promise<Digest | null> {
  const res = await fetch(`data/papers/${id}/digest.${lang}.json`, { cache: "no-cache" });
  return res.ok ? ((await res.json()) as Digest) : null;
}

type Toast = { msg: string; undo?: () => void } | null;
type Ctx = {
  index: Index | null;
  failed: boolean;
  papers: Item[]; // active only
  reload: () => Promise<void>;
  prefs: Prefs;
  setPrefs: (p: Partial<Prefs>) => void;
  t: Strings;
  toast: (msg: string, undo?: () => void) => void;
  queue: QueueSnapshot | null;
  patch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  /** Published site: the owner's marks. */
  sync: MarksSync;
  /** May this browser star papers and mark them read? The local app always; the site once signed in. */
  canMark: boolean;
  star: (id: string, on: boolean) => void;
};

export type JobView = {
  id: string; kind: string; pdf: string | null; paperId: string | null; state: string; stage: string | null;
  question: { kind: string; paperId: string; text: string } | null; result: string | null;
  issues: { level: string; where: string; message: string }[]; error: string | null; log: string[];
  usage: { inputTokens: number; outputTokens: number; costUsd: number }; createdAt: string; updatedAt: string;
};
export type QueueSnapshot = { paused: boolean; pauseReason: string | null; totalCostUsd: number; jobs: JobView[] };

const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ children }: { children: ReactNode }) {
  const [loaded, setIndex] = useState<Index | null>(null);
  const [failed, setFailed] = useState(false);
  const [prefs, setPrefsState] = useState<Prefs>(() => {
    const p = { ...DEFAULT_PREFS, ...store.get<Partial<Prefs>>("skim:prefs", {}) };
    return ["", "read", "unread"].includes(p.status) ? p : { ...p, status: "" }; // older versions stored per-status values
  });
  const [toastState, setToast] = useState<Toast>(null);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const timer = useRef<number>(0);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("data/index.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(String(res.status));
      const ix = (await res.json()) as Index;
      setIndex({ ...ix, papers: ix.papers.map((p) => ({ ...p, figures: p.figures ?? true })) }); // local data always has its figures
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  const toast = useCallback((msg: string, undo?: () => void) => {
    setToast({ msg, undo });
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), undo ? 9000 : 3500);
  }, []);

  const sync = useMarks(toast);
  const canMark = LOCAL || sync.signedIn;
  const index = useMemo(
    () => (LOCAL || !loaded || !sync.signedIn ? loaded : { ...loaded, papers: loaded.papers.map((p) => ({ ...p, starred: sync.marks[p.id]?.star ?? p.starred, read: !!sync.marks[p.id]?.read })) }),
    [loaded, sync.signedIn, sync.marks],
  );

  const setPrefs = useCallback((p: Partial<Prefs>) => {
    setPrefsState((old) => {
      const next = { ...old, ...p };
      store.set("skim:prefs", next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (prefs.theme === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = prefs.theme;
  }, [prefs.theme]);

  useEffect(() => {
    void reload();
    if (!LOCAL) return;
    const es = new EventSource("api/events");
    es.addEventListener("library", () => void reload());
    es.addEventListener("queue", (e) => setQueue(JSON.parse((e as MessageEvent).data)));
    es.addEventListener("notice", (e) => toast(JSON.parse((e as MessageEvent).data)));
    return () => es.close();
  }, [reload, toast]);

  const t = T;

  const patch = useCallback(
    async (id: string, p: Record<string, unknown>) => {
      const cur = index?.papers.find((x) => x.id === id);
      // optimistic, then the server is the truth
      setIndex((ix) => ix && { ...ix, papers: ix.papers.map((x) => (x.id === id ? ({ ...x, ...p } as Item) : x)) });
      try {
        await api("PATCH", `api/papers/${id}`, { rev: cur?.rev, patch: p });
      } catch (e) {
        toast((e as Error).message || T.err);
      }
      await reload();
    },
    [index, reload, toast],
  );

  const star = (id: string, on: boolean) => (LOCAL ? void patch(id, { starred: on }) : sync.set({ [id]: { star: on } }));

  const papers = useMemo(() => (index?.papers ?? []).filter((p) => (p.visibility ?? "active") === "active"), [index]);

  return (
    <AppCtx.Provider value={{ index, failed, papers, reload, prefs, setPrefs, t, toast, queue, patch, sync, canMark, star }}>
      {children}
      {toastState && (
        <div className="toast" role="status">
          {toastState.msg}
          {toastState.undo && (
            <button
              onClick={() => {
                toastState.undo?.();
                setToast(null);
              }}
            >
              {t.undo}
            </button>
          )}
        </div>
      )}
    </AppCtx.Provider>
  );
}

/* ---------- small helpers shared by the screens ---------- */

export const authorsShort = (a: string[]) => (a.length > 3 ? `${a.slice(0, 3).join(", ")} et al.` : a.join(", "));
/** Reading status is never published: the site knows it only in a browser where the owner signed in. */
export const isRead = (p?: Item) => (LOCAL ? p?.local?.readingStatus === "done" : !!p?.read);
export const dateLabel =(d: string | null) => (d ?? "").replace("-", ".");
export const tldrOf = (p: Item, lang: Lang) => (lang === "ko" && p.tldr.ko) || p.tldr.en;

export type LinkOut = { key: string; href: string; label: string };
export function linksOf(p: Item, t: Strings): LinkOut[] {
  const l = p.links;
  const safe = (u?: string) => (u && /^https:\/\//.test(u) ? u : null);
  const out: LinkOut[] = [];
  if (l.arxiv) {
    out.push({ key: "arxiv", href: `https://arxiv.org/abs/${encodeURIComponent(l.arxiv).replace("%2F", "/")}`, label: "arXiv" });
    out.push({ key: "pdf", href: `https://arxiv.org/pdf/${encodeURIComponent(l.arxiv).replace("%2F", "/")}`, label: "PDF" });
  }
  const named: [keyof typeof l, string][] = [["project", t.proj], ["code", t.code], ["video", t.video], ["data", t.data]];
  for (const [k, label] of named) {
    const h = safe(l[k]);
    if (h) out.push({ key: k, href: h, label });
  }
  if (l.doi) out.push({ key: "doi", href: `https://doi.org/${encodeURI(l.doi)}`, label: "DOI" });
  return out;
}

/** The order the gallery showed, for previous/next in the reader. */
export const galleryOrder = {
  set: (ids: string[]) => {
    try { sessionStorage.setItem("skim:order", JSON.stringify(ids)); } catch {}
  },
  get: (): string[] => {
    try { return JSON.parse(sessionStorage.getItem("skim:order") ?? "[]"); } catch { return []; }
  },
};
