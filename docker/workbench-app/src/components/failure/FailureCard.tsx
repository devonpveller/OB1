// rwr-fix-link: the shared R4 failure card. Every failure the app shows says WHAT HAPPENED and whether YOU CAN FIX IT:
//   fixable     -> "Yes", one or more fix links (to the exact setting, opened highlighted: see lib/fixlink.ts), Retry, Show details;
//   not fixable -> "No", "What happens next: ...", Retry (when there is one), Show details; never a fix link.
// The union below makes the second branch impossible to build with a fix link and the first impossible to build without one.
// A screen adopts it with:  <FailureCard what="..." fixable fixes={[{ label, to: settingsHref({ pane, row, from }) }]} onRetry={...} details={rawLog} />
// `what`, `next` and the labels are the APP's words. Anything a service wrote goes only in `details`, which is filtered by the allow-list
// in failure-data.ts (shown whole or left out and counted).
import { useRef, useState } from "react";
import "./failure.css";
import { Link } from "../../shell/Link";
import { isInAppPath } from "../../lib/fixlink";
import { plainText, safeDetails } from "./failure-data";

export type FixLink = { label: string; to: string };
type Base = {
  what: string; // what happened, in plain words
  onRetry?: () => void | boolean | Promise<unknown>; // returns false (or a promise that rejects / resolves false) when the retry could not start: the button unlocks
  retryLabel?: string; // default "Retry"
  details?: string | readonly string[]; // raw log lines: only allow-listed lines are shown
  next?: string; // fixable: what Retry does once fixed; not fixable: what happens next (required there)
  testid?: string;
};
export type FailureCardProps =
  | (Base & { fixable: true; fixes: readonly [FixLink, ...FixLink[]]; fixableNote?: string })
  | (Base & { fixable: false; next: string; fixes?: never; fixableNote?: string });

export function FailureCard(p: FailureCardProps) {
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const fired = useRef(false); // set synchronously: a second click in the same tick never reaches onRetry
  const det = p.details === undefined ? null : safeDetails(p.details);

  const retry = () => {
    if (fired.current || !p.onRetry) return;
    fired.current = true;
    setRetrying(true);
    const unlock = () => { fired.current = false; setRetrying(false); };
    try {
      const r = p.onRetry();
      if (r === false) unlock();
      else if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then((v) => { if (v === false) unlock(); }, unlock);
      // else (a handler that returns nothing): the parent moves on (the card is replaced); the button stays "Retrying..." until it does
    } catch { unlock(); }
  };

  const fixes = p.fixable ? p.fixes.filter((f) => isInAppPath(f.to)) : [];
  const yes = p.fixable;
  const testid = p.testid ?? "failure-card";
  return (
    <div className="fcard" data-testid={testid} data-fixable={yes ? "yes" : "no"} role="group" aria-label="Something went wrong">
      <p className="fc-line" data-testid="fc-what"><strong>What happened:</strong> {plainText(p.what)}</p>
      <p className="fc-line" data-testid="fc-fixable">
        <strong>Can you fix it?</strong> {plainText(p.fixableNote) || (yes ? "Yes, you can fix this in your settings." : "No. This is on the server, not in your settings.")}
      </p>
      {fixes.length > 0 && (
        <p className="fc-acts" data-testid="fc-fixes">
          {fixes.map((f) => <Link key={f.to + f.label} to={f.to} className="fc-fix">{plainText(f.label, 120)}</Link>)}
        </p>
      )}
      {!yes && <p className="fc-line" data-testid="fc-next"><strong data-testid="fc-next-label">What happens next:</strong> {plainText(p.next)}</p>}
      {yes && p.next && <p className="fc-line meta" data-testid="fc-after">{plainText(p.next)}</p>}
      <p className="fc-acts">
        {p.onRetry && (
          <button type="button" className="fc-retry" onClick={retry} disabled={retrying} aria-busy={retrying}>
            {retrying ? "Retrying..." : plainText(p.retryLabel, 40) || "Retry"}
          </button>
        )}
        {det && <button type="button" className="fc-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide details" : "Show details"}</button>}
      </p>
      {det && open && (
        <div className="fc-details" data-testid="fc-details">
          {det.lines.length > 0 && <pre>{det.lines.join("\n")}</pre>}
          {det.omitted > 0 && (
            <p className="meta">{det.omitted === 1 ? "1 line was" : `${det.omitted} lines were`} left out: it came from a service, not from the app, so it is not shown.</p>
          )}
          {det.lines.length === 0 && det.omitted === 0 && <p className="meta">There is nothing more to show.</p>}
        </div>
      )}
    </div>
  );
}
