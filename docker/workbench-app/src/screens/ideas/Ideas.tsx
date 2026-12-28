// Screen 9, Ideas (rwr-ideas): every idea of the signed-in person, listed by state, with one idea open: its wording, where
// it came from, what belongs to it, how it changed, and what to do with it (research it, revise it, create or open its
// document, archive or reopen it). Everything is for ONE known subject: the screen lives under a key made of the last
// known subject, so a different person on the page drops the list, the open idea, a half-typed revision and every read in
// flight. An idea's text is shown here and nowhere else: not in the page title, the URL, a toast or the browser's storage.
// "Research this idea" calls the idea's own research-now (the request boundary); it never opens Start research.
// "+ Capture an idea" (rwr-idea-capture-ui) sits in the header, above the list at every size; the write is guarded for the person (see `capture`).
// "Refine it in chat" is not shown: its screen is not built yet. "Discuss it as a podcast" opens the shared About dialog (components/about).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { topicId } from "../../lib/attention";
import { useTrackOpen } from "../../lib/use-attention";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { moveCount, navigate } from "../../lib/router";
import { stateEpoch } from "../../lib/state";
import { focusIfFree } from "../../lib/focus";
import { ago } from "../home/home-data";
import { hrefOfPath } from "../documents/docs-data";
import { PodAbout } from "../../components/about";
import { isSamePerson, signedState } from "../document-editor/editor-data";
import { FailureCard, words } from "../../components/failure";
import { GuardedFailure } from "../../components/failure/GuardedFailure";
import { ReadTimeout, readDetails, readKindOf, readWithin, type ReadKind } from "../../components/failure/read-failure";
import { CapturePanel, type CaptureAnswer } from "./Capture";
import {
  archive, captureIdea, createDocument, GROUPS, groupOf, isArchived, NotAvailable, readIdea, readIdeas, readResearch, reopen, researchNow, researchView,
  revise, STATE_LABEL, type IdeaDetail, type IdeaRow, type ResearchState, type Result,
} from "./ideas-data";

export function Ideas({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  if (!known) {
    return (
      <div className="screen ideas" data-testid="ideas">
        <h1 className="sr-only">Ideas</h1>
        {whoAnswered
          ? <p className="meta" data-testid="ideas-failed-who">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="ideas-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <IdeasScreen key={known} subject={known} />;
}

type ListState = { state: "loading" } | { state: "failed"; kind: ReadKind; details: string[] } | { state: "ok"; rows: IdeaRow[] };
export const IDEAS_READ_MS = 20000; // a list read that has not answered by then is cancelled, and the card says so

function IdeasScreen({ subject }: { subject: string }) {
  const [list, setList] = useState<ListState>({ state: "loading" });
  // an address that names an idea (/ideas?idea=<id>, from Insights "Resume where I left off") opens it while it is listed; only an id is read from it
  const [sel, setSel] = useState<string | null>(() => { const v = new URLSearchParams(window.location.search).get("idea"); return v !== null && /^[0-9a-f-]{8,64}$/i.test(v) ? v : null; });
  const live = useRef(true);
  const toast = useToast();
  const [capturing, setCapturing] = useState(false);
  const captureBtn = useRef<HTMLButtonElement>(null);
  const saving = useRef(false); // a write is on the wire: Cancel, Escape and the button do not close the panel until it answers
  const focusCapture = useRef(false); // when the panel closes the cursor goes back to its button
  // A read that fails never replaces a list already known (a re-read after a capture that fails leaves the list as it was). One that never answers is
  // cancelled at IDEAS_READ_MS (its request is aborted, so it holds no connection) and says so. Only the newest read may change the list, however it ends.
  const turn = useRef(0);
  const ctl = useRef<AbortController | null>(null);
  const reload = useCallback((): Promise<void> => {
    const mine = ++turn.current;
    const latest = () => live.current && mine === turn.current;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, no) => { timer = setTimeout(() => { c.abort(); no(new ReadTimeout(IDEAS_READ_MS)); }, IDEAS_READ_MS); });
    return Promise.race([readIdeas(c.signal), limit]).then(
      (rows) => { if (latest()) setList({ state: "ok", rows }); },
      (e) => { if (latest()) setList((l) => (l.state === "ok" ? l : { state: "failed", kind: readKindOf(e), details: readDetails(e) })); },
    ).finally(() => { if (timer) clearTimeout(timer); });
  }, []);
  useEffect(() => { live.current = true; void reload(); return () => { live.current = false; }; }, [reload]);
  // Retry worked: the failure card (and the button the keyboard was on) is gone, so the keyboard goes to the first idea, or to Capture when there is none
  const retryFocus = useRef(false);
  const failBox = useRef<HTMLDivElement>(null);
  const retryList = () => { retryFocus.current = !!failBox.current && (failBox.current.contains(document.activeElement) || document.activeElement === document.body); return reload(); };
  useEffect(() => {
    if (list.state === "failed") retryFocus.current = false;
    if (list.state === "ok" && retryFocus.current) {
      retryFocus.current = false;
      focusIfFree(document.querySelector<HTMLElement>('[data-testid="ideas-list"] button') ?? captureBtn.current);
    }
  }, [list]);
  useEffect(() => { if (focusCapture.current && !capturing) { focusCapture.current = false; focusIfFree(captureBtn.current); } });
  const closeCapture = () => { focusCapture.current = true; setCapturing(false); };

  // The one write of this panel. BEFORE it: the person signed in now is still the one this screen was opened for (the server's own answer,
  // isSamePerson) AND the page's epoch has not moved (stateEpoch: the shell resets it when the person changes); either one failing writes nothing
  // and keeps the typed text. AFTER it: an answer that arrives on a screen that is gone or whose epoch moved is not shown to anyone (no selection,
  // no toast, no re-read): it belongs to the person who wrote it.
  // `saving` is held from the first moment (the panel already says "Saving..." while whoami is out) to the last, success or failure.
  const capture = async (text: string): Promise<CaptureAnswer> => {
    saving.current = true;
    try { return await captureOnce(text); } finally { saving.current = false; }
  };
  const captureOnce = async (text: string): Promise<CaptureAnswer> => {
    const epoch = stateEpoch();
    const st = await signedState(subject);
    if (!live.current) return { kind: "dropped" };
    // only "same" writes. "other" is a different person; "out" is nobody signed in; "unknown" is a whoami read that failed (the connection
    // or the server), which says nothing about who is signed in and must not be worded as a person change.
    if (st === "out") return { kind: "out" };
    if (st === "unknown") return { kind: "network" };
    if (st !== "same" || stateEpoch() !== epoch) return { kind: "person" };
    const r = await captureIdea(text);
    if (!live.current || stateEpoch() !== epoch) return { kind: "dropped" };
    if (!r.ok) return { kind: r.kind, status: r.status };
    await reload();
    if (!live.current || stateEpoch() !== epoch) return { kind: "dropped" };
    setSel(r.id);
    closeCapture();
    toast({ message: "Idea saved. It is private to you." });
    return { kind: "saved" };
  };

  const rows = list.state === "ok" ? list.rows : [];
  // the open idea: the chosen one while it is still listed, else the first of the list
  const ordered = GROUPS.flatMap((g) => rows.filter((r) => groupOf(r.status) === g.key));
  const openId = sel && rows.some((r) => r.id === sel) ? sel : ordered[0]?.id ?? null;
  const openRow = rows.find((r) => r.id === openId) ?? null;

  return (
    <div className="screen ideas" data-testid="ideas">
      <div className="ideas-head">
        <h1>Ideas</h1>
        <span className="meta">Only you see your ideas. An idea gathers its research, its document, its chats and its podcasts in one place.</span>
        <button type="button" className="btn pri ideas-capture" ref={captureBtn} aria-expanded={capturing} aria-controls={capturing ? "capture-panel" : undefined}
          onClick={() => { if (saving.current) return; if (capturing) closeCapture(); else setCapturing(true); }} data-testid="capture-open">+ Capture an idea</button>
      </div>
      {capturing && <CapturePanel onSave={capture} onClose={closeCapture} />}
      {list.state === "loading" && <p className="meta" role="status" data-testid="ideas-loading">Loading your ideas...</p>}
      {list.state === "failed" && (
        <div data-testid="ideas-failed" ref={failBox}>
          <GuardedFailure subject={subject} what={words("Your ideas could not be read.")} kind={list.kind} details={list.details} read={retryList} />
        </div>
      )}
      {list.state === "ok" && rows.length === 0 && (
        <p className="empty card" data-testid="ideas-empty">You have no ideas yet. An idea you capture appears here, private to you.</p>
      )}
      {list.state === "ok" && rows.length > 0 && (
        <div className="ideas-grid">
          <nav className="card ideas-list" aria-label="Your ideas" data-testid="ideas-list">
            {GROUPS.map((g) => {
              const items = rows.filter((r) => groupOf(r.status) === g.key);
              if (!items.length) return null;
              return (
                <section key={g.key} aria-labelledby={"g-" + g.key} data-testid={"group-" + g.key}>
                  <h2 className="lab" id={"g-" + g.key}>{g.name} · {items.length}</h2>
                  <ul className="plain">
                    {items.map((r) => (
                      <li key={r.id}>
                        <button type="button" className={"idea-pick" + (r.id === openId ? " isel" : "")} aria-current={r.id === openId ? "true" : undefined}
                          data-testid="idea-row" data-id={r.id} onClick={() => setSel(r.id)}>
                          <span className="idea-pick-title">{r.title || "(untitled)"}</span>
                          <span className="meta">{[STATE_LABEL[r.status] ?? r.status, "updated " + ago(r.updated), "private to you"].filter(Boolean).join(" · ")}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </nav>
          {openRow && <IdeaView key={openRow.id} row={openRow} subject={subject} onChanged={() => { void reload(); }} />}
        </div>
      )}
    </div>
  );
}

export const RESEARCH_POLL_MS = 5000;

type Load<T> = { state: "loading" } | { state: "failed" } | { state: "gone" } | { state: "ok"; data: T };

function IdeaView({ row, subject, onChanged }: { row: IdeaRow; subject: string; onChanged: () => void }) {
  const id = row.id;
  const toast = useToast();
  const [d, setD] = useState<Load<IdeaDetail>>({ state: "loading" });
  const [rs, setRs] = useState<ResearchState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [about, setAbout] = useState(false); // the shared About dialog ("Discuss it as a podcast"), opened for this idea
  const live = useRef(true);
  const reviseBtn = useRef<HTMLButtonElement>(null);
  // when the Revise form closes the cursor goes back to its button: asked for here, done after the commit in which the
  // button is enabled again (it is disabled while a write is in flight, and a disabled button cannot take focus)
  const focusRevise = useRef(false);

  // the idea and its research are each numbered (after a write an older read can still be out). The idea: only the newest read may change the view.
  // The research line: a read that fails writes nothing, so an older answer is still drawn after it; it is dropped once a later read has answered.
  const ideaTurn = useRef(0);
  const researchTurn = useRef(0);
  const researchShown = useRef(0);
  const showResearch = useCallback((r: number, s: ResearchState) => {
    if (live.current && r > researchShown.current) { researchShown.current = r; setRs(s); }
  }, []);
  const load = useCallback(() => {
    const mine = ++ideaTurn.current;
    readIdea(id).then(
      (data) => { if (live.current && mine === ideaTurn.current) setD({ state: "ok", data }); },
      (e) => { if (live.current && mine === ideaTurn.current) setD(e instanceof NotAvailable ? { state: "gone" } : { state: "failed" }); },
    );
    const r = ++researchTurn.current;
    readResearch(id).then((s) => showResearch(r, s), () => {});
  }, [id, showResearch]);
  useEffect(() => { live.current = true; load(); return () => { live.current = false; }; }, [load]);
  useTrackOpen(d.state === "ok" ? topicId("idea", id) : null); // attention: an idea that loaded and is shown (an opaque id, never its text)
  // while a request is being prepared or its questions run, the state moves by itself: read it again
  const waitingOn = rs?.state === "pending" || (!!rs && rs.jobs.some((j) => j.status === "queued" || j.status === "running"));
  useEffect(() => {
    if (!waitingOn) return;
    let out = false; // one poll at a time (a slow server would otherwise never have a newest answer); a poll that hangs is given up at the read limit
    const t = setInterval(() => {
      if (out) return;
      out = true;
      const r = ++researchTurn.current;
      readWithin(() => readResearch(id)).then((s) => showResearch(r, s), () => {}).finally(() => { out = false; });
    }, RESEARCH_POLL_MS);
    return () => clearInterval(t);
  }, [waitingOn, id, showResearch]);

  // A write is answered whenever it is answered: the list is ALWAYS read again (the idea may have moved group even if the
  // person has opened another idea meanwhile). Only what belongs to this view (busy, error, the form, this idea's detail)
  // waits for it to still be on screen, and the toast (with its Undo) is dropped when a different person is on the page.
  const run = async (f: () => Promise<Result>, onOk?: (r: Result) => void) => {
    const epoch = stateEpoch();
    setBusy(true); setError("");
    const r = await f();
    if (live.current) setBusy(false);
    if (!r.ok) { if (live.current) setError(r.message); return; }
    if (stateEpoch() === epoch) onOk?.(r);
    onChanged();
    if (live.current) load();
  };

  const archived = isArchived(d.state === "ok" ? d.data.status : row.status);
  useEffect(() => {
    if (focusRevise.current && !editing && !busy && !archived && reviseBtn.current) { focusRevise.current = false; reviseBtn.current.focus(); }
  });
  const doArchive = () => run(() => archive(id), (r) => {
    // Undo is for the person who archived it: after a switch of person (the epoch moved) it does nothing
    const epoch = stateEpoch();
    toast({ message: r.message, onUndo: () => { if (stateEpoch() === epoch) void reopen(id).then(() => { load(); onChanged(); }); } });
  });
  const doReopen = () => run(() => reopen(id), (r) => toast({ message: r.message }));
  const doResearch = () => run(() => researchNow(id), (r) => toast({ message: r.message }));
  // Retry on the research line's failure card: the same automatic pipeline (the idea's own research-now), never a question
  // box. Sent only while the page is still the one it was clicked on (stateEpoch) AND the server says the same person is
  // signed in (isSamePerson): a retry never leaves under the next person's session.
  const doRetry = async () => {
    const epoch = stateEpoch();
    const same = await isSamePerson(subject);
    if (!same || stateEpoch() !== epoch) { if (live.current) setError("The person signed in changed, so nothing was done."); return; }
    await run(() => researchNow(id), (r) => toast({ message: r.message }));
  };
  // A document is addressed by its opaque id (rwr-doc-opaque-urls): the create answers with a path only, so the id is read back
  // (docs-data hrefOfPath); when it cannot be read there is no address to give, and the page says where to find the document.
  const documentTurn = useRef(0);
  const doDocument = () => run(() => createDocument(id), (r) => {
    if (!r.path) return;
    const epoch = stateEpoch();
    const mine = ++documentTurn.current;
    const at = moveCount();
    void hrefOfPath(r.path).then((h) => {
      if (stateEpoch() !== epoch || mine !== documentTurn.current) return;
      // the person who has gone on (another idea, another screen) is not taken away from it: they are told where the document is
      if (h && live.current && moveCount() === at) navigate(h); else toast({ message: "Document created. Open it from Documents." });
    });
  });
  const docHref = useDocHref(d.state === "ok" ? d.data.document?.path ?? null : null);

  if (d.state === "loading") return <section className="card idea-view" aria-busy="true"><p className="meta" role="status" data-testid="idea-loading">Loading this idea...</p></section>;
  if (d.state === "gone") return <section className="card idea-view"><p data-testid="idea-gone">This idea is not available.</p></section>;
  if (d.state === "failed") return (
    <section className="card idea-view"><p className="meta" data-testid="idea-failed">Could not load this idea. <button type="button" onClick={() => { setD({ state: "loading" }); load(); }}>Try again</button></p></section>
  );
  const x = d.data;
  return (
    <section className="card idea-view" aria-labelledby="idea-title" data-testid="idea-view" data-id={x.id}>
      <div className="idea-top">
        <span className="pill" data-testid="idea-state">{STATE_LABEL[x.status] ?? x.status}</span>
        <span className="meta">captured {ago(x.created) || "earlier"} · from {x.from}</span>
        <span className="pill private" data-testid="idea-private">private to you</span>
      </div>
      <h2 id="idea-title" className="idea-title" data-testid="idea-title">{x.title || "(untitled)"}</h2>
      <p className="idea-summary" data-testid="idea-summary">{x.summary}</p>

      {archived && <p className="meta" data-testid="idea-archived-note">This idea is archived: scheduled research is stopped. Reopen it to research, revise or create a document from it.</p>}

      <div className="idea-actions" role="group" aria-label="What to do with this idea">
        <button type="button" className="btn pri" disabled={busy || archived} onClick={doResearch} data-testid="act-research">Research this idea</button>
        {x.document
          ? (typeof docHref === "string"
            ? <Link to={docHref} className="btn" data-testid="act-document">Open its document</Link>
            : <button type="button" className="btn" disabled data-testid="act-document">Open its document</button>)
          : <button type="button" className="btn" disabled={busy || archived} onClick={doDocument} data-testid="act-document">Create a document from it</button>}
        <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={() => setAbout(true)} data-testid="act-podcast">Discuss it as a podcast</button>
        <button type="button" className="btn" ref={reviseBtn} disabled={busy || archived} aria-expanded={editing} onClick={() => setEditing(true)} data-testid="act-revise">Revise the idea</button>
        {archived
          ? <button type="button" className="btn" disabled={busy} onClick={doReopen} data-testid="act-reopen">Reopen this idea</button>
          : <button type="button" className="btn" disabled={busy} onClick={doArchive} data-testid="act-archive">Archive idea</button>}
      </div>
      {x.document && docHref === null && <p className="meta" data-testid="doc-unavailable">Its document cannot be opened from here right now. Find it in Documents.</p>}
      <p className="meta idea-help">
        Revise saves a new wording of the idea; the next research uses it, and earlier runs stay linked to the wording they started from.
        Archive stops any scheduled research and moves the idea to Archived, where Reopen brings it back as it was.
      </p>
      {error && <p className="note-err" role="alert" data-testid="idea-error">{error}</p>}
      {about && <PodAbout kind="idea" id={id} label={x.title || x.summary} subject={subject} onClose={() => setAbout(false)} />}

      {rs && rs.state !== "none" && <ResearchLine rs={rs} onRetry={archived ? undefined : doRetry} />}

      {editing && (
        <ReviseForm current={x.summary} busy={busy}
          onCancel={() => { focusRevise.current = true; setEditing(false); }}
          onSave={(text) => run(() => revise(id, text), (r) => { focusRevise.current = true; setEditing(false); toast({ message: r.message }); })} />
      )}

      <div className="idea-cols">
        <div className="idea-col" data-testid="belongs">
          <h3 className="lab">What belongs to it</h3>
          <Belongs x={x} docHref={docHref} />
        </div>
        <div className="idea-col" data-testid="changed">
          <h3 className="lab">How it changed</h3>
          <ol className="plain revs">
            {x.revisions.map((r) => {
              const run = r.runId ? x.runs.find((s) => s.id === r.runId) : undefined;
              return (
                <li key={r.revision} className="rev" data-testid="rev" data-revision={r.revision} data-run-id={r.runId || undefined}>
                  <span className="meta rev-at">{ago(r.at) || "earlier"}</span>
                  <span className="rev-what">
                    <span className="meta">{r.revision === 1 ? "Captured" : "Revision " + r.revision}{r.revision === x.revision ? " (current)" : ""}</span>
                    <span className="rev-text">{r.summary}</span>
                    {r.runId && <span className="meta" data-testid="rev-run">{run ? "Research started from this wording: " + (run.query || "a run") : "Research was started from this wording"}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>
    </section>
  );
}

// The address of an idea's document: undefined while the id is being read, null when it cannot be read, else /documents/d/<id>.
// The idea's own answer names the document by path only, and a path never goes into an address.
function useDocHref(path: string | null): string | null | undefined {
  const [h, setH] = useState<{ path: string; href: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let on = true;
    void hrefOfPath(path).then((href) => { if (on) setH({ path, href }); });
    return () => { on = false; };
  }, [path]);
  if (!path) return null;
  return h && h.path === path ? h.href : undefined;
}

function Belongs({ x, docHref }: { x: IdeaDetail; docHref: string | null | undefined }) {
  const items: { kind: string; name: string; line?: string; to?: string; key: string }[] = [];
  if (x.document) items.push({ kind: "Document", name: x.document.title || "(untitled)", to: typeof docHref === "string" ? docHref : undefined, key: "doc" });
  for (const r of x.runs) items.push({ kind: "Research", name: r.query || "a research run", line: r.status, to: "/research", key: "run-" + r.id });
  if (x.chat) items.push({ kind: "Chat", name: "The idea's room", line: x.chat.entries + (x.chat.entries === 1 ? " entry" : " entries"), key: "chat" });
  if (x.podcasts) items.push({ kind: "Podcast", name: x.podcasts + (x.podcasts === 1 ? " podcast" : " podcasts"), to: "/podcasts", key: "pod" });
  for (const s of x.sources) items.push({ kind: "Source", name: s.title || "(untitled)", line: "a source you added", to: "/library", key: "src-" + s.id });
  if (!items.length) return <p className="meta" data-testid="belongs-empty">Nothing yet. Research, a document or a chat on this idea will appear here.</p>;
  return (
    <ul className="plain">
      {items.map((m) => {
        const inner = (
          <>
            <span className="kind">{m.kind}</span>
            <span className="mem-main"><span>{m.name}</span>{m.line && <span className="meta">{m.line}</span>}</span>
          </>
        );
        return <li key={m.key}>{m.to ? <Link to={m.to} className="mem" data-testid="mem">{inner}</Link> : <div className="mem" data-testid="mem">{inner}</div>}</li>;
      })}
    </ul>
  );
}

function ReviseForm({ current, busy, onSave, onCancel }: { current: string; busy: boolean; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(current);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const t = text.trim();
  return (
    <form className="revise" data-testid="revise-form" onSubmit={(e) => { e.preventDefault(); if (t && t !== current.trim()) onSave(t); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
      <label htmlFor={id}>New wording of the idea</label>
      <textarea id={id} ref={ref} value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={20000} data-testid="revise-text" />
      <div className="revise-actions">
        <button type="button" onClick={onCancel} data-testid="revise-cancel">Cancel</button>
        <button type="submit" className="btn pri" disabled={busy || !t || t === current.trim()} data-testid="revise-save">Save as a new revision</button>
      </div>
    </form>
  );
}

// The research line (rw-idea-topics-first; canvas Ideas artboard, research line states 2026-12-20): what the automatic research
// on the idea is doing - queued (N topics), researching (N questions), started privately, finished (links to the reports) or
// failed (the shared R4 card: Retry restarts the same automatic pipeline). It never asks the person to write, edit or
// re-word a question and never draws a question box. The topic list scrolls inside its own region (R1).
export function ResearchLine({ rs, onRetry }: { rs: ResearchState; onRetry?: () => Promise<unknown> }) {
  const v = researchView(rs);
  if (!v) return null;
  if (v.phase === "plain") {
    return <p className="meta research-line" data-testid="research-state" data-state={rs.state} role="status">{v.text}{v.seeResearch && <> <Link to="/research">See Research</Link></>}</p>;
  }
  const warn = v.phase === "failed";
  return (
    <div className={"rl" + (warn ? " rl-warn" : "")} data-testid="research-state" data-state={rs.state} data-phase={v.phase} role="status" aria-label="Research on this idea">
      <div className="rl-head">
        <span className="pill rl-pill" data-testid="rl-pill">{v.pill}</span>
        <b data-testid="rl-title">{v.title}</b>
        <span className="meta" data-testid="rl-line">{v.line}</span>
        {v.privacy && <span className="pill rl-private" data-testid="rl-private">private to you</span>}
      </div>
      {v.topics.length > 0 && (
        <div className="rl-topics">
          <span className="rl-lab" id={"rl-lab-" + v.phase}>{v.topics.length === 1 && v.topics[0].question === "Private report" ? "Report" : "Topics found in the idea"}</span>
          <ul className="rl-list" aria-labelledby={"rl-lab-" + v.phase} data-testid="rl-topics">
            {v.topics.map((t) => (
              <li key={t.key} className="rl-item" data-testid="rl-topic" data-state={t.state}>
                <span className="pill" data-testid="rl-topic-state">{t.state}</span>
                <span className="rl-q"><span data-testid="rl-question">{t.question}</span><span className="meta">{t.line}</span></span>
                {t.href && <Link to={t.href} className="btn sm" data-testid="rl-report">Open the report</Link>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {v.note && <span className="meta" data-testid="rl-note">{v.note}</span>}
      {v.failed && (
        <div className="rl-fail" role="alert" data-testid="rl-failed">
          {v.failed.what === "private"
            ? <FailureCard testid="rl-failure" what={words("Research on this idea did not finish: the private research stopped before its report was written.")} fixable={false}
                next={words("Nothing is wrong with your idea and there is nothing for you to fix. The service tries again the next time this idea is researched on your schedule; Retry starts it now.")}
                onRetry={onRetry} details={[]} />
            : <FailureCard testid="rl-failure" what={words("Research on this idea did not finish: the research service stopped before every question was answered.")} fixable={false}
                next={words("Nothing is wrong with your idea and there is nothing for you to fix. The service tries again the next time this idea is researched on your schedule; Retry starts it now.")}
                onRetry={onRetry} details={[]} />}
          <Link to="/research" className="btn sm" data-testid="rl-queue">Open the research queue</Link>
        </div>
      )}
    </div>
  );
}
