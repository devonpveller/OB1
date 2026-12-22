// The Details tool of the document screen, in the canvas's sections (rwr-doc-details-fid; canvas project/Document.dc.html, tool 'det'):
//   Status: active   what is going on now (this document's research runs that are running or waiting)
//   Status: pending  what waits for the person (changes to review, references queued)
//   Content          citations, gaps, changes, research runs, podcasts, words and versions
//   Topics, from its sources     and the nearby ones
//   Links            the idea the document came from, its folder
// Every line is a link to the place it comes from (History, References, Coverage, Research, Podcasts, Library, Ideas, Documents) and
// carries nothing but an opaque id in its address. Every number is the number the linked tool shows: queued, changes and gaps are the
// SAME values that sit on the tool list (DocEditor passes them), so the two cannot disagree and both move together.
//
// Several independent reads feed this panel (details-data.ts says which). Each one lives in its own slot: loading, ready or failed (with
// the status and a card that says what happened and what happens next); one that fails or never answers (DEADLINE_MS) changes only the
// lines that need it, and a failure after an answer keeps the answer ("as of the last read"). A late answer is still taken.
// "Active" things are read again every RUN_POLL_MS while a run is out (and never otherwise), only while this tool is open and the page is
// visible; the tab is keyed by the person and the document, so another person or document starts from nothing, and the answer of a read
// made for the previous person is dropped (state epoch). Nothing is kept in the browser.
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import {
  classOf, clip, DEADLINE_MS, detailLine, folderOf, isOut, NEARBY_SHOWN, plural, QUESTION_MAX, readDocIdea, readDocRuns, readSnapshotTotal,
  readTopicFacts, RUN_POLL_MS, RUNS_SHOWN, sectionCount, statusOf, TOPICS_SHOWN, wordCount, type DocIdea, type TopicFacts, type Why,
} from "./details-data";
import { readHolders, type HolderRow } from "./refs-data";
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
  go: (tab: TabId) => void;
};

export function DetailsTab(props: DetailsProps) {
  return <DetailsBody key={props.subject + "|" + props.path} {...props} />;
}

// ── one read, one slot ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Slot<T> = { s: "loading" | "ready" | "failed"; v: T | null; stale: boolean; why: Why };
const LOADING: Slot<never> = { s: "loading", v: null, stale: false, why: null };

function useSlot<T>(read: () => Promise<T>): [Slot<T>, () => Promise<void>] {
  const [sl, setSl] = useState<Slot<T>>(LOADING);
  const alive = useRef(true);
  const gen = useRef(0);
  const epoch0 = useRef(stateEpoch()); // a change of person bumps it: what was read for the previous person is dropped, not shown
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const readRef = useRef(read);
  readRef.current = read;
  const load = useCallback((): Promise<void> => {
    const mine = ++gen.current;
    if (timer.current) clearTimeout(timer.current);
    const current = () => alive.current && mine === gen.current && epoch0.current === stateEpoch();
    const fail = (status: number) => setSl((p) => ({ s: "failed", v: p.v, stale: p.v !== null, why: { status, at: new Date().toISOString() } }));
    setSl((p) => (p.v !== null ? p : LOADING)); // an answer already known stays on the screen while it is read again
    timer.current = setTimeout(() => { timer.current = null; if (current()) fail(-1); }, DEADLINE_MS);
    return readRef.current().then(
      (v) => { if (!current()) return; if (timer.current) clearTimeout(timer.current); timer.current = null; setSl({ s: "ready", v, stale: false, why: null }); },
      (e) => { if (!current()) return; if (timer.current) clearTimeout(timer.current); timer.current = null; fail(statusOf(e)); },
    );
  }, []);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; if (timer.current) clearTimeout(timer.current); }; }, [load]);
  return [sl, load];
}

// ── the words of a failed read (the app's own: a service's text never gets in) ───────────────────────────────────────────────
// One card per kind of failure, each with its own literal words (the source scan in fixlink.test.tsx wants words("...") at the card); the
// title above it says which read it was. The kinds: signed out (401, the one the person can fix), gone (404), an answer the page cannot use
// (200 with the wrong shape), no answer in time, a dropped connection, and the server's own trouble (5xx and the rest).
const TITLE = {
  runs: "Research runs of this document", sources: "Citations of this document", versions: "Versions of this document",
  snaps: "Snapshots of this document", topics: "Topics of this document", idea: "The idea this document came from",
} as const;
export type ProblemId = keyof typeof TITLE;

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
      {cls === "gone" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server says it is no longer there.")}
        next={words("The document may have been moved or removed. The other lines here are not affected; Retry reads it again.")} />}
      {cls === "unreadable" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server answered with something this page cannot use.")}
        next={words("Nothing was changed. Retry reads it again, and the other lines here are not affected.")} />}
      {cls === "noanswer" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server did not answer in time.")}
        next={words("Nothing was changed. If the server answers later this panel takes the answer by itself, and Retry asks again.")} />}
      {cls === "dropped" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the connection to the server dropped.")}
        next={words("Nothing was changed. Retry asks again, and the other lines here are not affected.")} />}
      {cls === "server" && <FailureCard testid={testid} fixable={false} onRetry={onRetry} details={details}
        what={words("This could not be read: the server could not do it just now.")}
        next={words("Nothing was changed. Retry asks again, and the other lines here are not affected.")} />}
    </div>
  );
}
function Stale({ id, onRetry }: { id: string; onRetry: () => Promise<void> }) {
  return (
    <p className="meta dtl-stale" role="status" data-testid={`dtl-${id}-stale`}>
      This could not be read again just now; what is shown is as of the last read. <button type="button" className="btn xs" onClick={() => void onRetry()}>Try again</button>
    </p>
  );
}

// ── one line ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Pill = "run" | "wait";
type LineProps = { id: string; a: string; b?: string; badge?: string; pill?: Pill; tool?: TabId; to?: string; go: (t: TabId) => void };
const toolHref = (t: TabId) => `${window.location.pathname}?tool=${t}`;
function Line({ id, a, b, badge, pill, tool, to, go }: LineProps) {
  const inner = <><span className="dtl-a">{a}</span>{b ? <span className="meta dtl-b">{b}</span> : null}</>;
  const plain = (e: MouseEvent) => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  return (
    <div className="dtl-item" data-testid={`dtl-${id}`}>
      {tool ? <a className="dtl-link" href={toolHref(tool)} data-testid={`dtl-${id}-go`} onClick={(e) => { if (plain(e)) { e.preventDefault(); go(tool); } }}>{inner}</a>
        : to ? <Link className="dtl-link" to={to} data-testid={`dtl-${id}-go`}>{inner}</Link>
        : <span className="dtl-link">{inner}</span>}
      {badge ? <span className={`pill ${pill ?? ""}`} data-testid={`dtl-${id}-badge`}>{badge}</span> : null}
    </div>
  );
}
function Section({ id, name, note, action, children }: { id: string; name: string; note?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="dtl-sec" data-testid={`dtl-sec-${id}`} aria-labelledby={`dtl-h-${id}`}>
      <div className="dtl-sec-head"><h3 className="lab dtl-lab" id={`dtl-h-${id}`}>{name}</h3>{note ? <span className="meta">{note}</span> : null}{action}</div>
      {children}
    </section>
  );
}
const Wait = ({ id, text }: { id: string; text: string }) => <p className="meta dtl-wait" role="status" data-testid={`dtl-${id}-loading`}>{text}</p>;

const num = (n: number | null | undefined) => (typeof n === "number" ? n : null);
const runLine = (r: RunRow) => `${r.question.trim() ? clip(r.question.trim(), QUESTION_MAX) : "A question without words"} · open the run`;

function DetailsBody({ path, getBody, cov, pending = null, queued = null, go }: DetailsProps) {
  const [text, setText] = useState(() => getBody());
  const [holders, reloadHolders] = useSlot<HolderRow[]>(() => readHolders(path));
  const [versions, reloadVersions] = useSlot<VersionPage>(() => readVersions(path));
  const [snaps, reloadSnaps] = useSlot<number>(() => readSnapshotTotal(path));
  const [runs, reloadRuns] = useSlot<RunRow[]>(() => readDocRuns(path));
  const [topics, reloadTopics] = useSlot<TopicFacts>(() => readTopicFacts(path));
  const [idea, reloadIdea] = useSlot<DocIdea>(() => readDocIdea(path));

  // the tool list's numbers moved (a cite placed, a change merged): what they were counted from may have moved too, so read it again
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    void reloadHolders(); void reloadVersions(); void reloadSnaps();
  }, [pending, queued, reloadHolders, reloadVersions, reloadSnaps]);

  // a run that is out changes by itself: read the list again at the Coverage tool's pace, only while one is out and the page is visible
  const out = (runs.v ?? []).some(isOut);
  useEffect(() => {
    if (!out) return;
    const t = setInterval(() => { if (typeof document === "undefined" || !document.hidden) void reloadRuns(); }, RUN_POLL_MS);
    return () => clearInterval(t);
  }, [out, reloadRuns]);

  const readAgain = () => { setText(getBody()); void Promise.all([reloadHolders(), reloadVersions(), reloadSnaps(), reloadRuns(), reloadTopics(), reloadIdea()]); };

  const list = cov.read.s === "ready" && !cov.read.stale ? cov.read.list : null;
  const gapsOpen = num(cov.open);
  const runRows = runs.v ?? [];
  const outRuns = runRows.filter(isOut);
  const shownRuns = outRuns.slice(0, RUNS_SHOWN);
  const folder = folderOf(path);
  const words_ = wordCount(text), sections_ = sectionCount(text);
  const rows = holders.v;
  const cited = rows ? rows.filter((r) => r.origin !== "added").length : null;
  const attached = rows ? rows.length - (cited ?? 0) : null;
  const q = (n: number | null) => (n === null ? "not known yet" : `${n} queued`);

  const topicShown = topics.v ? topics.v.named.slice(0, TOPICS_SHOWN) : [];
  const topicMore = topics.v ? topics.v.total - topicShown.length : 0;

  return (
    <div className="dtl" data-testid="details">
      <Section id="active" name="Status: active" note="happening now"
        action={<button type="button" className="dtl-again" data-testid="dtl-refresh" onClick={readAgain}>Read again</button>}>
        {runs.s === "loading" && <Wait id="runs" text="Reading the research runs of this document..." />}
        {runs.s === "failed" && !runs.stale && <Problem id="runs" why={runs.why!} onRetry={reloadRuns} />}
        {runs.stale && <Stale id="runs" onRetry={reloadRuns} />}
        {runs.v && outRuns.length === 0 && <Line go={go} id="active-none" a="No research run is running for this document" />}
        {shownRuns.map((r) => (
          <Line key={r.id} go={go} id={`active-run-${r.id}`} to={`/research?run=${encodeURIComponent(r.id)}`}
            a={`Research run · ${r.group === "queued" ? "waiting to start" : plural(r.branches, "branch", "branches") + " so far"}`} b={runLine(r)}
            badge={r.group === "queued" ? "queued" : "running"} pill={r.group === "queued" ? "wait" : "run"} />
        ))}
        {outRuns.length > RUNS_SHOWN && <Line go={go} id="active-runs-more" to="/research" a={`${outRuns.length - RUNS_SHOWN} more research ${outRuns.length - RUNS_SHOWN === 1 ? "run" : "runs"} running or waiting`} b="opens Research" />}
        <Line go={go} id="active-podcasts" to="/podcasts" a="Podcasts: not available for this document yet" badge="unavailable" pill="wait"
          b="The server cannot list podcasts by document yet. Opens Podcasts." />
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
        {holders.s === "failed" && !holders.stale && <Problem id="sources" why={holders.why!} onRetry={reloadHolders} />}
        {holders.stale && <Stale id="sources" onRetry={reloadHolders} />}
        <Line go={go} id="cites" tool="references"
          a={`${cited === null ? "Citations not known" : plural(cited, "citation")}, ${q(queued)}`}
          b={`${rows ? plural(rows.length, "source") + (attached ? ` (${attached} attached without a citation)` : "") + " · " : ""}opens References`} />
        <Line go={go} id="gaps" tool="coverage"
          a={gapsOpen === null ? "Gaps not known yet" : `${plural(gapsOpen, "gap")} open in Coverage`}
          b={`${list ? `${list.counts.researching} researching, ${list.counts.covered} covered · ` : ""}opens Coverage`} />
        <Line go={go} id="changes" tool="history" a={pending === null ? "Changes not known yet" : `${plural(pending, "change")} open`} b="opens History › Changes" />
        {runs.s === "failed" && !runs.v
          ? <Line go={go} id="runs" to="/research" a="Research runs: not known" b="They could not be read; see Status: active. Opens Research" badge="unavailable" pill="wait" />
          : <Line go={go} id="runs" to={outRuns[0] ? `/research?run=${encodeURIComponent(outRuns[0].id)}` : "/research"}
              a={runs.v ? `${plural(runRows.length, "research run")} · ${outRuns.length} running` : "Reading research runs..."}
              b={outRuns[0] ? "opens the running run in Research" : "opens Research"} />}
        <Line go={go} id="podcasts" to="/podcasts" a="Podcasts: not available for this document yet" badge="unavailable" pill="wait" b="opens Podcasts (all of them: the server cannot filter by document yet)" />
        {versions.s === "failed" && !versions.stale && <Problem id="versions" why={versions.why!} onRetry={reloadVersions} />}
        {versions.stale && <Stale id="versions" onRetry={reloadVersions} />}
        {snaps.s === "failed" && !snaps.stale && <Problem id="snaps" why={snaps.why!} onRetry={reloadSnaps} />}
        {snaps.stale && <Stale id="snaps" onRetry={reloadSnaps} />}
        <Line go={go} id="text" tool="history" a={`${plural(words_, "word")} · ${plural(sections_, "section")}`}
          b={`${versions.v ? plural(versions.v.total, "version") : versions.s === "loading" ? "reading versions..." : "versions not known"}, ${snaps.v !== null ? plural(snaps.v, "snapshot") : snaps.s === "loading" ? "reading snapshots..." : "snapshots not known"}${versions.v?.unsaved ? " · the newest text is not saved as a version yet" : ""} · opens History`} />
      </Section>

      <Section id="topics" name="Topics, from its sources">
        {topics.s === "loading" && <Wait id="topics" text="Reading the topics..." />}
        {topics.s === "failed" && !topics.stale && <Problem id="topics" why={topics.why!} onRetry={reloadTopics} />}
        {topics.stale && <Stale id="topics" onRetry={reloadTopics} />}
        {topics.v && topics.v.total === 0 && <Line go={go} id="topics-none" a="No topics yet" b="Topics appear when this document cites sources." />}
        {topics.v && topics.v.total > 0 && (
          <Line go={go} id="topics" to="/library"
            a={topicShown.length ? topicShown.join(", ") : plural(topics.v.total, "topic") + ", each from a single source"}
            b={`${topics.v.nearby.length ? `and nearby: ${topics.v.nearby.slice(0, NEARBY_SHOWN).join(", ")}` : topics.v.nearbyUnread ? "nearby topics could not be read" : "no nearby topics"} · opens Library`} />
        )}
        {topics.v && topicShown.length > 0 && topicMore > 0 && <Line go={go} id="topics-more" tool="topics" a={`${topicMore} more ${topicMore === 1 ? "topic" : "topics"}`} b="opens Topics" />}
      </Section>

      <Section id="links" name="Links">
        {idea.s === "loading" && <Wait id="idea" text="Reading where this document came from..." />}
        {idea.s === "failed" && !idea.stale && <Problem id="idea" why={idea.why!} onRetry={reloadIdea} />}
        {idea.stale && <Stale id="idea" onRetry={reloadIdea} />}
        {idea.s === "ready" && idea.v === null && <Line go={go} id="idea-none" a="Not made from an idea" />}
        {idea.v && <Line go={go} id="idea" to={`/ideas?idea=${encodeURIComponent(idea.v.id)}`} a={idea.v.title ? `Idea: ${clip(idea.v.title, QUESTION_MAX)}` : "The idea this document came from"} b="opens Ideas" />}
        <Line go={go} id="folder" to="/documents" a={folder ? `Folder ${folder}` : "Not in a folder"} b="see it in Documents" />
      </Section>
    </div>
  );
}
