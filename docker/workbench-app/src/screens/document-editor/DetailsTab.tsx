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
  classOf, clip, DEADLINE_MS, detailLine, folderOf, hubsKey, NEARBY_SHOWN, plural, QUESTION_MAX, readCoverage, readDocHolders, readDocIdea, readNearbyTitles,
  readRunsList, readSnapshotTotal, readVersionsGated, RUN_POLL_MS, RUNS_SHOWN, sectionCount, statusOf, topicFacts, TOPICS_SHOWN, wordCount,
  type Coverage, type DocIdea, type Holders, type Nearby, type Why,
} from "./details-data";
import { describeRuns, type Read } from "./details-runs";
import { type VersionPage } from "./history-data";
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
  saveTick?: number;              // goes up at EVERY confirmed save and adopted version (a counter, not a value: two saves of the same text still count): what is counted from the saved text is read again
  runTick?: number;               // goes up whenever research is queued on this page ("Research this"): the runs are read again at once
  go: (tab: TabId) => void;
};

export function DetailsTab(props: DetailsProps) {
  return <DetailsBody key={props.subject + "|" + props.path} {...props} />;
}

// ── one read, one slot ─────────────────────────────────────────────────────────────────────────────────────────────────────
// A slot is the record of one read: the last good answer (`v`), and what the last read did. A read that fails or does not answer in time never
// removes the last good answer (it is marked old: `stale`). Reads of one slot may overlap (a save every 2 s against a server that needs 2.5 s): the
// answer of the NEWEST read that has answered is the one shown, an older answer that arrives after it is dropped, and a read that is superseded
// is not cut short (it may still be the one that answers first); every read is given up at DEADLINE_MS, when the tool closes, and when the person
// or the document changes.
type Slot<T> = { s: "loading" | "ready" | "failed"; v: T | null; stale: boolean; why: Why };
const LOADING: Slot<never> = { s: "loading", v: null, stale: false, why: null };

function useSlot<T>(read: (signal: AbortSignal) => Promise<T>, auto = true): [Slot<T>, (silent?: boolean) => Promise<void>] {
  const [sl, setSl] = useState<Slot<T>>(LOADING);
  const alive = useRef(true);
  const gen = useRef(0);       // the newest read asked for
  const applied = useRef(0);   // the newest read whose answer is on the screen
  const epoch0 = useRef(stateEpoch()); // a change of person bumps it: what is read for the previous person is dropped, not shown
  const ctls = useRef(new Set<AbortController>());
  const readRef = useRef(read);
  readRef.current = read;
  // silent: a read made by the timer or by an event; what is on the screen (an answer, a card, "Reading...") stays as it is until the answer comes
  const load = useCallback((silent?: boolean): Promise<void> => {
    const mine = ++gen.current;
    const ctl = new AbortController();
    ctls.current.add(ctl);
    const live = () => alive.current && epoch0.current === stateEpoch();
    const fail = (status: number) => setSl((p) => ({ s: "failed", v: p.v, stale: p.v !== null, why: { status, at: new Date().toISOString() } }));
    if (!silent) setSl((p) => (p.v !== null ? p : LOADING));
    return new Promise<void>((done) => {
      let over = false;
      const finish = () => { over = true; clearTimeout(timer); ctls.current.delete(ctl); done(); };
      const timer = setTimeout(() => { ctl.abort(); if (!over && live() && mine === gen.current && mine > applied.current) fail(-1); finish(); }, DEADLINE_MS);
      readRef.current(ctl.signal).then(
        (v) => { if (!over && live() && mine > applied.current) { applied.current = mine; setSl({ s: "ready", v, stale: false, why: null }); } finish(); },
        (e) => { if (!over && live() && mine === gen.current && mine > applied.current) fail(statusOf(e)); finish(); },
      );
    });
  }, []);
  useEffect(() => {
    alive.current = true;
    if (auto) void load();
    const all = ctls.current;
    return () => { alive.current = false; gen.current++; all.forEach((c) => c.abort()); all.clear(); };
  }, [load, auto]);
  return [sl, load];
}
const readOf = <T,>(sl: Slot<T>): Read => (sl.s === "ready" ? "fresh" : sl.s === "failed" ? (sl.v !== null ? "old" : "failed") : sl.v !== null ? "fresh" : "never");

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

function DetailsBody({ path, getBody, cov, pending = null, queued = null, saveTick = 0, runTick = 0, go }: DetailsProps) {
  const [, again] = useState(0);
  const [holders, reloadHolders] = useSlot<Holders>((s) => readDocHolders(path, s));
  const [versions, reloadVersions] = useSlot<VersionPage>((s) => readVersionsGated(path, s));
  const [snaps, reloadSnaps] = useSlot<number>((s) => readSnapshotTotal(path, s));
  const [list, reloadList] = useSlot<RunRow[]>((s) => readRunsList(s));
  const [coverage, reloadCoverage] = useSlot<Coverage>((s) => readCoverage(path, s));
  const hubsRef = useRef<Coverage["hubs"]>([]);
  hubsRef.current = coverage.v?.hubs ?? [];
  const [near, reloadNear] = useSlot<Nearby>((s) => readNearbyTitles(hubsRef.current, s), false);
  const [idea, reloadIdea] = useSlot<DocIdea>((s) => readDocIdea(path, s));

  // what was counted from the SAVED text is read again at EVERY confirmed save or adopted version (a counter: the screen's own first read of its version is not one)
  const savedSeen = useRef(saveTick);
  useEffect(() => {
    if (savedSeen.current === saveTick) return;
    savedSeen.current = saveTick;
    void reloadHolders(true); void reloadVersions(true); void reloadSnaps(true); void reloadCoverage(true);
  }, [saveTick, reloadHolders, reloadVersions, reloadSnaps, reloadCoverage]);
  // the tool list's numbers moved (a cite placed, a change merged): what they were counted from may have moved too
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    void reloadHolders(true); void reloadVersions(true); void reloadSnaps(true); void reloadCoverage(true);
  }, [pending, queued, reloadHolders, reloadVersions, reloadSnaps, reloadCoverage]);
  // the nearby topics follow the topics' IDENTITY (which topics, reached through which sources, pages and claims), not their number
  const key = hubsKey(coverage.v?.hubs ?? []);
  const keySeen = useRef("");
  useEffect(() => { if (key !== keySeen.current) { keySeen.current = key; if (key !== "") void reloadNear(true); } }, [key, reloadNear]);

  // the runs: research queued on this page ("Research this") is read at once; gaps sent to research (the Coverage tool's own count) too
  const reloadRuns = useCallback((silent?: boolean) => Promise.all([reloadList(silent), reloadCoverage(silent)]).then(() => {}), [reloadList, reloadCoverage]);
  const runTickSeen = useRef(runTick);
  useEffect(() => { if (runTickSeen.current !== runTick) { runTickSeen.current = runTick; void reloadRuns(true); } }, [runTick, reloadRuns]);
  const researching = cov.read.s === "ready" && !cov.read.stale ? cov.read.list.counts.researching : null;
  const researchingSeen = useRef(researching);
  useEffect(() => { const was = researchingSeen.current; if (was !== researching) { researchingSeen.current = researching; if (was !== null && researching !== null) void reloadRuns(true); } }, [researching, reloadRuns]);
  // a run started elsewhere, or one that finishes, changes by itself: read again at the Coverage tool's pace, only while this tool is open (the
  // timer ends with the tab) and the page is visible; a failed read does not stop it, and nothing flickers (a silent read)
  useEffect(() => {
    const t = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void reloadRuns(true); }, RUN_POLL_MS);
    return () => clearInterval(t);
  }, [reloadRuns]);

  const readAgain = () => { again((n) => n + 1); void Promise.all([reloadHolders(), reloadVersions(), reloadSnaps(), reloadRuns(), reloadIdea()]).then(() => reloadNear(true)); };
  // After a retry the card or note that held the focus is gone (or disabled). Focus goes to the section heading ONLY if the person has not moved
  // on since pressing Retry: a key pressed, a click, or focus taken elsewhere means it is theirs and it is never touched.
  const retry = (id: ProblemId, load: () => Promise<void>) => async () => {
    const origin = document.activeElement;
    let moved = false;
    const mark = (e: Event) => { if (e.type === "focusin" && e.target === origin) return; moved = true; };
    const EV = ["pointerdown", "mousedown", "touchstart", "keydown", "focusin"];
    EV.forEach((t) => document.addEventListener(t, mark, true));
    try { await load(); } catch { /* the read's own state says what happened */ }
    setTimeout(() => {
      EV.forEach((t) => document.removeEventListener(t, mark, true));
      if (moved) return;
      const a = document.activeElement;
      if (!a || a === document.body || !a.isConnected || !document.querySelector("[data-testid=details]")?.contains(a)) (document.getElementById(`dtl-h-${SECTION_OF[id]}`) as HTMLElement | null)?.focus();
    }, 80);
  };

  const gapList = cov.read.s === "ready" && !cov.read.stale ? cov.read.list : null;
  const gapsOpen = num(cov.open);
  const text = getBody();  // the text in the box NOW: this is worked out at every render
  const words_ = wordCount(text), sections_ = sectionCount(text);
  // the runs: ONE pure function of the two records (the runs list, the document's coverage sessions) and the path
  const view = describeRuns({ v: list.v, read: readOf(list) }, { v: coverage.v ? coverage.v.sessions : null, read: readOf(coverage) }, path);
  const shownRuns = view.out.slice(0, RUNS_SHOWN);
  const folder = folderOf(path);
  const q = (n: number | null) => (n === null ? "not known yet" : `${n} queued`);
  const listDown = list.s === "failed" && list.v === null; // the runs list never answered: its own card says so
  const retryRuns = retry("runs", () => reloadRuns());

  const facts = coverage.v ? topicFacts(coverage.v.hubs) : null;
  const topicShown = facts ? facts.named.slice(0, TOPICS_SHOWN) : [];
  const topicMore = facts ? facts.total - topicShown.length : 0;
  const nearTitles = near.v ? near.v.titles : [];
  const nearSaid = nearTitles.length ? `and nearby: ${nearTitles.slice(0, NEARBY_SHOWN).join(", ")}` : near.s === "failed" || near.v?.unread ? "nearby topics could not be read" : undefined;

  return (
    <div className="dtl" data-testid="details">
      <Section id="active" name="Status: active" note="happening now"
        action={<button type="button" className="dtl-again" data-testid="dtl-refresh" onClick={readAgain}>Read again</button>}>
        {view.reading && <Wait id="runs" text="Reading the research runs..." />}
        {listDown && <Problem id="runs" why={list.why!} onRetry={retryRuns} />}
        {view.none && <Line go={go} id="active-none" a="No research run is running or waiting for this document" />}
        {shownRuns.map((r) => (
          <Line key={r.id} go={go} id={`active-run-${r.id}`} to={runHref(r)}
            a={`1 research run · ${r.group === "queued" ? "waiting to start" : plural(r.branches, "branch", "branches") + " so far"}`} b={runLine(r)}
            badge={`${r.group === "queued" ? "queued" : "running"}${r.archived ? ", archived" : ""}`} pill={r.group === "queued" ? "wait" : "run"} />
        ))}
        {view.out.length > RUNS_SHOWN && <Line go={go} id="active-runs-more" to="/research" a={`${view.out.length - RUNS_SHOWN} more research ${view.out.length - RUNS_SHOWN === 1 ? "run" : "runs"} running or waiting`} b="opens Research" />}
        {!view.reading && !view.complete && !listDown && (
          <p className="meta dtl-incomplete" role="status" data-testid="dtl-runs-incomplete">
            Some research runs could not be read. <button type="button" className="btn xs" onClick={() => void retryRuns()}>Try again</button>
          </p>
        )}
      </Section>

      <Section id="pending" name="Status: pending" note="waiting for you">
        {pending === null && <Line go={go} id="pending-changes" tool="history" a="Changes to review: not known yet" b="opens History" />}
        {pending !== null && pending > 0 && <Line go={go} id="pending-changes" tool="history" a={`${plural(pending, "change")} to review`} b="opens History › Changes, then Review" badge="review" pill="wait" />}
        {queued === null && <Line go={go} id="pending-refs" tool="references" a="References queued: not known yet" b="opens References" />}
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
          b={`${gapList ? `${gapList.counts.researching} researching, ${gapList.counts.covered} covered · ` : ""}opens Coverage`} />
        <Line go={go} id="changes" tool="history" a={pending === null ? "Changes not known yet" : `${plural(pending, "change")} open`} b="opens History › Changes" />
        <Line go={go} id="runs" to={view.running[0] ? runHref(view.running[0]) : "/research"}
          a={view.reading ? "Reading research runs..." : view.unknown ? "Research runs: not known" : view.rows.length ? `${plural(view.rows.length, "research run")} · ${view.running.length} running${view.waiting ? ` · ${view.waiting} waiting` : ""}` : "No research runs"}
          b={!view.reading && !view.complete ? "Some research runs could not be read." : view.running[0] ? "opens the running run in Research" : "opens Research"} />
        {versions.s === "failed" && !versions.stale && <Problem id="versions" why={versions.why!} onRetry={retry("versions", reloadVersions)} />}
        {versions.stale && <Stale id="versions" onRetry={retry("versions", reloadVersions)} />}
        {snaps.s === "failed" && !snaps.stale && <Problem id="snaps" why={snaps.why!} onRetry={retry("snaps", reloadSnaps)} />}
        {snaps.stale && <Stale id="snaps" onRetry={retry("snaps", reloadSnaps)} />}
        <Line go={go} id="text" tool="history" a={`${plural(words_, "word")} · ${plural(sections_, "section")}`}
          b={`${versions.v ? plural(versions.v.total, "version") : versions.s === "loading" ? "reading versions..." : "versions not known"}, ${snaps.v !== null ? plural(snaps.v, "snapshot") : snaps.s === "loading" ? "reading snapshots..." : "snapshots not known"}${versions.v?.unsaved ? " · the newest text is not saved as a version yet" : ""} · opens History`} />
      </Section>

      <Section id="topics" name="Topics, from its sources">
        {coverage.s === "loading" && <Wait id="topics" text="Reading the topics..." />}
        {coverage.s === "failed" && !coverage.stale && <Problem id="topics" why={coverage.why!} onRetry={retry("topics", async () => { await reloadCoverage(); await reloadNear(true); })} />}
        {coverage.stale && <Stale id="topics" onRetry={retry("topics", async () => { await reloadCoverage(); await reloadNear(true); })} />}
        {facts && facts.total === 0 && <Line go={go} id="topics-none" a="No topics yet" b="Topics appear when this document cites sources." />}
        {facts && facts.total > 0 && (
          <Line go={go} id="topics" to="/library" a={topicShown.length ? topicShown.join(", ") : plural(facts.total, "topic")} b={nearSaid} />
        )}
        {facts && topicShown.length > 0 && topicMore > 0 && <Line go={go} id="topics-more" tool="topics" a={`${topicMore} more ${topicMore === 1 ? "topic" : "topics"}`} b="opens Topics" />}
      </Section>

      <Section id="links" name="Links">
        {idea.s === "loading" && <Wait id="idea" text="Reading where this document came from..." />}
        {idea.s === "failed" && !idea.stale && <Problem id="idea" why={idea.why!} onRetry={retry("idea", reloadIdea)} />}
        {idea.stale && <Stale id="idea" onRetry={retry("idea", reloadIdea)} />}
        {/* ONE box, as on the canvas: the idea (opens Ideas), then the folder line with its "Documents" link */}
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
