/**
 * Star and read marks on the published site. The site itself is static, so the marks live in marks.json in a private
 * repository of the same owner, named <site>-marks. Only a browser that holds the owner's token can read or change it;
 * everyone else sees the plain site. The local app merges the same file (apps/server/src/marks.ts).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { Marks } from "../../../packages/schema/schema";
import { store } from "./store";

const KEY = { token: "skim:marks-token", marks: "skim:marks", pending: "skim:marks-pending" };

/** https://user.github.io/skim/ -> user/skim-marks */
export const marksRepo = () => `${location.hostname.split(".")[0]}/${location.pathname.split("/")[1]}-marks`;
/** GitHub's token form, filled in except for the choice of repository. */
export const tokenUrl = () => `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({ name: "Skim marks", description: `Star and read marks in ${marksRepo()}`, expires_in: "366", contents: "write" })}`;

export class MarksError extends Error {
  constructor(readonly status: number) {
    super(
      status === 401 ? "GitHub does not accept this token. It may have expired: sign in again under Settings."
      : status === 403 ? "This token may read but not write. Give it Contents: Read and write."
      : status === 404 ? `This token cannot open ${marksRepo()}. Choose that repository when creating the token.`
      : `GitHub answered ${status}. Your marks are kept here and sent later.`,
    );
  }
}

async function call(token: string, init: RequestInit = {}) {
  const res = await fetch(`https://api.github.com/repos/${marksRepo()}/contents/marks.json`, {
    ...init,
    cache: "no-store", // GitHub lets browsers reuse an answer for a minute, which would bring back old marks
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}` },
  });
  if (res.status === 409) return null; // someone else saved in between
  if (!res.ok) throw new MarksError(res.status);
  return (await res.json()) as { content: string; sha: string };
}
async function read(token: string) {
  const f = (await call(token))!;
  return { marks: JSON.parse(atob(f.content.replace(/\s/g, ""))) as Marks, sha: f.sha };
}
const write = async (token: string, marks: Marks, sha: string) =>
  !!(await call(token, { method: "PUT", body: JSON.stringify({ message: "Update marks", content: btoa(JSON.stringify(marks, null, 1)), sha }) })); // ids are ASCII

const apply = (base: Marks, changes: Marks): Marks => {
  const out = { ...base };
  for (const [id, c] of Object.entries(changes)) out[id] = { ...out[id], ...c };
  return out;
};

export type MarksSync = {
  signedIn: boolean;
  marks: Marks;
  set: (changes: Marks) => void;
  /** Throws MarksError when the token does not work. */
  signIn: (token: string) => Promise<void>;
  signOut: () => void;
};

export function useMarks(onError: (message: string) => void): MarksSync {
  const [token, setToken] = useState(() => store.get<string | null>(KEY.token, null));
  const [marks, setMarks] = useState<Marks>(() => store.get(KEY.marks, {}));
  const pending = useRef<Marks>(store.get(KEY.pending, {})); // changes not on GitHub yet; they survive a closed tab
  const busy = useRef(false);
  const timer = useRef(0);

  const shown = useRef(marks);
  const show = useCallback((m: Marks) => { shown.current = m; store.set(KEY.marks, m); setMarks(m); }, []);
  const keep = useCallback((m: Marks) => { pending.current = m; store.set(KEY.pending, m); }, []);

  const sync = useCallback(async () => {
    if (!token || busy.current) return;
    busy.current = true;
    try {
      for (let tries = 0; tries < 4; tries++) {
        const { marks: remote, sha } = await read(token);
        const sent = pending.current;
        const next = apply(remote, sent);
        if (JSON.stringify(next) !== JSON.stringify(remote) && !(await write(token, next, sha))) continue; // read again, then add ours
        keep(Object.fromEntries(Object.entries(pending.current).filter(([id, c]) => sent[id] !== c))); // only what changed meanwhile
        show(apply(next, pending.current));
        break;
      }
    } catch (e) {
      if (e instanceof MarksError && e.status === 401) { store.set(KEY.token, null); setToken(null); } // the pending marks stay
      if (e instanceof MarksError) onError(e.message); // offline: say nothing, the next visit sends them
    } finally {
      busy.current = false;
    }
  }, [token, keep, show, onError]);

  // On opening the page, on coming back to it, and on going online again.
  useEffect(() => {
    void sync();
    const back = () => document.visibilityState === "visible" && void sync();
    document.addEventListener("visibilitychange", back);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("online", back);
    };
  }, [sync]);

  const set = useCallback((changes: Marks) => {
    keep(apply(pending.current, changes));
    show(apply(shown.current, changes));
    const later = () => {
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => (busy.current ? later() : void sync()), 1200); // several taps make one commit
    };
    later();
  }, [keep, show, sync]);

  const signIn = useCallback(async (value: string) => {
    const { marks: remote } = await read(value);
    show(apply(remote, pending.current));
    store.set(KEY.token, value);
    setToken(value);
  }, [show]);

  const signOut = useCallback(() => {
    for (const k of Object.values(KEY)) localStorage.removeItem(k);
    pending.current = shown.current = {};
    setMarks({});
    setToken(null);
  }, []);

  return { signedIn: !!token, marks, set, signIn, signOut };
}
