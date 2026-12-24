// The writing surface of an open document (rwr-doc-editor): screen 3's body. DocumentScreen hands an ACTIVE document
// here (archived and trashed ones keep their read-only / restore frames there).
//
//   - the text is the file's BODY; the front matter is kept verbatim behind it and never shown or edited, so what is
//     saved is always front + body;
//   - saving: a pause in typing writes the file (autosave, no version); Save / Ctrl+S and Close make a version (a
//     commit, only when the text differs from the last one). The indicator reads "vN - saved <ago>", N = the number
//     of versions in the history (derived, not stored);
//   - a save carries the hash of the text this tab last read or wrote (if_match). When the server answers 409 the
//     other copy is NOT overwritten and this tab's text is NOT dropped: both stay, the message says what happened,
//     and the person copies their text or deliberately loads the other version (an undoable replace);
//   - Close saves first and stays open (with the reason) when it cannot; it never throws a document away;
//   - nothing here is kept in the browser: the text lives in this component and the editor, both gone when the
//     person changes (the parent is keyed by the subject) or the screen closes.
import { useTextCheck, withContext } from "../../components/textcheck/TextCheck";
import { PAST_THE_CUT, RESEARCH_CAP } from "../../components/textcheck/check-data";
import { already, QUIET } from "../../components/textcheck/words";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { EditorView } from "@codemirror/view";
import { Link } from "../../shell/Link";
import { useToast } from "../../shell/Toast";
import { navigate } from "../../lib/router";
import {
  getLastDocument, getLockedDocument, setLastDocument, setLockedDocumentSaved, stateEpoch, subscribeState,
} from "../../lib/state";
import { createEditor } from "../../editor";
import { protectedSpans, type ProtectedSpan } from "../../editor/protected";
import { ago, DOC_PREFIX, hrefOfPath, NOT_FOUND } from "../documents/docs-data";
import {
  AUTOSAVE_MS, Conflict, crumbsOf, isSamePerson, loadDocument, problem, queueResearch, readRoot, readVersion, researchProblem, saveDocument,
  versionText, type Loaded, type Version,
} from "./editor-data";
import { InThisDoc, type TabId } from "./InThisDoc";
import { ReferencesTab } from "./ReferencesTab";
import { locatePassage, rememberPlace, startOfSelection } from "./coverage-data";
import { CoverageTab, useCoverage } from "./CoverageTab";
import { TopicsTab } from "./TopicsTab";
import { HistoryTab } from "./HistoryTab";
import { DetailsTab } from "./DetailsTab";
import { ExportTab } from "./ExportTab";
import { useChanges } from "./changes-data";
import { readPending } from "./refs-data";
import { SourceDrawer, type DrawerTarget } from "./SourceDrawer";
import { PodAbout, sectionAt, sectionRepeats, snapToWords } from "../../components/about";

type Load = { s: "loading" } | { s: "gone" } | { s: "failed" } | { s: "ready"; doc: Loaded };
type Save = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict";

export function DocEditor({ path, docRef, subject }: { path: string; docRef: string; subject: string }) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const live = useRef(true);
  const read = useCallback(async () => {
    setLoad({ s: "loading" });
    try {
      const doc = await loadDocument(path);
      if (live.current) setLoad({ s: "ready", doc });
    } catch (e) {
      if (live.current) setLoad(problem(e, "") === NOT_FOUND ? { s: "gone" } : { s: "failed" });
    }
  }, [path]);
  useEffect(() => { live.current = true; void read(); return () => { live.current = false; }; }, [read]);

  if (load.s === "loading") return <section className="screen doc" data-testid="document"><h1>Document</h1><p className="meta" role="status">Loading...</p></section>;
  if (load.s === "gone") {
    return (
      <section className="screen doc" data-testid="document">
        <h1>Document</h1>
        <p data-testid="doc-gone">{NOT_FOUND}</p>
        <Link to="/documents">Back to Documents</Link>
      </section>
    );
  }
  if (load.s === "failed") {
    return (
      <section className="screen doc" data-testid="document">
        <h1>Document</h1>
        <p className="meta" data-testid="doc-failed">Could not open this document. <button type="button" onClick={() => void read()}>Try again</button></p>
        <Link to="/documents">Back to Documents</Link>
      </section>
    );
  }
  return <Writing path={path} docRef={docRef} subject={subject} first={load.doc} />;
}

function Writing({ path, docRef, subject, first }: { path: string; docRef: string; subject: string; first: Loaded }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const epoch0 = useRef(stateEpoch());
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  // what this tab holds: the front matter (verbatim), the latest body, the hash of the last text read or written
  const front = useRef(first.front);
  const body = useRef(first.body);
  const hash = useRef(first.hash);
  const dirty = useRef(false);       // text newer than the last write
  const uncommitted = useRef(false); // written, but not yet a version
  const conflicted = useRef(false);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));
  const fail = useRef<"conflict" | "error" | "person" | null>(null); // why the last doSave wrote nothing (the leave-write reads it)
  const replacing = useRef(false);   // the box is being set to the other version: not an edit by the person
  // rwr-history-polish: the body last written to (or read from) the file, so "typed then deleted" is not "text that is not saved"
  const writtenBody = useRef(first.body);
  const holdGate = useRef<{ p: Promise<void>; done: () => void } | null>(null); // a History write is in flight: saves wait (raised by settleForHistory, dropped by endHold)
  const [held, setHeld] = useState(false);   // the same, for the screen: it says why saves are waiting

  const [title] = useState(first.title);
  const [status, setStatus] = useState<Save>("idle");
  const [version, setVersion] = useState<Version | null>(null);
  const [savedAt, setSavedAt] = useState("");
  const [crumbs, setCrumbs] = useState<string[]>([]);
  const [now, setNow] = useState(Date.now());
  const [note, setNote] = useState("");        // a plain status line (copied, listing warning)
  const [error, setError] = useState("");      // a failed save, said in words
  const [asking, setAsking] = useState(false); // "replace with the other version?" is open
  const [cause, setCause] = useState<"other" | "restore">("other"); // who moved the file when the box is conflicted: another session, or this tab's own restore
  const [selection, setSelection] = useState("");
  const [researchErr, setResearchErr] = useState("");
  const [lockErr, setLockErr] = useState("");
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  // the shared About dialog ("Discuss it as a podcast"): the highlight and the section heading are taken when it opens, so the dialog holds what was chosen then
  const [about, setAbout] = useState<{ highlight: string | null; section: string | null; repeats: boolean } | null>(null);
  const selRef = useRef("");
  // rwr-doc-coverage: the Coverage tab's state lives here so its number shows on the tab while another tab is open
  const covCtx = { path, subject, selection, locate: (t: string, nth?: number, id?: string) => locatePassage(view.current, t, nth, id), startOfSelection: () => startOfSelection(view.current), remember: (id: string, pos: number) => rememberPlace(view.current, id, pos) };
  const cov = useCoverage(covCtx);
  // rwr-history-changes: the open changes live here so their number shows on the History tab while another tab is open
  const changes = useChanges(path, subject);
  // rwr-doc-tools-panel: how many cites wait in To place, for the number on the References tool while another tool is open. The References
  // and Find sources panels report the queue each time they read it; this read only fills the number in before either is opened.
  const [queued, setQueued] = useState<number | null>(null);
  const queuedSeen = useRef(false);
  const reportQueued = useCallback((n: number) => { queuedSeen.current = true; setQueued(n); }, []);
  useEffect(() => {
    let on = true;
    readPending(path).then((r) => { if (on && !queuedSeen.current) setQueued(r.total); }, () => {});
    return () => { on = false; };
  }, [path, subject]);
  // rwr-doc-details-fid: what the Details tool must hear about: research queued on this page, and a save (or an adopted version) confirmed
  const [runTick, setRunTick] = useState(0);
  const [saves, setSaves] = useState(0); // goes up at every confirmed save and every adopted version (not at the first read of the version)
  const tabGo = useRef<((t: TabId) => void) | null>(null); // rwr-doc-details-export: the Details rows open the tab that holds the thing

  // ── the saving machine ──
  const doSave = useCallback(async (commit: boolean): Promise<boolean> => {
    fail.current = null;
    // a History write is in flight: the file is about to change under this tab, so nothing is sent until it is settled and adopted
    // (the hash and the text this save would send are read AFTER the wait). A save is never in flight when the gate goes up: the
    // History write's own settle runs on this same chain, behind it. So a late answer cannot reach adopt's hash (FU6).
    while (holdGate.current) await holdGate.current.p;
    if (conflicted.current) { fail.current = "conflict"; return false; }
    if (!commit && !dirty.current) return true;
    if (commit && !dirty.current && !uncommitted.current) return true;
    const text = front.current + body.current;
    const sent = body.current;
    if (alive.current) { setStatus("saving"); setError(""); }
    // only the person who opened the document may write it: a change of person that the shell has not noticed yet must
    // not send this text under the next person's sign-in
    if (!(await isSamePerson(subject))) {
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      fail.current = "person";
      if (alive.current) { setStatus("error"); setError("Not saved: this page could not confirm that you are still the person who opened this document. Nothing was sent."); }
      return false;
    }
    try {
      const r = await saveDocument(path, text, hash.current, commit);
      hash.current = r.hash;
      writtenBody.current = sent;
      if (body.current === sent) dirty.current = false;
      uncommitted.current = commit ? false : true;
      if (!alive.current) return true;
      setSavedAt(new Date().toISOString());
      setSaves((n) => n + 1);
      setStatus(dirty.current ? "dirty" : "saved");
      if (!r.listingOk) setNote("Saved. The list of documents could not be updated yet; it catches up by itself.");
      if (commit) readVersion(path).then((v) => { if (alive.current) setVersion(v); }, () => {});
      return true;
    } catch (e) {
      if (e instanceof Conflict) {
        conflicted.current = true;
        fail.current = "conflict";
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        if (alive.current) { setStatus("conflict"); setAsking(false); }
        return false;
      }
      fail.current = "error";
      if (alive.current) { setStatus("error"); setError(problem(e, "Not saved: the document could not be written. Your text is still here.")); }
      return false;
    }
  }, [path, subject]);
  // saves run one after another, so a second request never races the first one's hash
  const save = useCallback((commit: boolean) => {
    chain.current = chain.current.then(() => doSave(commit), () => doSave(commit));
    return chain.current;
  }, [doSave]);

  // EVERY write this screen makes (a save, the write on leaving, Research this, Lock / Swap / Unlock and its Undo) goes
  // through `ifSamePerson`: it re-reads who is signed in and runs the write only for the person who opened the document
  // (the shell notices a change of person on a 30 s timer; until then a write would leave under the next person's session)
  const ifSamePerson = useCallback(async <T,>(write: () => Promise<T> | T): Promise<{ ran: true; value: T } | { ran: false }> => {
    if (!(await isSamePerson(subject))) return { ran: false };
    return { ran: true, value: await write() };
  }, [subject]);
  const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this document.";

  // ── opening: the Last document, the version, the breadcrumb, back to the top ──
  useEffect(() => {
    alive.current = true;
    if (getLastDocument()?.id !== path || getLastDocument()?.ref !== docRef) void ifSamePerson(() => setLastDocument({ id: path, title: first.title, ref: docRef }));
    readVersion(path).then((v) => { if (alive.current) { setVersion(v); setSavedAt(v.at); } }, () => {});
    readRoot().then((root) => { if (alive.current) setCrumbs(crumbsOf(path, root)); });
    const main = document.getElementById("main");
    if (main) main.scrollTop = 0;
    return () => {
      alive.current = false;
      if (timer.current) { clearTimeout(timer.current); timer.current = null; }
      // Leaving by any in-app door writes what is unwritten, for the same person only (a change of person bumps the state
      // epoch, and doSave re-reads whoami). The write is QUEUED on the same chain as every other save and reads the text and
      // the hash when it RUNS, so a save still in flight (which moves the hash) cannot make it a 409 that loses the text typed
      // since. When it still cannot write, the person is told by a toast (this screen is gone): the text was not saved.
      if (epoch0.current === stateEpoch()) {
        const say = toastRef.current;
        void save(false).then((ok) => {
          if (!ok && (fail.current === "conflict" || fail.current === "error") && dirty.current) {
            say({ message: fail.current === "conflict"
              ? "Your last changes to the document you just left were NOT saved: it was changed somewhere else, and nothing was overwritten."
              : "Your last changes to the document you just left were NOT saved: the write failed. Reopen the document and check its text.", ms: 20000 });
          }
        });
      }
    };
  }, [path, docRef, subject, first.title, save, ifSamePerson]);

  // a warning when the page itself is closed with text that was not written
  useEffect(() => {
    const on = (e: BeforeUnloadEvent) => { if (dirty.current || conflicted.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", on);
    return () => window.removeEventListener("beforeunload", on);
  }, []);
  // "saved 1 min ago" moves on
  useEffect(() => { const h = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(h); }, []);

  // ── the editor ──
  const openSpan = useCallback((s: ProtectedSpan) => {
    const order = [...new Set(protectedSpans(body.current).map((x) => x.reference_id))];
    setDrawer({ kind: "reference", id: s.reference_id, n: order.indexOf(s.reference_id) + 1 });
  }, []);
  // Discuss as a podcast: the server matches a highlight by whole words and a section by its first heading of that name, so the selection is widened to
  // the words it touches (a mid-word start or a stop before punctuation would be refused) and a repeated heading name turns "This section" off
  const openAbout = () => {
    const st = view.current?.state;
    const text = st ? st.doc.toString() : body.current;
    const sel = st?.selection.main;
    const at = sel?.head ?? 0;
    const section = sectionAt(text, at);
    setAbout({
      highlight: sel && !sel.empty ? snapToWords(text, sel.from, sel.to) : (selRef.current.trim() || null),
      section,
      repeats: section !== null && sectionRepeats(text, section),
    });
  };
  // rw-research-text-check: the text is looked at first; the window opens only when something private is found
  const check = useTextCheck({
    place: "document", scope: path + "\n" + subject, notSame: NOT_SAME,
    start: ([words], review, signal) => queueResearch(path, words, review, signal),
    started: ({ cut, repeated }) => { setRunTick((n) => n + 1); toast({ message: repeated ? already(repeated, "text") : cut ? `Research queued on the first ${RESEARCH_CAP} characters of the selection.` : "Research queued on the selected text." }); },
    explain: researchProblem,
    say: setResearchErr,
  });
  const researchBtn = useRef<HTMLButtonElement>(null);
  const research = () => {
    const text = selRef.current.trim();
    if (text) check.go([withContext(text, PAST_THE_CUT)], researchBtn.current);
  };
  const researchRef = useRef(research);
  researchRef.current = research;

  useEffect(() => {
    if (!host.current) return;
    const v = createEditor(host.current, {
      doc: first.body,
      onChange: (text) => {
        body.current = text;
        if (replacing.current) return;
        dirty.current = true;
        if (conflicted.current) return;
        setStatus("dirty"); setError(""); setNote("");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => { timer.current = null; void save(false); }, AUTOSAVE_MS);
      },
      candidates: async () => [],
      onSelectSpan: (s) => openSpan(s),
      onLinkOpen: (t) => {
        // [[doc:<path>]] names a path: its opaque id is read first, so the address never carries the path
        if (t.kind === "document") void hrefOfPath(t.id).then((h) => { if (alive.current) navigate(h ?? DOC_PREFIX + "none"); });
        else if (t.kind === "source") setDrawer({ kind: "source", id: t.id, n: 0 });
      },
      onSelection: (t) => { selRef.current = t; setSelection(t); setResearchErr(""); },
      onResearch: () => researchRef.current(),
      onLeave: () => { document.querySelector<HTMLElement>("[data-testid=doc-save]")?.focus(); },
    });
    view.current = v;
    return () => { v.destroy(); view.current = null; };
    // the editor is made once per opened document; its text lives in the refs above
  }, [first.body, openSpan, save]);

  // ── actions ──
  const close = async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const ok = await save(true);
    if (ok) navigate("/documents");
    else if (alive.current) setNote("Not closed, because your text is not saved yet. The message above says why.");
  };
  const manualSave = async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    await save(true);
  };
  useEffect(() => {
    // Ctrl+S / Cmd+S saves a version from anywhere on the screen
    const on = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") { e.preventDefault(); void manualSave(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  });

  const copyMine = async () => {
    try { await navigator.clipboard.writeText(body.current); setNote("Your text is copied."); }
    catch { setNote("Your text could not be copied here: select it in the box and copy it by hand."); }
  };
  const takeOther = async () => {
    try {
      const other = await loadDocument(path);
      front.current = other.front; body.current = other.body; hash.current = other.hash;
      dirty.current = false; uncommitted.current = false; conflicted.current = false; writtenBody.current = other.body;
      setCause("other");
      const v = view.current;
      replacing.current = true;
      try { if (v) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: other.body } }); } // undoable: Ctrl+Z brings your text back
      finally { replacing.current = false; }
      setStatus("saved"); setAsking(false); setError(""); setNote("The other version is loaded. Undo (Ctrl+Z) brings your text back into the box.");
      readVersion(path).then((x) => { if (alive.current) { setVersion(x); setSavedAt(x.at); setSaves((n) => n + 1); } }, () => {});
    } catch (e) {
      setAsking(false);
      setNote(problem(e, "The other version could not be loaded."));
    }
  };

  // rwr-doc-history: what the History tab needs of this surface. A restore or a snapshot first makes the box's own text a version (and
  // never over a conflict: the other copy is untouched until the person decides); after a restore the box takes the file's new text.
  const endHold = useCallback(() => { const g = holdGate.current; holdGate.current = null; g?.done(); setHeld(false); }, []);
  const settleForHistory = useCallback(async (): Promise<boolean> => {
    if (conflicted.current) return false;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const ok = await save(true);
    // From here until the History write is over (endHold) no save leaves this tab: a keystroke's autosave would send text against the
    // hash of a file the restore is about to replace. It runs afterwards, against the restored hash.
    if (ok && !holdGate.current) { let done!: () => void; const p = new Promise<void>((r) => { done = r; }); holdGate.current = { p, done }; if (alive.current) setHeld(true); }
    return ok;
  }, [save]);
  // text in the box that is not on disk yet: newer than the last write AND different from it (typed then deleted is not). Text that is on disk but
  // not a version yet is the server's to report (its unsaved_changes compares the file with the last version, as the settle does).
  const unsavedForHistory = useCallback(() => dirty.current && body.current !== writtenBody.current, []);
  // After a restore the box takes the file's new text, UNLESS the person typed while the restore was in flight: that text is newer than anything
  // on disk and is never dropped. It stays in the box (under the restored file's hash, so its save is no conflict) and is saved by the autosave
  // as the next version. A box that is conflicted stays conflicted: its text is NOT saved ("conflict"). A different person, or a screen that is
  // gone, reads nothing at all.
  const adoptRestored = useCallback(async (): Promise<"replaced" | "kept" | "conflict" | "gone"> => {
    if (!alive.current && !dirty.current) return "gone"; // the screen is gone with nothing waiting to be saved: read nothing
    let other: Loaded;
    try { other = await loadDocument(path); }
    catch (e) {
      // the restored file cannot be read: this tab still holds the pre-restore hash, so any save of typed text would be refused. Say so now.
      if (alive.current && dirty.current) {
        if (!conflicted.current) {
          conflicted.current = true;
          if (timer.current) { clearTimeout(timer.current); timer.current = null; }
          setCause("restore"); setStatus("conflict"); setAsking(false);
        }
        return "conflict";
      }
      throw e;
    }
    if (!alive.current) { front.current = other.front; hash.current = other.hash; writtenBody.current = other.body; return "gone"; } // the leave-write waits for this hash
    if (conflicted.current) { setCause("restore"); return "conflict"; }
    if (dirty.current) {
      front.current = other.front; hash.current = other.hash; writtenBody.current = other.body;
      setStatus("dirty"); setError("");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => { timer.current = null; void save(false); }, AUTOSAVE_MS);
      return "kept";
    }
    front.current = other.front; body.current = other.body; hash.current = other.hash; writtenBody.current = other.body;
    uncommitted.current = false;
    const v = view.current;
    replacing.current = true;
    try { if (v) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: other.body } }); }
    finally { replacing.current = false; }
    setStatus("saved"); setError(""); setNote("");
    readVersion(path).then((x) => { if (alive.current) { setVersion(x); setSavedAt(x.at); setSaves((n) => n + 1); } }, () => {});
    return "replaced";
  }, [path, save]);

  const here = locked?.id === path;
  const toggleLock = async () => {
    setLockErr("");
    if (here) {
      const epoch = stateEpoch();
      const was = locked!;
      const r = await ifSamePerson(() => setLockedDocumentSaved(null));
      if (!r.ran) { setLockErr(NOT_SAME); return; }
      if (!r.value) { setLockErr("The unlock could not be saved."); return; }
      toast({ message: "Unlocked.", onUndo: () => {
        if (stateEpoch() !== epoch) return;
        // a toast, not setLockErr: the toast outlives this screen, where `alive` may be false
        void ifSamePerson(() => setLockedDocumentSaved(was)).then((u) => {
          if (!u.ran) toast({ message: NOT_SAME }); else if (!u.value) toast({ message: "The lock could not be put back." });
        });
      } });
      return;
    }
    const r = await ifSamePerson(() => setLockedDocumentSaved({ id: path, title, ref: docRef }));
    if (!r.ran) { setLockErr(NOT_SAME); return; }
    if (!r.value) { setLockErr("The lock could not be saved."); return; }
    toast({ message: "Locked." });
  };
  const lockLabel = here ? "Unlock" : locked ? "Swap" : "Lock";

  const indicator = (() => {
    const v = versionText(version);
    if (status === "conflict") return `${v} · not saved`;
    if (status === "error") return `${v} · not saved`;
    if (status === "saving") return `${v} · saving...`;
    if (status === "dirty") return `${v} · unsaved changes`;
    return `${v} · saved${savedAt ? " " + (ago(savedAt, now) || "") : ""}`.trim();
  })();

  return (
    <section className="screen doc doc-ed" data-testid="document" data-doc-state="active">
      <nav className="crumbs" aria-label="Breadcrumb" data-testid="breadcrumb">
        <Link to="/documents">Documents</Link>
        {crumbs.map((c, i) => <span key={i}><span aria-hidden="true"> / </span>{c}</span>)}
        <span aria-hidden="true"> /</span>
      </nav>
      <div className="doc-head doc-ed-head">
        <h1>{title}</h1>
        <span className="doc-ver" role="status" data-testid="doc-version" data-save={status}>{indicator}</span>
        <div className="doc-acts">
          <button type="button" className="btn sm" data-testid="doc-lock" aria-pressed={here}
            title="Cites from anywhere go to this document's queue" onClick={() => void toggleLock()}>{lockLabel}</button>
          <button type="button" className="btn sm" data-testid="doc-save" aria-keyshortcuts="Control+S" disabled={status === "conflict"} onClick={() => void manualSave()}>Save</button>
          <button type="button" className="btn sm pri" data-testid="doc-close" onClick={() => void close()}>Close</button>
        </div>
      </div>
      {lockErr && <p className="docs-err" role="alert">{lockErr}</p>}
      {held && <p className="meta" role="status" data-testid="doc-held">Waiting for the History change to finish before saving. Your text stays in the box and is saved right after.</p>}
      {here && <p className="meta" data-testid="doc-locked-note">This document is locked: cites from anywhere go to its queue.</p>}
      {status === "conflict" && (
        <div className="card doc-note doc-conflict" role="alert" data-testid="doc-conflict">
          {cause === "restore"
            ? <p><strong>The restore from History changed this document</strong> while you were typing, so your text was not saved and nothing was overwritten. Your text is still in the box below, and the restored version is untouched.</p>
            : <p><strong>This document was changed somewhere else</strong> (another tab or window), so your text was not saved and nothing was overwritten. Your text is still in the box below, and the other version is untouched.</p>}
          {asking ? (
            <div className="doc-conflict-ask">
              <p>This replaces what is in this tab with the other version. Your text here is lost unless you copied it (Ctrl+Z in the box brings it back until you leave).</p>
              <div className="doc-conflict-acts">
                <button type="button" className="btn sm danger-line" data-testid="doc-take-other-ok" onClick={() => void takeOther()}>Replace with the other version</button>
                <button type="button" className="btn sm" onClick={() => setAsking(false)}>Keep my text</button>
              </div>
            </div>
          ) : (
            <div className="doc-conflict-acts">
              <button type="button" className="btn sm" data-testid="doc-copy-mine" onClick={() => void copyMine()}>Copy my text</button>
              <button type="button" className="btn sm" data-testid="doc-take-other" onClick={() => setAsking(true)}>Load the other version</button>
            </div>
          )}
        </div>
      )}
      {error && <p className="docs-err" role="alert" data-testid="doc-error">{error}</p>}
      {note && <p className="meta" role="status" data-testid="doc-note">{note}</p>}
      <div className="doc-cols">
        <div className="doc-main">
          <div className="sel-bar" role="toolbar" aria-label="Selected text" data-testid="sel-bar">
            <button type="button" className="btn sm" data-testid="research-this" ref={researchBtn} disabled={!selection.trim()} aria-disabled={check.busy || undefined} aria-describedby="research-quiet" aria-keyshortcuts="Control+Alt+R"
              onClick={research}>Research this</button>
            <span className="meta">{selection.trim() ? `${selection.trim().length} characters selected` : "Select some text to research it."}</span>
            <button type="button" className="btn sm" data-testid="podcast-this" aria-haspopup="dialog"
              onClick={openAbout}>Discuss as a podcast</button>
            {researchErr && <span className="docs-err" role="alert" data-testid="research-err">{researchErr}</span>}
          </div>
          <p className="meta quiet-line" id="research-quiet" data-testid="research-quiet">{QUIET.document}{check.working}</p>
          {check.dialog}
          <div className="card doc-edit"><div className="doc-editor" ref={host} data-testid="doc-editor" /></div>
          <p className="meta doc-keys" data-testid="doc-keys">Tab or Esc leaves the text box · Ctrl+] indents · Ctrl+S saves a version · Alt+Enter beside a citation opens its source · Ctrl+Alt+R researches the selection</p>
        </div>
        <InThisDoc panels={{ references: <ReferencesTab key="refs" mode="refs" onQueued={reportQueued} path={path} body={body.current} getBody={() => body.current} view={view} save={save} ifSamePerson={ifSamePerson} openSource={setDrawer} />, find: <ReferencesTab key="find" mode="find" onQueued={reportQueued} path={path} body={body.current} getBody={() => body.current} view={view} save={save} ifSamePerson={ifSamePerson} openSource={setDrawer} />, coverage: <CoverageTab cov={cov} ctx={covCtx} />, topics: <TopicsTab cov={cov} ctx={covCtx} />, history: <HistoryTab path={path} subject={subject} settle={settleForHistory} release={endHold} unsaved={unsavedForHistory} adopt={adoptRestored} ifSamePerson={ifSamePerson} docRef={docRef} changes={changes} />, details: <DetailsTab path={path} subject={subject} getBody={() => body.current} cov={cov} pending={changes.count} queued={queued} saveTick={saves} runTick={runTick} go={(t) => tabGo.current?.(t)} />, export: <ExportTab path={path} subject={subject} settle={settleForHistory} release={endHold} ifSamePerson={ifSamePerson} /> }} badges={{ references: queued, coverage: cov.open, history: changes.count }} goto={tabGo} />
      </div>
      {about && <PodAbout kind="document" id={path} label={title} subject={subject} highlight={about.highlight} section={about.section} sectionRepeats={about.repeats} unsaved={() => dirty.current} onClose={() => setAbout(null)} />}
      {drawer && <SourceDrawer key={drawer.kind + drawer.id} target={drawer} docPath={path} subject={subject} onClose={() => { setDrawer(null); view.current?.focus(); }} />}
    </section>
  );
}
