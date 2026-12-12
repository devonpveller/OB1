// A failure the person can act on (R4, rwr-research-fid): what happened, whether THEY can fix it, and then either the way to fix it (with a link
// to the exact setting when it is one) or what happens next; always a Try again and a Show details. Used by Research and Start research.
// Nothing here is a person's text: the details are a status line and a reason code, never a question, a title or a document.
import { useState, type ReactNode } from "react";
import { Link } from "../../shell/Link";
import type { Details } from "./details";
import "./failure.css";

export type Fix = { text: string; link?: { to: string; label: string } };

export function Failure({ what, fix, next, onRetry, details, testid, className }:
  { what: ReactNode; fix: Fix | null; next?: string; onRetry?: () => void; details: Details; testid?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={"fail" + (className ? " " + className : "")} role="alert" data-testid={testid}>
      <p className="fail-what">{what}</p>
      <p className="fail-can">
        {fix ? <><strong>You can fix this.</strong> {fix.text}</> : <><strong>This is not something you can fix from here.</strong> {next}</>}
      </p>
      {fix?.link && <Link to={fix.link.to} className="btn sm fail-link">{fix.link.label}</Link>}
      <span className="fail-actions">
        {onRetry && <button type="button" className="btn sm" onClick={onRetry} data-testid={testid ? testid + "-retry" : undefined}>Try again</button>}
        <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide details" : "Show details"}</button>
      </span>
      {open && <pre className="fail-details" data-testid="fail-details">{details}</pre>}
    </div>
  );
}
