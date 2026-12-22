// Settings > Account and sign-in (rwr-set-account-privacy). Read-only: Authentik owns the sign-in, the session, MFA and the sign-out (the workbench
// README, "Sign-in (Authentik forward-auth)"), so this pane shows what the app knows about the person (name and role, from GET /workbench/auth/me)
// and says where the rest is done. It never shows another person's name: an answer about someone else (or a page with nobody on it) shows a sentence
// that names nobody. Nothing is written here, so there is nothing to lock; the one button is drawn disabled, with its reason beside it.
import { useCallback, useEffect, useRef, useState } from "react";
import { FailureCard, words } from "../../components/failure";
import { readAccount, type AccountRead } from "./account-data";

type Mode = { s: "loading" } | { s: "done"; r: AccountRead };

export const ACCOUNT_MOVED = "The signed-in person changed, so nothing is shown here. Try again.";
export const ACCOUNT_UNKNOWN = "Who is signed in could not be confirmed, so no name is shown.";
export const SIGN_IN_OFF_NOTE = "While workbench sign-in is not switched on, anyone who reaches the workbench is treated as you. The steps to switch it on are in the workbench README, under \u201CSign-in (Authentik forward-auth)\u201D.";
export const HEADER_NOTE = "Workbench sign-in is not switched on. Who you are is taken from a header set by whatever sits in front of the workbench, not from a sign-in.";
export const SESSIONS_WHY = "Your sign-ins are kept by Authentik, not by the workbench, so the workbench cannot list or end them. To sign out your other devices, end them in your Authentik account.";
export const SESSIONS_OFF = "There are no sessions to end: workbench sign-in is not switched on.";

export function Account({ subject, epoch }: { subject: string | null; epoch: () => number }) {
  const [mode, setMode] = useState<Mode>({ s: "loading" });
  const turn = useRef(0);
  const load = useCallback(() => {
    const mine = ++turn.current;
    const person = epoch();
    setMode({ s: "loading" });
    return readAccount(subject).then((r) => { if (mine === turn.current && person === epoch()) setMode({ s: "done", r }); });
  }, [subject, epoch]);
  useEffect(() => { void load(); return () => { turn.current++; }; }, [load]);

  if (mode.s === "loading") return <p className="meta" role="status" data-testid="account-loading">Reading your account...</p>;
  const r = mode.r;
  if (r.kind === "failed") {
    // every sentence is a literal (the failure card takes `words("...")` only: a service's text cannot reach it); R4: what happened, can you fix it, what happens next
    const retry = { retryLabel: words("Try again"), onRetry: load, fixable: false as const };
    return (
      <div data-testid="account-failed" data-code={r.code}>
        {r.code === "signed-out" ? (
          <FailureCard {...retry} what={words("You are not signed in any more, so your account could not be read.")} noFixLine={words("Not in Settings. Signing in is done at the sign-in page.")} next={words("Nothing was changed. Sign in again at the sign-in page, then open Settings.")} />
        ) : r.code === "refused" ? (
          <FailureCard {...retry} what={words("The server did not allow your account to be read.")} next={words("Nothing was changed. An admin can see why it was refused.")} />
        ) : r.code === "unreachable" ? (
          <FailureCard {...retry} what={words("The server could not be reached, so your account could not be read.")} next={words("Nothing was changed. Check your connection and try again.")} />
        ) : r.code === "unreadable" ? (
          <FailureCard {...retry} what={words("The server's answer about your account could not be understood.")} next={words("Nothing was changed. Try again; if it keeps failing, an admin can see why.")} />
        ) : r.code === "timeout" ? (
          <FailureCard {...retry} what={words("The server did not answer in time, so your account could not be read.")} next={words("Nothing was changed. Try again; the server may be busy.")} />
        ) : (
          <FailureCard {...retry} what={words("The server could not read your account.")} next={words("Nothing was changed. Try again; if it keeps failing, an admin can see why.")} />
        )}
      </div>
    );
  }
  if (r.kind === "other" || r.kind === "unknown") {
    return (
      <p className="meta" role="status" data-testid={r.kind === "other" ? "account-moved" : "account-unknown"}>
        {r.kind === "other" ? ACCOUNT_MOVED : ACCOUNT_UNKNOWN} <button type="button" onClick={() => void load()}>Try again</button>
      </p>
    );
  }
  const a = r.account;
  const off = a.state === "off";
  const who = a.state === "on" ? `${a.name} \u00B7 ${a.actingAs ? "you are acting as this person" : a.role}` : a.state === "out" ? "Not signed in" : "Nobody: sign-in is not switched on";
  const how = a.state === "on" || a.state === "out" ? "Authentik (single sign-on)" : "Not switched on";
  const reason = a.state === "on" ? SESSIONS_WHY : a.state === "out" ? "You are not signed in, so there are no sessions to show." : SESSIONS_OFF;
  return (
    <div data-testid="account">
      <div className="srow acct-row" data-testid="acct-who">
        <div className="s-main"><span className="s-label">Signed in as</span><p className="meta">Your identity on every private item.</p></div>
        <div className="s-side"><span className="acct-val" data-testid="acct-who-value">{who}</span></div>
      </div>
      <div className="srow acct-row" data-testid="acct-signin">
        <div className="s-main"><span className="s-label">Sign-in</span><p className="meta">{off ? "Not through a sign-in on this workbench." : "Authentik signs you in before a request reaches the workbench."}</p></div>
        <div className="s-side"><span className="acct-val" data-testid="acct-signin-value">{how}</span></div>
      </div>
      <div className="srow acct-row" data-testid="acct-sessions">
        <div className="s-main"><span className="s-label">Sessions</span><p className="meta" id="acct-sessions-why" data-testid="acct-sessions-why">{reason}</p></div>
        <div className="s-side"><button type="button" className="btn sm" disabled aria-describedby="acct-sessions-why" data-testid="acct-signout-others">Sign out other devices</button></div>
      </div>
      {off && <div className="note" data-testid="acct-off-note">{a.state === "off" && a.mode === "header" ? HEADER_NOTE : SIGN_IN_OFF_NOTE}</div>}
    </div>
  );
}
