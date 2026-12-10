// Screen 14, Imports (rwr-imports): everything the signed-in person brought in, whether it worked and why not, who can
// see it, and one link or file to add. Drawn only from that person's own jobs (the intake routes are owner-scoped on
// the server); nothing here is stored in the browser. Messages about an action live INSIDE this screen's subject-keyed
// body, so they are dropped with it when a different person is on the page (no global toast, no dialog).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "../../shell/Link";
import { ApiError } from "../../lib/api";
import { setLeaveGuard } from "../../lib/router";
import { getLockedDocument } from "../../lib/state";
import { syncKeptSubject, useKeptQuery } from "../../lib/kept-query";
import { KeptBox } from "../../components/kept/KeptBox";
import type { ScreenProps } from "../../routes";
import { ago } from "../home/home-data";
import {
  addOne, cancelUpload, canCancel, inletName, beingSent, forgetAborted, isAbortedHere, percentOf, POLL_IDLE_MS, POLL_MS, readUploads, reconcileAborted, rememberAborted, resumable, sameUpload, UPLOAD_LIMIT_BYTES, type Landing, type UploadRow, readInlets, canRetry, cancelJob, fileProblem, FILTERS, fromOf, hrefOfPath, isActive, JOBS_LIMIT, landedIn, linkProblem, passes,
  readJobs, readLandings, reasonOf, retriedAlready, retryJob, statusOf, stepsOf, titleOf, weekOf, whoSees, isPrivate,
  type Filter, type Inlet, type Job, type JobsRead, type LandingOption,
} from "./imports-data";
import { needsPieces } from "../../lib/uploads";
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
  syncKeptSubject(known);
  return <ImportsBody key={known} subject={known} />;
}

function ImportsBody({ subject }: { subject: string }) {
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [filter, setFilter] = useState<Filter>("all");
  const kept = useKeptQuery("imports"); // Find an import: its last query and recent ones are kept for me on the server (rwr-r3-memory)
  const [pick, setPick] = useState<string | null>(null);
  const [panel, setPanel] = useState<"details" | "origins">("details");
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState("");
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [sessions, setSessions] = useState<UploadRow[]>([]);
  const [resuming, setResuming] = useState<UploadRow | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null); // the id of the session whose Remove is waiting for its second click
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
        patch(key, { state: "failed", reason: e instanceof Error && !(e instanceof ApiError) ? e.message : reasonOf(e, "That did not work. Try again in a moment.") });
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

  const needle = kept.text.trim().toLowerCase();
  const shown = jobs.filter((j) => passes(filter, j) && (needle === "" || [titleOf(j), j.origin, j.url, j.filename].some((x) => x.toLowerCase().includes(needle))));
  const picked = jobs.find((j) => j.id === pick) ?? null;
  const week = weekOf(jobs);
  const count = (f: Filter) => jobs.filter((j) => passes(f, j)).length;

  return (
    <div className="screen imports" data-testid="imports">
      <div className="imp-head">
        <div>
          <h1>Imports</h1>
          <p className="lead">Everything you brought in, whether it worked, and who can see it. Items you add are held privately for you.</p>
        </div>
        <button type="button" className={"btn" + (adding ? "" : " pri")} onClick={() => setAdding((a) => !a)} aria-expanded={adding} data-testid="imp-add-toggle">
          {adding ? "Back to the list" : "+ Add a link or file"}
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
                <li key={t.key} className="imp-row" data-testid="imp-upload">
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
              <li key={r.id} className="imp-row" data-testid="imp-upload-other">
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
                          <span className="meta" role="alert" data-testid="imp-upload-confirm">Remove this upload and the {percentOf(r.received, r.size)}% already sent? It cannot be undone.</span>
                          <button type="button" className="btn" onClick={() => void remove(r)} data-testid="imp-upload-remove-yes">Yes, remove it</button>
                          <button type="button" className="btn" onClick={() => setConfirming(null)} data-testid="imp-upload-remove-no">Keep it</button>
                        </>
                      ) : <button type="button" className="btn" onClick={() => setConfirming(r.id)} data-testid="imp-upload-remove">Remove</button>}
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
          <KeptBox kept={kept} label="Find an import" placeholder="Find an import" testid="imp-kept" inputTestid="imp-find" />
          <div className="imp-filters" role="group" aria-label="Show">
            {FILTERS.map(([f, label]) => (
              <button key={f} type="button" className={"imp-tab" + (filter === f ? " on" : "")} aria-pressed={filter === f} onClick={() => setFilter(f)} data-testid={"filter-" + f}>
                {label}{read.state === "ok" && <span className="count"> {count(f)}</span>}
              </button>
            ))}
          </div>
          {read.state === "loading" && <p className="meta" role="status" data-testid="imp-loading">Loading...</p>}
          {read.state === "failed" && <p className="meta" data-testid="imp-failed">Could not load your imports. <button type="button" onClick={() => load()}>Try again</button></p>}
          {read.state === "ok" && jobs.length === 0 && <p className="empty" data-testid="imp-empty">Nothing has been brought in yet. Use "Add a link or file" to start.</p>}
          {read.state === "ok" && jobs.length > 0 && shown.length === 0 && <p className="empty" data-testid="imp-none">{needle !== "" ? "Nothing here: no item has that in its name." : "Nothing here: no item matches this filter."}</p>}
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

      <div className="imp-panels" role="group" aria-label="Panel">
        <button type="button" className={"imp-tab" + (panel === "details" ? " on" : "")} aria-pressed={panel === "details"} onClick={() => setPanel("details")} data-testid="panel-details">Details</button>
        <button type="button" className={"imp-tab" + (panel === "origins" ? " on" : "")} aria-pressed={panel === "origins"} onClick={() => setPanel("origins")} data-testid="panel-inlets">Connected inlets</button>
      </div>
      {panel === "details"
        ? <Details job={picked} onChanged={(m) => { setNote(m); load(true); }} />
        : <Inlets jobs={jobs} ok={read.state === "ok"} />}
    </div>
  );
}

function Details({ job, onChanged }: { job: Job | null; onChanged: (message: string) => void }) {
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
  if (!job) return <section className="card" data-testid="imp-details-empty"><p className="empty">Pick an item to see its steps, where it landed and why it failed.</p></section>;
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
        <dd>{job.status === "held" || job.status === "done" ? (docHref && docHref.path === job.docPath && docHref.href ? <Link to={docHref.href}>{landed.text}</Link> : landed.text) : <span>{landed.text} <span className="meta">(when it finishes)</span></span>}</dd>
        <dt>Who sees it</dt><dd>{w.long}</dd>
      </dl>
      {job.status === "failed" && <p className="imp-why" data-testid="imp-why"><strong>Why it failed:</strong> {job.error || "No reason was recorded."}</p>}
      {job.status === "cancelled" && job.error && <p className="meta" data-testid="imp-why">{job.error}</p>}
      {retriedAlready(job) && (
        <p className="imp-why" data-testid="imp-no-retry">It was already tried a second time{job.status === "failed" ? " and failed again" : ""}, so Try again is not offered a third time. Add the link or file again as a new item.</p>
      )}
      <div className="imp-actions">
        {showRetry && <button type="button" className="btn pri" disabled={busy} onClick={() => act("retry")} data-testid="imp-retry">Try again</button>}
        {canCancel(job) && <button type="button" className="btn" disabled={busy} onClick={() => act("cancel")} data-testid="imp-cancel">Cancel</button>}
        {(job.status === "held" || job.status === "done") && job.sourceId && <Link to="/library" className="btn">Open in Library</Link>}
      </div>
    </section>
  );
}

// The connected-inlets panel: the caller's OWN connections, read through the workbench's own-inlets route (kind and
// dates only; the server answers rows owned by the identity seam's subject and nothing of anyone else's). A failed read
// says so and offers a retry; it is never shown as "no inlets".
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
      {state.s === "failed" && <p className="meta" data-testid="inlets-failed">Could not load your inlets. <button type="button" onClick={load}>Try again</button></p>}
      {state.s === "ok" && state.rows.length === 0 && <p className="empty" data-testid="inlets-empty">No inlet is connected for you yet.</p>}
      {state.s === "ok" && state.rows.length > 0 && (
        <ul className="imp-inlets" data-testid="inlets-list">
          {state.rows.map((r, i) => (
            <li key={i} data-testid="inlet-row"><span className="row-title">{inletName(r.kind)}</span> <span className="imp-pill priv">Only you</span> <span className="meta">connected {ago(r.since)}</span></li>
          ))}
        </ul>
      )}
      {ok && <p className="meta" data-testid="inlets-origin">Items of yours that came from Open WebUI chats: {owui}.</p>}
      <p className="meta">Connecting or pausing an inlet is done in <Link to="/settings">Settings</Link>. Your inlets are yours: what they bring in is held for you alone.</p>
    </section>
  );
}

// ── One link or file ────────────────────────────────────────────────────────────────────────────────────────────
function AddForm({ onClose, onAdded, onBig, resumeOf, knownUploads, heldBy }: {
  heldBy: (r: UploadRow) => boolean;
  onClose: () => void; onAdded: (message: string) => void; onBig: (file: File, landing: Landing, resumeId: string) => void;
  resumeOf: UploadRow | null; knownUploads: { filename: string; size: number }[];
}) {
  const id = useId();
  const [mode, setMode] = useState<"link" | "file">(resumeOf ? "file" : "link");
  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [lands, setLands] = useState<{ docs: LandingOption[]; ideas: LandingOption[] } | null>(null);
  const [landsFailed, setLandsFailed] = useState(false);
  const [where, setWhere] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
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
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = mode === "link" ? linkProblem(link) : !file ? "Choose a file first." : fileProblem(file);
    if (p) return setProblem(p);
    const target = all.find((o) => o.key === where);
    if (!target) return setProblem("Choose where it lands: one of your documents or ideas.");
    // resuming an upload: only the very file it was started with, of any size
    if (mode === "file" && file && resumeOf && (file.name !== resumeOf.filename || file.size !== resumeOf.size)) return setProblem(`To resume this upload, choose the same file you started (${resumeOf.filename}).`);
    if (mode === "file" && file && needsPieces(file)) {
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
    setProblem(""); setBusy(true);
    try {
      await addOne(mode === "link" ? { link: link.trim() } : { file: file! }, target.landing);
      if (live.current) onAdded("Added. It is queued; its status is in the list.");
    } catch (err) {
      if (live.current) { setProblem(reasonOf(err, "That did not work. Try again in a moment.")); setBusy(false); }
    }
  };
  return (
    <section className="card imp-form" aria-labelledby={id + "h"} data-testid="imp-form">
      <h2 id={id + "h"}>Bring in one link or file</h2>
      <p className="meta">Links are fetched through the private search gateway. Nothing else leaves the stack. Only you see what you add until it is admitted.</p>
      <form onSubmit={submit} noValidate>
        <fieldset className="imp-fs">
          <legend>What</legend>
          <label><input type="radio" name={id + "m"} checked={mode === "link"} onChange={() => { setMode("link"); setProblem(""); }} data-testid="mode-link" /> A link</label>
          <label><input type="radio" name={id + "m"} checked={mode === "file"} onChange={() => { setMode("file"); setProblem(""); }} data-testid="mode-file" /> A file</label>
        </fieldset>
        {mode === "link" ? (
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
        <p role="alert" className={problem ? "imp-why" : "sr-only"} data-testid="add-problem">{problem}</p>
        <div className="imp-actions">
          <button type="submit" className="btn pri" disabled={busy || !lands} data-testid="add-submit">Add</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </section>
  );
}
