/** Published site only: the owner signs in here once per browser to star papers and mark them read. */
import { useState } from "react";
import { Link } from "react-router";
import { useApp } from "./data";
import { marksRepo, tokenUrl } from "./marks";

export function Sync() {
  const { sync, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="wrap syncpage">
      <Link className="back" to="/">← All papers</Link>
      <h1>My marks</h1>
      {sync.signedIn ? (
        <>
          <p>This browser is signed in. Stars and read marks are saved to the private repository {marksRepo()} and reach your computer the next time Skim runs there.</p>
          <button className="act" onClick={() => { sync.signOut(); toast("Signed out in this browser"); }}>Sign out</button>
        </>
      ) : (
        <>
          <p>For the owner of this site. Sign in once per browser to star papers and mark them read. Reading needs no sign-in.</p>
          <ol>
            <li><a href={tokenUrl()} target="_blank" rel="noopener noreferrer">Create a token on GitHub</a>. The form is filled in already.</li>
            <li>Under Repository access, choose <b>Only select repositories</b> and pick <b>{marksRepo()}</b>.</li>
            <li>Press Generate token, copy it and paste it here.</li>
          </ol>
          <form onSubmit={async (e) => {
            e.preventDefault();
            const token = String(new FormData(e.currentTarget).get("password")).trim();
            if (!token) return;
            setBusy(true);
            setError("");
            try { await sync.signIn(token); toast("Signed in"); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
          }}>
            {/* a user name lets the browser's password manager keep the token, and offer it on your other devices */}
            <input type="text" name="username" autoComplete="username" value={marksRepo()} readOnly hidden />
            <label><span className="lab">Token</span><input className="in" type="password" name="password" autoComplete="current-password" placeholder="github_pat_…" /></label>
            {error && <p className="err" role="alert">{error}</p>}
            <button className="act" disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          </form>
        </>
      )}
    </div>
  );
}
