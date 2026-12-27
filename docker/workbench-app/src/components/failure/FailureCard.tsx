// rwr-fix-link: the shared R4 failure card. Every failure the app shows says WHAT HAPPENED and whether YOU CAN FIX IT:
//   fixable     -> "Yes", one or more fix links (to the exact setting, opened highlighted: see lib/fixlink.ts), Retry, Show details;
//   not fixable -> "No", "What happens next: ...", Retry (when there is one), Show details; never a fix link.
// The union below makes the second branch impossible to build with a fix link and the first impossible to build without one.
// A screen adopts it with:  <FailureCard what="..." fixable fixes={[{ label, to: settingsHref({ pane, row, from }) }]} onRetry={...} details={rawLog} />
// `what`, `next` and the labels are the APP's words. Anything a service wrote goes only in `details`, which is filtered by the allow-list
// in failure-data.ts (shown whole or left out and counted).
import { useEffect, useId, useRef, useState } from "react";
import type { Words } from "./words";
import "./failure.css";
import { Link } from "../../shell/Link";
import { isInAppPath } from "../../lib/fixlink";
import { plainText, safeDetails } from "./failure-data";
import { focusIfFree } from "../../lib/focus";

export type FixLink = { label: Words; to: string };
type Base = {
  what: Words; // what happened, in the app's words (words("...") or a wordsTable lookup): a service's text does not type-check here
  onRetry?: () => Promise<unknown>; // the retry attempt; the button unlocks when it settles (resolve or reject) or after retryTimeoutMs
  retryTimeoutMs?: number; // default 30000: a retry that never settles unlocks, and the card says so
  retryLabel?: Words; // default "Retry"
  details?: string | readonly string[]; // raw log lines: the ONE door for service text; only allow-listed lines are shown
  next: Words; // fixable: what Retry does once fixed; not fixable: What happens next. Required: a fix link can fail to survive, then this is shown
  fixableNote?: Words;
  noFixLine?: Words; // not fixable only: the sentence after "Can you fix it?" when the default ("No. This is on the server, not in your settings.") would be untrue for this case; fixes still never show
  testid?: string;
};
export type FailureCardProps =
  | (Base & { fixable: true; fixes: readonly [FixLink, ...FixLink[]] })
  | (Base & { fixable: false; fixes?: never });

export const RETRY_TIMEOUT_MS = 30000;

export function FailureCard(p: FailureCardProps) {
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const fired = useRef(false); // set synchronously: a second click in the same tick never reaches onRetry
  const attempt = useRef(0); // an answer or timer from an earlier attempt never unlocks a later one
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const labelId = useId();
  const retryBtn = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false); // the button had the keyboard when it was pressed: it gets it back when it unlocks (a disabled button drops focus), unless the person has gone elsewhere
  const det = p.details === undefined ? null : safeDetails(p.details);
  useEffect(() => { if (!retrying && refocus.current) { refocus.current = false; focusIfFree(retryBtn.current); } }, [retrying]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); attempt.current++; }, []);

  const retry = () => {
    if (fired.current || !p.onRetry) return;
    fired.current = true;
    refocus.current = !!retryBtn.current && document.activeElement === retryBtn.current;
    const mine = ++attempt.current;
    setRetrying(true);
    setTimedOut(false);
    const unlock = (late: boolean) => {
      if (mine !== attempt.current) return;
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      fired.current = false;
      setRetrying(false);
      if (late) setTimedOut(true);
    };
    timer.current = setTimeout(() => unlock(true), p.retryTimeoutMs ?? RETRY_TIMEOUT_MS);
    try {
      Promise.resolve(p.onRetry()).then(() => unlock(false), () => unlock(false));
    } catch { unlock(false); }
  };

  // fixability comes from the links that SURVIVE the filter: the sentence and the link can never disagree
  const fixes = p.fixable ? p.fixes.filter((f) => isInAppPath(f.to)) : [];
  const yes = fixes.length > 0;
  const testid = p.testid ?? "failure-card";
  return (
    <div className="fcard" data-testid={testid} data-fixable={yes ? "yes" : "no"} role="group" aria-labelledby={labelId}>
      <p className="fc-line" data-testid="fc-what" id={labelId}><strong>What happened:</strong> {plainText(p.what)}</p>
      <p className="fc-line" data-testid="fc-fixable">
        <strong>Can you fix it?</strong> {(yes ? plainText(p.fixableNote) : "") || (yes ? "Yes, you can fix this in your settings." : (plainText(p.noFixLine) || "No. This is on the server, not in your settings."))}
      </p>
      {fixes.length > 0 && (
        <p className="fc-acts" data-testid="fc-fixes">
          {fixes.map((f) => <Link key={f.to + f.label} to={f.to} className="fc-fix">{plainText(f.label, 120)}</Link>)}
        </p>
      )}
      {!yes && <p className="fc-line" data-testid="fc-next"><strong data-testid="fc-next-label">What happens next:</strong> {plainText(p.next)}</p>}
      {yes && <p className="fc-line meta" data-testid="fc-after">{plainText(p.next)}</p>}
      <p className="fc-acts">
        {p.onRetry && (
          <button type="button" className="fc-retry" data-testid="fc-retry" ref={retryBtn} onClick={retry} disabled={retrying} aria-busy={retrying}>
            {retrying ? "Retrying..." : plainText(p.retryLabel, 40) || "Retry"}
          </button>
        )}
        {det && <button type="button" className="fc-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide details" : "Show details"}</button>}
      </p>
      {timedOut && <p className="fc-line meta" role="status" data-testid="fc-retry-note">The retry did not finish. Nothing more was changed; try again.</p>}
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
