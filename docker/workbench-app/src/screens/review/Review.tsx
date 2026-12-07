// The Review screen (rwr-doc-review, screen 13): look over a proposed change to a document part by part, decide each part, and merge what
// was accepted as a NEW version of the document.
//   /documents/d/:ref/review        the document's proposed changes (open, then closed) and "Compare two versions"
//   /documents/d/:ref/review/:id    one change: where it came from, its parts with Accept / Reject / Comment, what merging does
// Rules this screen keeps:
//   - Merge is enabled only when the SERVER says so (merge.can_merge); while it is not, the server's own reasons are shown beside the
//     button. The screen never decides that itself: a part is "decided or commented", the count comes from the server's read;
//   - nothing is merged without the person pressing Merge; a merge never guesses (a part that no longer fits is refused, nothing is written);
//   - Discard is a two-step question keyed to this change; while it is open Merge waits;
//   - every write re-reads who is signed in first (ifSamePerson) and runs only for the person who opened the change; the screen is keyed
//     by the person and the address, so another person (or another change) starts from nothing: no draft, no open question, no message;
//   - a refusal for another person's change reads exactly like a missing one (one fixed sentence); nothing is written to the browser
//     (no storage, no cache, no title in the page title): the lists, drafts and comparison live in this component only.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ScreenProps } from "../../routes";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { ago, docHref, NOT_FOUND, problem, resolveRef } from "../documents/docs-data";
import { isSamePerson } from "../document-editor/editor-data";
import { diffLines, DIFF_LINES, historyProblem, readCompare, readVersions, whatChanged, type Compare, type VersionRow } from "../document-editor/history-data";
import {
  COMMENT_MAX, decideAll, decidePart, discardChange, mergeChange, nextVersion, NO_CHANGE, originText, plural, readChange, readChanges, reviewProblem,
  summaryText, type Change, type Decision, type Listing, type Merged, type Part, type Summary,
} from "./review-data";
import "./review.css";

const reviewHref = (ref: string, id?: string) => `${docHref(ref)}/review${id ? "/" + encodeURIComponent(id) : ""}`;
const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this change. Nothing was sent.";
// The server keeps each line WITH its terminator (changes_hunks.ts toLines, a part's text is its lines joined with ""): "a\nb\n" is two lines,
// not three. One trailing terminator ends the last line; it does not start an empty one.
export const linesOf = (t: string) => {
  if (t === "") return [];
  const l = t.split("\n");
  if (l[l.length - 1] === "") l.pop();
  return l;
};
const changeNumber = (): number | null => {
  const v = new URLSearchParams(window.location.search).get("change");
  return v !== null && /^[1-9][0-9]{0,5}$/.test(v) ? Number(v) : null;
};

export function Review({ params, subject }: ScreenProps) {
  const docRef = params.ref ?? "";
  const id = params.id ?? "";
  if (!subject) return <section className="screen rev" data-testid="review"><h1>Review</h1><p className="meta" role="status">Checking who you are...</p></section>;
  // keyed by the person and the address: another person, document or change starts from nothing
  // /review?change=<n>: the n-th OPEN change of the document counted from the oldest (1 = oldest, as History's row link builds it), so a
  // link never carries a change id; /review/<id> keeps working
  const n = id ? null : changeNumber();
  if (n !== null) return <ChangeByNumber key={subject + "\u0000" + docRef + "\u0000#" + n} docRef={docRef} n={n} subject={subject} />;
  return id
    ? <ChangeView key={subject + "\u0000" + docRef + "\u0000" + id} docRef={docRef} id={id} subject={subject} />
    : <ChangeList key={subject + "\u0000" + docRef} docRef={docRef} subject={subject} />;
}

function ChangeByNumber({ docRef, n, subject }: { docRef: string; n: number; subject: string }) {
  const [s, setS] = useState<{ k: "loading" } | { k: "gone"; text: string } | { k: "failed" } | { k: "ready"; id: string }>({ k: "loading" });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let on = true;
    setS({ k: "loading" });
    (async () => {
      try {
        const st = await resolveRef(docRef);
        if (!on) return;
        if (!st.listed) { setS({ k: "gone", text: NOT_FOUND }); return; }
        const open = (await readChanges(st.path, "open")).changes.filter((c) => c.state === "open"); // newest first (state=open: closed ones cannot push an open one past the cap)
        if (!on) return;
        const hit = open[open.length - n];
        setS(hit ? { k: "ready", id: hit.id } : { k: "gone", text: NO_CHANGE });
      } catch (e) {
        if (!on) return;
        setS(problem(e, "") === NOT_FOUND ? { k: "gone", text: NOT_FOUND } : { k: "failed" });
      }
    })();
    return () => { on = false; };
  }, [docRef, n, subject, again]);
  if (s.k === "ready") return <ChangeView key={s.id} docRef={docRef} id={s.id} subject={subject} />;
  return (
    <section className="screen rev" data-testid="review">
      <h1>Review</h1>
      {s.k === "loading" && <p className="meta" role="status">Loading...</p>}
      {s.k === "gone" && <><p data-testid="rev-gone">{s.text}</p><Link to={docHref(docRef)}>Back to the document</Link></>}
      {s.k === "failed" && <p className="docs-err" role="alert" data-testid="rev-failed">Could not read this change. Nothing was changed. <button type="button" onClick={() => setAgain(again + 1)}>Try again</button></p>}
    </section>
  );
}

// ────────────────────────────────────────────── the list ──────────────────────────────────────────────
type ListView =
  | { s: "loading" } | { s: "gone" } | { s: "failed" }
  | { s: "ready"; path: string; listing: Listing | null; failed: boolean };

function ChangeList({ docRef, subject }: { docRef: string; subject: string }) {
  const [view, setView] = useState<ListView>({ s: "loading" });
  const [now] = useState(() => Date.now());
  const alive = useRef(true);
  const gen = useRef(0);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setView({ s: "loading" });
    try {
      const st = await resolveRef(docRef);
      if (!alive.current || mine !== gen.current) return;
      if (!st.listed) { setView({ s: "gone" }); return; }
      let listing: Listing | null = null;
      let failed = false;
      try { listing = await readChanges(st.path); } catch { failed = true; }
      if (!alive.current || mine !== gen.current) return;
      setView({ s: "ready", path: st.path, listing, failed });
    } catch (e) {
      if (!alive.current || mine !== gen.current) return;
      setView(problem(e, "") === NOT_FOUND ? { s: "gone" } : { s: "failed" });
    }
  }, [docRef]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; }; }, [load, subject]);

  const back = <Link to={docHref(docRef)} className="btn" data-testid="rev-back">Back to the document</Link>;
  if (view.s === "loading") return <section className="screen rev" data-testid="review"><h1>Review</h1><p className="meta" role="status">Loading...</p></section>;
  if (view.s === "gone") {
    return (
      <section className="screen rev" data-testid="review">
        <h1>Review</h1>
        <p data-testid="rev-gone">{NOT_FOUND}</p>
        <Link to="/documents">Back to Documents</Link>
      </section>
    );
  }
  if (view.s === "failed") {
    return (
      <section className="screen rev" data-testid="review">
        <h1>Review</h1>
        <p className="docs-err" role="alert" data-testid="rev-failed">Could not open this document. Nothing was changed. <button type="button" onClick={() => void load()}>Try again</button></p>
        <Link to="/documents">Back to Documents</Link>
      </section>
    );
  }
  const all = view.listing?.changes ?? [];
  const open = all.filter((c) => c.state === "open");
  const closed = all.filter((c) => c.state !== "open");
  return (
    <section className="screen rev" data-testid="review">
      <div className="rev-head"><h1>Review proposed changes</h1>{back}</div>
      {view.failed && <p className="docs-err" role="alert" data-testid="rev-failed">Could not read the proposed changes. Nothing was changed. <button type="button" onClick={() => void load()}>Try again</button></p>}
      {view.listing && (
        <>
          <section aria-labelledby="rev-h-open" className="card rev-sec">
            <h2 id="rev-h-open" className="rev-h">Waiting for you <span className="meta" data-testid="rev-open-count">{plural(view.listing.counts.open, "proposed change", "proposed changes")}</span></h2>
            {open.length === 0 ? <p className="meta" data-testid="rev-none">Nothing is waiting for your review on this document.</p> : <ChangeRows rows={open} docRef={docRef} now={now} id="rev-list" />}
          </section>
          {closed.length > 0 && (
            <section aria-labelledby="rev-h-closed" className="card rev-sec">
              <h2 id="rev-h-closed" className="rev-h">Closed</h2>
              <ChangeRows rows={closed} docRef={docRef} now={now} id="rev-closed" />
            </section>
          )}
        </>
      )}
      <Compare key={view.path} path={view.path} />
    </section>
  );
}

function ChangeRows({ rows, docRef, now, id }: { rows: Summary[]; docRef: string; now: number; id: string }) {
  return (
    <ul className="rev-list" data-testid={id}>
      {rows.map((c) => (
        <li key={c.id} className="rev-row" data-testid={"rev-row-" + c.id}>
          <div className="rev-line">
            <Link to={reviewHref(docRef, c.id)} className="rev-title" data-testid={"rev-open-" + c.id}>{c.title || "Untitled change"}</Link>
            <StatePill c={c} />
          </div>
          <p className="meta">{originText(c.origin)} {ago(c.createdAt, now)}</p>
          <p className="meta">{summaryText(c.parts)}</p>
          {c.state === "open" && c.movedOn && <p className="meta" data-testid="rev-moved">Written against v{c.base ?? "?"}; the document is now v{c.recheckedAgainst ?? "?"}, so each part is re-checked against it.</p>}
          {c.state === "open" && c.overlaps > 0 && <p className="meta" data-testid="rev-overlap-note">Overlaps {plural(c.overlaps, "other open change", "other open changes")}.</p>}
        </li>
      ))}
    </ul>
  );
}

function StatePill({ c }: { c: Summary }) {
  return <span className={"pill " + (c.state === "open" ? "run" : "")} data-testid="rev-state">{c.state === "merged" ? `merged as v${c.mergedVersion ?? "?"}` : c.state}</span>;
}

// ──────────────────────────────────────── compare two versions ────────────────────────────────────────
// Read-only: two saved versions of the document side by side as one list of changed lines. Nothing is written.
function Compare({ path }: { path: string }) {
  const uid = useId();
  const [rows, setRows] = useState<VersionRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [from, setFrom] = useState<number | null>(null);
  const [to, setTo] = useState<number | null>(null);
  const [cmp, setCmp] = useState<{ from: number; to: number; c: Compare } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [now] = useState(() => Date.now());
  const alive = useRef(true);
  const gen = useRef(0);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const p = await readVersions(path);
      if (!alive.current) return;
      setRows(p.versions);
      const cur = p.versions[0]?.version ?? null;
      setTo(cur); setFrom(p.versions[1]?.version ?? cur);
    } catch { if (alive.current) setFailed(true); }
  }, [path]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; }; }, [load]);

  const run = async () => {
    if (from == null || to == null || busy) return;
    const mine = ++gen.current;
    setBusy(true); setErr(""); setCmp(null);
    try {
      const c = await readCompare(path, from, to);
      if (alive.current && mine === gen.current) setCmp({ from, to, c });
    } catch (e) { if (alive.current && mine === gen.current) setErr(historyProblem(e, "compare")); }
    finally { if (alive.current && mine === gen.current) setBusy(false); }
  };
  const pick = (set: (n: number) => void) => (n: number) => { gen.current++; setBusy(false); setCmp(null); setErr(""); set(n); };

  const group = (legend: string, name: string, value: number | null, set: (n: number) => void) => (
    <fieldset className="rev-pick">
      <legend>{legend}</legend>
      {(rows ?? []).map((v) => (
        <label key={v.version} className="rev-opt">
          <input type="radio" name={uid + name} checked={value === v.version} onChange={() => pick(set)(v.version)} data-testid={`rev-cmp-${name}-${v.version}`} />
          <span><strong>v{v.version}</strong> {whatChanged(v.message, v.version)} <span className="meta">{ago(v.saved_at, now) || "earlier"}</span></span>
        </label>
      ))}
    </fieldset>
  );
  const lines = cmp ? diffLines(cmp.c.diff).filter((l) => l.kind !== "hunk") : [];
  return (
    <section aria-labelledby={uid + "h"} className="card rev-sec" data-testid="rev-compare">
      <h2 id={uid + "h"} className="rev-h">Compare two versions</h2>
      {failed && <p className="docs-err" role="alert" data-testid="rev-cmp-failed">Could not read the versions. <button type="button" onClick={() => void load()}>Try again</button></p>}
      {!failed && rows === null && <p className="meta" role="status">Loading the versions...</p>}
      {rows && rows.length < 2 && <p className="meta" data-testid="rev-cmp-few">This document has only one version, so there is nothing to compare yet.</p>}
      {rows && rows.length >= 2 && (
        <>
          <div className="rev-picks">{group("From", "from", from, (n) => setFrom(n))}{group("To", "to", to, (n) => setTo(n))}</div>
          <div className="rev-acts">
            <button type="button" className="btn sm pri" data-testid="rev-cmp-run" disabled={busy || from == null || to == null} onClick={() => void run()}>{busy ? "Reading..." : "Compare"}</button>
          </div>
        </>
      )}
      {err && <p className="docs-err" role="alert" data-testid="rev-cmp-err">{err}</p>}
      {cmp && cmp.c.identical && <p data-testid="rev-cmp-same">v{cmp.from} and v{cmp.to} have the same text.</p>}
      {cmp && !cmp.c.identical && (
        <>
          <p className="meta" data-testid="rev-cmp-counts">From v{cmp.from} to v{cmp.to}: {plural(cmp.c.removed, "line", "lines")} taken out, {plural(cmp.c.added, "line", "lines")} added.</p>
          <pre className="rev-diff" data-testid="rev-cmp-diff" role="region" tabIndex={0} aria-label={`What changed from v${cmp.from} to v${cmp.to}`}>
            {lines.slice(0, DIFF_LINES).map((l, i) => <span key={i} className={"rev-dl rev-" + l.kind}>{(l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  ") + l.text + "\n"}</span>)}
          </pre>
          {lines.length > DIFF_LINES && <p className="meta">and {plural(lines.length - DIFF_LINES, "more line", "more lines")}.</p>}
        </>
      )}
    </section>
  );
}

// ────────────────────────────────────────────── one change ──────────────────────────────────────────────
type Read = { s: "loading" } | { s: "gone" } | { s: "failed" } | { s: "ready" };
type Draft = { part: string; text: string };

function ChangeView({ docRef, id, subject }: { docRef: string; id: string; subject: string }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [read, setRead] = useState<Read>({ s: "loading" });
  const [change, setChange] = useState<Change | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState(false);     // "Discard this change?" is open (for THIS change)
  const [merged, setMerged] = useState<Merged | null>(null);
  const alive = useRef(true);
  const gen = useRef(0);
  const working = useRef(false);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const c = await readChange(id);
      if (!alive.current || mine !== gen.current) return;
      setChange(c); setRead({ s: "ready" });
    } catch (e) {
      if (!alive.current || mine !== gen.current) return;
      if (reviewProblem(e, "") === NO_CHANGE) { setChange(null); setRead({ s: "gone" }); return; }
      // a failed re-read leaves what was on screen (it was true when read); only a first read that fails has nothing to show
      setRead((r) => (r.s === "ready" ? r : { s: "failed" }));
    }
  }, [id]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; }; }, [load, subject]);

  // the frame of every write: one at a time, for the same person only; the answer is the server's new truth. A refusal says why and the
  // change is read again, so what is on screen is what the server holds.
  const write = async <T,>(f: () => Promise<T>, onDone: (v: T) => void, fallback: string): Promise<boolean> => {
    if (working.current) return false;
    working.current = true; setBusy(true); setErr("");
    let ok = false;
    try {
      if (!(await isSamePerson(subject))) { if (alive.current) setErr(NOT_SAME); return false; }
      const v = await f();
      if (!(await isSamePerson(subject))) return false; // the person changed while it ran: this screen says and shows nothing of it
      gen.current++;
      if (alive.current) onDone(v);
      ok = true;
    } catch (e) {
      if (alive.current) { setErr(reviewProblem(e, fallback)); void load(); }
    } finally {
      working.current = false;
      if (alive.current) setBusy(false);
    }
    return ok;
  };
  const adopt = (c: Change) => { setChange(c); setRead({ s: "ready" }); };

  const decide = (p: Part, decision: Decision) => {
    if (!change || change.state !== "open") return;
    void write(() => decidePart(id, p.id, { decision }), adopt, "The decision was not saved. Nothing was changed.");
  };
  const all = (how: "accepted" | "rejected") => {
    if (!change || change.state !== "open") return;
    void write(() => decideAll(id, how), adopt, "The decisions were not saved. Nothing was changed.");
  };
  const saveComment = (sendBack: boolean) => {
    if (!draft || !change) return;
    const text = draft.text.trim();
    if (!text || Array.from(text).length > COMMENT_MAX) return;
    const part = draft.part;
    void write(() => decidePart(id, part, sendBack ? { decision: "sent_back", comment: text } : { comment: text }), (c) => { adopt(c); setDraft(null); },
      "The comment was not saved. Nothing was changed.");
  };
  const merge = () => {
    if (!change || asking) return; // the button is disabled unless the server says it can merge; the server refuses anyway
    void write(() => mergeChange(id), (m) => {
      adopt(m.change); setMerged(m); setDraft(null);
      toastRef.current({ message: `Merged as v${m.version}.` });
    }, "Not merged. Nothing was changed.");
  };
  const discard = () => {
    if (!change || change.state !== "open") return;
    void write(() => discardChange(id), (c) => { adopt(c); setAsking(false); toastRef.current({ message: "Change discarded. It stays readable in History." }); }, "Not discarded. Nothing was changed.");
  };

  const back = <Link to={reviewHref(docRef)} className="btn" data-testid="rev-back">All changes</Link>;
  if (read.s === "loading") return <section className="screen rev" data-testid="review"><h1>Review</h1><p className="meta" role="status">Loading...</p></section>;
  if (read.s === "gone") {
    return (
      <section className="screen rev" data-testid="review">
        <h1>Review</h1>
        <p data-testid="rev-gone">{NO_CHANGE}</p>
        <Link to={docHref(docRef)}>Back to the document</Link>
      </section>
    );
  }
  if (read.s === "failed" || !change) {
    return (
      <section className="screen rev" data-testid="review">
        <h1>Review</h1>
        <p className="docs-err" role="alert" data-testid="rev-failed">Could not read this change. Nothing was changed. <button type="button" onClick={() => { setRead({ s: "loading" }); void load(); }}>Try again</button></p>
        {back}
      </section>
    );
  }

  const open = change.state === "open";
  const k = change.parts;
  const next = nextVersion(change);
  const undecided = k.undecided;
  const partName = (p: Part) => `part ${p.index + 1}`;
  return (
    <section className="screen rev" data-testid="review" data-change-state={change.state}>
      <div className="rev-head"><h1 data-testid="rev-title">{change.title || "Untitled change"}</h1>{back}</div>
      {err && <p className="docs-err" role="alert" data-testid="rev-err">{err}</p>}

      <section aria-labelledby="rev-h-from" className="card rev-sec" data-testid="rev-from">
        <h2 id="rev-h-from" className="rev-h">Where this came from</h2>
        <p>{originText(change.origin)}</p>
        <OriginLink o={change.origin} />
        <p className="meta" data-testid="rev-base">
          Written against v{change.base ?? "?"}.
          {open && change.movedOn ? ` The document is now v${change.recheckedAgainst ?? "?"}, so each part was re-checked against it.` : ""}
          {open && !change.movedOn ? " The document has not changed since." : ""}
        </p>
        {open && change.overlapWith.length > 0 && (
          <div data-testid="rev-overlaps">
            {change.overlapWith.map((o) => (
              <p key={o.changeId} className="meta">
                Some parts overlap another open change: <Link to={reviewHref(docRef, o.changeId)}>{o.title || "Untitled change"}</Link> ({plural(o.partIds.length, "part", "parts")} here). Merge one first; the other is then checked against the result.
              </p>
            ))}
          </div>
        )}
      </section>

      {change.state === "merged" && (
        <div className="card rev-note" data-testid="rev-merged">
          <p><strong>{merged ? `Merged as v${merged.version}.` : `Merged as v${change.mergedVersion ?? "?"}.`}</strong> The accepted parts are in the document{merged ? ` (${plural(merged.applied, "part", "parts")} applied)` : ""}; History shows the merge.</p>
          {merged && merged.citesToPlace > 0 && <p className="meta" data-testid="rev-cites">{plural(merged.citesToPlace, "cite", "cites")} that lost {merged.citesToPlace === 1 ? "its" : "their"} sentence moved to the document&apos;s &quot;to place&quot; list.</p>}
          <div className="rev-acts"><Link to={docHref(docRef)} className="btn sm pri" data-testid="rev-open-doc">Open the document</Link></div>
        </div>
      )}
      {change.state === "discarded" && (
        <div className="card rev-note" data-testid="rev-discarded"><p><strong>Discarded.</strong> Nothing was merged. The change stays readable here and in History.</p></div>
      )}

      <section aria-labelledby="rev-h-sum" className="card rev-sec">
        <h2 id="rev-h-sum" className="rev-h">Your decisions</h2>
        <p data-testid="rev-summary">{summaryText(k)}</p>
        {open && (
          <div className="rev-acts">
            <button type="button" className="btn sm" data-testid="rev-accept-all" disabled={busy || undecided === 0} onClick={() => all("accepted")}>Accept all</button>
            <button type="button" className="btn sm" data-testid="rev-reject-all" disabled={busy || undecided === 0} onClick={() => all("rejected")}>Reject all</button>
            <span className="meta">These two touch only the parts you have not decided yet.</span>
          </div>
        )}
      </section>

      <section aria-labelledby="rev-h-parts" className="rev-sec">
        <h2 id="rev-h-parts" className="rev-h">The parts</h2>
        <ol className="rev-parts" data-testid="rev-parts">
          {change.partsList.map((p) => {
            const editing = draft?.part === p.id;
            return (
              <li key={p.id} className="card rev-part" data-testid={"rev-part-" + p.index} data-decision={p.decision}>
                <div className="rev-line">
                  <strong>Part {p.index + 1}</strong>
                  <span className="meta">near line {p.line}</span>
                  <span className={"pill " + (p.decision === "accepted" ? "run" : "")} data-testid="rev-decision">{p.decision === "sent_back" ? "sent back" : p.decision}</span>
                  {open && p.fit === "no_longer_fits" && <span className="pill" data-testid="rev-nofit">no longer fits the document</span>}
                </div>
                <PartDiff p={p} />
                {p.fit === "no_longer_fits" && open && <p className="meta">The document changed here since this was written. Accepting it cannot be merged; reject it or send it back.</p>}
                {p.comment && !editing && (
                  <p className="rev-comment" data-testid="rev-comment">
                    <span className="meta">{p.decision === "sent_back" ? `Sent back to ${change.origin.kind === "research" ? "the research run as a note" : change.origin.kind === "chat" ? "the chat as a request" : "where it came from"}:` : "Your comment:"}</span> {p.comment}
                  </p>
                )}
                {open && !editing && (
                  <div className="rev-acts">
                    <button type="button" className="btn sm" aria-pressed={p.decision === "accepted"} aria-label={`Accept ${partName(p)}`} data-testid={`rev-accept-${p.index}`} disabled={busy} onClick={() => decide(p, p.decision === "accepted" ? "undecided" : "accepted")}>Accept</button>
                    <button type="button" className="btn sm" aria-pressed={p.decision === "rejected"} aria-label={`Reject ${partName(p)}`} data-testid={`rev-reject-${p.index}`} disabled={busy} onClick={() => decide(p, p.decision === "rejected" ? "undecided" : "rejected")}>Reject</button>
                    <button type="button" className="btn sm" aria-label={`${p.comment ? "Edit the comment on" : "Comment on"} ${partName(p)}`} data-testid={`rev-comment-${p.index}`} disabled={busy || !!draft} onClick={() => setDraft({ part: p.id, text: p.comment })}>{p.comment ? "Edit comment" : "Comment"}</button>
                  </div>
                )}
                {open && editing && draft && (
                  <CommentBox index={p.index} text={draft.text} busy={busy} onText={(t) => setDraft({ part: p.id, text: t })}
                    onSave={() => saveComment(false)} onSend={() => saveComment(true)} onCancel={() => setDraft(null)} />
                )}
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="rev-h-does" className="card rev-sec" data-testid="rev-does">
        <h2 id="rev-h-does" className="rev-h">What merging does</h2>
        <ul className="rev-steps">
          <li>The accepted parts are written into the document as a new version{next ? `, v${next}` : ""}. If the document has text that is not a version yet, that is saved as a version first.</li>
          <li>Rejected parts, and parts you sent back, are not applied. They stay with this change.</li>
          <li>A part that no longer fits the document is never forced in: the merge is refused and nothing is written.</li>
          <li>A cite whose sentence goes away moves to the document&apos;s &quot;to place&quot; list; it never disappears{open ? ` (${plural(change.citesToPlace, "cite would move", "cites would move")} with the parts accepted now)` : ""}.</li>
        </ul>
        {open && (
          <>
            {!change.canMerge && (
              <div data-testid="rev-blockers" role="status">
                <p className="meta">Merge is not available yet:</p>
                <ul className="rev-steps">{change.blockers.map((b) => <li key={b}>{b}</li>)}</ul>
              </div>
            )}
            {!asking && (
              <div className="rev-acts">
                <button type="button" className="btn pri" data-testid="rev-merge" disabled={busy || !change.canMerge} onClick={merge}>{next ? `Merge as v${next}` : "Merge"}</button>
                <button type="button" className="btn danger-line" data-testid="rev-discard" disabled={busy} onClick={() => setAsking(true)}>Discard</button>
              </div>
            )}
            {asking && (
              <div className="rev-confirm" role="group" aria-label="Discard this change?" data-testid="rev-discard-ask" data-target={change.id}>
                <p><strong>Discard this change?</strong> It closes and nothing is merged. It stays readable in History.</p>
                <div className="rev-acts">
                  <button type="button" className="btn sm danger-line" data-testid="rev-discard-ok" disabled={busy} onClick={discard}>Discard it</button>
                  <button type="button" className="btn sm" data-testid="rev-discard-cancel" disabled={busy} onClick={() => setAsking(false)}>Keep reviewing</button>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </section>
  );
}

function OriginLink({ o }: { o: Change["origin"] }) {
  if (o.kind === "research" && o.ref) return <p><Link to={"/research?run=" + encodeURIComponent(o.ref)} data-testid="rev-origin-link">Open the research run</Link></p>;
  return null;
}

function PartDiff({ p }: { p: Part }) {
  const rows: { k: "ctx" | "del" | "add"; t: string }[] = [
    ...linesOf(p.before).map((t) => ({ k: "ctx" as const, t })),
    ...linesOf(p.oldText).map((t) => ({ k: "del" as const, t })),
    ...linesOf(p.newText).map((t) => ({ k: "add" as const, t })),
    ...linesOf(p.after).map((t) => ({ k: "ctx" as const, t })),
  ];
  return (
    <pre className="rev-diff" data-testid="rev-diff" role="region" tabIndex={0} aria-label={`The change in part ${p.index + 1}`}>
      {rows.map((r, i) => <span key={i} className={"rev-dl rev-" + r.k}>{(r.k === "add" ? "+ " : r.k === "del" ? "- " : "  ") + r.t + "\n"}</span>)}
    </pre>
  );
}

function CommentBox({ index, text, busy, onText, onSave, onSend, onCancel }: {
  index: number; text: string; busy: boolean; onText: (t: string) => void; onSave: () => void; onSend: () => void; onCancel: () => void;
}) {
  const uid = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const clean = text.trim();
  const over = Array.from(clean).length > COMMENT_MAX;
  return (
    <div className="rev-cbox" data-testid={"rev-cbox-" + index}>
      <label htmlFor={uid} className="meta">Your comment on part {index + 1}</label>
      <textarea id={uid} ref={ref} rows={3} autoComplete="off" value={text} disabled={busy} aria-describedby={uid + "n"} data-testid="rev-comment-text" onChange={(e) => onText(e.target.value)} />
      <p id={uid + "n"} className={"meta" + (over ? " rev-over" : "")}>{over ? `${Array.from(clean).length} characters: at most ${COMMENT_MAX}.` : `At most ${COMMENT_MAX} characters. A comment counts as dealt with for Merge. Sending it back marks the part as sent back and keeps your comment with the change; nothing is sent anywhere from here.`}</p>
      <div className="rev-acts">
        <button type="button" className="btn sm pri" data-testid="rev-comment-save" disabled={busy || !clean || over} onClick={onSave}>Save comment</button>
        <button type="button" className="btn sm" data-testid="rev-comment-send" disabled={busy || !clean || over} onClick={onSend}>Send back with this comment</button>
        <button type="button" className="btn sm" data-testid="rev-comment-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
