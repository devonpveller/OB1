// The Research screen (rwr-research-runs, screens 5-6): the person's own runs as a list with state counts, grouped by date,
// document or topic, and one run as a live tree they can steer, add a follow-up to, stop, archive and open as a document.
//
// The rules this screen keeps (each has a test):
//  - it is drawn for ONE known subject, under a key made of that subject: a different person on the page (the shell's periodic
//    whoami read, no reload) drops the list, the open run, every draft, the confirm and the live stream with it;
//  - every read is the server's own for the signed-in person (lib/api.ts, same-origin /workbench/* only): another person's run is
//    never listed, counted, grouped or opened (the same one sentence as a missing run); nothing is kept in the browser and no
//    title or question is in the page title, a toast or the address (the address holds the run's id only);
//  - the open run updates by itself: its server-sent stream says "something changed" and the run is read again, so a new branch
//    appears with no reload; a dropped stream reconnects while the run still runs;
//  - there is ONE Steer (a branch at the next steering point); Stop run asks first (and while that question is open Archive is off);
//    archive is the person's own view state and can be undone; "open the report as a document" makes a new document of their own;
//  - the screen is the approved canvas (v95): the run list, the tree and the node panel are three columns, the panel BESIDE the tree
//    (stacked only when the screen is too narrow for three); the Tree / Discussion / Report switch is on every view (Discussion and
//    Report are stubs until they exist); "Established so far" (rwr-stance-map) and "A choice is waiting" (rwr-choice-point) are not
//    drawn until those items land;
//  - every failure says what happened, whether the person can fix it, what happens next, and has Try again and Show details (Failure).
import { sameWords } from "../../components/textcheck/edit";
import { already, maybe, notNoted, OUT_OF_DATE, QUIET, refused } from "../../components/textcheck/words";
import { isNothing, outOfDate, Starts } from "../../components/textcheck/known";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ScreenProps } from "../../routes";
import { navigate } from "../../lib/router";
import { Link } from "../../shell/Link";
import { peekCached, rememberCached, syncKeptSubject, useKeptQuery } from "../../lib/kept-query";
import { KeptField } from "../../components/kept/KeptBox";
import { useToast } from "../../shell/Toast";
import { ago } from "../home/home-data";
import {
  archiveRun, cancelRun, detailsOf, documentHref, documentName, GROUP_LABEL, groupRuns, KIND_LABEL, KIND_SUB, readRun, readRuns, reportAsDocument, steerRun, streamRun, unarchiveRun,
  type Counts, type Group, type GroupBy, type Outcome, type RunDetail, type RunNode, type RunRow,
} from "./runs-data";
import { Failure } from "./Failure";
import { statusDetails, type Details } from "./details";
import { PrivateJobs } from "./PrivateJobs";
import { PodAbout } from "../../components/about";
import "./research.css";

export const RECONNECT_MS = 1500;
export const REFRESH_MS = 250;
const NO_RUN = "That run is not available.";

export function Research({ subject, whoAnswered }: Pick<ScreenProps, "subject" | "whoAnswered">) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <section className="screen research" data-testid="research">
        <h1 className="sr-only">Research</h1>
        {whoAnswered
          ? <p className="meta" data-testid="research-failed">Could not tell who you are, so nothing is shown. <button type="button" onClick={() => window.location.reload()}>Try again</button></p>
          : <p className="meta" role="status" data-testid="research-waiting">Checking who you are...</p>}
      </section>
    );
  }
  syncKeptSubject(known);
  return <ResearchFor key={known} subject={known} />;
}

type Filter = Group | "archived" | null;
type View = "tree" | "discussion" | "report";
const VIEWS: { id: View; label: string }[] = [{ id: "tree", label: "Tree" }, { id: "discussion", label: "Discussion" }, { id: "report", label: "Report" }];

// The list read keeps what it has while it is read again (after an archive, a steer or a stop): the open run and a draft must
// not be dropped by a refresh of the counts.
type ListState = { state: "loading" } | { state: "failed"; details: Details } | { state: "ok"; data: { runs: RunRow[]; counts: Counts } };
function useRuns(): [ListState, () => void] {
  // the last list of this person's runs (memory only) shows at once and is read again in the background (rwr-r3-memory)
  const [list, setList] = useState<ListState>(() => { const c = peekCached<Extract<ListState, { state: "ok" }>["data"]>("runs", "list"); return c ? { state: "ok", data: c } : { state: "loading" }; });
  const alive = useRef(true);
  const token = useRef(0);
  const reload = useCallback(() => {
    const t = ++token.current;
    readRuns().then(
      (data) => { if (alive.current && t === token.current) { rememberCached("runs", "list", data); setList({ state: "ok", data }); } },
      (e) => { if (alive.current && t === token.current) setList((s) => (s.state === "ok" ? s : { state: "failed", details: detailsOf(e) })); },
    );
  }, []);
  useEffect(() => { alive.current = true; reload(); return () => { alive.current = false; }; }, [reload]);
  return [list, () => { setList((s) => (s.state === "ok" ? s : { state: "loading" })); reload(); }];
}

function ResearchFor({ subject }: { subject: string }) {
  const [list, reload] = useRuns();
  const [filter, setFilter] = useState<Filter>(null);
  const kept = useKeptQuery("runs"); // Find a run: its last query and recent ones are kept for me on the server (rwr-r3-memory)
  const [by, setBy] = useState<GroupBy>("document"); // the artboard's default
  const [view, setView] = useState<View>("tree");
  const selected = new URLSearchParams(window.location.search).get("run");
  const data = list.state === "ok" ? list.data : null;

  const shown = useMemo(() => {
    if (!data) return [];
    const needle = kept.text.trim().toLowerCase();
    const has = (r: { question: string; topic: string | null; document: string | null }) =>
      needle === "" || [r.question, r.topic ?? "", r.document ?? ""].some((x) => x.toLowerCase().includes(needle));
    return data.runs.filter((r) => (filter === "archived" ? r.archived : !r.archived && (filter === null || r.group === filter)) && has(r));
  }, [data, filter, kept.text]);
  const groups = useMemo(() => groupRuns(shown, by), [shown, by]);
  const open = (id: string) => navigate("/research?run=" + encodeURIComponent(id));

  return (
    <section className="screen research" data-testid="research">
      <div className="rs-head">
        <h1>Research</h1>
        <span className="meta rs-lede">Each run is a tree: the question is the root, follow-ups and gap passes hang off it.</span>
        <ViewSwitch view={view} onView={setView} />
      </div>
      {list.state === "loading" && <p className="meta" role="status" data-testid="runs-loading">Loading your runs...</p>}
      {list.state === "failed" && (
        <Failure testid="runs-failed" what="Could not load your runs." fix={null} next="Nothing was changed. It usually passes: try again in a moment."
          onRetry={reload} details={list.details} />
      )}
      {data && (
        <div className="rs-cols" data-testid="run-columns">
          <aside className="rs-list" data-testid="runs-list" aria-label="All research runs">
            <KeptField kept={kept} ariaLabel="Find a run" placeholder="Find a run" className="kq-field-runs" testid="runs-find" />
            <Counters counts={data.counts} filter={filter} onFilter={setFilter} />
            <div className="rs-by-row">
              <span className="meta">Group by</span>
              <div className="rs-segs" role="group" aria-label="Group runs by">
                {(["document", "topic", "date"] as GroupBy[]).map((g) => (
                  <button key={g} type="button" className={"rs-seg" + (by === g ? " on" : "")} aria-pressed={by === g} onClick={() => setBy(g)} data-testid={"by-" + g}>
                    {g === "date" ? "Date" : g === "document" ? "Document" : "Topic"}
                  </button>
                ))}
              </div>
            </div>
            <div className="rs-scroll">
              {data.runs.length === 0 && (
                <p className="empty" data-testid="runs-empty">You have no research yet. <Link to="/research/start">Start research</Link></p>
              )}
              {data.runs.length > 0 && shown.length === 0 && <p className="meta" data-testid="runs-none">{kept.text.trim() !== "" ? "No run has that in it." : "No runs here."}</p>}
              {groups.map((g) => (
                <section key={g.key} className="rs-group" aria-label={g.header} data-testid="run-group">
                  <h2 className="rs-gh" data-testid="group-header">{g.header} <span className="count">{g.runs.length}</span></h2>
                  <ul className="rs-rows">
                    {g.runs.map((r) => <li key={r.id}><RunRowButton r={r} on={r.id === selected} open={open} /></li>)}
                  </ul>
                </section>
              ))}
            </div>
            <p className="meta rs-foot">Archived runs keep their sources and claims in the library.</p>
          </aside>
          {selected
            ? <RunView key={selected} id={selected} subject={subject} view={view} onView={setView} changed={reload} />
            : <div className="rs-card rs-span" id="rs-p" role="tabpanel" aria-labelledby={"rs-t-" + view} data-testid="run-detail-area"><p className="meta" data-testid="pick-run">Pick a run to see its tree.</p></div>}
        </div>
      )}
      <PrivateJobs />
    </section>
  );
}

// Tree / Discussion / Report: on every research view. Discussion and Report are stubs until they exist.
function ViewSwitch({ view, onView }: { view: View; onView: (v: View) => void }) {
  const key = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const at = VIEWS.findIndex((v) => v.id === view);
    const next = VIEWS[(at + (e.key === "ArrowRight" ? 1 : VIEWS.length - 1)) % VIEWS.length].id;
    onView(next);
    document.getElementById("rs-t-" + next)?.focus();
  };
  return (
    <div role="tablist" aria-label="View of this run" className="rs-switch" onKeyDown={key}>
      {VIEWS.map((v) => (
        <button key={v.id} type="button" role="tab" id={"rs-t-" + v.id} aria-selected={view === v.id} aria-controls="rs-p" tabIndex={view === v.id ? 0 : -1}
          className={"rs-sw" + (view === v.id ? " on" : "")} onClick={() => onView(v.id)} data-testid={"tab-" + v.id}>{v.label}</button>
      ))}
    </div>
  );
}

function Counters({ counts, filter, onFilter }: { counts: Counts; filter: Filter; onFilter: (f: Filter) => void }) {
  const items: { k: Group | "archived" | "all"; n: number }[] = [
    { k: "all", n: counts.total }, { k: "running", n: counts.running }, { k: "queued", n: counts.queued }, { k: "done", n: counts.done }, { k: "stopped", n: counts.stopped }, { k: "archived", n: counts.archived },
  ];
  return (
    <div className="rs-counts" role="group" aria-label="Runs by state" data-testid="run-counts">
      {items.map(({ k, n }) => {
        const on = k === "all" ? filter === null : filter === k;
        return (
          <button key={k} type="button" className={"rs-chip" + (on ? " sel" : "")} aria-pressed={on} data-testid={"count-" + k}
            onClick={() => onFilter(k === "all" ? null : filter === k ? null : k)}>
            {GROUP_LABEL[k]} <span className="count" data-testid={"count-n-" + k}>{n}</span>
          </button>
        );
      })}
    </div>
  );
}

const pillOf = (g: Group): [string, string] => (g === "running" ? ["running", "run"] : g === "queued" ? ["queued", "wait"] : g === "done" ? ["finished", "done"] : ["stopped", "wait"]);

function RunRowButton({ r, on, open }: { r: RunRow; on: boolean; open: (id: string) => void }) {
  const [label, kind] = pillOf(r.group);
  return (
    <button type="button" className={"rs-row" + (on ? " on" : "")} aria-current={on ? "true" : undefined} onClick={() => open(r.id)} data-testid="run-row">
      <span className="rs-row-main">
        <span className="rs-q" data-testid="run-question">{r.question || "(no question)"}</span>
        <span className="meta">{[ago(r.created_at), r.topic, r.branches ? r.branches + (r.branches === 1 ? " branch" : " branches") : ""].filter(Boolean).join(" · ")}</span>
      </span>
      <span className={"pill " + kind}>{r.archived ? "archived" : label}</span>
    </button>
  );
}

// ── one run ────────────────────────────────────────────────────────────────────────────────
type RunState = { state: "loading" } | { state: "gone" } | { state: "failed"; details: Details } | { state: "ok"; d: RunDetail };
type Note = { what: string; next: string; details: Details; retry: () => void };

function RunView({ id, subject, view, onView, changed }: { id: string; subject: string; view: View; onView: (v: View) => void; changed: () => void }) {
  const toast = useToast();
  const [state, setState] = useState<RunState>({ state: "loading" });
  const [sel, setSel] = useState<string | null>(null);
  const [form, setForm] = useState<boolean>(false);
  const [draft, setDraft] = useState("");
  const [confirmFor, setConfirmFor] = useState<string | null>(null); // the run the Stop question was opened on (never another run's)
  const [busy, setBusy] = useState(false);
  const [about, setAbout] = useState(false); // the shared About dialog ("Discuss it as a podcast") for this run
  const [note, setNote] = useState<Note | null>(null);
  const steers = useRef(new Starts()); // the steers sent from here whose answer never came
  const alive = useRef(true);
  const token = useRef(0);
  const running = state.state === "ok" && state.d.running;

  const load = useCallback(async () => {
    const t = ++token.current;
    try {
      const d = await readRun(id);
      if (!alive.current || t !== token.current) return;
      setState(d ? { state: "ok", d } : { state: "gone" });
    } catch (e) {
      if (alive.current && t === token.current) setState((v) => (v.state === "ok" ? v : { state: "failed", details: detailsOf(e) }));
    }
  }, [id]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; }; }, [load]);

  // live: while the run runs, its stream says "something changed"; the run is read again (coalesced), so a new branch shows
  // with no reload. A dropped stream reconnects while the run still runs; when it ends, the final state is read.
  useEffect(() => {
    if (!running) return;
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { if (!timer) timer = setTimeout(() => { timer = undefined; void load(); }, REFRESH_MS); };
    (async () => {
      while (!ac.signal.aborted) {
        const status = await streamRun(id, later, ac.signal);
        if (ac.signal.aborted) return;
        later();
        if (status === 404) return;
        await new Promise((r) => setTimeout(r, RECONNECT_MS));
      }
    })();
    return () => { ac.abort(); if (timer) clearTimeout(timer); };
  }, [running, id, load]);

  const wrap = (children: React.ReactNode) => <div className="rs-card rs-span" id="rs-p" role="tabpanel" aria-labelledby={"rs-t-" + view} data-testid="run-detail-area">{children}</div>;
  if (state.state === "loading") return wrap(<p className="meta" role="status" data-testid="run-loading">Opening the run...</p>);
  if (state.state === "gone") return wrap(<p className="meta" data-testid="run-gone">{NO_RUN}</p>);
  if (state.state === "failed") {
    return wrap(<Failure testid="run-failed" what="Could not open this run." fix={null} next="Nothing was changed. It usually passes: try again in a moment." onRetry={() => void load()} details={state.details} />);
  }
  const d = state.d;
  const root = d.nodes.find((n) => n.parent_job_id === null) ?? d.nodes[0];
  const node = d.nodes.find((n) => n.id === sel) ?? root;
  const stepId = d.next_steering_point?.step_id ?? null;
  const steerable = d.can_act && !!stepId && d.run.group !== "stopped";
  const confirming = confirmFor === id;

  // what a refused or failed action says: what happened, that it is not the person's to fix, what happens next
  const say = (o: Outcome, retry: () => void, gone = NO_RUN): Note | null => {
    if (o.ok) return null;
    const details = statusDetails(o.status);
    if (o.kind === "gone") return { what: gone, next: "Nothing was changed. It may have been removed: pick another run from the list.", details, retry };
    if (o.kind === "conflict") return { what: "That cannot be done in this run's state now.", next: "Nothing was changed. The run has moved on; it is read again so you can see where it stands.", details, retry };
    if (o.kind === "unavailable") return { what: "Not available right now.", next: "Nothing was changed. It usually passes: try again in a moment.", details, retry };
    return { what: "That did not work.", next: "Nothing was changed. Try again; if it keeps failing, the details tell whoever looks after the workbench what happened.", details, retry };
  };
  const run = async (f: () => Promise<Outcome>, after: () => void, gone?: string) => {
    if (busy) return;
    setBusy(true); setNote(null);
    const o = await f();
    if (!alive.current) return;
    setBusy(false);
    const m = say(o, () => void run(f, after, gone), gone);
    if (m) { setNote(m); if (!o.ok && o.kind === "conflict") void load(); return; }
    after();
    void load(); changed();
  };

  const doArchive = () => run(() => archiveRun(id), () => toast({ message: "Archived.", undoLabel: "Undo", onUndo: () => { void unarchiveRun(id).then(() => { void load(); changed(); }); } }));
  const doUnarchive = () => run(() => unarchiveRun(id), () => toast({ message: "Unarchived." }));
  const doStop = () => run(() => cancelRun(id), () => { setConfirmFor(null); toast({ message: "Stopped." }); });
  // rw-research-text-check: the person typed these words, and the line under the box says where they go. A steer whose answer is lost
  // may have started, so "Nothing was changed" is said only when the server said no and no earlier one is open
  const doSend = async () => {
    const text = sameWords(draft);
    if (!text || !stepId || busy) return;
    setBusy(true); setNote(null);
    const ended = steers.current.begin(text);
    const { out, repeated, known } = await steerRun(id, stepId, text);
    ended(known ?? "runs");
    if (!alive.current) return;
    setBusy(false);
    if (!known) {
      setForm(false); setDraft("");
      toast({ message: repeated ? already(repeated, "text") : "Steered: a new branch is on its way." });
      void load(); changed();
      return;
    }
    const retry = () => void doSend();
    if (known.kind !== "refused") {
      const until = steers.current.until(text, known.onceForS);
      setNote({ what: known.kind === "unknown" ? "No clear answer came back." : "The workbench could not note it.", next: known.kind === "unknown" ? maybe(known, until, false) : notNoted(known, until, false), details: statusDetails(out.ok ? 0 : out.status), retry });
      void load();
      return;
    }
    const m = say(out, retry, "This run can no longer be steered.")!;
    const next = outOfDate(known.error) ? OUT_OF_DATE : m.next;
    setNote({ ...m, next: refused(steers.current.past(), isNothing(steers.current.past()) ? next : next.replace(/^Nothing was changed\. /, "")) });
    if (!out.ok && out.kind === "conflict") void load();
  };
  const doReport = async () => {
    if (busy) return;
    setBusy(true); setNote(null);
    const o = await reportAsDocument(id);
    if (!alive.current) return;
    setBusy(false);
    if (o.ok && o.path) { toast({ message: "Opened the report as a document." }); navigate(documentHref(o.path)); return; }
    if (!o.ok && o.kind === "conflict") setNote({ what: "This run has no report yet.", next: "Nothing was changed. The report appears once the run reaches its report step.", details: statusDetails(o.status), retry: () => void doReport() });
    else setNote(say(o.ok ? { ok: false, kind: "failed", status: 0 } : o, () => void doReport()));
  };

  const report = (
    <button type="button" onClick={doReport} disabled={busy || !root.has_report} data-testid="act-report">Open the report as a document</button>
  );
  const attached = d.run.document ? documentName(d.run.document) : "nothing yet";
  const [stLabel, stKind] = pillOf(d.run.group);
  const nodeState = (n: RunNode) => (n.pending ? "queued" : n.status === "done" ? "finished" : n.status);
  // the artboard's report line: a draft that grows, the final one, and (a finished run) one more report per finished branch
  const more = node.id === root.id ? d.nodes.filter((n) => n.id !== root.id && n.has_report).length : 0;
  const repTitle = !node.has_report ? "No report yet" : d.running ? "A draft report is growing" : "The final report is ready";
  const repLine = !node.has_report ? "This step has not reached its report step." : d.running ? "It changes while the run continues and is final when the run finishes."
    : more > 0 ? `${more} more ${more === 1 ? "report" : "reports"}, one per finished branch. Private to you.` : "Private to you. Read it, cite it, or open it as a document.";

  return (
    <>
      {about && <PodAbout kind="run" id={id} label={d.run.question} subject={subject} onClose={() => setAbout(false)} />}
      <section className="rs-card rs-run" data-testid="run" data-run={id}>
        <div className="rs-run-head">
          <span className="rs-tag">research run</span>
          <h2 className="rs-run-q" data-testid="run-title">{d.run.question || "(no question)"}</h2>
          <span className={"pill " + stKind} data-testid="run-state">{d.run.archived ? "archived" : stLabel}</span>
        </div>
        <span className="meta" data-testid="run-attached">{ago(d.run.created_at)} · attached to {attached}</span>
        <div className="rs-view" id="rs-p" role="tabpanel" aria-labelledby={"rs-t-" + view}>
          {view === "tree" && (
            <>
              <p className="meta" data-testid="run-live">{d.running ? "Running: new branches appear here by themselves." : "Finished."}</p>
              <Tree nodes={d.nodes} sel={node.id} onSel={setSel} nodeState={nodeState} />
            </>
          )}
          {view === "discussion" && <p className="empty" data-testid="discussion-empty">Nothing here yet. The live discussion about a run arrives with a later update.</p>}
          {view === "report" && (
            <div data-testid="report-stub" className="rs-stub">
              <p className="empty">Reading a report here arrives with a later update. Until then you can open it as a document.</p>
              {report}
              <button type="button" onClick={() => onView("tree")}>Back to the tree</button>
            </div>
          )}
        </div>
      </section>
      <aside className="rs-card rs-panel" data-testid="node-details" aria-label="Details of the chosen step">
        <div className="rs-panel-top">
          <span className="rs-kind">{KIND_LABEL[node.branch_kind] ?? node.branch_kind}</span>
          <span className={"pill " + (node.open ? "run" : "done")} data-testid="panel-state">{nodeState(node)}</span>
        </div>
        <div className="rs-panel-q" data-testid="panel-question">{node.query || "(no question)"}</div>
        <div className="meta">{[ago(node.created_at), KIND_SUB[node.branch_kind]].filter(Boolean).join(" · ")}</div>
        <div className="rs-rep">
          <span className="rs-rep-t"><b>{repTitle}</b><span className="meta">{repLine}</span></span>
          {node.has_report && <button type="button" className="btn sm pri" onClick={() => onView("report")} data-testid="read-report">{d.running ? "Read the draft" : more > 0 ? "Read the reports" : "Read the report"}</button>}
        </div>
        <div className="rs-tiles">
          <div className="rs-tile"><div className="meta">Sources</div><div className="rs-tile-n" data-testid="src-count">{node.sources.length}</div></div>
          <div className="rs-tile"><div className="meta">Claims</div><div className="rs-tile-n" data-testid="claim-count">{node.claims.length}</div></div>
        </div>
        <h3>Sources</h3>
        {node.sources.length === 0 ? <p className="meta" data-testid="no-sources">No sources read yet.</p> : (
          <ul className="rs-list2" data-testid="sources">
            {node.sources.map((s) => (
              <li key={s.url}><span className="rs-src">{s.title || s.url}</span>{s.title ? <span className="meta rs-url">{s.url}</span> : null}{s.stages.length ? <span className="meta">{s.stages.join(" > ")}</span> : null}</li>
            ))}
          </ul>
        )}
        <h3>Claims</h3>
        {node.claims.length === 0 ? <p className="meta" data-testid="no-claims">No claims from this step.</p> : (
          <ul className="rs-list2" data-testid="claims">{node.claims.map((c) => <li key={c.id}>{c.text}</li>)}</ul>
        )}
        <div className="rs-do">
          {confirming && (
            <div className="rs-form" role="group" aria-label="Stop this run" data-testid="stop-confirm" data-run={id}>
              <p>Stop this run? What it has found so far is kept. It cannot be started again from here.</p>
              <div className="rs-form-actions">
                <button type="button" onClick={() => setConfirmFor(null)} data-testid="stop-keep">Keep it going</button>
                <button type="button" className="danger" onClick={doStop} disabled={busy} data-testid="stop-ok">Stop it</button>
              </div>
            </div>
          )}
          {form && (
            <form className="rs-form" data-testid="steer-form" onSubmit={(e) => { e.preventDefault(); void doSend(); }}>
              <label htmlFor="rs-draft">Which way should it go?</label>
              <textarea id="rs-draft" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} data-testid="steer-text" maxLength={2000} />
              <p className="meta">This starts a new branch from the run's next steering point. The rest of the run carries on. <span data-testid="steer-quiet">{QUIET.typed}</span></p>
              <div className="rs-form-actions">
                <button type="button" onClick={() => { setForm(false); setDraft(""); }} data-testid="steer-cancel">Cancel</button>
                <button type="submit" className="btn pri" disabled={busy || !draft.trim()} data-testid="steer-send">Send</button>
              </div>
            </form>
          )}
          {note && <Failure testid="run-note" what={note.what} fix={null} next={note.next} onRetry={note.retry} details={note.details} />}
          <div className="rs-actions" role="group" aria-label="This run">
            {steerable && <button type="button" onClick={() => { setForm(!form); setNote(null); }} aria-expanded={form} data-testid="act-steer">Steer</button>}
            {report}
            {d.run.group === "done" && !d.run.archived && <button type="button" onClick={() => setAbout(true)} aria-haspopup="dialog" data-testid="act-podcast">Discuss it as a podcast</button>}
            {d.can_act && d.running && <button type="button" onClick={() => setConfirmFor(id)} disabled={confirming} data-testid="act-stop">Stop run…</button>}
            {d.run.archived
              ? <button type="button" className="rs-quiet" onClick={doUnarchive} disabled={busy || confirming} data-testid="act-unarchive">Unarchive</button>
              : <button type="button" className="rs-quiet" onClick={doArchive} disabled={busy || confirming} data-testid="act-archive">Archive run</button>}
          </div>
        </div>
      </aside>
    </>
  );
}

function Tree({ nodes, sel, onSel, nodeState }: { nodes: RunNode[]; sel: string; onSel: (id: string) => void; nodeState: (n: RunNode) => string }) {
  const kids = (pid: string | null) => nodes.filter((n) => n.parent_job_id === pid).sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const one = (n: RunNode): React.ReactNode => {
    const c = kids(n.id);
    return (
      <li key={n.id}>
        <button type="button" className={"rs-node" + (sel === n.id ? " on" : "")} aria-current={sel === n.id ? "true" : undefined} onClick={() => onSel(n.id)} data-testid="tree-node" data-node={n.id} data-status={n.status}>
          <span className="rs-kind">{KIND_LABEL[n.branch_kind] ?? n.branch_kind}</span>
          <span className="rs-nq"><span data-testid="node-question">{n.query}</span><span className="meta rs-sub-line">{[ago(n.created_at), KIND_SUB[n.branch_kind]].filter(Boolean).join(" · ")}</span></span>
          <span className={"pill " + (n.open ? "run" : "done")}>{nodeState(n)}</span>
        </button>
        {c.length > 0 && <ul className="rs-sub">{c.map(one)}</ul>}
      </li>
    );
  };
  const roots = kids(null);
  return <ul aria-label="The run's questions and branches" className="rs-tree" data-testid="tree">{(roots.length ? roots : nodes.slice(0, 1)).map(one)}</ul>;
}
