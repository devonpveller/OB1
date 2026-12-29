// Screen 14, Imports (rwr-imports): everything the signed-in person brought in, whether it worked and why not, who can
// see it, and one link or file to add. Drawn only from that person's own jobs (the intake routes are owner-scoped on
// the server); nothing here is stored in the browser. Messages about an action live INSIDE this screen's subject-keyed
// body, so they are dropped with it when a different person is on the page (no global toast, no dialog).
import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from "react";
import { Link } from "../../shell/Link";
import { setLeaveGuard } from "../../lib/router";
import { getLockedDocument, stateEpoch } from "../../lib/state";
import type { ScreenProps } from "../../routes";
import { ago } from "../home/home-data";
import {
  addInPieces, addOne, cancelUpload, canRetry, canCancel, inletName, beingSent, forgetAborted, isAbortedHere, isFinished, keptAlone, percentOf, POLL_IDLE_MS, POLL_MS, readUploads, reconcileAborted, rememberAborted, resumable, sameUpload, UPLOAD_LIMIT_BYTES,
  cancelJob, failureSaid, fileProblem, FILE_TYPES, FILTERS, fromOf, groupStatus, groupSteps, groupTitle, groupWho, hrefOfPath, isActive, isLost, JOBS_LIMIT, kindOf, landedIn, landedSince, lineMark, lookAtLinks, meantFor, perhapsAdded, perhapsSaved, readRest, sentTogether, sharedAnyway, sharedOnce, unitOf, LIBRARY, linkProblem, littleKind, mayWrite, NOT_DONE, NotSent, passes, pasteLines,
  readDocOptions, readIdeaOptions, readInlets, readJobs, reasonOf, retriedAlready, retryJob, readOutcome, readBatchOutcome, outcomeProblem, rowsOf, SEND_LIMIT, startFiles, startLinks, statusOf, stepsOf, titleOf, uploadProblem, weekOf, whoSees, within, isPrivate,
  BATCH_FILE_LIMIT_BYTES, BATCH_TOTAL_LIMIT_BYTES, MAX_BATCH_FILES, MAX_BATCH_LINES,
  type BatchMade, type Filter, type Outcome as OutcomeRead, type OutcomeTopic, type OutcomeTotals, type Inlet, type Job, type JobsRead, type Landing, type LineLook, type LineRest, type LandingOption, type UploadRow, type WhoSees,
} from "./imports-data";
import { CHECKED, keptWords, lineOf, LITTLE } from "./imports-words";
import { needsPieces } from "../../lib/uploads";
import { readBack } from "../../lib/lost-answer";
import { readAttention } from "../../lib/attention";
import { ChoiceMenu } from "../../components/ChoiceMenu";
import { FailureCard, words } from "../../components/failure";
import { settingsHref, useSearch } from "../../lib/fixlink";
import "./imports.css";

// A big file being sent in pieces from THIS window. It lives in this screen's memory only (never storage, a URL or the
// console): the file stays here so a dropped connection resumes without choosing it again.
type Transfer = {
  key: string; file: File; landing: Landing; who: WhoSees; resumeId: string; received: number;
  state: "uploading" | "paused" | "failed"; reason: string;
};
type Read = { state: "loading" } | { state: "failed" } | { state: "ok"; data: JobsRead };

// Imports is drawn for ONE known subject, as Home is: the body lives under a key made of the last known subject, so a
// different person drops every read in flight, every message and the open form, and reads again.
export function Imports({ subject, whoAnswered, onRetry = () => window.location.reload() }: Partial<ScreenProps> & { onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen imports" data-testid="imports">
        <h1>Imports</h1>
        {whoAnswered
          ? <p className="meta" data-testid="imports-who-failed">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="imports-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <ImportsBody key={known} subject={known} />;
}

function ImportsBody({ subject }: { subject: string }) {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [filter, setFilter] = useState<Filter>("all");
  const [pick, setPick] = useState<string | null>(null);
  const [panel, setPanel] = useState<"details" | "inlets" | "insights">("insights"); // the canvas opens the right panel on Insights for your inlets
  const search = useSearch();
  const [adding, setAdding] = useState(() => new URLSearchParams(search).get("add") === "1"); // a failure card's fix link: /imports?add=1
  const [note, setNote] = useState("");
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [sessions, setSessions] = useState<UploadRow[]>([]);
  const [resuming, setResuming] = useState<UploadRow | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({}); // a row of several items, opened or closed by the person
  const toggle = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState<string | null>(null); // the id of the session whose Remove is waiting for its second click
  useEffect(() => { if (new URLSearchParams(search).get("add") === "1") setAdding(true); }, [search]);
  const live = useRef(true);
  const asked = useRef(0), drawn = useRef(0); // the number of the latest read asked for, and of the one drawn: an older answer never replaces a newer
  const stops = useRef(new Map<string, AbortController>());
  const transfersNow = useRef<Transfer[]>([]); // what is being sent, for the unmount cleanup (it must not close over a stale list)

  const loadSessions = useCallback(() => {
    void readBack(readUploads).then((r) => {
      if (!live.current || !r.ok) return; // a convenience read: a failed one leaves the rows as they are
      reconcileAborted(subject, r.value);
      setSessions(r.value.filter((x) => x.state === "open" || x.state === "finishing"));
    });
  }, [subject]);

  const load = useCallback((quiet = false) => {
    if (!quiet) setRead((r) => (r.state === "ok" ? r : { state: "loading" }));
    const n = ++asked.current;
    const done = readBack(readJobs).then((r) => {
      if (!live.current || n < drawn.current) return;
      drawn.current = n;
      if (r.ok) setRead({ state: "ok", data: r.value });
      else setRead((was) => (quiet && was.state === "ok" ? was : { state: "failed" }));
    });
    loadSessions();
    return done;
  }, [loadSessions]);
  useEffect(() => {
    live.current = true; void load(); const s = stops.current;
    return () => {
      live.current = false;
      // leaving the screen (or another person arriving) stops what this window is sending; the sessions it stopped are remembered, in
      // memory and for this person only, so on return they read 'paused' at once and not 'in another window'
      for (const t of transfersNow.current) if (t.state === "uploading" && t.resumeId) rememberAborted(subject, t.resumeId);
      s.forEach((c) => c.abort()); s.clear();
    };
  }, [load, subject]);
  transfersNow.current = transfers;
  const sending = transfers.some((t) => t.state === "uploading");
  // FU-5: while a transfer runs, closing or reloading the tab asks first, and so does an in-app navigation to another screen
  useEffect(() => {
    if (!sending) return;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onUnload);
    const unguard = setLeaveGuard(() => window.confirm("A big file is still uploading. If you leave this screen the upload stops; you can resume it later by choosing the same file. Leave anyway?"));
    return () => { window.removeEventListener("beforeunload", onUnload); unguard(); };
  }, [sending]);

  const patch = (key: string, f: Partial<Transfer>) => setTransfers((t) => t.map((x) => (x.key === key ? { ...x, ...f } : x)));
  // Send (or continue) one big file, with both choices. The server makes ONE item when it finishes. A refusal it explained ends the upload
  // with a sentence (nothing is kept); a dropped connection pauses it and Resume continues from what the server holds.
  const send = useCallback(async (t: Transfer, adopt = false) => {
    // Every continuation checks that this screen is still the one the person is on: after another person signs in the body is gone
    // (live is false, its pending uploads aborted) and nothing may start in the new person's name.
    if (!live.current) return;
    const ctl = new AbortController(), epoch = stateEpoch();
    stops.current.set(t.key, ctl);
    try {
      await addInPieces(t.file, t.landing, t.who, {
        resumeId: t.resumeId || undefined, adopt, signal: ctl.signal, onStart: (id) => { if (live.current) patch(t.key, { resumeId: id }); },
        onProgress: (received) => { if (live.current) patch(t.key, { received, state: "uploading", reason: "" }); },
        // asked again right before the two writes that make something: the start and the finish
        before: async () => { const no = await mayWrite(subject, epoch); if (no) throw no; },
      });
      if (!live.current) return;
      setTransfers((x) => x.filter((y) => y.key !== t.key));
      setNote("Added. " + sentTo(t.landing, t.who, 1) + " Its status is in the list.");
      void load();
    } catch (e) {
      if (!live.current || ctl.signal.aborted) return;
      if (resumable(e)) patch(t.key, { state: "paused", reason: e instanceof NotSent ? e.message : "The connection dropped. What was sent is not lost: Resume carries on where it stopped." });
      else { patch(t.key, { state: "failed", reason: uploadProblem(e) }); loadSessions(); }
    } finally {
      stops.current.delete(t.key);
    }
  }, [load, loadSessions, subject]);
  const startTransfer = (file: File, landing: Landing, who: WhoSees, resumeId = "") => {
    if (!live.current) return;
    if (resumeId) forgetAborted(subject, resumeId); // sent from here again: it is this window's transfer now
    const t: Transfer = { key: "t" + Date.now() + Math.random().toString(36).slice(2, 8), file, landing, who, resumeId, received: 0, state: "uploading", reason: "" };
    setTransfers((x) => [...x, t]);
    setNote("Uploading. You can keep using this page; its progress is in the list.");
    void send(t);
  };
  // a Resume with no id (the answer to the start was lost) looks for the open upload of this very file before it makes another
  const resume = (t: Transfer) => { if (stops.current.has(t.key)) return; patch(t.key, { state: "uploading", reason: "" }); settle(); void send(t, !t.resumeId); };
  // Remove is destructive (up to 500 MB already sent): it needs a second click, and it refuses an upload another window is sending
  const removing = useRef(false);
  const remove = async (r: UploadRow) => {
    if (removing.current) return;
    removing.current = true;
    const epoch = stateEpoch();
    setConfirming(null); settle();
    try {
      const fresh = await readBack(readUploads);
      if (!live.current) return;
      if (!fresh.ok) { setNote("Your uploads could not be read just now, so nothing was removed. Try again in a moment."); return; }
      const now = fresh.value.find((x) => x.id === r.id);
      if (now && heldBy(now)) { setNote("Another window is sending this upload right now, so it was not removed."); return; }
      const no = await mayWrite(subject, epoch);
      if (!live.current) return;
      if (no) { setNote(no.message); return; }
      if (!now) { setNote("This upload is no longer there."); return; }
      try { await within((s) => cancelUpload(r.id, s), SEND_LIMIT.ms); if (live.current) setNote("The upload was removed."); }
      catch (e) { if (live.current) setNote(isLost(e) ? "The answer did not come back, so the upload may or may not have been removed. The list shows what is there now." : reasonOf(e)); }
    } finally {
      removing.current = false;
      if (live.current) loadSessions();
    }
  };
  // another window is sending it right now: the server's word (its stamp on its clock), except a session THIS app stopped, which is paused
  const heldBy = (r: UploadRow) => beingSent(r) && !(r.state === "open" && isAbortedHere(subject, r.id));
  const dismiss = (t: Transfer) => { setTransfers((x) => x.filter((y) => y.key !== t.key)); settle(); };
  // the button that was pressed is gone with its row or its state: the focus goes to the card's heading, or to Add when the card is gone too
  const upHead = useRef<HTMLHeadingElement>(null), backTo = useRef<string | null>(null);
  const settle = () => { setTimeout(() => { if (live.current) (upHead.current ?? toggle.current)?.focus(); }, 0); };

  const jobs = read.state === "ok" ? read.data.jobs : [];
  // FU-7: re-read every 4 s only while something moves (a job, a transfer of this window, a session another window is sending); while
  // the only open sessions are quiet ones (an abandoned upload lives up to 24 h) look again once a minute
  const busy = jobs.some(isActive) || sending || sessions.some(heldBy);
  const quietOnly = !busy && sessions.length > 0;
  useEffect(() => {
    if (!busy && !quietOnly) return;
    const h = setInterval(() => load(true), busy ? POLL_MS : POLL_IDLE_MS);
    return () => clearInterval(h);
  }, [busy, quietOnly, load]);

  const shown = jobs.filter((j) => passes(filter, j));
  const picked = jobs.find((j) => j.id === pick) ?? null;
  const week = weekOf(jobs);
  const count = (f: Filter) => jobs.filter((j) => passes(f, j)).length;
  const rows = rowsOf(shown, jobs);
  const group = pick?.startsWith("g:") ? jobs.filter((j) => "g:" + j.batchId === pick) : [];
  const isOpen = (key: string) => openGroups[key] ?? filter !== "all"; // a filter shows the items it matched; the whole list keeps them folded
  const closeForm = () => { setAdding(false); setResuming(null); toggle.current?.focus(); };
  const show = (key: string) => { setPick(key); setPanel("details"); };

  return (
    <div className="screen imports" data-testid="imports">
      <div className="imp-head">
        <h1>Imports</h1>
        <p className="meta">Everything that came in, where from, whether it worked, and what it joined up with. Private items are yours only.</p>
        <button type="button" ref={toggle} className={"btn" + (adding ? "" : " pri")} onClick={() => { setAdding((a) => !a); setResuming(null); }} aria-expanded={adding} data-testid="imp-add-toggle">
          {adding ? "Back to the list" : "+ Add links or files"}
        </button>
      </div>

      <section className="card imp-week" aria-label="This week" data-testid="imp-week">
        <div className="imp-st"><h2 className="imp-lab">This week</h2><span className="meta">the last 7 days</span></div>
        {read.state === "ok"
          ? ([["came", "items in", week.came], ["landed", "done", week.landed], ["running", "in progress", week.running], ["failed", "failed", week.failed], ["cancelled", "cancelled", week.cancelled]] as const).map(([k, label, n]) => (
            <div key={k} className="imp-st"><span className={"imp-stn" + (k === "failed" && n > 0 ? " bad" : "")} data-testid={"week-" + k}>{n}</span><span className="meta">{label}</span></div>
          ))
          : <div className="imp-st"><span className="meta">{read.state === "loading" ? "Counting..." : "Not counted: the list did not load."}</span></div>}
        <div className="imp-st last"><Link to="/library?added=week" className="imp-chip" data-testid="week-discover">See what this week added in Discover {"\u2192"}</Link></div>
      </section>
      {read.state === "ok" && read.data.capped && <p className="meta" data-testid="imp-capped">Counted from your newest {JOBS_LIMIT} of each kind; older ones are not in these numbers.</p>}

      <p role="status" className={note ? "imp-note" : "sr-only"} data-testid="imp-note">{note}</p>

      {/* R1: the controls (Add, filters, panel tabs) come first in the page and the right panel sits BESIDE the list, never under it */}
      <div className="imp-layout" data-testid="imp-layout">
        <div className="imp-main">
          {adding && <AddForm key={resuming?.id ?? "new"} subject={subject} jobs={jobs} heldBy={heldBy} resumeOf={resuming} knownUploads={[...sessions, ...transfers.filter((t) => t.state !== "failed").map((t) => ({ filename: t.file.name, size: t.file.size }))]} onClose={closeForm}
            onBig={(file, landing, who, resumeId) => { closeForm(); setFilter("all"); startTransfer(file, landing, who, resumeId); }}
            onAdded={(m) => { closeForm(); setFilter("all"); setNote(m); void load(); }} />}

          {!adding && (transfers.length > 0 || sessions.some((r) => !transfers.some((t) => t.file.name === r.filename && t.file.size === r.size))) && (
            <section className="card" aria-labelledby="imp-up-h" data-testid="imp-uploads">
              <h2 id="imp-up-h" className="imp-lab" ref={upHead} tabIndex={-1}>Uploading big files</h2>
              <ul className="imp-list">
                {transfers.map((t) => {
                  const pct = percentOf(t.received, t.file.size);
                  return (
                    <li key={t.key} className="imp-up" data-testid="imp-upload">
                      <span className="imp-what"><span className="row-title" data-testid="imp-upload-title">{t.file.name}</span></span>
                      <span><span className={"imp-pill t-" + (t.state === "uploading" ? "run" : t.state === "paused" ? "wait" : "fail")} data-testid="imp-upload-state">
                        {t.state === "uploading" ? `Uploading ${pct}%` : t.state === "paused" ? `Upload paused at ${pct}%` : "Not uploaded"}</span></span>
                      {t.reason && <span className="meta" data-testid="imp-upload-why">{t.reason}</span>}
                      <span className="imp-actions">
                        {t.state === "paused" && <button type="button" className="btn pri" onClick={() => resume(t)} data-testid="imp-upload-resume">Resume</button>}
                        {t.state === "failed" && <button type="button" className="btn" onClick={() => dismiss(t)} data-testid="imp-upload-dismiss">Dismiss</button>}
                      </span>
                    </li>
                  );
                })}
                {sessions.filter((r) => !transfers.some((t) => t.file.name === r.filename && t.file.size === r.size)).map((r) => (
                  <li key={r.id} className="imp-up" data-testid="imp-upload-other">
                    <span className="imp-what"><span className="row-title" data-testid="imp-upload-title">{r.filename}</span></span>
                    {heldBy(r) ? (
                      <span><span className="imp-pill t-run" data-testid="imp-upload-state">{r.state === "finishing" ? "Finishing" : `Uploading ${percentOf(r.received, r.size)}% in another window`}</span></span>
                    ) : (
                      <>
                        <span><span className="imp-pill t-wait" data-testid="imp-upload-state">{`Upload paused at ${percentOf(r.received, r.size)}%`}</span></span>
                        <span className="imp-actions">
                          <button type="button" className="btn pri" onClick={() => { setResuming(r); setAdding(true); }} data-testid="imp-upload-resume-file">Resume with the file</button>
                          {confirming === r.id ? (
                            <>
                              <span className="meta" role="alert" data-testid="imp-upload-confirm">Remove the upload of {r.filename} and the {percentOf(r.received, r.size)}% already sent? It cannot be undone.</span>
                              <button type="button" className="btn" onClick={() => void remove(r)} data-testid="imp-upload-remove-yes">Yes, remove it</button>
                              <button type="button" className="btn" autoFocus onClick={() => { backTo.current = r.id; setConfirming(null); }} data-testid="imp-upload-remove-no">Keep it</button>
                            </>
                          ) : <button type="button" className="btn" disabled={confirming !== null} ref={(el) => { if (el && backTo.current === r.id) { backTo.current = null; el.focus(); } }} onClick={() => setConfirming(r.id)} data-testid="imp-upload-remove">Remove</button>}
                        </span>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!adding && (
            <section className="card imp-list-card" aria-labelledby="imp-list-h">
              <h2 id="imp-list-h" className="sr-only">What came in</h2>
              <div className="imp-filters" role="group" aria-label="Show">
                {FILTERS.map(([f, label]) => (
                  <button key={f} type="button" className={"imp-tab" + (filter === f ? " on" : "")} aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={"filter-" + f}>
                    {label}{read.state === "ok" && <span className="count"> {count(f)}</span>}
                  </button>
                ))}
                <span className="meta imp-hint">Click a row for its details {"\u00b7"} items imported together open to show each one</span>
              </div>
              <div className="imp-scroll">
              {read.state === "loading" && <p className="meta" role="status" data-testid="imp-loading">Loading...</p>}
              {read.state === "failed" && (
                <div data-testid="imp-failed">
                  <FailureCard what={words("Your imports could not be read.")} fixable={false} retryLabel={words("Try again")}
                    next={words("Nothing was changed. The server is not answering right now; try again in a moment, and an admin can see why if it keeps failing.")}
                    onRetry={async () => { load(); }} />
                </div>
              )}
              {read.state === "ok" && jobs.length === 0 && <p className="empty" data-testid="imp-empty">Nothing has been brought in yet. Use "+ Add links or files" to start.</p>}
              {read.state === "ok" && jobs.length > 0 && shown.length === 0 && <p className="empty" data-testid="imp-none">Nothing here: no item matches this filter.</p>}
              {rows.length > 0 && (
                <table className="imp-table" aria-labelledby="imp-list-h">
                  <thead><tr>{["What came in", "From", "Status", "Joined up", "Who sees it", "When"].map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
                  <tbody>
                    {rows.map((r) => r.group ? (
                      <GroupRows key={r.key} all={r.all} jobs={r.jobs} open={isOpen(r.key)} sel={pick === r.key} pick={pick}
                        onPick={() => { show(r.key); setOpenGroups((g) => ({ ...g, [r.key]: !(isOpen(r.key) && pick === r.key) })); }} onItem={show} />
                    ) : <ItemRow key={r.key} job={r.jobs[0]} sel={pick === r.key} onPick={() => show(r.key)} />)}
                  </tbody>
                </table>
              )}
              </div>
            </section>
          )}
        </div>

        <aside className="imp-side" aria-label="Import panels" data-testid="imp-side">
          <div className="imp-seg" role="group" aria-label="Panel">
            {([["details", "Details"], ["inlets", "Connections"], ["insights", "Suggested connections"]] as const).map(([k, label]) => (
              <button key={k} type="button" className={panel === k ? "on" : ""} aria-pressed={panel === k} onClick={() => setPanel(k)} data-testid={"panel-" + k}>
                {label}{k === "insights" && <span className="count" data-testid="insights-count"> 0</span>}
              </button>
            ))}
          </div>
          {panel === "details" && <Details key={pick ?? ""} subject={subject} list={picked ? [picked] : group} group={!picked && group.length > 0} jobs={jobs} onChanged={(m) => { setNote(m); return load(true); }} />}
          {panel === "inlets" && <Inlets jobs={jobs} ok={read.state === "ok"} />}
          {panel === "insights" && <Insights />}
        </aside>
      </div>
    </div>
  );
}

// where a sent item goes and who will see it, in one line (no title of a document or an idea is ever in a message)
const sentTo = (l: Landing, who: WhoSees, n: number): string => {
  const it = n === 1 ? "It lands" : "They land", place = l.kind === "library" ? "the library" : l.kind === "doc" ? "your document" : "your idea";
  if (who === "only_me") return `${it} in ${place}, and only you see ${n === 1 ? "it" : "them"}.`;
  return `${it} in ${place}. ${n === 1 ? "It is" : "They are"} checked before anyone else sees ${n === 1 ? "it" : "them"}.`;
};

// ── the rows ────────────────────────────────────────────────────────────────────────────────────────────────────────
const LITTLE_SHORT = { pdf: "Its pages are probably pictures.", page: "The page probably shows its text only in a browser.", video: "Its transcript is very short." } as const;
const littleLine = (j: Job) => j.littleText === 0 ? "No text could be read from it." : `Only ${j.littleText} ${j.littleText === 1 ? "character" : "characters"} of text could be read.`;
const scoreOf = (d: { score: number | null; floor: number | null }) => (d.score !== null && d.floor !== null ? `score ${d.score.toFixed(2)}, ${d.floor.toFixed(2)} needed` : "");
function ItemRow({ job: j, sel, onPick, child = false }: { job: Job; sel: boolean; onPick: () => void; child?: boolean }) {
  const s = statusOf(j), w = whoSees(j);
  return (
    <tr className={(child ? "child " : "") + (sel ? "sel" : "")} onClick={onPick} data-testid="imp-row">
      <td>
        <button type="button" className="imp-open" aria-current={sel ? "true" : undefined}><span className="row-title" data-testid="imp-title">{titleOf(j)}</span></button>
        {!child && <span className="meta">{kindOf(j)}</span>}
        {keptAlone(j) && <span className="imp-mark" data-testid="imp-mark-kept">Sent for Everyone, kept for you only{j.decision && scoreOf(j.decision) ? ` (${scoreOf(j.decision)})` : ""}.</span>}
        {j.littleText !== null && <span className="imp-mark" data-testid="imp-mark-little">{littleLine(j)} {LITTLE_SHORT[littleKind(j)]}</span>}
      </td>
      <td className="meta" data-l="From">{child ? "" : fromOf(j)}</td>
      <td data-l="Status"><span className={"imp-pill t-" + s.tone}>{s.label}</span></td>
      <td className="meta" data-l="Joined up">{isFinished(j) ? "In details" : "\u2013"}</td>
      <td data-l="Who sees it"><span className={"imp-pill t-" + w.tone}>{w.short}</span></td>
      <td className="meta" data-l="When">{child ? "" : ago(j.created)}</td>
    </tr>
  );
}
// the lines of an opened group that made no item: what they were, and why
function RestRows({ batchId }: { batchId: string }) {
  const [rest, setRest] = useState<LineRest[] | "failed" | null>(null);
  useEffect(() => {
    let alive = true;
    void readBack((sig) => readRest(batchId, sig)).then((r) => { if (alive) setRest(r.ok ? r.value : "failed"); });
    return () => { alive = false; };
  }, [batchId]);
  if (rest === null) return null;
  if (rest === "failed") return <tr className="child"><td colSpan={6} className="meta" data-testid="imp-rest-failed">The skipped and left out ones could not be listed just now.</td></tr>;
  return (
    <>
      {rest.map((l) => (
        <tr key={l.n} className="child still" data-testid="imp-rest">
          <td><span className="row-title">{l.text}</span></td>
          <td data-l="From" />
          <td data-l="Status"><span className="imp-pill t-skip">{l.skipped ? "Skipped" : "Left out"}</span><span className="imp-mark">{l.why}</span></td>
          <td className="meta" data-l="Joined up">{"\u2013"}</td><td className="meta" data-l="Who sees it">{"\u2013"}</td><td data-l="When" />
        </tr>
      ))}
    </>
  );
}
function GroupRows({ jobs: shown, all: jobs, open, sel, pick, onPick, onItem }: { jobs: Job[]; all: Job[]; open: boolean; sel: boolean; pick: string | null; onPick: () => void; onItem: (id: string) => void }) {
  const s = groupStatus(jobs), w = groupWho(jobs);
  return (
    <>
      <tr className={"group" + (sel || open ? " sel" : "")} onClick={onPick} data-testid="imp-group">
        <td>
          <button type="button" className="imp-open" aria-expanded={open} aria-current={sel ? "true" : undefined}><span className="imp-caret" aria-hidden="true">{open ? "\u25be" : "\u25b8"}</span><span className="row-title">{groupTitle(jobs)}</span></button>
          <span className="meta">{jobs.every((j) => j.filename) ? "chosen by you" : "pasted by you"}</span>
        </td>
        <td className="meta" data-l="From">You {"\u00b7"} {sentTogether(jobs)} {unitOf(jobs)}</td>
        <td data-l="Status"><span className={"imp-pill t-" + s.tone}>{s.label}</span></td>
        <td className="meta" data-l="Joined up">{jobs.some(isFinished) ? "In details" : "\u2013"}</td>
        <td data-l="Who sees it"><span className={"imp-pill t-" + w.tone}>{w.short}</span></td>
        <td className="meta" data-l="When">{ago(jobs[0].created)}</td>
      </tr>
      {open && shown.map((j) => <ItemRow key={j.id} job={j} sel={pick === j.id} onPick={() => onItem(j.id)} child />)}
      {open && shown.length === jobs.length && !!(jobs[0].sent?.skipped || jobs[0].sent?.leftOut) && <RestRows batchId={jobs[0].batchId} />}
    </>
  );
}

// ── what a failed import says (R4): in the app's own words; the service's text never reaches the screen except through the card's allow-list ──
const hms = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toTimeString().slice(0, 8) : "00:00:00"; };
function FailedImport({ job, onRetry }: { job: Job; onRetry?: () => Promise<unknown> }) {
  // the lines of "Show details": fixed shapes built from what the screen knows (when it stopped; that nothing was kept), never the service's sentence
  const said = failureSaid(job, !!onRetry);
  const common = { onRetry, details: sharedAnyway(job) || sharedOnce(job) || perhapsSaved(job) ? undefined : [`${hms(job.updated)}  stopped before anything was changed`], retryLabel: words("Retry"), testid: "imp-failure", what: said.what, next: said.next, ...(said.fix ? { fixableNote: said.fix } : {}) }; // typed Words: rows of the table in imports-words.ts
  return said.fix
    ? <FailureCard {...common} fixable fixes={[{ label: words("Add a different link or file"), to: "/imports?add=1" }]} />
    : <FailureCard {...common} fixable={false} noFixLine={words("No. There is nothing for you to change.")} />;
}

const LOST_READ = "The answer did not come back, so this may or may not have happened. Reload the page to see what is there.";
// The panel of the picked row: one item, or the items imported together (then the two buttons act on each of them that can take it, one at a time).
function Details({ subject, list, group, jobs, onChanged }: { subject: string; list: Job[]; group: boolean; jobs: Job[]; onChanged: (message: string) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [retried, setRetried] = useState<Record<string, number>>({}); // a retry already sent (the attempt it was sent for): its button is gone at once, before the re-read
  const live = useRef(true), lock = useRef(false);
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const job = list[0] as Job | undefined;
  // The landed document's link is the opaque /documents/d/<id> (docHref), read back from its path: never built from the path.
  const [docHref, setDocHref] = useState<{ path: string; href: string | null } | null>(null);
  const docPath = job?.docPath ?? "";
  useEffect(() => {
    if (!docPath) return;
    let alive = true;
    void hrefOfPath(docPath).then((href) => { if (alive) setDocHref({ path: docPath, href }); });
    return () => { alive = false; };
  }, [docPath]);
  if (!job) return <section className="card imp-panel" data-testid="imp-details-empty"><p className="empty">Pick an item to see its steps, where it landed and what to do if it failed.</p></section>;
  const s = group ? groupStatus(list) : statusOf(job), w = group ? groupWho(list) : whoSees(job), steps = group ? null : stepsOf(job);
  const act = async (verb: "retry" | "cancel", on: Job[]) => {
    if (lock.current) return; // from the first click
    lock.current = true; setBusy(true);
    const epoch = stateEpoch();
    let ok = 0, said = "";
    try {
      for (const j of on) {
        const no = await mayWrite(subject, epoch); // before EACH write
        if (!live.current) return;
        if (no) { said = no.message; break; }
        try {
          await within((sig) => (verb === "retry" ? retryJob(j, sig) : cancelJob(j, sig)), SEND_LIMIT.ms);
          ok++;
        } catch (e) {
          if (!live.current) return;
          if (!isLost(e)) { said = reasonOf(e); continue; }
          // the answer was lost: read the list and say what it shows; nothing is sent twice
          const now = await readBack(readJobs);
          if (!live.current) return;
          const x = now.ok ? now.value.jobs.find((y) => y.id === j.id) : undefined;
          if (!x) { said = LOST_READ; break; }
          if (verb === "retry" ? x.attempts > j.attempts : x.status === "cancelled") ok++;
          else { said = "The answer did not come back, and the item is as it was. Try again in a moment."; break; }
        }
        if (live.current && verb === "retry") setRetried((r) => ({ ...r, [j.id]: j.attempts }));
      }
    } finally {
      lock.current = false;
      if (live.current) setBusy(false);
    }
    const n = on.length > 1 ? `${ok} of ${on.length}. ` : "";
    const good = verb === "retry" ? `Trying again${n ? `: ${n}Each` : ". It"} runs once more; check ${n ? "their" : "its"} status here.` : `Cancelled${n ? `: ${n}` : ". "}Nothing was kept.`;
    await onChanged(ok && said ? `${good} ${said}` : ok ? good : said || NOT_DONE);
    if (live.current && ok) head.current?.focus(); // the button that was pressed is gone
  };
  const retryable = list.filter((j) => canRetry(j) && retried[j.id] !== j.attempts), stoppable = list.filter(canCancel);
  const done = list.filter(isFinished);
  // "the N items this import added": the landed items imported together, or this one
  const mates = job.batchId ? jobs.filter((x) => x.batchId === job.batchId && isFinished(x)) : done;
  const n = Math.max(1, mates.length);
  const failedOnes = group ? list.filter((j) => j.status === "failed") : [];
  return (
    <section className="card imp-panel imp-details" aria-labelledby="imp-d-h" data-testid="imp-details" tabIndex={0}>
      <div className="imp-dhead"><h2 id="imp-d-h" ref={head} tabIndex={-1}>{group ? groupTitle(list) : titleOf(job)}</h2><span className={"imp-pill t-" + s.tone}>{s.label}</span></div>
      <dl className="imp-kv">
        <dt>From</dt><dd>{group ? `You \u00b7 ${sentTogether(list)} ${unitOf(list)}` : fromOf(job)}</dd>
        {group && <><dt>Steps</dt><dd data-testid="imp-group-steps">{groupSteps(list)}</dd></>}
        {!group && <>
          <dt>Steps</dt>
          <dd>
            {steps ? (
              <ol className="imp-steps">{steps.map((x, i) => <li key={i} className={x.state}><span className="sr-only">{x.state === "done" ? "Done: " : x.state === "now" ? "Now: " : "Next: "}</span>{x.label}</li>)}</ol>
            ) : <span>Stopped before it finished. It has run {job.attempts} {job.attempts === 1 ? "time" : "times"}.</span>}
          </dd>
        </>}
        {!group && (job.status === "failed" || job.status === "cancelled")
          ? <><dt>Landed in</dt><dd data-testid="imp-landed">{perhapsAdded(job) ? `The shared library. Whether also in ${meantFor(job)} is not known.` : sharedAnyway(job) ? "The shared library only."
            : sharedOnce(job) ? "Nowhere now. It was in the shared library, and was removed there." : perhapsSaved(job) ? `Not known. It was meant for ${meantFor(job)}.` : `Nowhere. It was meant for ${meantFor(job)}.`}</dd></>
          : <><dt>Landed in</dt><dd data-testid="imp-landed">{docHref && docHref.path === job.docPath && docHref.href ? <Link to={docHref.href}>{landedIn(job)}</Link> : landedIn(job)}{!done.length && <span className="meta"> (when it finishes)</span>}</dd></>}
        <dt>Who sees it</dt><dd data-testid="imp-who-long">{group ? (w.short === "Not all the same" ? "Not the same for all of them: see each item." : whoSees(job).long) : whoSees(job).long}</dd>
      </dl>
      {!group && keptAlone(job) && <p className="imp-tell" data-testid="imp-kept">{keptWords(job.decision!.code)}{scoreOf(job.decision!) ? ` It got a ${scoreOf(job.decision!)}.` : ""} {job.docPath || job.refineryId ? `It is still a source of your ${job.docPath ? "document" : "idea"}.` : "It is in your library."}</p>}
      {!group && job.littleText !== null && <p className="imp-tell" data-testid="imp-little">{littleLine(job)} {LITTLE[littleKind(job)]}</p>}
      {!group && done.length > 0 && <OutcomeCard key={job.id} jobId={job.id} batchId={job.batchId} />}
      {group && done.length > 0 && <GroupOutcome key={job.batchId} batchId={job.batchId} />}
      {failedOnes.length > 0 && (
        <ul className="imp-conn" data-testid="imp-group-failed">{failedOnes.map((j) => <li key={j.id}>{titleOf(j)}: {failureSaid(j, true).what}</li>)}</ul>
      )}
      {!group && done.length > 0 && docHref?.href && docHref.path === job.docPath && <p className="imp-doc"><Link to={docHref.href}>{landedIn(job).replace(/^For document: /, "").replace(/, and the shared library$/, "")}</Link></p>}
      {!group && job.status === "failed" && <FailedImport job={job} onRetry={retryable.length ? () => act("retry", [job]) : undefined} />}
      {!group && job.status === "cancelled" && <p className="meta" data-testid="imp-why">Cancelled. Nothing was kept.</p>}
      {!group && retriedAlready(job) && (
        <p className="imp-why" data-testid="imp-no-retry">It was already tried a second time{job.status === "failed" ? " and failed again" : ""}, so there is no third try. Add the link or file again as a new item.</p>
      )}
      <div className="imp-actions">
        {!group && job.status === "cancelled" && retryable.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => act("retry", [job])} data-testid="imp-retry">Retry</button>}
        {group && retryable.some((j) => j.status === "failed") && <button type="button" className="btn" disabled={busy} onClick={() => act("retry", retryable.filter((j) => j.status === "failed"))} data-testid="imp-retry-all">Try the failed {retryable.filter((j) => j.status === "failed").length === 1 ? "one" : "ones"} again</button>}
        {stoppable.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => act("cancel", stoppable)} data-testid="imp-cancel">{group ? "Cancel what is not finished" : "Cancel"}</button>}
        {done.length > 0 && mates.some((j) => !isPrivate(j)) && <Link to="/library" className="btn">Open in Library</Link>}
      </div>
      {done.length > 0 && (
        <div className="imp-see" data-testid="imp-see">
          <Link to={`/library?import=${encodeURIComponent(job.batchId || job.id)}`} className="btn pri" data-testid="imp-see-link">See the {n} {n === 1 ? "item" : "items"} this import added</Link>
          <span className="meta">Opens Discover, filtered to this import (added {ago(job.created)})</span>
        </div>
      )}
    </section>
  );
}

// The items imported together, counted as one: read from the server's own totals (every line that was sent, with those skipped or left out).
const totalsLine = (b: OutcomeTotals) => `Of the ${b.lines} sent together: ${b.shared} shared, ${b.keptPrivate} for you only, ${b.skipped} skipped because ${b.skipped === 1 ? "it was" : "they were"} there already, ${b.leftOut} left out`;
function GroupOutcome({ batchId }: { batchId: string }) {
  const [st, setSt] = useState<{ s: "loading" } | { s: "failed"; msg: string } | { s: "ok"; b: OutcomeTotals }>({ s: "loading" });
  useEffect(() => {
    let alive = true;
    void readBack((sig) => readBatchOutcome(batchId, sig).then((b) => ({ s: "ok" as const, b }), (e) => ({ s: "failed" as const, msg: outcomeProblem(e) })))
      .then((r) => { if (alive) setSt(r.ok ? r.value : { s: "failed", msg: outcomeProblem(null) }); });
    return () => { alive = false; };
  }, [batchId]);
  if (st.s === "loading") return <p className="meta" data-testid="imp-outcome-loading">Counting what it turned into...</p>;
  if (st.s === "failed") return <p className="imp-why" role="status" data-testid="imp-batch-failed">{st.msg}</p>;
  const f = st.b.found;
  return (
    <div className="imp-outcome" data-testid="imp-group-outcome">
      <h3 className="imp-lab">Joined up {"\u00b7"} all of them</h3>
      <Figures o={st.b} />
      {f.items > 0 && <p className="imp-quality" data-testid="imp-group-quality"><span className="meta">Quality check</span> <span className={"imp-pill t-" + (f.notPassed ? "wait" : "ok")}>{[f.passed ? `${f.passed} passed` : "", f.notPassed ? `${f.notPassed} for you only` : ""].filter(Boolean).join(", ")}</span> <span className="meta">across the {f.items} that {f.items === 1 ? "was" : "were"} checked</span></p>}
      <h3 className="imp-lab">What it connected to</h3>
      {f.topics.length ? <TopicChips topics={f.topics} /> : <p className="meta" data-testid="imp-conn-none">No topic of these is on another shared page yet.</p>}
      <p className="meta" data-testid="imp-batch-totals">{totalsLine(st.b)}.</p>
    </div>
  );
}

// What the import turned into and what it connected to (rwr-import-joinup). Read for the ONE open job, from the person's own rows (the server counts
// them at the moment of the read; nothing is kept here or in the browser). An answer is used only while this card is still the one for this job
// (its epoch), still mounted, and - because the whole body is keyed by the person - still for the same person; otherwise it is dropped, never drawn.
type OutcomeState = { s: "loading" } | { s: "failed"; msg: string } | { s: "ok"; o: OutcomeRead; b: OutcomeTotals | null; bad: boolean };
const fig = (n: number | null) => (n === null ? "\u2013" : n.toLocaleString("en-US"));
const KIND_LABEL: Record<string, string> = { shared: "Shared page", own_private: "Your private item", held: "Yours, in one of your ideas" };
const LANDED_NOTE: Record<string, string> = {
  own_private: "Kept as text for you only: it is not cut into passages, and no claims, topics or names are taken from it.",
  held: "Kept for you only, as a source of your document or idea: it is cut into passages, and nothing else is taken from it.",
  withdrawn: "The shared page was withdrawn, so no figures are shown for it.",
  none: "Nothing has landed from this item, so there is nothing to count.",
};
type Figs = Pick<OutcomeTotals, "passages" | "claims" | "topics" | "names" | "matched" | "links" | "duplicates">;
const both = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
// the topics it shares with other pages; the number is how many pages each one joins it to
const TopicChips = ({ topics }: { topics: OutcomeTopic[] }) => (
  <ul className="imp-topics" aria-label="Topics" data-testid="imp-topics">
    {topics.map((t) => <li key={t.name} className="imp-chip still">{t.name} <span className="meta" aria-label={`joined to ${t.links} ${t.links === 1 ? "page" : "pages"}`}>+{t.links}</span></li>)}
  </ul>
);
function Figures({ o }: { o: Figs }) {
  return (
    <dl className="imp-figs" data-testid="imp-figs">
      {([["passages", "passages", o.passages], ["claims", "claims", o.claims], ["topics", "topics and names", both(o.topics, o.names)], ["links", "new links", o.links], ["matched", "matched to what you had", o.matched], ["duplicates", "duplicates found", o.duplicates]] as const).map(([k, label, v]) => (
        <div key={k} className="imp-tile"><dt>{label}</dt><dd data-testid={"fig-" + k}>{fig(v)}</dd></div>
      ))}
    </dl>
  );
}
const OUTCOME_LIMIT = 12_000;
export function OutcomeCard({ jobId, batchId }: { jobId: string; batchId: string }) {
  const [st, setSt] = useState<OutcomeState>({ s: "loading" });
  const live = useRef(true);
  const epoch = useRef(0);
  useEffect(() => {
    live.current = true;
    const mine = ++epoch.current;
    const current = () => live.current && epoch.current === mine;
    setSt({ s: "loading" });
    void (async () => {
      let o: OutcomeRead;
      try { o = await within((sig) => readOutcome(jobId, sig), OUTCOME_LIMIT); } catch (e) { if (current()) setSt({ s: "failed", msg: outcomeProblem(e) }); return; }
      if (!current()) return;
      let b: OutcomeTotals | null = null, bad = false;
      if (batchId) { try { b = await within((sig) => readBatchOutcome(batchId, sig), OUTCOME_LIMIT); } catch { bad = true; } }
      if (current()) setSt({ s: "ok", o, b, bad });
    })();
    return () => { live.current = false; };
  }, [jobId, batchId]);
  if (st.s === "loading") return <p className="meta" data-testid="imp-outcome-loading">Counting what it turned into...</p>;
  if (st.s === "failed") return <p className="imp-why" role="status" data-testid="imp-outcome-failed">{st.msg}</p>;
  const { o, b, bad } = st;
  const note = LANDED_NOTE[o.landed.kind];
  const c = o.connections;
  const check = o.quality && Object.prototype.hasOwnProperty.call(CHECKED, o.quality.code) ? CHECKED[o.quality.code] : null;
  const none = o.landed.kind === "shared" ? "No shared page shares enough topics or names with it yet." : "No other private item of yours shares enough with it.";
  return (
    <div className="imp-outcome" data-testid="imp-outcome">
      <h3 className="imp-lab">Joined up</h3>
      <Figures o={o} />
      {note && <p className="meta" data-testid="imp-outcome-note">{note}</p>}
      {(o.reading === "pending" || o.reading === "processing") && <p className="meta" data-testid="imp-outcome-reading">Still reading it for topics and names; these figures can grow.</p>}
      {check ? (
        <p className="imp-quality" data-testid="imp-quality"><span className="meta">Quality check</span> <span className={"imp-pill t-" + (check.ok ? "ok" : "wait")}>{check.pill}</span> <span className="meta">{[scoreOf(o.quality!), check.note].filter(Boolean).join(", ")}</span></p>
      ) : o.whoSees === "only_me" ? <p className="meta" data-testid="imp-quality-none">No quality check was made: it is for you only.</p> : null}
      <h3 className="imp-lab">What it connected to</h3>
      {c.topics.length > 0 && <TopicChips topics={c.topics} />}
      {c.gaps.length > 0 && (
        <ul className="imp-conn" data-testid="imp-gaps">{c.gaps.map((g) => <li key={g.id}>Speaks to a gap in your document: {g.text}</li>)}</ul>
      )}
      {c.sources.length > 0 ? (
        <ul className="imp-conn" data-testid="imp-conn-sources">{c.sources.map((s) => <li key={s.kind + s.id}><span className="meta">{KIND_LABEL[s.kind]}: </span>{s.title || "Untitled"}</li>)}</ul>
      ) : c.gaps.length === 0 ? <p className="meta" data-testid="imp-conn-none">{o.landed.kind === "none" || o.landed.kind === "withdrawn" ? "Nothing to connect." : none}</p> : null}
      {batchId && (b && b.lines > 1 ? <p className="meta" data-testid="imp-batch-totals">{totalsLine(b)}.</p>
        : bad ? <p className="meta" data-testid="imp-batch-failed">If other items were sent with it, their numbers could not be read just now.</p> : null)}
    </div>
  );
}

// The connected-inlets panel: the caller's OWN connections, read through the workbench's own-inlets route (kind and
// dates only; the server answers rows owned by the identity seam's subject and nothing of anyone else's). A failed read
// says so and offers a retry; it is never shown as "no inlets". Pausing and resuming an inlet is done in Settings only.
function Inlets({ jobs, ok }: { jobs: Job[]; ok: boolean }) {
  const [state, setState] = useState<{ s: "loading" } | { s: "failed" } | { s: "ok"; rows: Inlet[] }>({ s: "loading" });
  const live = useRef(true);
  const load = useCallback(() => {
    setState({ s: "loading" });
    void readBack(readInlets).then((r) => { if (live.current) setState(r.ok ? { s: "ok", rows: r.value } : { s: "failed" }); });
  }, []);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  const owui = jobs.filter((j) => j.origin === "owui").length;
  return (
    <section className="card imp-panel" aria-labelledby="imp-i-h" data-testid="imp-inlets">
      <h2 id="imp-i-h">Connections</h2>
      {state.s === "loading" && <p className="meta" role="status" data-testid="inlets-loading">Loading...</p>}
      {state.s === "failed" && (
        <div data-testid="inlets-failed">
          <FailureCard what={words("Your connections could not be read, so none are shown.")} fixable={false} retryLabel={words("Try again")}
            next={words("Nothing was changed. The server is not answering right now; try again in a moment.")} onRetry={async () => { load(); }} />
        </div>
      )}
      {state.s === "ok" && state.rows.length === 0 && <p className="empty" data-testid="inlets-empty">Nothing is connected for you yet.</p>}
      {state.s === "ok" && state.rows.length > 0 && (
        <ul className="imp-inlets" data-testid="inlets-list">
          {state.rows.map((r, i) => (
            <li key={i} data-testid="inlet-row">
              <span className="row-title">{inletName(r.kind)}</span>
              <span className="imp-pill t-ok" data-testid="inlet-status">Connected</span>
              <span className="imp-pill t-priv">Private to you</span>
              <span className="meta">connected {ago(r.since)}</span>
              <Link to="/settings" className="btn sm" data-testid="inlet-manage">Manage in Settings</Link>
            </li>
          ))}
        </ul>
      )}
      {ok && <p className="meta" data-testid="inlets-origin">Items of yours that came from Open WebUI chats: {owui}.</p>}
      <p className="meta">What a connection brings in is for you only. Add, pause or resume one in <Link to="/settings">Settings</Link>; this panel only shows them.</p>
    </section>
  );
}

// Suggested connections ("Insights for your inlets" in the canvas): suggestions only, and only when the server supplies them. No suggestion source exists yet (rwr-ins-api-b), so the
// panel says so; it never invents a card. The second block (Reading vs connections) needs attention tracking: off, it is one muted line to Settings.
function Insights() {
  const [att, setAtt] = useState<"loading" | "on" | "off" | "failed">("loading");
  const live = useRef(true);
  const load = useCallback(() => {
    setAtt("loading");
    void readBack(() => readAttention()).then((r) => { if (live.current) setAtt(!r.ok ? "failed" : r.value.state === "on" ? "on" : "off"); });
  }, []);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  return (
    <section className="card imp-panel" aria-labelledby="imp-ins-h" data-testid="imp-insights">
      <h2 id="imp-ins-h">Suggested connections</h2>
      <p className="meta">Suggestions only. Nothing changes until you press a button. Adding a connection means this server fetches from that site on a schedule.</p>
      <h3 className="imp-lab">Sources your research keeps citing</h3>
      <p className="empty" data-testid="insights-empty">No suggestions yet. When your research keeps citing a site that is not connected, it is suggested here with why.</p>
      <h3 className="imp-lab">Reading vs connections</h3>
      {att === "loading" && <p className="meta" role="status">Loading...</p>}
      {att === "failed" && (
        <div data-testid="insights-att-failed">
          <FailureCard what={words("Your attention setting could not be read, so the comparison is not shown.")} fixable={false} retryLabel={words("Try again")}
            next={words("Nothing was changed. The server is not answering right now; try again in a moment.")} onRetry={async () => { load(); }} />
        </div>
      )}
      {att === "off" && <p className="meta" data-testid="insights-muted">Uses your Insights. <Link to={settingsHref({ pane: "user-attention-tracking", from: "imports" })}>Turn on attention tracking in Settings</Link></p>}
      {att === "on" && <p className="empty" data-testid="insights-reading-empty">No comparison yet. It appears here once what you read can be set against what your connections bring in.</p>}
    </section>
  );
}

// ── Add links or files ───────────────────────────────────────────────────────────────────────────────────────────────
// WHERE it lands (the library, one of the person's documents, one of their ideas) and WHO sees it (Only me until they tick Everyone) are two
// independent choices, the same for one link, one file, many links and many files. The library is always there, also when the two lists fail.
type AddMode = "one" | "links" | "files";
type Lists = { docs: LandingOption[] | "loading" | "failed"; ideas: LandingOption[] | "loading" | "failed"; more: boolean };
const LOOK_DELAY = { ms: 400 };
const sizeOf = (n: number) => (n >= 1024 * 1024 ? `${Math.round(n / 1024 / 1024)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const MB = 1024 * 1024, ACCEPT = ".pdf,.html,.htm,.xhtml,application/pdf,text/html";
function AddForm({ subject, jobs, onClose, onAdded, onBig, resumeOf, knownUploads, heldBy }: {
  subject: string; jobs: Job[]; heldBy: (r: UploadRow) => boolean;
  onClose: () => void; onAdded: (message: string) => void; onBig: (file: File, landing: Landing, who: WhoSees, resumeId: string) => void;
  resumeOf: UploadRow | null; knownUploads: { filename: string; size: number }[];
}) {
  const id = useId();
  const [mode, setMode] = useState<AddMode>("one");
  const [who, setWho] = useState<WhoSees>("only_me");
  const [link, setLink] = useState("");
  const [paste, setPaste] = useState("");
  const [skip, setSkip] = useState(true);
  const [look, setLook] = useState<{ of: string; by: Map<string, LineLook & { first: string }> } | "failed" | null>(null); // `of`: what the look was asked for; `first`: the text of the line it repeats
  const [file, setFile] = useState<File | null>(null);
  const [many, setMany] = useState<File[]>([]);
  const [lists, setLists] = useState<Lists>({ docs: "loading", ideas: "loading", more: false });
  const [where, setWhere] = useState<LandingOption | null>(null); // null: the library
  const [offered, setOffered] = useState<LandingOption | null>(null); // the document or idea that has a chip of its own
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true), lock = useRef(false), chose = useRef(false);
  const head = useRef<HTMLHeadingElement>(null);
  const loadLists = useCallback(() => {
    setLists({ docs: "loading", ideas: "loading", more: false });
    void readBack(readDocOptions).then((r) => {
      if (!live.current) return;
      setLists((l) => ({ ...l, docs: r.ok ? r.value.rows : "failed", more: l.more || (r.ok && r.value.more) }));
      // the document that is locked for the session comes first, unless the person has chosen already
      const locked = getLockedDocument()?.id;
      const first = locked && r.ok ? r.value.rows.find((d) => d.landing.kind === "doc" && d.landing.path === locked) : undefined;
      if (first && !chose.current) { setOffered(first); setWhere(first); }
    });
    void readBack(readIdeaOptions).then((r) => { if (live.current) setLists((l) => ({ ...l, ideas: r.ok ? r.value.rows : "failed", more: l.more || (r.ok && r.value.more) })); });
  }, []);
  useEffect(() => { live.current = true; loadLists(); if (resumeOf) head.current?.focus(); return () => { live.current = false; }; }, [loadLists, resumeOf]);

  const docs = Array.isArray(lists.docs) ? lists.docs : [], ideas = Array.isArray(lists.ideas) ? lists.ideas : [];
  const all = [...docs, ...ideas];
  const failed = [lists.docs === "failed" ? "documents" : "", lists.ideas === "failed" ? "ideas" : ""].filter(Boolean).join(" and ");
  const lines = pasteLines(paste);
  const landing: Landing = where?.landing ?? LIBRARY;
  // which of the pasted links are there already: asked shortly after the last key, for the choices as they are now. A line keeps its answer while
  // those choices stay; one without an answer yet says so.
  const asked = JSON.stringify([who, landing, skip]), looked = look && look !== "failed" && look.of === asked ? look.by : null;
  const anyLink = lines.some((l) => l.ok) && lines.length <= MAX_BATCH_LINES;
  useEffect(() => {
    if (mode !== "links" || !anyLink) return;
    const ctl = new AbortController();
    const h = setTimeout(() => {
      void lookAtLinks(paste, who, landing, skip, ctl.signal).then(
        (r) => { if (!ctl.signal.aborted) {
          const was = pasteLines(paste), by = new Map<string, LineLook & { first: string }>();
          was.forEach((l, i) => { if (r[i] && !by.has(l.text)) by.set(l.text, { ...r[i], first: r[i].repeats ? was[r[i].repeats - 1]?.text ?? "" : "" }); }); // the same text twice: the first one's
          setLook({ of: asked, by });
        } },
        () => { if (!ctl.signal.aborted) setLook("failed"); });
    }, LOOK_DELAY.ms);
    return () => { clearTimeout(h); ctl.abort(); };
  }, [mode, paste, asked, anyLink]);
  const marks = lines.map((l) => {
    let k: LineLook | undefined = looked?.get(l.text);
    if (k?.repeats) { const at = lines.findIndex((x) => x.text === looked!.get(l.text)!.first) + 1; k = at && at < l.n ? { ...k, repeats: at } : undefined; } // the lines may have moved since
    const m = lineMark(l, k, !!where);
    return l.ok && !l.repeats && look !== "failed" && anyLink && !k ? { ...m, label: "Checking", tone: "wait" as const } : m;
  });
  const tally = (c: string) => marks.filter((m) => m.counts === c).length;
  const sendable = tally("import"), wrong = tally("wrong"), repeated = tally("repeat"), known = tally("known");
  const fileFault = (f: File) => (!FILE_TYPES.test(f.name) ? "Can't read this type" : f.size > BATCH_FILE_LIMIT_BYTES ? "Too big to send with others" : "");
  const good = many.filter((f) => !fileFault(f)).length;
  const pickPlace = (o: LandingOption | null) => { chose.current = true; setWhere(o); if (o) setOffered(o); };
  const drop = (e: DragEvent) => { e.preventDefault(); if (busy || resumeOf && mode !== "one") return; const f = Array.from(e.dataTransfer?.files ?? []); if (!f.length) return; setProblem(""); if (mode === "files") addFiles(f); else setFile(f[0]); };
  const addFiles = (f: File[]) => setMany((m) => [...m, ...f.filter((x) => !m.some((y) => y.name === x.name && y.size === x.size))]);

  // what is wrong with what was given, before anything is sent
  const inputProblem = (): string | null => {
    if (mode === "links") {
      if (lines.length === 0) return "Paste at least one link first.";
      if (lines.length > MAX_BATCH_LINES) return `At most ${MAX_BATCH_LINES} links at a time: this paste has ${lines.length}. Split it.`;
      return sendable === 0 && known ? "Nothing to import: every link here is there already." : sendable === 0 ? "None of these lines is a web link. A link starts with http:// or https://." : null;
    }
    if (mode === "files") {
      if (many.length === 0) return "Choose at least one file first.";
      if (many.length > MAX_BATCH_FILES) return `At most ${MAX_BATCH_FILES} files at a time: ${many.length} were chosen. Split them.`;
      const big = many.find((f) => f.size > BATCH_FILE_LIMIT_BYTES);
      if (big) return `${big.name} is over ${BATCH_FILE_LIMIT_BYTES / MB} MB, which is the most for a file sent together with others. Add it on its own under One link or file.`;
      if (many.reduce((a, f) => a + f.size + 2048, 0) > BATCH_TOTAL_LIMIT_BYTES) return `Together these files are over ${BATCH_TOTAL_LIMIT_BYTES / MB} MB, which is the most that is sent at one time. Send fewer at a time.`;
      return null;
    }
    if (file) return fileProblem(file);
    return resumeOf ? "Choose the file first." : linkProblem(link) && !link.trim() ? "Paste a link or choose a file first." : linkProblem(link);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current) return; // from the first click
    setProblem("");
    const p = inputProblem();
    if (p) return setProblem(p);
    lock.current = true; setBusy(true);
    const epoch = stateEpoch();
    let going = false; // the form is on its way out: its buttons stay locked
    try { going = await start(epoch); } finally { if (!going) { lock.current = false; if (live.current) setBusy(false); } }
  };
  const start = async (epoch: number): Promise<boolean> => {
    // resuming an upload: only the very file it was started with, of any size
    if (mode === "one" && file && resumeOf && (file.name !== resumeOf.filename || file.size !== resumeOf.size)) { setProblem(`To resume this upload, choose the same file you started (${resumeOf.filename}).`); return false; }
    if (mode === "one" && file && (needsPieces(file) || resumeOf)) {
      // another window may have started the same file (or be sending it now): look again, so a second upload is never begun
      const fresh = await readBack(readUploads);
      if (!live.current) return false; // the person on the page has changed while this was read: nothing is started
      if (!fresh.ok) { setProblem("Your uploads could not be read just now, so this one was not begun. Try again in a moment."); return false; }
      const open = fresh.value.filter((r) => r.state === "open" || r.state === "finishing");
      if (resumeOf) {
        const now = open.find((r) => r.id === resumeOf.id);
        if (!now) { setProblem("This upload is no longer there. Close this and add the file again."); return false; }
        if (heldBy(now)) { setProblem("This upload is being sent from another window right now. Wait for it to finish, or for it to stop, before resuming it."); return false; }
      } else if (sameUpload([...knownUploads, ...open], { name: file.name, size: file.size })) {
        setProblem("This file is already being uploaded (or is paused). Resume it from the list instead of adding it again."); return false;
      }
      onBig(file, landing, who, resumeOf?.id ?? "");
      return true;
    }
    const sent = mode === "links" ? { links: lines.filter((_l, i) => marks[i].counts === "import").map((l) => l.text), names: [] } : mode === "files" ? { links: [], names: many.map((f) => f.name) } : file ? { links: [], names: [file.name] } : { links: [link.trim()], names: [] };
    const n = sent.links.length + sent.names.length;
    const before = new Set(jobs.map((j) => j.id));
    const no = await mayWrite(subject, epoch);
    if (!live.current) return false;
    if (no) { setProblem(no.message); return false; }
    try {
      if (mode === "one" && who === "only_me" && landing.kind !== "library") { // one item for the person alone in a document or an idea: the single add
        await within((s) => addOne(file ? { file } : { link: link.trim() }, landing, s), file ? SEND_LIMIT.fileMs : SEND_LIMIT.ms);
        if (live.current) onAdded(`Added. ${sentTo(landing, who, 1)} Its status is in the list.`);
        return true;
      }
      const b: BatchMade = sent.names.length
        ? await within((s) => startFiles(mode === "files" ? many : [file!], who, landing, s), SEND_LIMIT.fileMs)
        : await within((s) => startLinks(mode === "links" ? paste : link.trim(), who, landing, s, mode !== "links" || skip), SEND_LIMIT.ms);
      if (!live.current) return false;
      const t = b.totals, why = b.firstLeftOut ?? b.firstSkipped;
      if (t.jobs === 0) { setProblem(why ? `Nothing was imported. ${lineOf(why)}` : "Nothing was imported."); return false; }
      const rest = [t.leftOut ? `${t.leftOut} left out${b.firstLeftOut ? `: ${b.firstLeftOut.what}` : "."}` : "", t.skipped ? `${t.skipped} skipped${b.firstSkipped ? `: ${b.firstSkipped.what}` : "."}` : ""].filter(Boolean).join(" ");
      onAdded(`${t.lines === 1 ? "Added." : `Added ${t.jobs} of ${t.lines}.`} ${sentTo(landing, who, t.jobs)}${rest ? " " + rest : ""}`);
      return true;
    } catch (err) {
      if (!live.current) return false;
      if (!isLost(err)) { setProblem(reasonOf(err)); return false; }
      // the answer was lost: look before anything is sent again
      const now = await readBack(readJobs);
      if (!live.current) return false;
      const got = now.ok ? landedSince(now.value.jobs, before, sent) : 0;
      if (got > 0) { onAdded(`The answer did not come back, but ${got === n ? (n === 1 ? "the item is" : "all of them are") : `${got} of ${n} are`} in the list.`); return true; }
      setProblem(now.ok ? "The answer did not come back, and nothing new is in the list yet. Look at the list in a minute before you add it again: it may still arrive."
        : "The answer did not come back, and the list could not be read. It may or may not have been added: reload the page and look before you add it again.");
      return false;
    }
  };
  const chip = (on: boolean, label: string, onClick: () => void, tid: string) => <button type="button" className={"imp-chip" + (on ? " on" : "")} aria-pressed={on} disabled={busy} onClick={onClick} data-testid={tid}>{label}</button>;
  return (
    <section className="card imp-form" aria-labelledby={id + "h"} data-testid="imp-form">
      <form onSubmit={submit} noValidate aria-labelledby={id + "h"}>
        <div className="imp-fhead">
          <h2 id={id + "h"} ref={head} tabIndex={-1}>Bring things in</h2>
          <div className="imp-seg" role="group" aria-label="How many">
            {([["one", "One link or file"], ["links", "Many links"], ["files", "Many files"]] as const).map(([m, label]) => (
              <button key={m} type="button" className={mode === m ? "on" : ""} aria-pressed={mode === m} disabled={!!resumeOf || busy} onClick={() => { setMode(m); setProblem(""); }} data-testid={"mode-" + m}>{label}</button>
            ))}
          </div>
          <span className="meta">Links are fetched by this server, not by your browser. Nothing else leaves it.</span>
        </div>
        {mode === "one" && (
          <div className="imp-one" onDragOver={(e) => e.preventDefault()} onDrop={drop} data-testid="add-drop-one">
            {file ? <span className="imp-file" data-testid="add-file-name">{file.name} <span className="meta">{sizeOf(file.size)}</span></span>
              : resumeOf ? <span className="imp-file">Choose {resumeOf.filename} again to continue its upload</span>
              : <input type="text" inputMode="url" aria-label="Link" autoComplete="off" spellCheck={false} disabled={busy} placeholder="Paste a link (https://...) or drop a PDF or a saved web page here" value={link} onChange={(e) => setLink(e.target.value)} data-testid="add-link" />}
            {file && !resumeOf && <button type="button" className="imp-textbtn" disabled={busy} onClick={() => setFile(null)} data-testid="add-file-clear">Use a link instead</button>}
            <input id={id + "f"} className="sr-only" type="file" accept={ACCEPT} disabled={busy} aria-label={`Choose a file: a PDF or a saved web page, up to ${UPLOAD_LIMIT_BYTES / MB} MB`} onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setProblem(""); } }} data-testid="add-file" />
            <label htmlFor={id + "f"} className="imp-textbtn" aria-hidden="true">{file ? "choose another" : "choose a file"}</label>
          </div>
        )}
        {mode === "one" && <p className="meta imp-under">A file is a PDF or a saved web page, up to {UPLOAD_LIMIT_BYTES / MB} MB.</p>}
        {mode === "links" && (
          <div className="imp-many">
            <div className="imp-many-l">
              <label htmlFor={id + "p"}>One link per line. Each line is checked as you paste.</label>
              <textarea id={id + "p"} className="imp-area" spellCheck={false} autoComplete="off" disabled={busy} value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="add-paste" />
              <button type="button" role="switch" aria-checked={skip} className={"imp-chip imp-skip" + (skip ? " on" : "")} disabled={busy} onClick={() => setSkip((x) => !x)} data-testid="skip-known">{skip && <span aria-hidden="true">{"\u2713"}</span>} {where ? "Skip ones already there" : "Skip ones already in the Library"}</button>
              {!skip && who === "everyone" && <span className="meta" data-testid="skip-note">The shared library keeps one copy of a page, so one that is in it is still skipped.</span>}
            </div>
            <div className="imp-many-r">
              <p className="meta" data-testid="paste-summary">{lines.length === 0 ? "Nothing pasted yet." : `${lines.length} ${lines.length === 1 ? "line" : "lines"}: ${[`${sendable} to import`, ...(wrong ? [`${wrong} not a link`] : []), ...(repeated ? [`${repeated} ${repeated === 1 ? "repeat" : "repeats"}`] : []), ...(known ? [`${known} already ${where ? "there" : "in the Library"} (skipped)`] : [])].join(" \u00b7 ")}`}</p>
              {look === "failed" && anyLink && <p className="meta" role="status" data-testid="look-failed">Which ones are there already could not be looked up just now. {skip ? "They are still skipped when you import." : ""}</p>}
              {lines.length > 0 && (
                <ul className="imp-lines" data-testid="paste-lines" tabIndex={0} aria-label="The lines you pasted">
                  {lines.slice(0, 200).map((l, i) => <li key={l.n}><span className="mono imp-n">{l.n}</span><span className="mono imp-what">{l.text}</span><span className={"imp-pill t-" + marks[i].tone}>{marks[i].label}</span></li>)}
                </ul>
              )}
            </div>
          </div>
        )}
        {mode === "files" && (
          <div className="imp-many" onDragOver={(e) => e.preventDefault()} onDrop={drop} data-testid="add-drop-many">
            <div className="imp-many-l">
              <div className="imp-dropbox">
                <p>Drop files here, or <input id={id + "fs"} className="sr-only" type="file" multiple accept={ACCEPT} disabled={busy} aria-label="Choose files" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); setProblem(""); }} data-testid="add-files" /><label htmlFor={id + "fs"} className="imp-textbtn" aria-hidden="true">choose files</label></p>
                <p className="meta">PDFs and saved web pages {"\u00b7"} up to {BATCH_FILE_LIMIT_BYTES / MB} MB each, {MAX_BATCH_FILES} files and {BATCH_TOTAL_LIMIT_BYTES / MB} MB together</p>
              </div>
            </div>
            <div className="imp-many-r">
              <p className="meta" data-testid="files-summary">{many.length === 0 ? "No file chosen yet." : `${many.length} ${many.length === 1 ? "file" : "files"}: ${good} to import${many.length - good ? `, ${many.length - good} that cannot be` : ""}. Ones already there are skipped.`}</p>
              {many.length > 0 && (
                <ul className="imp-lines" data-testid="files-lines" tabIndex={0} aria-label="The files you chose">
                  {many.map((f, i) => { const bad = fileFault(f); return <li key={i}><span className="imp-what">{f.name}</span><span className="mono">{sizeOf(f.size)}</span><span className={"imp-pill t-" + (bad ? "fail" : "ok")}>{bad || "Ready"}</span></li>; })}
                </ul>
              )}
              {many.length > 0 && <button type="button" className="imp-textbtn" disabled={busy} onClick={() => setMany([])} data-testid="files-clear">Clear the list</button>}
            </div>
          </div>
        )}

        <div className="imp-two">
          <div className="imp-choice" role="group" aria-labelledby={id + "wl"} data-testid="imp-where">
            <span className="meta" id={id + "wl"}>Where it lands</span>
            <div className="imp-chips">
              {offered && chip(where?.key === offered.key, `For ${offered.landing.kind === "idea" ? "idea" : "document"}: ${offered.label}`, () => pickPlace(offered), "where-offered")}
              {chip(!where, "Library only", () => pickPlace(null), "where-library")}
            </div>
            <div className="imp-place">
              <ChoiceMenu label="Another document or idea" value={where?.key ?? ""} testId="where-pick" menuWidth={300} filterFrom={1} filterHint="Search as you type" noMatch="No document or idea of yours matches."
                disabled={busy || all.length === 0} triggerText={lists.docs === "loading" || lists.ideas === "loading" ? "Loading your documents and ideas..." : "Another document or idea: search as you type"}
                choices={all.map((o) => ({ v: o.key, text: o.label, group: o.landing.kind === "idea" ? "Ideas" : "Documents" }))} onPick={(v) => pickPlace(all.find((o) => o.key === v) ?? null)} />
            </div>
            {failed && <p className="meta" role="status" data-testid="where-failed">Your {failed} could not be listed just now. The library still takes it. <button type="button" className="imp-textbtn" onClick={loadLists}>Try again</button></p>}
            {!failed && lists.docs !== "loading" && lists.ideas !== "loading" && all.length === 0 && <p className="meta" data-testid="where-empty">You have no document or idea yet. The library takes it.</p>}
            {lists.more && <p className="meta" data-testid="where-more">Not all of your documents and ideas are listed here.</p>}
          </div>
          <div className="imp-choice" role="group" aria-labelledby={id + "sl"} data-testid="imp-who">
            <span className="meta" id={id + "sl"}>Who sees it</span>
            <div className="imp-chips">
              {chip(who === "only_me", "Only me", () => setWho("only_me"), "who-me")}
              {chip(who === "everyone", "Everyone on the workbench", () => setWho("everyone"), "who-all")}
            </div>
            {who === "everyone"
              ? <p className="meta" data-testid="who-gate">It is checked first, as research is. If it passes, everyone here can see it. If it does not, it stays yours only, and the list says why.</p>
              : <p className="meta" data-testid="who-private">Nobody else sees it.</p>}
          </div>
        </div>

        <p className="meta">After it is read, a shared item is joined up: split into passages, claims pulled out, topics and names found, matched against what is here. One that only you see is kept as text. You see the numbers on each item.</p>
        <p role="alert" className={problem ? "imp-why" : "sr-only"} data-testid="add-problem">{problem}</p>
        <div className="imp-actions imp-send">
          <button type="submit" className="btn pri" disabled={busy} data-testid="add-submit">{busy ? "Sending..." : mode === "one" ? (resumeOf ? "Resume" : "Add") : mode === "links" ? (sendable ? `Import ${sendable} ${sendable === 1 ? "link" : "links"}` : "Import links") : good ? `Import ${good} ${good === 1 ? "file" : "files"}` : "Import files"}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
