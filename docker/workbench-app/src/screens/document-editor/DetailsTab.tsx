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
  readRunsList, readSnapshotTotal, readVersionsOf, RUN_POLL_MS, RUNS_SHOWN, sectionCount, statusOf, topicFacts, TOPICS_SHOWN, wordCount,
  type Coverage, type DocIdea, type Holders, type Nearby, type Why,
} from "./details-data";
import { describeRuns } from "./details-runs";
import { init, step, type Ev, type Machine } from "./details-reader";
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

// ── the reader, in React ───────────────────────────────────────────────────────────────────────────────────────────────────
// details-reader.ts decides (one read of a kind at a time, at most 3 out, the limit from the moment of SENDING, an "again" mark instead of
// superseded reads); this hook sends what it asks for, raises its events, and gives everything up when the tool closes. The tab is keyed by the
// person and the document, so another person or document is a new reader; the answer of a read made for the previous person (state epoch) is dropped.
type Slot<T> = { s: "loading" | "ready" | "failed"; v: T | null; stale: boolean; why: Why };
const KINDS = ["holders", "versions", "snaps", "list", "coverage", "near", "idea"] as const;
type Kind = (typeof KINDS)[number];
const FIRST: Kind[] = ["holders", "versions", "snaps", "list", "coverage", "idea"]; // near follows the topics

function useReader(fetchers: Record<Kind, (signal: AbortSignal) => Promise<unknown>>) {
  const fetchRef = useRef(fetchers);
  fetchRef.current = fetchers;
  const mRef = useRef<Machine>(init([...KINDS]));
  const [, setN] = useState(0);
  const alive = useRef(true);
  const epoch0 = useRef(stateEpoch());
  const live = useRef(new Map<string, { ctl: AbortController; timer: ReturnType<typeof setTimeout> }>());
  const waiters = useRef<{ kinds: Kind[]; res: () => void }[]>([]);
  const dispatchRef = useRef<(ev: Ev) => void>(() => {});
  const dispatch = useCallback((ev: Ev) => {
    if (!alive.current) return;
    const r = step(mRef.current, ev);
    mRef.current = r.m;
    for (const f of r.fx) {
      const key = f.kind + ":" + f.token;
      if (f.type === "abort") { const x = live.current.get(key); if (x) { clearTimeout(x.timer); x.ctl.abort(); live.current.delete(key); } continue; }
      const ctl = new AbortController();
      const timer = setTimeout(() => dispatchRef.current({ t: "timeout", kind: f.kind, token: f.token, at: new Date().toISOString() }), DEADLINE_MS); // from the moment of SENDING
      live.current.set(key, { ctl, timer });
      const end = () => { const x = live.current.get(key); if (x) { clearTimeout(x.timer); live.current.delete(key); } return alive.current && epoch0.current === stateEpoch(); };
      fetchRef.current[f.kind as Kind](ctl.signal).then(
        (v) => { if (end()) dispatchRef.current({ t: "answer", kind: f.kind, token: f.token, v }); },
        (e) => { if (end()) dispatchRef.current({ t: "fail", kind: f.kind, token: f.token, status: statusOf(e), at: new Date().toISOString() }); },
      );
    }
    waiters.current = waiters.current.filter((w) => { if (w.kinds.every((k) => mRef.current.recs[k].state === "idle")) { w.res(); return false; } return true; });
    setN((n) => n + 1);
  }, []);
  dispatchRef.current = dispatch;
  useEffect(() => {
    alive.current = true;
    for (const k of FIRST) dispatchRef.current({ t: "ask", kind: k });
    const all = live.current;
    return () => { alive.current = false; all.forEach((x) => { clearTimeout(x.timer); x.ctl.abort(); }); all.clear(); waiters.current.forEach((w) => w.res()); waiters.current = []; };
  }, []);
  const ask = useCallback((kind: Kind, explicit?: boolean) => dispatchRef.current({ t: "ask", kind, explicit }), []);
  /** resolves when none of these kinds has a read waiting or out (what Retry waits for) */
  const settled = useCallback((kinds: Kind[]) => new Promise<void>((res) => { if (kinds.every((k) => mRef.current.recs[k].state === "idle")) res(); else waiters.current.push({ kinds, res }); }), []);
  const rec = (k: Kind) => mRef.current.recs[k];
  const slot = <T,>(k: Kind): Slot<T> => {
    const r = rec(k);
    const v = r.v as T | null;
    return r.read === "fresh" ? { s: "ready", v, stale: false, why: null } : r.read === "never" ? { s: "loading", v, stale: false, why: null } : { s: "failed", v, stale: v !== null, why: r.why };
  };
  return { ask, settled, rec, slot };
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
const runLine = (r: RunRow) => (r.question.trim() ? `${clip(r.question.trim(), QUESTION_MAX)} · open the run` : "open the run");
const runHref = (r: RunRow) => `/research?run=${encodeURIComponent(r.id)}`;

function DetailsBody({ path, getBody, cov, pending = null, queued = null, saveTick = 0, runTick = 0, go }: DetailsProps) {
  const [, again] = useState(0);
  const hubsRef = useRef<Coverage["hubs"]>([]);
  const R = useReader({
    holders: (s) => readDocHolders(path, s), versions: (s) => readVersionsOf(path, s), snaps: (s) => readSnapshotTotal(path, s), list: (s) => readRunsList(s),
    coverage: (s) => readCoverage(path, s), near: (s) => readNearbyTitles(hubsRef.current, s), idea: (s) => readDocIdea(path, s),
  });
  const { ask } = R;
  const holders = R.slot<Holders>("holders"), versions = R.slot<VersionPage>("versions"), snaps = R.slot<number>("snaps");
  const list = R.slot<RunRow[]>("list"), coverage = R.slot<Coverage>("coverage"), near = R.slot<Nearby>("near"), idea = R.slot<DocIdea>("idea");
  hubsRef.current = coverage.v?.hubs ?? [];

  // what was counted from the SAVED text is read again at EVERY confirmed save or adopted version (a counter); ten saves while a read is out make
  // ONE further read (the reader's "again" mark)
  const askSaved = useCallback(() => { ask("holders"); ask("versions"); ask("snaps"); ask("coverage"); }, [ask]);
  const savedSeen = useRef(saveTick);
  useEffect(() => { if (savedSeen.current === saveTick) return; savedSeen.current = saveTick; askSaved(); }, [saveTick, askSaved]);
  // the tool list's numbers moved (a cite placed, a change merged): what they were counted from may have moved too
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } askSaved(); }, [pending, queued, askSaved]);
  // the nearby topics follow the topics' IDENTITY (which topics, reached through which sources, pages and claims), not their number
  const key = hubsKey(coverage.v?.hubs ?? []);
  const keySeen = useRef("");
  useEffect(() => { if (key !== keySeen.current) { keySeen.current = key; if (key !== "") ask("near"); } }, [key, ask]);

  // the runs: research queued on this page ("Research this") is read at once; gaps sent to research (the Coverage tool's own count) too
  const askRuns = useCallback((explicit?: boolean) => { ask("list", explicit); ask("coverage", explicit); }, [ask]);
  const runTickSeen = useRef(runTick);
  useEffect(() => { if (runTickSeen.current !== runTick) { runTickSeen.current = runTick; askRuns(); } }, [runTick, askRuns]);
  const researching = cov.read.s === "ready" && !cov.read.stale ? cov.read.list.counts.researching : null;
  const researchingSeen = useRef(researching);
  useEffect(() => { const was = researchingSeen.current; if (was !== researching) { researchingSeen.current = researching; if (was !== null && researching !== null) askRuns(); } }, [researching, askRuns]);
  // a run started elsewhere, or one that finishes, changes by itself: asked again at the Coverage tool's pace, only while this tool is open and the page is visible
  useEffect(() => {
    const t = setInterval(() => { if (typeof document === "undefined" || !document.hidden) askRuns(); }, RUN_POLL_MS);
    return () => clearInterval(t);
  }, [askRuns]);

  const readAgain = () => { again((n) => n + 1); for (const k of KINDS) ask(k, true); };
  // After a retry the card or note that held the focus is gone (or disabled). Focus goes to the section heading ONLY if the person has not moved
  // on since pressing Retry: a key pressed, a click, or focus taken elsewhere means it is theirs and it is never touched.
  const retry = (id: ProblemId, kinds: Kind[]) => async () => {
    const origin = document.activeElement;
    let moved = false;
    const mark = (e: Event) => { if (e.type === "focusin" && e.target === origin) return; moved = true; };
    const EV = ["pointerdown", "mousedown", "touchstart", "keydown", "focusin"];
    EV.forEach((t) => document.addEventListener(t, mark, true));
    for (const k of kinds) ask(k, true);
    await R.settled(kinds);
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
  const view = describeRuns({ v: R.rec("list").v as RunRow[] | null, read: R.rec("list").read }, { v: coverage.v ? coverage.v.sessions : null, read: R.rec("coverage").read }, path, coverage.v?.unreadable ?? 0);
  const shownRuns = view.out.slice(0, RUNS_SHOWN);
  const folder = folderOf(path);
  const q = (n: number | null) => (n === null ? "not known yet" : `${n} queued`);
  const listDown = list.s === "failed" && list.v === null; // the runs list never answered: its own card says so
  const retryRuns = retry("runs", ["list", "coverage"]);
  const retryTopics = retry("topics", ["coverage", "near"]);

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
        {view.old && <Stale id="runs" onRetry={retryRuns} />}
        {view.failed && !listDown && (
          <p className="meta dtl-incomplete" role="status" data-testid="dtl-runs-incomplete">
            Some research runs could not be read. <button type="button" className="btn xs" onClick={() => void retryRuns()}>Try again</button>
          </p>
        )}
        {!view.reading && view.cutRuns && <p className="meta dtl-cut" data-testid="dtl-runs-cut-list">Showing the newest 1000 runs.</p>}
        {!view.reading && view.cutSessions && <p className="meta dtl-cut" data-testid="dtl-runs-cut-doc">Showing the newest 50 runs.</p>}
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
        {holders.s === "failed" && !holders.stale && <Problem id="sources" why={holders.why!} onRetry={retry("sources", ["holders"])} />}
        {holders.stale && <Stale id="sources" onRetry={retry("sources", ["holders"])} />}
        <Line go={go} id="cites" tool="references"
          a={`${holders.v ? plural(holders.v.cited, "citation") : "Citations not known"}, ${q(queued)}`}
          b={`${holders.v ? plural(holders.v.sources, "source") + (holders.v.attached ? ` (${holders.v.attached} attached without a citation)` : "") + " · " : ""}opens References`} />
        <Line go={go} id="gaps" tool="coverage"
          a={gapsOpen === null ? "Gaps not known yet" : `${plural(gapsOpen, "gap")} open in Coverage`}
          b={`${gapList ? `${gapList.counts.researching} researching, ${gapList.counts.covered} covered · ` : ""}opens Coverage`} />
        <Line go={go} id="changes" tool="history" a={pending === null ? "Changes not known yet" : `${plural(pending, "change")} open`} b="opens History › Changes" />
        <Line go={go} id="runs" to={view.running[0] ? runHref(view.running[0]) : "/research"}
          a={view.reading ? "Reading research runs..." : view.unknown ? "Research runs: not known" : view.rows.length ? `${plural(view.rows.length, "research run")} · ${view.running.length} running${view.waiting ? ` · ${view.waiting} waiting` : ""}` : "No current research runs"}
          b={view.failed ? "Some research runs could not be read." : view.running[0] ? "opens the running run in Research" : "opens Research"} />
        {versions.s === "failed" && !versions.stale && <Problem id="versions" why={versions.why!} onRetry={retry("versions", ["versions"])} />}
        {versions.stale && <Stale id="versions" onRetry={retry("versions", ["versions"])} />}
        {snaps.s === "failed" && !snaps.stale && <Problem id="snaps" why={snaps.why!} onRetry={retry("snaps", ["snaps"])} />}
        {snaps.stale && <Stale id="snaps" onRetry={retry("snaps", ["snaps"])} />}
        <Line go={go} id="text" tool="history" a={`${plural(words_, "word")} · ${plural(sections_, "section")}`}
          b={`${versions.v ? plural(versions.v.total, "version") : versions.s === "loading" ? "reading versions..." : "versions not known"}, ${snaps.v !== null ? plural(snaps.v, "snapshot") : snaps.s === "loading" ? "reading snapshots..." : "snapshots not known"}${versions.v?.unsaved ? " · the newest text is not saved as a version yet" : ""} · opens History`} />
      </Section>

      <Section id="topics" name="Topics, from its sources">
        {coverage.s === "loading" && <Wait id="topics" text="Reading the topics..." />}
        {coverage.s === "failed" && !coverage.stale && <Problem id="topics" why={coverage.why!} onRetry={retryTopics} />}
        {coverage.stale && <Stale id="topics" onRetry={retryTopics} />}
        {facts && facts.total === 0 && <Line go={go} id="topics-none" a="No topics yet" />}
        {facts && facts.total > 0 && (
          <Line go={go} id="topics" to="/library" a={topicShown.length ? topicShown.join(", ") : plural(facts.total, "topic")} b={nearSaid} />
        )}
        {facts && topicShown.length > 0 && topicMore > 0 && <Line go={go} id="topics-more" tool="topics" a={`${topicMore} more ${topicMore === 1 ? "topic" : "topics"}`} b="opens Topics" />}
      </Section>

      <Section id="links" name="Links">
        {idea.s === "loading" && <Wait id="idea" text="Reading where this document came from..." />}
        {idea.s === "failed" && !idea.stale && <Problem id="idea" why={idea.why!} onRetry={retry("idea", ["idea"])} />}
        {idea.stale && <Stale id="idea" onRetry={retry("idea", ["idea"])} />}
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
