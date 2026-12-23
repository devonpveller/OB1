// The Details tool of the document screen, in the canvas's sections (rwr-doc-details-fid; canvas project/Document.dc.html, tool 'det'):
//   Status: active   what is going on now (this document's research runs that are running or waiting)
//   Status: pending  what waits for the person (changes to review, references queued)
//   Content          citations, gaps, changes, research runs, words and versions
//   Topics, from its sources     and the nearby ones
//   Links            the idea the document came from, its folder
// Every line is a link to the place it comes from (History, References, Coverage, Research, Library, Ideas, Documents) and carries nothing
// but an opaque id in its address. Every number is the number the linked tool shows: queued, changes and gaps are the SAME values that sit
// on the tool list (DocEditor passes them), so the two cannot disagree and both move together.
//
// Several independent reads feed this panel (details-data.ts says which). Each one lives in its own slot: loading, ready or failed (with the
// status and a card that says what happened and what happens next). One that fails, or has not answered by DEADLINE_MS, changes only the lines
// that need it; at the deadline its request is ABORTED (it must not hold one of the browser's few connections to this server, which saving
// needs too), so a late answer is not taken: Retry asks again. A failure after an answer keeps the answer, "as of the last read".
// What makes a line wrong, and what makes it right again (the table is in the findings):
//   typing / autosave / Save / a restored version (saveTick) -> words and sections (from the live text), citations, versions, snapshots, topics
//   "Research this" / "Research these" / a gap sent to research (runTick, the researching count)  -> the runs
//   the numbers on the tool list (queued, changes, gaps)  -> those lines, at once (they are the same values)
//   time: the runs are read again every RUN_POLL_MS while this tool is open and the page visible (a run started elsewhere, a run finishing)
// The tab is keyed by the person and the document, so another person or document starts from nothing; the answer of a read made for the
// previous person is dropped (state epoch). Nothing is kept in the browser.
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import {
  classOf, clip, DEADLINE_MS, detailLine, folderOf, isOut, NEARBY_SHOWN, plural, QUESTION_MAX, readDocHolders, readDocIdea, readDocRuns, readSnapshotTotal,
  readTopicFacts, RUN_POLL_MS, RUNS_LIST_LIMIT, RUNS_SHOWN, sectionCount, statusOf, TOPICS_SHOWN, wordCount, type DocIdea, type Holders, type RunsFacts, type TopicFacts, type Why,
} from "./details-data";
import { readVersions, type VersionPage } from "./history-data";
import type { RunRow } from "../research/runs-data";
import { stateEpoch } from "../../lib/state";
import { Link } from "../../shell/Link";
import { FailureCard, words } from "../../components/failure";
import type { CoverageState } from "./CoverageTab";
import type { TabId } from "./InThisDoc";
import "./details-export.css";

export type DetailsProps = {
  path: string;
  subject: string;
  getBody: () => string;          // the text in the box now
  cov: CoverageState;             // the Coverage tool's state (its counts are the gaps shown here)
  pending?: number | null;        // the open changes waiting in History (null: not known): the number on the History tool
  queued?: number | null;         // the cites waiting in References (null: not known): the number on the References tool
  saveTick?: string | number;     // changes whenever a save is confirmed or another version is adopted: what was counted from the saved text is read again
  runTick?: number;               // goes up whenever research is queued on this page ("Research this"): the runs are read again at once
  go: (tab: TabId) => void;
};

export function DetailsTab(props: DetailsProps) {
  return <DetailsBody key={props.subject + "|" + props.path} {...props} />;
}

// ── one read, one slot ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Slot<T> = { s: "loading" | "ready" | "failed"; v: T | null; stale: boolean; why: Why };
const LOADING: Slot<never> = { s: "loading", v: null, stale: false, why: null };

function useSlot<T>(read: (signal: AbortSignal) => Promise<T>): [Slot<T>, (silent?: boolean) => Promise<void>] {
  const [sl, setSl] = useState<Slot<T>>(LOADING);
  const alive = useRef(true);
  const gen = useRef(0);
  const epoch0 = useRef(stateEpoch()); // a change of person bumps it: what is read for the previous person is dropped, not shown
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ctl = useRef<AbortController | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  const stop = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; ctl.current?.abort(); ctl.current = null; };
  // silent: a read made by the timer; what is on the screen (an answer, a card, "Reading...") stays as it is until the answer comes, so nothing flickers every 20 s
  const load = useCallback((silent?: boolean): Promise<void> => {
    stop(); // an older read of this slot is given up (its request aborted) before the next one starts
    const mine = ++gen.current;
    const mineCtl = new AbortController();
    ctl.current = mineCtl;
    let gaveUp = false;
    const current = () => alive.current && mine === gen.current && epoch0.current === stateEpoch();
    const fail = (status: number) => setSl((p) => ({ s: "failed", v: p.v, stale: p.v !== null, why: { status, at: new Date().toISOString() } }));
    if (!silent) setSl((p) => (p.v !== null ? p : LOADING)); // an answer already known stays on the screen while it is read again
    return new Promise<void>((done) => {
      timer.current = setTimeout(() => { timer.current = null; gaveUp = true; mineCtl.abort(); if (current()) fail(-1); done(); }, DEADLINE_MS);
      readRef.current(mineCtl.signal).then(
        (v) => { if (gaveUp || !current()) return done(); if (timer.current) clearTimeout(timer.current); timer.current = null; setSl({ s: "ready", v, stale: false, why: null }); done(); },
        (e) => { if (gaveUp || !current()) return done(); if (timer.current) clearTimeout(timer.current); timer.current = null; fail(statusOf(e)); done(); },
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // the tool closes, the document or the person changes (the tab is keyed by them): every request still out is aborted
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; stop(); }; }, [load]);
  return [sl, load];
}

// ── the words of a failed read (the app's own: a service's text never gets in) ───────────────────────────────────────────────
// One card per kind of failure, each with its own literal words (the source scan in fixlink.test.tsx wants words("...") at the card); the
// title above it says which read it was. The kinds: signed out (401, the one the person can fix), not allowed (403), gone (404), an answer the
// page cannot use (200 with the wrong shape), no answer in time, a dropped connection, and the server's own trouble (5xx and the rest).
const TITLE = {
  runs: "Research runs of this document", sources: "Citations of this document", versions: "Versions of this document",
  snaps: "Snapshots of this document", topics: "Topics of this document", idea: "The idea this document came from",
} as const;
export type ProblemId = keyof typeof TITLE;
const SECTION_OF: Record<ProblemId, string> = { runs: "active", sources: "content", versions: "content", snaps: "content", topics: "topics", idea: "links" };

function Problem({ id, why, onRetry }: { id: ProblemId; why: NonNullable<Why>; onRetry: () => Promise<void> }) {
  const cls = classOf(why.status);
  const testid = `dtl-${id}-card`;
  const details = cls === "unreadable" ? undefined : detailLine(why.status, new Date(why.at));
  return (
    <div className="dtl-problem" data-testid={`dtl-${id}-failed`} data-class={cls}>
      <p className="dtl-prob-title"><strong>{TITLE[id]}</strong></p>
      {cls === "auth" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server did not accept your sign-in.")} noFixLine={words("Yes, by signing in again. Nothing in your settings is involved.")}
        next={words("Sign in again, then press Retry. Nothing was changed, and the other lines here are not affected.")} />}
      {cls === "denied" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server says you are not allowed to see it.")} noFixLine={words("No. Only whoever manages your access can change that.")}
        next={words("Nothing was changed. If you expected to see this, ask them; Retry asks again, and the other lines here are not affected.")} />}
      {cls === "gone" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server says it is no longer there.")}
        next={words("The document may have been moved or removed. The other lines here are not affected; Retry reads it again.")} />}
      {cls === "unreadable" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server answered with something this page cannot use.")}
        next={words("Nothing was changed. Retry reads it again, and the other lines here are not affected.")} />}
      {cls === "noanswer" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server did not answer in time.")}
        next={words("Nothing was changed, and the request was given up so it does not hold anything else back. Retry asks again.")} />}
      {cls === "dropped" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the connection to the server dropped.")}
        next={words("Nothing was changed. Retry asks again, and the other lines here are not affected.")} />}
      {cls === "server" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server could not do it just now.")}
        next={words("Nothing was changed. Retry asks again, and the other lines here are not affected.")} />}
    </div>
  );
}
function Stale({ id, onRetry }: { id: ProblemId; onRetry: () => Promise<void> }) {
  return (
    <p className="meta dtl-stale" role="status" data-testid={`dtl-${id}-stale`}>
      {TITLE[id]}: this could not be read again just now; what is shown for it is as of the last read. <button type="button" className="btn xs" onClick={() => void onRetry()}>Try again</button>
    </p>
  );
}

// ── one line ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Pill = "run" | "wait";
type LineProps = { id: string; a: string; b?: ReactNode; badge?: string; pill?: Pill; tool?: TabId; to?: string; go: (t: TabId) => void };
const toolHref = (t: TabId) => `${window.location.pathname}?tool=${t}`;
const plain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
function Line({ id, a, b, badge, pill, tool, to, go }: LineProps) {
  const inner = <><span className="dtl-a">{a}</span>{b ? <span className="meta dtl-b">{b}</span> : null}</>;
  return (
    <div className="dtl-item" data-testid={`dtl-${id}`}>
      {tool ? <a className="dtl-link" href={toolHref(tool)} data-testid={`dtl-${id}-go`} onClick={(e) => { if (plain(e)) { e.preventDefault(); go(tool); } }}>{inner}</a>
        : to ? <Link className="dtl-link" to={to} data-testid={`dtl-${id}-go`}>{inner}</Link>
        : <span className="dtl-link">{inner}</span>}
      {badge ? <span className={`pill ${pill ?? ""}`} data-testid={`dtl-${id}-badge`}>{badge}</span> : null}
    </div>
  );
}
function Section({ id, name, note, action, children }: { id: string; name: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="dtl-sec" data-testid={`dtl-sec-${id}`} aria-labelledby={`dtl-h-${id}`}>
      <div className="dtl-sec-head"><h3 className="lab dtl-lab" id={`dtl-h-${id}`} tabIndex={-1}>{name}</h3>{note ? <span className="meta">{note}</span> : null}{action}</div>
      {children}
    </section>
  );
}
const Wait = ({ id, text }: { id: string; text: string }) => <p className="meta dtl-wait" role="status" data-testid={`dtl-${id}-loading`}>{text}</p>;

const num = (n: number | null | undefined) => (typeof n === "number" ? n : null);
const runLine = (r: RunRow) => `${r.question.trim() ? clip(r.question.trim(), QUESTION_MAX) : "A question without words"} · open the run`;
const runHref = (r: RunRow) => `/research?run=${encodeURIComponent(r.id)}`;

function DetailsBody({ path, getBody, cov, pending = null, queued = null, saveTick = "", runTick = 0, go }: DetailsProps) {
  const [, again] = useState(0);
  const [holders, reloadHolders] = useSlot<Holders>((s) => readDocHolders(path, s));
  const [versions, reloadVersions] = useSlot<VersionPage>((s) => readVersions(path, null, s));
  const [snaps, reloadSnaps] = useSlot<number>((s) => readSnapshotTotal(path, s));
  const [runs, reloadRuns] = useSlot<RunsFacts>((s) => readDocRuns(path, s));
  const [topics, reloadTopics] = useSlot<TopicFacts>((s) => readTopicFacts(path, s));
  const [idea, reloadIdea] = useSlot<DocIdea>((s) => readDocIdea(path, s));

  // what was counted from the SAVED text is read again when a save is confirmed or another version is adopted (a restore); the topics follow
  // the citations (they are what the topics are made from)
  const savedSeen = useRef(saveTick);
  useEffect(() => {
    const was = savedSeen.current;
    savedSeen.current = saveTick;
    if (was === saveTick || was === "") return; // "" = the screen has not read its version yet: the first value is not a save
    void reloadHolders(); void reloadVersions(); void reloadSnaps();
  }, [saveTick, reloadHolders, reloadVersions, reloadSnaps]);
  // the tool list's numbers moved (a cite placed, a change merged): what they were counted from may have moved too
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    void reloadHolders(); void reloadVersions(); void reloadSnaps();
  }, [pending, queued, reloadHolders, reloadVersions, reloadSnaps]);
  const sourcesN = holders.v?.sources ?? null;
  const sourcesSeen = useRef(sourcesN);
  useEffect(() => { const was = sourcesSeen.current; if (was !== sourcesN) { sourcesSeen.current = sourcesN; if (was !== null && sourcesN !== null) void reloadTopics(); } }, [sourcesN, reloadTopics]);

  // research queued on this page ("Research this") is read at once; gaps sent to research (the Coverage tool's own count) too
  const runTickSeen = useRef(runTick);
  useEffect(() => { if (runTickSeen.current !== runTick) { runTickSeen.current = runTick; void reloadRuns(); } }, [runTick, reloadRuns]);
  const researching = cov.read.s === "ready" && !cov.read.stale ? cov.read.list.counts.researching : null;
  const researchingSeen = useRef(researching);
  useEffect(() => { const was = researchingSeen.current; if (was !== researching) { researchingSeen.current = researching; if (was !== null && researching !== null) void reloadRuns(); } }, [researching, reloadRuns]);
  // a run started elsewhere, or one that finishes, changes by itself: read the runs again at the Coverage tool's pace, only while this tool is
  // open (the timer ends with the tab) and the page is visible; a failed read does not stop it
  useEffect(() => {
    const t = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void reloadRuns(true); }, RUN_POLL_MS);
    return () => clearInterval(t);
  }, [reloadRuns]);

  const readAgain = () => { again((n) => n + 1); void Promise.all([reloadHolders(), reloadVersions(), reloadSnaps(), reloadRuns(), reloadTopics(), reloadIdea()]); };
  // after a retry the card or note that held the focus is gone (or disabled): focus goes to the heading of its section, never to the page
  const retry = (id: ProblemId, load: () => Promise<void>) => async () => {
    await load();
    // after the card (or the note) is gone from the page: the browser's own focus fall-back is the page, so this waits for the commit
    setTimeout(() => {
      const a = document.activeElement;
      if (!a || a === document.body || !a.isConnected || !document.querySelector("[data-testid=details]")?.contains(a)) (document.getElementById(`dtl-h-${SECTION_OF[id]}`) as HTMLElement | null)?.focus();
    }, 80);
  };

  const list = cov.read.s === "ready" && !cov.read.stale ? cov.read.list : null;
  const gapsOpen = num(cov.open);
  const text = getBody();  // the text in the box NOW: this is worked out at every render
  const words_ = wordCount(text), sections_ = sectionCount(text);
  const found = runs.v;
  const runRows = found?.rows ?? [];
  const outRuns = runRows.filter(isOut);
  const runningRuns = outRuns.filter((r) => r.group === "running");
  const waitingN = outRuns.length - runningRuns.length;
  const shownRuns = outRuns.slice(0, RUNS_SHOWN);
  const folder = folderOf(path);
  const q = (n: number | null) => (n === null ? "not known yet" : `${n} queued`);

  const topicShown = topics.v ? topics.v.named.slice(0, TOPICS_SHOWN) : [];
  const topicMore = topics.v ? topics.v.total - topicShown.length : 0;
  const looked = found
    ? `Looked at: your research runs${found.sessionsKnown ? " and this document's sessions" : " (this document's sessions could not be read)"}${found.runsCut ? `; the runs list holds only your newest ${RUNS_LIST_LIMIT} runs` : ""}${found.sessionsCut ? "; only the newest 50 sessions" : ""}. A run started before the document was moved is not found by either: a runs-by-document read is missing.`
    : "";

  return (
    <div className="dtl" data-testid="details">
      <Section id="active" name="Status: active" note="happening now"
        action={<button type="button" className="dtl-again" data-testid="dtl-refresh" onClick={readAgain}>Read again</button>}>
        {runs.s === "loading" && <Wait id="runs" text="Reading the research runs of this document..." />}
        {runs.s === "failed" && !runs.stale && <Problem id="runs" why={runs.why!} onRetry={retry("runs", reloadRuns)} />}
        {runs.stale && <Stale id="runs" onRetry={retry("runs", reloadRuns)} />}
        {found && outRuns.length === 0 && found.unmatchedOut === 0 && <Line go={go} id="active-none" a="No running or waiting research run found for this document" b={looked} />}
        {shownRuns.map((r) => (
          <Line key={r.id} go={go} id={`active-run-${r.id}`} to={runHref(r)}
            a={`1 research run · ${r.group === "queued" ? "waiting to start" : plural(r.branches, "branch", "branches") + " so far"}`} b={runLine(r)}
            badge={r.group === "queued" ? "queued" : "running"} pill={r.group === "queued" ? "wait" : "run"} />
        ))}
        {outRuns.length > RUNS_SHOWN && <Line go={go} id="active-runs-more" to="/research" a={`${outRuns.length - RUNS_SHOWN} more research ${outRuns.length - RUNS_SHOWN === 1 ? "run" : "runs"} running or waiting`} b="opens Research" />}
        {found && found.unmatchedOut > 0 && <Line go={go} id="active-unmatched" to="/research"
          a={`${plural(found.unmatchedOut, "research session")} of this document running or waiting`} b="not in your runs list (a branch, or an older run); opens Research" />}
      </Section>

      <Section id="pending" name="Status: pending" note="waiting for you">
        {pending === null && <Line go={go} id="pending-changes" tool="history" a="Changes to review: not known yet" b="History reads them; opens History" />}
        {pending !== null && pending > 0 && <Line go={go} id="pending-changes" tool="history" a={`${plural(pending, "change")} to review`} b="opens History › Changes, then Review" badge="review" pill="wait" />}
        {queued === null && <Line go={go} id="pending-refs" tool="references" a="References queued: not known yet" b="References reads them; opens References › To place" />}
        {queued !== null && queued > 0 && <Line go={go} id="pending-refs" tool="references" a={`${plural(queued, "reference")} queued`} b="opens References › To place" badge="place" pill="wait" />}
        {pending === 0 && queued === 0 && <Line go={go} id="pending-none" a="Nothing is waiting for you" />}
      </Section>

      <Section id="content" name="Content" note="click to open">
        {holders.s === "loading" && <Wait id="sources" text="Reading the citations..." />}
        {holders.s === "failed" && !holders.stale && <Problem id="sources" why={holders.why!} onRetry={retry("sources", reloadHolders)} />}
        {holders.stale && <Stale id="sources" onRetry={retry("sources", reloadHolders)} />}
        <Line go={go} id="cites" tool="references"
          a={`${holders.v ? plural(holders.v.cited, "citation") : "Citations not known"}, ${q(queued)}`}
          b={`${holders.v ? plural(holders.v.sources, "source") + (holders.v.attached ? ` (${holders.v.attached} attached without a citation)` : "") + " · " : ""}opens References`} />
        <Line go={go} id="gaps" tool="coverage"
          a={gapsOpen === null ? "Gaps not known yet" : `${plural(gapsOpen, "gap")} open in Coverage`}
          b={`${list ? `${list.counts.researching} researching, ${list.counts.covered} covered · ` : ""}opens Coverage`} />
        <Line go={go} id="changes" tool="history" a={pending === null ? "Changes not known yet" : `${plural(pending, "change")} open`} b="opens History › Changes" />
        {runs.s === "failed" && !runs.v
          ? <Line go={go} id="runs" to="/research" a="Research runs: not known" b="They could not be read; see Status: active. Opens Research" badge="unavailable" pill="wait" />
          : <Line go={go} id="runs" to={runningRuns[0] ? runHref(runningRuns[0]) : "/research"}
              a={found ? (runRows.length ? `${plural(runRows.length, "research run")} · ${runningRuns.length} running${waitingN ? ` · ${waitingN} waiting` : ""}` : "No research runs found") : "Reading research runs..."}
              b={runningRuns[0] ? "opens the running run in Research" : "opens Research"} />}
        {versions.s === "failed" && !versions.stale && <Problem id="versions" why={versions.why!} onRetry={retry("versions", reloadVersions)} />}
        {versions.stale && <Stale id="versions" onRetry={retry("versions", reloadVersions)} />}
        {snaps.s === "failed" && !snaps.stale && <Problem id="snaps" why={snaps.why!} onRetry={retry("snaps", reloadSnaps)} />}
        {snaps.stale && <Stale id="snaps" onRetry={retry("snaps", reloadSnaps)} />}
        <Line go={go} id="text" tool="history" a={`${plural(words_, "word")} · ${plural(sections_, "section")}`}
          b={`${versions.v ? plural(versions.v.total, "version") : versions.s === "loading" ? "reading versions..." : "versions not known"}, ${snaps.v !== null ? plural(snaps.v, "snapshot") : snaps.s === "loading" ? "reading snapshots..." : "snapshots not known"}${versions.v?.unsaved ? " · the newest text is not saved as a version yet" : ""} · opens History`} />
      </Section>

      <Section id="topics" name="Topics, from its sources">
        {topics.s === "loading" && <Wait id="topics" text="Reading the topics..." />}
        {topics.s === "failed" && !topics.stale && <Problem id="topics" why={topics.why!} onRetry={retry("topics", reloadTopics)} />}
        {topics.stale && <Stale id="topics" onRetry={retry("topics", reloadTopics)} />}
        {topics.v && topics.v.total === 0 && <Line go={go} id="topics-none" a="No topics yet" b="Topics appear when this document cites sources." />}
        {topics.v && topics.v.total > 0 && (
          <Line go={go} id="topics" to="/library"
            a={topicShown.length ? topicShown.join(", ") : plural(topics.v.total, "topic") + ", each from a single source"}
            b={topics.v.nearby.length ? `and nearby: ${topics.v.nearby.slice(0, NEARBY_SHOWN).join(", ")}` : topics.v.nearbyUnread ? "nearby topics could not be read" : undefined} />
        )}
        {topics.v && topicShown.length > 0 && topicMore > 0 && <Line go={go} id="topics-more" tool="topics" a={`${topicMore} more ${topicMore === 1 ? "topic" : "topics"}`} b="opens Topics" />}
      </Section>

      <Section id="links" name="Links">
        {idea.s === "loading" && <Wait id="idea" text="Reading where this document came from..." />}
        {idea.s === "failed" && !idea.stale && <Problem id="idea" why={idea.why!} onRetry={retry("idea", reloadIdea)} />}
        {idea.stale && <Stale id="idea" onRetry={retry("idea", reloadIdea)} />}
        {/* ONE box, as on the canvas: the idea (opens Ideas), then the folder line with its "Documents" link; the box is shown once the idea read has answered */}
        {idea.s !== "loading" && (
          <div className="dtl-item" data-testid="dtl-links">
            <div className="dtl-link">
              {idea.v
                ? <Link to={`/ideas?idea=${encodeURIComponent(idea.v.id)}`} className="dtl-a dtl-ilink" data-testid="dtl-idea-go"><span data-testid="dtl-idea">{idea.v.title ? `Idea: ${clip(idea.v.title, QUESTION_MAX)}` : "The idea this document came from"}</span></Link>
                : idea.s === "ready" ? <span className="dtl-a" data-testid="dtl-idea-none">Not made from an idea</span> : null}
              <span className="meta dtl-b" data-testid="dtl-folder">{folder ? `folder ${folder}` : "no folder"} · move it from <Link to="/documents" data-testid="dtl-folder-go">Documents</Link></span>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
