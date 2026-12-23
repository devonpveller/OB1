// Screen 14, Imports (rwr-imports): everything the signed-in person brought in, whether it worked and why not, who can
// see it, and one link or file to add. Drawn only from that person's own jobs (the intake routes are owner-scoped on
// the server); nothing here is stored in the browser. Messages about an action live INSIDE this screen's subject-keyed
// body, so they are dropped with it when a different person is on the page (no global toast, no dialog).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { setLeaveGuard } from "../../lib/router";
import { getLockedDocument } from "../../lib/state";
import type { ScreenProps } from "../../routes";
import { ago } from "../home/home-data";
import {
  addOne, cancelUpload, canRetry, canCancel, inletName, beingSent, forgetAborted, isAbortedHere, percentOf, POLL_IDLE_MS, POLL_MS, readUploads, reconcileAborted, rememberAborted, resumable, sameUpload, UPLOAD_LIMIT_BYTES,
  cancelJob, failureKind, fileProblem, FILE_TYPES, FILTERS, fromOf, hrefOfPath, isActive, JOBS_LIMIT, landedIn, linkProblem, passes, pasteLines, readInlets, readJobs, readLandings,
  reasonOf, retriedAlready, retryJob, readOutcome, readBatchOutcome, outcomeProblem, startFiles, startLinks, statusOf, stepsOf, titleOf, weekOf, whoSees, isPrivate, MAX_BATCH_FILES, MAX_BATCH_LINES, BATCH_FILE_LIMIT_BYTES,
  type BatchMade, type Filter, type Outcome as OutcomeRead, type OutcomeTotals, type Inlet, type Job, type JobsRead, type Landing, type LandingOption, type UploadRow, type WhoSees,
} from "./imports-data";
import { needsPieces, UploadLocalError, UploadRefused } from "../../lib/uploads";
import { readAttention } from "../../lib/attention";
import { FailureCard, words } from "../../components/failure";
import { settingsHref, useSearch } from "../../lib/fixlink";
import "./imports.css";

// A big file being sent in pieces from THIS window. It lives in this screen's memory only (never storage, a URL or the
// console): the file stays here so a dropped connection resumes without choosing it again.
type Transfer = {
  key: string; file: File; landing: Landing; resumeId: string; received: number;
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
  const [confirming, setConfirming] = useState<string | null>(null); // the id of the session whose Remove is waiting for its second click
  useEffect(() => { if (new URLSearchParams(search).get("add") === "1") setAdding(true); }, [search]);
  const live = useRef(true);
  const stops = useRef(new Map<string, AbortController>());
  const transfersNow = useRef<Transfer[]>([]); // what is being sent, for the unmount cleanup (it must not close over a stale list)

  const loadSessions = useCallback(() => {
    readUploads().then((rows) => {
      if (!live.current) return;
      reconcileAborted(subject, rows);
      setSessions(rows.filter((r) => r.state === "open" || r.state === "finishing"));
    }, () => { /* a convenience read: a failed one shows no extra rows */ });
  }, [subject]);

  const load = useCallback((quiet = false) => {
    if (!quiet) setRead((r) => (r.state === "ok" ? r : { state: "loading" }));
    readJobs().then((data) => { if (live.current) setRead({ state: "ok", data }); }, () => { if (live.current) setRead((r) => (quiet && r.state === "ok" ? r : { state: "failed" })); });
    loadSessions();
  }, [loadSessions]);
  useEffect(() => {
    live.current = true; load(); const s = stops.current;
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
  // Send (or continue) one big file. The server makes ONE add job when it finishes. A refusal it explained ends the upload with
  // its own text (nothing is kept); a dropped connection pauses it and Resume continues from what the server holds.
  const send = useCallback(async (key: string, file: File, landing: Landing, resumeId: string, adopt = false) => {
    // Every continuation checks that this screen is still the one the person is on: after another person signs in the body is gone
    // (live is false, its pending uploads aborted) and nothing may start in the new person's name.
    if (!live.current) return;
    const ctl = new AbortController();
    stops.current.set(key, ctl);
    try {
      await addOne({ file }, landing, {
        resumeId: resumeId || undefined, adopt, signal: ctl.signal, onStart: (id) => { if (live.current) patch(key, { resumeId: id }); },
        onProgress: (received) => { if (live.current) patch(key, { received, state: "uploading", reason: "" }); },
      });
      if (!live.current) return;
      setTransfers((t) => t.filter((x) => x.key !== key));
      setNote("Added. It is queued; its status is in the list.");
      load();
    } catch (e) {
      if (!live.current || ctl.signal.aborted) return;
      if (resumable(e)) patch(key, { state: "paused", reason: "The connection dropped. Your file is not lost: Resume carries on where it stopped." });
      else {
        patch(key, { state: "failed", reason: e instanceof UploadLocalError || e instanceof UploadRefused ? e.message : reasonOf(e, "That did not work. Try again in a moment.") });
        loadSessions();
      }
    } finally {
      stops.current.delete(key);
    }
  }, [load, loadSessions]);
  const startTransfer = (file: File, landing: Landing, resumeId = "") => {
    if (!live.current) return;
    const key = "t" + Date.now() + Math.random().toString(36).slice(2, 8);
    if (resumeId) forgetAborted(subject, resumeId); // sent from here again: it is this window's transfer now
    setTransfers((t) => [...t, { key, file, landing, resumeId, received: 0, state: "uploading", reason: "" }]);
    setNote("Uploading. You can keep using this page; its progress is in the list.");
    void send(key, file, landing, resumeId);
  };
  // a Resume with no id (the answer to the start was lost) looks for the open upload of this very file before it makes another
  const resume = (t: Transfer) => { patch(t.key, { state: "uploading", reason: "" }); void send(t.key, t.file, t.landing, t.resumeId, !t.resumeId); };
  // Remove is destructive (up to 500 MB already sent): it needs a second click, and it refuses an upload another window is sending
  const remove = async (r: UploadRow) => {
    setConfirming(null);
    const fresh = await readUploads().catch(() => null);
    if (!live.current) return;
    const now = fresh?.find((x) => x.id === r.id);
    if (!now) { loadSessions(); return; }
    if (heldBy(now)) { setNote("Another window is sending this upload right now, so it was not removed."); loadSessions(); return; }
    await cancelUpload(r.id).then(() => undefined, (e) => { if (live.current) setNote(reasonOf(e, "That did not work. Try again in a moment.")); });
    if (live.current) loadSessions();
  };
  // another window is sending it right now: the server's word (its stamp on its clock), except a session THIS app stopped, which is paused
  const heldBy = (r: UploadRow) => beingSent(r) && !(r.state === "open" && isAbortedHere(subject, r.id));
  const dismiss = (t: Transfer) => setTransfers((x) => x.filter((y) => y.key !== t.key));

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

  return (
    <div className="screen imports" data-testid="imports">
      <div className="imp-head">
        <div>
          <h1>Imports</h1>
          <p className="lead">Everything that came in, where from, whether it worked, and what it joined up with. What you add is Only me until you choose otherwise.</p>
        </div>
        <button type="button" className={"btn" + (adding ? "" : " pri")} onClick={() => setAdding((a) => !a)} aria-expanded={adding} data-testid="imp-add-toggle">
          {adding ? "Back to the list" : "+ Add an import"}
        </button>
      </div>

      <section className="card imp-week" aria-labelledby="imp-week-h" data-testid="imp-week">
        <h2 id="imp-week-h" className="imp-lab">This week</h2>
        {read.state === "ok" ? (
          <dl className="imp-stats">
            {([["came", "came in", week.came], ["landed", "landed", week.landed], ["running", "in progress", week.running], ["failed", "needs a look", week.failed], ["cancelled", "cancelled", week.cancelled]] as const).map(([k, label, n]) => (
              <div key={k} className="imp-stat"><dt>{label}</dt><dd data-testid={"week-" + k}>{n}</dd></div>
            ))}
          </dl>
        ) : <p className="meta">{read.state === "loading" ? "Counting..." : "Not counted: the list did not load."}</p>}
        {read.state === "ok" && read.data.capped && <p className="meta" data-testid="imp-capped">Counted from your newest {JOBS_LIMIT} of each kind; older ones are not in these numbers.</p>}
      </section>

      <p role="status" className={note ? "imp-note" : "sr-only"} data-testid="imp-note">{note}</p>

      {/* R1: the controls (Add, filters, panel tabs) come first in the page and the right panel sits BESIDE the list, never under it */}
      <div className="imp-layout" data-testid="imp-layout">
        <div className="imp-main">
          {adding && <AddForm heldBy={heldBy} resumeOf={resuming} knownUploads={[...sessions, ...transfers.filter((t) => t.state !== "failed").map((t) => ({ filename: t.file.name, size: t.file.size }))]} onClose={() => { setAdding(false); setResuming(null); }}
            onBig={(file, landing, resumeId) => { setAdding(false); setResuming(null); setFilter("all"); startTransfer(file, landing, resumeId); }}
            onAdded={(m) => { setAdding(false); setResuming(null); setFilter("all"); setNote(m); load(); }} />}

          {!adding && (transfers.length > 0 || sessions.some((r) => !transfers.some((t) => t.file.name === r.filename && t.file.size === r.size))) && (
            <section className="card" aria-labelledby="imp-up-h" data-testid="imp-uploads">
              <h2 id="imp-up-h" className="imp-lab">Uploading big files</h2>
              <ul className="imp-list">
                {transfers.map((t) => {
                  const pct = percentOf(t.received, t.file.size);
                  return (
                    <li key={t.key} className="imp-row imp-up" data-testid="imp-upload">
                      <span className="imp-what"><span className="row-title" data-testid="imp-upload-title">{t.file.name}</span></span>
                      <span><span className={"imp-pill " + (t.state === "uploading" ? "run" : t.state === "paused" ? "wait" : "fail")} data-testid="imp-upload-state">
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
                  <li key={r.id} className="imp-row imp-up" data-testid="imp-upload-other">
                    <span className="imp-what"><span className="row-title" data-testid="imp-upload-title">{r.filename}</span></span>
                    {heldBy(r) ? (
                      <span><span className="imp-pill run" data-testid="imp-upload-state">{r.state === "finishing" ? "Finishing" : `Uploading ${percentOf(r.received, r.size)}% in another window`}</span></span>
                    ) : (
                      <>
                        <span><span className="imp-pill wait" data-testid="imp-upload-state">{`Upload paused at ${percentOf(r.received, r.size)}%`}</span></span>
                        <span className="imp-actions">
                          <button type="button" className="btn pri" onClick={() => { setResuming(r); setAdding(true); }} data-testid="imp-upload-resume-file">Resume with the file</button>
                          {confirming === r.id ? (
                            <>
                              <span className="meta" role="alert" data-testid="imp-upload-confirm">Remove the upload of {r.filename} and the {percentOf(r.received, r.size)}% already sent? It cannot be undone.</span>
                              <button type="button" className="btn" onClick={() => void remove(r)} data-testid="imp-upload-remove-yes">Yes, remove it</button>
                              <button type="button" className="btn" onClick={() => setConfirming(null)} data-testid="imp-upload-remove-no">Keep it</button>
                            </>
                          ) : <button type="button" className="btn" disabled={confirming !== null} onClick={() => setConfirming(r.id)} data-testid="imp-upload-remove">Remove</button>}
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
              </div>
              {read.state === "loading" && <p className="meta" role="status" data-testid="imp-loading">Loading...</p>}
              {read.state === "failed" && (
                <div data-testid="imp-failed">
                  <FailureCard what={words("Your imports could not be read.")} fixable={false} retryLabel={words("Try again")}
                    next={words("Nothing was changed. The server is not answering right now; try again in a moment, and an admin can see why if it keeps failing.")}
                    onRetry={async () => { load(); }} />
                </div>
              )}
              {read.state === "ok" && jobs.length === 0 && <p className="empty" data-testid="imp-empty">Nothing has been brought in yet. Use "Add an import" to start.</p>}
              {read.state === "ok" && jobs.length > 0 && shown.length === 0 && <p className="empty" data-testid="imp-none">Nothing here: no item matches this filter.</p>}
              {shown.length > 0 && (
                <>
                  <div className="imp-cols" aria-hidden="true"><span>What came in</span><span>Status</span><span>From</span><span>Who sees it</span><span>When</span></div>
                  <ul className="imp-list">
                    {shown.map((j) => {
                      const s = statusOf(j), w = whoSees(j);
                      return (
                        <li key={j.id}>
                          <button type="button" className={"imp-row" + (j.id === pick ? " sel" : "")} aria-current={j.id === pick ? "true" : undefined}
                            onClick={() => { setPick(j.id); setPanel("details"); }} data-testid="imp-row">
                            <span className="imp-what"><span className="row-title" data-testid="imp-title">{titleOf(j)}</span></span>
                            <span><span className="sr-only">Status: </span><span className={"imp-pill " + s.tone}>{s.label}</span></span>
                            <span className="meta"><span className="sr-only">From: </span>{fromOf(j)}</span>
                            <span><span className="sr-only">Who sees it: </span><span className={"imp-pill " + (isPrivate(j) ? "priv" : "shared")}>{w.short}</span></span>
                            <span className="meta"><span className="sr-only">When: </span>{ago(j.created)}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>
          )}
        </div>

        <aside className="imp-side" aria-label="Import panels" data-testid="imp-side">
          <div className="imp-panels" role="group" aria-label="Panel">
            <button type="button" className={"imp-tab" + (panel === "details" ? " on" : "")} aria-pressed={panel === "details"} onClick={() => setPanel("details")} data-testid="panel-details">Details</button>
            <button type="button" className={"imp-tab" + (panel === "inlets" ? " on" : "")} aria-pressed={panel === "inlets"} onClick={() => setPanel("inlets")} data-testid="panel-inlets">Connected inlets</button>
            <button type="button" className={"imp-tab" + (panel === "insights" ? " on" : "")} aria-pressed={panel === "insights"} onClick={() => setPanel("insights")} data-testid="panel-insights">Insights for your inlets<span className="count" data-testid="insights-count"> 0</span></button>
          </div>
          {panel === "details" && <Details job={picked} jobs={jobs} onChanged={(m) => { setNote(m); load(true); }} />}
          {panel === "inlets" && <Inlets jobs={jobs} ok={read.state === "ok"} />}
          {panel === "insights" && <Insights />}
        </aside>
      </div>
    </div>
  );
}

// ── what a failed import says (R4): in the app's own words; the service's text never reaches the screen except through the card's allow-list ──
const hms = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? d.toTimeString().slice(0, 8) : "00:00:00"; };
function FailedImport({ job, onRetry }: { job: Job; onRetry?: () => Promise<unknown> }) {
  const kind = failureKind(job);
  // the lines of "Show details": fixed shapes built from what the screen knows (when it stopped; that nothing was kept), never the service's sentence
  const lines = [...(job.error === "the page could not be reached" ? [`${hms(job.updated)}  the connection dropped`] : []), `${hms(job.updated)}  stopped before anything was changed`];
  const common = { onRetry, details: lines, retryLabel: words("Retry"), testid: "imp-failure" };
  const add = { label: words("Add a different link or file"), to: "/imports?add=1" };
  switch (kind) {
    case "bad-link":
      return <FailureCard {...common} what={words("The link could not be imported: the site refused it, did not give a page that can be read, or the video has no transcript.")} fixable fixes={[add]}
        fixableNote={words("Yes. Use a different link for the same page, or save the page as a file and add that.")} next={words("Retry asks once more with the same link, in case the site was only slow.")} />;
    case "bad-file":
      return <FailureCard {...common} what={words("The file could not be imported: it is too large, has no readable text, or could not be opened.")} fixable fixes={[add]}
        fixableNote={words("Yes. Add a smaller file, or a PDF or saved web page that has text in it.")} next={words("Retry asks once more with the same file.")} />;
    case "gone":
      return <FailureCard {...common} what={words("The file is no longer on the server, so it cannot be read again.")} fixable fixes={[add]}
        fixableNote={words("Yes. Add the file again as a new item.")} next={words("Nothing is kept of it.")} />;
    case "unchecked":
      // rw-link-lookup-repair: the link was not judged; nothing is wrong with it that the person can fix
      return <FailureCard {...common} what={words("This link could not be checked, so nothing was added.")} fixable={false}
        next={words(onRetry
          ? "No usable answer came back from the check of where this link leads, so the link was not judged either way. Retry once in a few minutes; if it fails again, add the link again later. Nothing was changed."
          : "No usable answer came back from the check of where this link leads, so the link was not judged either way. Add the link again later. Nothing was changed.")} />;
    case "slow":
      return <FailureCard {...common} what={words("The page did not answer, so nothing was added.")} fixable={false}
        next={words("The site may only have been slow or away. Retry once; if it fails again, add the link again later. Nothing was changed.")} />;
    default:
      return <FailureCard {...common} what={words("The research service could not finish this import, so nothing was added.")} fixable={false}
        next={words("Nothing was changed. Retry once; if it fails again, an admin can see why and the item can be added again as a new one.")} />;
  }
}

function Details({ job, jobs, onChanged }: { job: Job | null; jobs: Job[]; onChanged: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [retried, setRetried] = useState<Record<string, true>>({}); // a retry already sent: its button is gone at once, before the re-read
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // The landed document's link is the opaque /documents/d/<id> (docHref), read back from its path: never built from the path.
  const [docHref, setDocHref] = useState<{ path: string; href: string | null } | null>(null);
  const docPath = job?.docPath ?? "";
  useEffect(() => {
    if (!docPath) return;
    let alive = true;
    void hrefOfPath(docPath).then((href) => { if (alive) setDocHref({ path: docPath, href }); });
    return () => { alive = false; };
  }, [docPath]);
  if (!job) return <section className="card" data-testid="imp-details-empty"><p className="empty">Pick an item to see its steps, where it landed and what to do if it failed.</p></section>;
  const s = statusOf(job), w = whoSees(job), landed = landedIn(job), steps = stepsOf(job);
  const act = async (verb: "retry" | "cancel") => {
    setBusy(true);
    try {
      await (verb === "retry" ? retryJob(job) : cancelJob(job));
      if (verb === "retry") setRetried((r) => ({ ...r, [job.id]: true }));
      if (live.current) onChanged(verb === "retry" ? "Trying again. It runs once more; check its status here." : "Cancelled. Nothing was kept.");
    } catch (e) {
      if (live.current) onChanged(reasonOf(e, "That did not work. Try again in a moment."));
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const showRetry = canRetry(job) && !retried[job.id];
  const finished = job.status === "held" || job.status === "done";
  // "the N items this import added": a batch's own landed jobs, or this one
  const mates = job.batchId ? jobs.filter((x) => x.batchId === job.batchId && (x.status === "held" || x.status === "done")) : [job];
  const n = Math.max(1, mates.length);
  return (
    <section className="card imp-details" aria-labelledby="imp-d-h" data-testid="imp-details">
      <div className="imp-dhead"><h2 id="imp-d-h">{titleOf(job)}</h2><span className={"imp-pill " + s.tone}>{s.label}</span></div>
      <dl className="imp-kv">
        <dt>From</dt><dd>{fromOf(job)}</dd>
        <dt>Steps</dt>
        <dd>
          {steps ? (
            <ol className="imp-steps">{steps.map((x, i) => <li key={i} className={x.state}><span className="sr-only">{x.state === "done" ? "Done: " : x.state === "now" ? "Now: " : "Next: "}</span>{x.label}</li>)}</ol>
          ) : <span>{job.status === "cancelled" ? "Stopped before it finished." : "It stopped before it finished."} It has run {job.attempts} {job.attempts === 1 ? "time" : "times"}.</span>}
        </dd>
        <dt>Landed in</dt>
        <dd>{finished ? (docHref && docHref.path === job.docPath && docHref.href ? <Link to={docHref.href}>{landed.text}</Link> : landed.text) : <span>{landed.text} <span className="meta">(when it finishes)</span></span>}</dd>
        <dt>Who sees it</dt><dd>{w.long}</dd>
      </dl>
      {finished && <OutcomeCard key={job.id} jobId={job.id} batchId={job.batchId} />}
      {job.status === "failed" && <FailedImport job={job} onRetry={showRetry ? () => act("retry") : undefined} />}
      {job.status === "cancelled" && job.error && <p className="meta" data-testid="imp-why">Cancelled. Nothing was kept.</p>}
      {retriedAlready(job) && (
        <p className="imp-why" data-testid="imp-no-retry">It was already tried a second time{job.status === "failed" ? " and failed again" : ""}, so Retry is not offered a third time. Add the link or file again as a new item.</p>
      )}
      <div className="imp-actions">
        {job.status === "cancelled" && showRetry && <button type="button" className="btn pri" disabled={busy} onClick={() => act("retry")} data-testid="imp-retry">Retry</button>}
        {canCancel(job) && <button type="button" className="btn" disabled={busy} onClick={() => act("cancel")} data-testid="imp-cancel">Cancel</button>}
        {finished && job.sourceId && <Link to="/library" className="btn">Open in Library</Link>}
      </div>
      {finished && (
        <div className="imp-see" data-testid="imp-see">
          <Link to={`/library?import=${encodeURIComponent(job.batchId || job.id)}`} className="btn pri" data-testid="imp-see-link">See the {n} {n === 1 ? "item" : "items"} this import added</Link>
          <span className="meta">Opens Discover, filtered to this import (added {ago(job.created)})</span>
        </div>
      )}
    </section>
  );
}

// What the import turned into and what it connected to (rwr-import-joinup). Read for the ONE open job, from the person's own rows (the server counts
// them at the moment of the read; nothing is kept here or in the browser). An answer is used only while this card is still the one for this job
// (its epoch), still mounted, and - because the whole body is keyed by the person - still for the same person; otherwise it is dropped, never drawn.
type OutcomeState = { s: "loading" } | { s: "failed"; msg: string } | { s: "ok"; o: OutcomeRead; b: OutcomeTotals | null; bMsg: string };
const fig = (n: number | null) => (n === null ? "\u2013" : String(n));
const KIND_LABEL: Record<string, string> = { shared: "Shared page", own_private: "Your private item", held: "Held in one of your ideas" };
const LANDED_NOTE: Record<string, string> = {
  own_private: "Kept as text for you only: it is not cut into passages, and no claims, topics or names are pulled out of it.",
  held: "Held in your idea: it is cut into passages, and nothing else is pulled out of it until it is admitted.",
  withdrawn: "The shared page was withdrawn, so no figures are shown for it.",
  none: "Nothing has landed from this job, so there is nothing to count.",
};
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
      try { o = await readOutcome(jobId); } catch (e) { if (current()) setSt({ s: "failed", msg: outcomeProblem(e) }); return; }
      if (!current()) return;
      let b: OutcomeTotals | null = null, bMsg = "";
      if (batchId) { try { b = await readBatchOutcome(batchId); } catch (e) { bMsg = outcomeProblem(e); } }
      if (current()) setSt({ s: "ok", o, b, bMsg });
    })();
    return () => { live.current = false; };
  }, [jobId, batchId]);
  if (st.s === "loading") return <p className="meta" data-testid="imp-outcome-loading">Counting what it turned into…</p>;
  if (st.s === "failed") return <p className="imp-why" role="status" data-testid="imp-outcome-failed">{st.msg}</p>;
  const { o, b, bMsg } = st;
  const note = LANDED_NOTE[o.landed.kind];
  const c = o.connections;
  const none = o.landed.kind === "shared" ? "No shared page shares enough topics or names with it yet." : "No other private item of yours shares enough with it.";
  return (
    <div className="imp-outcome" data-testid="imp-outcome">
      <h3 className="imp-lab">What it turned into</h3>
      <dl className="imp-figs" data-testid="imp-figs">
        <dt>Passages</dt><dd data-testid="fig-passages">{fig(o.passages)}</dd>
        <dt>Claims</dt><dd data-testid="fig-claims">{fig(o.claims)}</dd>
        <dt>Topics</dt><dd data-testid="fig-topics">{fig(o.topics)}</dd>
        <dt>Names</dt><dd data-testid="fig-names">{fig(o.names)}</dd>
        <dt>Matched to what you had</dt><dd data-testid="fig-matched">{fig(o.matched)}</dd>
        <dt>Other copies</dt><dd data-testid="fig-duplicates">{o.duplicates}</dd>
      </dl>
      {note && <p className="meta" data-testid="imp-outcome-note">{note}</p>}
      {(o.reading === "pending" || o.reading === "processing") && <p className="meta" data-testid="imp-outcome-reading">Still reading it for topics and names; these figures can grow.</p>}
      {o.quality ? (
        <p data-testid="imp-quality"><strong>Quality bar:</strong> {o.quality.reason}{o.quality.score !== null && o.quality.floor !== null ? ` (score ${o.quality.score.toFixed(2)}, ${o.quality.floor.toFixed(2)} needed)` : ""}</p>
      ) : o.whoSees === "only_me" ? <p className="meta" data-testid="imp-quality-none">No quality bar applied: it is kept for you only.</p> : null}
      <h3 className="imp-lab">What it connected to</h3>
      {c.gaps.length > 0 && (
        <ul className="imp-conn" data-testid="imp-gaps">{c.gaps.map((g) => <li key={g.id}>Speaks to a gap in your document: {g.text}</li>)}</ul>
      )}
      {c.sources.length > 0 ? (
        <ul className="imp-conn" data-testid="imp-conn-sources">{c.sources.map((s) => <li key={s.kind + s.id}><span className="meta">{KIND_LABEL[s.kind]}: </span>{s.title || "Untitled"}</li>)}</ul>
      ) : c.gaps.length === 0 ? <p className="meta" data-testid="imp-conn-none">{o.landed.kind === "none" || o.landed.kind === "withdrawn" ? "Nothing to connect." : none}</p> : null}
      {batchId && (b ? (
        <p className="meta" data-testid="imp-batch-totals">
          This batch: {b.lines} {b.lines === 1 ? "line" : "lines"}, {b.shared} shared, {b.keptPrivate} kept for you only, {b.skipped} skipped as already imported, {b.leftOut} left out.
          {" "}Passages {fig(b.passages)}, claims {fig(b.claims)}, topics {fig(b.topics)}, names {fig(b.names)}, matched {fig(b.matched)}, duplicates {b.duplicates}.
        </p>
      ) : bMsg ? <p className="meta" data-testid="imp-batch-failed">{bMsg}</p> : null)}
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
    readInlets().then((rows) => { if (live.current) setState({ s: "ok", rows }); }, () => { if (live.current) setState({ s: "failed" }); });
  }, []);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  const owui = jobs.filter((j) => j.origin === "owui").length;
  return (
    <section className="card" aria-labelledby="imp-i-h" data-testid="imp-inlets">
      <h2 id="imp-i-h">Connected inlets</h2>
      {state.s === "loading" && <p className="meta" role="status" data-testid="inlets-loading">Loading...</p>}
      {state.s === "failed" && (
        <div data-testid="inlets-failed">
          <FailureCard what={words("Your inlets could not be read, so none are shown.")} fixable={false} retryLabel={words("Try again")}
            next={words("Nothing was changed. The server is not answering right now; try again in a moment.")} onRetry={async () => { load(); }} />
        </div>
      )}
      {state.s === "ok" && state.rows.length === 0 && <p className="empty" data-testid="inlets-empty">No inlet is connected for you yet.</p>}
      {state.s === "ok" && state.rows.length > 0 && (
        <ul className="imp-inlets" data-testid="inlets-list">
          {state.rows.map((r, i) => (
            <li key={i} data-testid="inlet-row">
              <span className="row-title">{inletName(r.kind)}</span>
              <span className="imp-pill ok" data-testid="inlet-status">Connected</span>
              <span className="imp-pill priv">Only me</span>
              <span className="meta">connected {ago(r.since)}</span>
              <Link to="/settings" className="btn sm" data-testid="inlet-manage">Manage in Settings</Link>
            </li>
          ))}
        </ul>
      )}
      {ok && <p className="meta" data-testid="inlets-origin">Items of yours that came from Open WebUI chats: {owui}.</p>}
      <p className="meta">Your inlets are yours: what they bring in is held for you alone. Pause, resume, add or connect inlets in <Link to="/settings">Settings</Link>; this panel only shows them.</p>
    </section>
  );
}

// Insights for your inlets: suggestions only, and only when the server supplies them. No suggestion source exists yet (rwr-ins-api-b), so the
// panel says so; it never invents a card. The second block (Reading vs inlets) needs attention tracking: off, it is one muted line to Settings.
function Insights() {
  const [att, setAtt] = useState<"loading" | "on" | "off" | "failed">("loading");
  const live = useRef(true);
  const load = useCallback(() => {
    setAtt("loading");
    readAttention().then((a) => { if (live.current) setAtt(a.state === "on" ? "on" : "off"); }, () => { if (live.current) setAtt("failed"); });
  }, []);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  return (
    <section className="card" aria-labelledby="imp-ins-h" data-testid="imp-insights">
      <h2 id="imp-ins-h">Insights for your inlets</h2>
      <p className="meta">Suggestions only. Nothing changes until you press a button. Adding an inlet means this server fetches from that site on a schedule.</p>
      <h3 className="imp-lab">Sources your research keeps citing</h3>
      <p className="empty" data-testid="insights-empty">No suggestions yet. When your research keeps citing a site that is not an inlet, it is suggested here with why.</p>
      <h3 className="imp-lab">Reading vs inlets</h3>
      {att === "loading" && <p className="meta" role="status">Loading...</p>}
      {att === "failed" && (
        <div data-testid="insights-att-failed">
          <FailureCard what={words("Your attention setting could not be read, so the comparison is not shown.")} fixable={false} retryLabel={words("Try again")}
            next={words("Nothing was changed. The server is not answering right now; try again in a moment.")} onRetry={async () => { load(); }} />
        </div>
      )}
      {att === "off" && <p className="meta" data-testid="insights-muted">Uses your Insights. <Link to={settingsHref({ pane: "user-attention-tracking", from: "imports" })}>Turn on attention tracking in Settings</Link></p>}
      {att === "on" && <p className="empty" data-testid="insights-reading-empty">No comparison yet. It appears here once what you read can be set against what your inlets bring in.</p>}
    </section>
  );
}

// ── Add an import ────────────────────────────────────────────────────────────────────────────────────────────────
// Who sees it is Only me until the person ticks Everyone (and then it goes through the same admission gate as research). One link or file
// kept as Only me lands in a chosen document or idea (the intake's add); everything shared, and many at once, is a batch (the batch API).
type AddMode = "one" | "links" | "files";
function AddForm({ onClose, onAdded, onBig, resumeOf, knownUploads, heldBy }: {
  heldBy: (r: UploadRow) => boolean;
  onClose: () => void; onAdded: (message: string) => void; onBig: (file: File, landing: Landing, resumeId: string) => void;
  resumeOf: UploadRow | null; knownUploads: { filename: string; size: number }[];
}) {
  const id = useId();
  const [mode, setMode] = useState<AddMode>("one");
  const [one, setOne] = useState<"link" | "file">(resumeOf ? "file" : "link");
  const [who, setWho] = useState<WhoSees>("only_me");
  const [link, setLink] = useState("");
  const [paste, setPaste] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [many, setMany] = useState<File[]>([]);
  const [lands, setLands] = useState<{ docs: LandingOption[]; ideas: LandingOption[] } | null>(null);
  const [landsFailed, setLandsFailed] = useState(false);
  const [where, setWhere] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const picksWhere = mode === "one" && who === "only_me";
  useEffect(() => {
    live.current = true;
    readLandings().then((l) => {
      if (!live.current) return;
      setLands(l);
      const locked = getLockedDocument()?.id;
      const first = locked && l.docs.find((d) => d.landing.kind === "doc" && d.landing.path === locked);
      if (first) setWhere(first.key);
    }, () => { if (live.current) setLandsFailed(true); });
    return () => { live.current = false; };
  }, []);

  const all = lands ? [...lands.docs, ...lands.ideas] : [];
  const lines = pasteLines(paste);
  const sendable = lines.filter((l) => l.ok).length;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProblem("");
    // ── a batch: many links, many files, or one item that is going to Everyone ──
    const batch = mode !== "one" || who === "everyone";
    if (batch) {
      let started: Promise<BatchMade>;
      if (mode === "links") {
        if (lines.length === 0) return setProblem("Paste at least one link first.");
        if (lines.length > MAX_BATCH_LINES) return setProblem(`At most ${MAX_BATCH_LINES} links at a time: this paste has ${lines.length}. Split it.`);
        started = startLinks(paste, who);
      } else if (mode === "files") {
        if (many.length === 0) return setProblem("Choose at least one file first.");
        if (many.length > MAX_BATCH_FILES) return setProblem(`At most ${MAX_BATCH_FILES} files at a time: ${many.length} were chosen. Split them.`);
        const big = many.find((f) => f.size > BATCH_FILE_LIMIT_BYTES);
        if (big) return setProblem(`${big.name} is over ${BATCH_FILE_LIMIT_BYTES / 1024 / 1024} MB, which is the most that can be added together with others. Add it on its own as Only me.`);
        started = startFiles(many, who);
      } else if (one === "link") {
        const p = linkProblem(link);
        if (p) return setProblem(p);
        started = startLinks(link.trim(), who);
      } else {
        const p = !file ? "Choose a file first." : fileProblem(file);
        if (p) return setProblem(p);
        if (file!.size > BATCH_FILE_LIMIT_BYTES) return setProblem(`A file shared with Everyone is at most ${BATCH_FILE_LIMIT_BYTES / 1024 / 1024} MB. Choose Only me for a bigger one.`);
        started = startFiles([file!], who);
      }
      setBusy(true);
      try {
        const b = await started;
        if (!live.current) return;
        const t = b.totals;
        const rest = [t.leftOut ? `${t.leftOut} left out${b.firstLeftOut ? ` (${b.firstLeftOut})` : ""}` : "", t.skipped ? `${t.skipped} skipped as already imported or repeated` : ""].filter(Boolean).join("; ");
        onAdded(`Added ${t.jobs} of ${t.lines}. ${who === "everyone" ? "They are checked at the admission gate before anyone else sees them." : "Only you see them."}${rest ? " " + rest + "." : ""}`);
      } catch (err) {
        if (live.current) { setProblem(reasonOf(err, "That did not work. Try again in a moment.")); setBusy(false); }
      }
      return;
    }
    // ── one link or file, kept as Only me, landing in a document or an idea ──
    const p = one === "link" ? linkProblem(link) : !file ? "Choose a file first." : fileProblem(file);
    if (p) return setProblem(p);
    const target = all.find((o) => o.key === where);
    if (!target) return setProblem("Choose where it lands: one of your documents or ideas.");
    // resuming an upload: only the very file it was started with, of any size
    if (one === "file" && file && resumeOf && (file.name !== resumeOf.filename || file.size !== resumeOf.size)) return setProblem(`To resume this upload, choose the same file you started (${resumeOf.filename}).`);
    if (one === "file" && file && needsPieces(file)) {
      // another window may have started the same file (or be sending it now): look again, so a second upload is never begun
      const fresh = await readUploads().catch(() => [] as UploadRow[]);
      if (!live.current) return; // the person on the page has changed while this was read: nothing is started
      const open = fresh.filter((r) => r.state === "open" || r.state === "finishing");
      if (resumeOf) {
        const now = open.find((r) => r.id === resumeOf.id);
        if (!now) return setProblem("This upload is no longer there. Close this and add the file again.");
        if (heldBy(now)) return setProblem("This upload is being sent from another window right now. Wait for it to finish, or for it to stop, before resuming it.");
      } else if (sameUpload([...knownUploads, ...open], { name: file.name, size: file.size })) {
        return setProblem("This file is already being uploaded (or is paused). Resume it from the list instead of adding it again.");
      }
      setProblem("");
      return onBig(file, target.landing, resumeOf?.id ?? "");
    }
    setBusy(true);
    try {
      await addOne(one === "link" ? { link: link.trim() } : { file: file! }, target.landing);
      if (live.current) onAdded("Added. It is queued; its status is in the list.");
    } catch (err) {
      if (live.current) { setProblem(reasonOf(err, "That did not work. Try again in a moment.")); setBusy(false); }
    }
  };
  return (
    <section className="card imp-form" aria-labelledby={id + "h"} data-testid="imp-form">
      <h2 id={id + "h"}>Bring things in</h2>
      <div className="imp-modes" role="group" aria-label="How many">
        {([["one", "One link or file"], ["links", "Many links"], ["files", "Many files"]] as const).map(([m, label]) => (
          <button key={m} type="button" className={"imp-tab" + (mode === m ? " on" : "")} aria-pressed={mode === m} disabled={!!resumeOf} onClick={() => { setMode(m); setProblem(""); }} data-testid={"mode-" + m}>{label}</button>
        ))}
      </div>
      <p className="meta">Links are fetched through the private search gateway. Nothing else leaves the stack.</p>
      <form onSubmit={submit} noValidate>
        {mode === "one" && (
          <>
            <fieldset className="imp-fs">
              <legend>What</legend>
              <label><input type="radio" name={id + "m"} checked={one === "link"} onChange={() => { setOne("link"); setProblem(""); }} data-testid="mode-link" /> A link</label>
              <label><input type="radio" name={id + "m"} checked={one === "file"} onChange={() => { setOne("file"); setProblem(""); }} data-testid="mode-file" /> A file</label>
            </fieldset>
            {one === "link" ? (
              <div className="imp-field">
                <label htmlFor={id + "l"}>Link</label>
                <input id={id + "l"} type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://..." value={link} onChange={(e) => setLink(e.target.value)} data-testid="add-link" />
              </div>
            ) : (
              <div className="imp-field">
                <label htmlFor={id + "f"}>{resumeOf ? `Choose ${resumeOf.filename} again to continue its upload` : `File (a PDF or a saved web page, up to ${UPLOAD_LIMIT_BYTES / 1024 / 1024} MB)`}</label>
                <input id={id + "f"} type="file" accept=".pdf,.html,.htm,.xhtml,application/pdf,text/html" onChange={(e) => setFile(e.target.files?.[0] ?? null)} data-testid="add-file" />
              </div>
            )}
          </>
        )}
        {mode === "links" && (
          <div className="imp-field">
            <label htmlFor={id + "p"}>Links, one per line. Each line is checked as you paste.</label>
            <textarea id={id + "p"} className="imp-area" rows={6} spellCheck={false} autoComplete="off" value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="add-paste" />
            <p className="meta" data-testid="paste-summary">{lines.length === 0 ? "Nothing pasted yet." : `${lines.length} ${lines.length === 1 ? "line" : "lines"}: ${sendable} to import, ${lines.length - sendable} that ${lines.length - sendable === 1 ? "is" : "are"} not a web link.`}</p>
            {lines.length > 0 && (
              <ul className="imp-lines" data-testid="paste-lines">
                {lines.slice(0, 200).map((l) => <li key={l.n}><span className="mono">{l.n}</span><span className="imp-what">{l.text}</span><span className={"imp-pill " + (l.ok ? "ok" : "fail")}>{l.ok ? "Will be fetched" : "Not a web link"}</span></li>)}
              </ul>
            )}
          </div>
        )}
        {mode === "files" && (
          <div className="imp-field">
            <label htmlFor={id + "fs"}>Files (PDFs or saved web pages, up to {BATCH_FILE_LIMIT_BYTES / 1024 / 1024} MB each, at most {MAX_BATCH_FILES})</label>
            <input id={id + "fs"} type="file" multiple accept=".pdf,.html,.htm,.xhtml,application/pdf,text/html" onChange={(e) => setMany(Array.from(e.target.files ?? []))} data-testid="add-files" />
            {many.length > 0 && (
              <ul className="imp-lines" data-testid="files-lines">
                {many.map((f, i) => { const bad = !FILE_TYPES.test(f.name) ? "Not a PDF or saved web page" : f.size > BATCH_FILE_LIMIT_BYTES ? "Too big" : ""; return <li key={i}><span className="imp-what">{f.name}</span><span className={"imp-pill " + (bad ? "fail" : "ok")}>{bad || "Will be added"}</span></li>; })}
              </ul>
            )}
          </div>
        )}

        <fieldset className="imp-fs" data-testid="imp-who">
          <legend>Who sees it</legend>
          <div className="imp-chips" role="group" aria-label="Who sees it">
            <button type="button" className={"imp-tab" + (who === "only_me" ? " on" : "")} aria-pressed={who === "only_me"} disabled={!!resumeOf} onClick={() => setWho("only_me")} data-testid="who-me">Only me</button>
            <button type="button" className={"imp-tab" + (who === "everyone" ? " on" : "")} aria-pressed={who === "everyone"} disabled={!!resumeOf} onClick={() => setWho("everyone")} data-testid="who-all">Everyone on the workbench</button>
          </div>
          {who === "everyone"
            ? <p className="meta" data-testid="who-gate">This goes through the same admission gate as research before anyone else can see it.</p>
            : <p className="meta" data-testid="who-private">Held private to you until it is admitted.</p>}
        </fieldset>

        {picksWhere ? (
          <fieldset className="imp-fs imp-where" data-testid="imp-where">
            <legend>Where it lands</legend>
            {!lands && !landsFailed && <p className="meta" role="status">Loading your documents and ideas...</p>}
            {landsFailed && <p className="meta" data-testid="where-failed">Could not load your documents and ideas, so nothing can be added right now. Close this and open it again.</p>}
            {lands && all.length === 0 && <p className="empty" data-testid="where-empty">You have no document or idea for it to land in yet. <Link to="/documents">Make a document</Link> first.</p>}
            {lands && lands.docs.length > 0 && <p className="imp-sub">Documents</p>}
            {lands?.docs.map((o) => <label key={o.key} className="imp-opt"><input type="radio" name={id + "w"} checked={where === o.key} onChange={() => setWhere(o.key)} data-testid="where-opt" /> {o.label}</label>)}
            {lands && lands.ideas.length > 0 && <p className="imp-sub">Ideas</p>}
            {lands?.ideas.map((o) => <label key={o.key} className="imp-opt"><input type="radio" name={id + "w"} checked={where === o.key} onChange={() => setWhere(o.key)} data-testid="where-opt" /> {o.label}</label>)}
          </fieldset>
        ) : <p className="meta" data-testid="where-library">It lands in the library, not in a document. Pick Only me with one link or file to send it to a document or an idea.</p>}

        <p className="meta">After it is read, each item is assessed and joined up: split into passages, claims pulled out, topics and names found, matched against what you already have, checked against the source quality bar. You see those numbers on each item.</p>
        <p role="alert" className={problem ? "imp-why" : "sr-only"} data-testid="add-problem">{problem}</p>
        <div className="imp-actions">
          <button type="submit" className="btn pri" disabled={busy || (picksWhere && !lands)} data-testid="add-submit">{mode === "one" ? "Add" : mode === "links" ? `Import ${sendable || ""} ${sendable === 1 ? "link" : "links"}`.replace("  ", " ") : `Import ${many.length || ""} ${many.length === 1 ? "file" : "files"}`.replace("  ", " ")}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
