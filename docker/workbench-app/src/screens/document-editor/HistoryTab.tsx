// The History tab of the document screen (rwr-doc-history): every saved version newest first (number, when, what kind of save, the
// snapshots named on it), Create version snapshot, and Restore with a TWO-STEP preview: the first press only reads the comparison and
// says what will happen (nothing is written); the second press does it.
//   - restore never deletes anything: the text the document has now is kept as a snapshot "Before restoring vN" and the old text is
//     written as a NEW version, so history is only ever added to (the server does both: documents/versions.ts restoreVersion);
//   - text typed in the box that is not a version yet is saved as one FIRST (the writing surface's own save), so a restore or a
//     snapshot never drops or skips what the person sees; if that save fails nothing else is sent;
//   - one question at a time, keyed to its version: while a preview is open the other Restore buttons and the snapshot button wait;
//   - every write re-reads who is signed in first (ifSamePerson) and runs only for the person who opened the document; the tab is keyed by
//     the subject and the path by its parent, so another person (or another document) starts from nothing: no draft, no open question, no
//     message of the last one stays;
//   - nothing is kept in the browser: the lists, the draft name and the comparison live in this component only.
//   - proposed changes (rwr-history-changes): the open changes on this document, listed (title, where it came from, the version it was
//     written against), each linking to Review, with a "re-checked against vN" flag when the document moved on since. Read-only here;
//     the data and its privacy rules are in changes-data.ts. A failed or slow list never hides the versions and snapshots below it.
import { useCallback, useEffect, useRef, useState } from "react";
import { useToast } from "../../shell/Toast";
import { ago } from "../documents/docs-data";
import {
  diffLines, DIFF_LINES, historyProblem, makeSnapshot, NAME_MAX, readCompare, readVersions, restoreTo, whatChanged,
  type Compare, type Snapshot, type VersionRow,
} from "./history-data";
import { Link } from "../../shell/Link";
import { kindLabel, reviewHref, type ChangesView } from "./changes-data";
import "./history.css";

export type HistoryProps = {
  path: string;
  subject: string;
  settle: () => Promise<boolean>;          // the writing surface's own save as a version (true = nothing is left unsaved)
  unsaved: () => boolean;                  // the box holds text that is not a version yet
  release?: () => void;                    // the History write is over: saves the box held back may go (after adopt)
  adopt: () => Promise<"replaced" | "kept" | "conflict" | "gone">; // put the document's text on disk (after a restore) into the box, unless newer typing is there ("conflict": that text is NOT saved)
  docRef?: string;                         // the document's own address id (the Review link)
  changes?: ChangesView;                   // the open changes (the document screen owns it, so the tab's number shows while another tab is open)
  ifSamePerson: <T>(write: () => Promise<T> | T) => Promise<{ ran: true; value: T } | { ran: false }>;
};

const LATE = Symbol("late");
const deadline = <T,>(p: Promise<T>): Promise<T> => new Promise<T>((res, rej) => { const h = setTimeout(() => rej(LATE), timing.writeMs); p.then((v) => { clearTimeout(h); res(v); }, (e) => { clearTimeout(h); rej(e); }); });
export const timing = { writeMs: 30000 }; // how long a History write may wait for its answer (the tests shorten it)
const NOT_SAME = "Not sent: this page could not confirm that you are still the person who opened this document. Nothing was sent.";
type Read = { s: "loading" } | { s: "failed" } | { s: "ready" };
// current = the last version when the question was read; unsaved = the question counts one more version (the box or the server holds text that is not one yet)
type PBase = { target: number; unsaved: boolean; box: boolean; current: number };
type Preview = (PBase & { s: "loading" }) | (PBase & { s: "failed"; msg: string }) | (PBase & { s: "ready"; cmp: Compare });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// keyed by the person and the document: another person (or document) starts from nothing - no draft, no open question, no message
export function HistoryTab(props: HistoryProps) {
  return <HistoryBody key={props.subject + "|" + props.path} {...props} />;
}

function HistoryBody({ path, subject, settle, release, unsaved, adopt, ifSamePerson, docRef = "", changes }: HistoryProps) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [read, setRead] = useState<Read>({ s: "loading" });
  const [rows, setRows] = useState<VersionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState<number | null>(null);
  const [pending, setPending] = useState(false);   // the server says the file on disk is newer than its last version
  const [next, setNext] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [now] = useState(() => Date.now());
  const alive = useRef(true);
  const gen = useRef(0);
  const pgen = useRef(0);
  const working = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const reloadChanges = changes?.reload;
  useEffect(() => { void reloadChanges?.(); }, [reloadChanges]); // opening the tab reads the changes afresh

  const load = useCallback(async () => {
    const mine = ++gen.current;
    try {
      const p = await readVersions(path);
      if (!alive.current || mine !== gen.current) return;
      setRows(p.versions); setTotal(p.total); setCurrent(p.current); setPending(p.unsaved); setNext(p.next);
      setRead({ s: "ready" });
    } catch {
      if (!alive.current || mine !== gen.current) return;
      // a failed re-read leaves the list on screen (it was true when read); only a first read that fails has nothing to show
      setRead((r) => (r.s === "ready" ? r : { s: "failed" }));
    }
  }, [path]);
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; gen.current++; pgen.current++; }; }, [load, subject]);

  const older = async () => {
    if (next == null || more) return;
    setMore(true); setErr("");
    const mine = gen.current;
    try {
      const p = await readVersions(path, next);
      if (!alive.current || mine !== gen.current) return;
      setRows((r) => [...r, ...p.versions.filter((v) => !r.some((x) => x.version === v.version))]);
      setNext(p.next);
    } catch (e) {
      if (alive.current) setErr(historyProblem(e, "read"));
    } finally {
      if (alive.current) setMore(false);
    }
  };

  // step one: read the comparison and say what will happen. Nothing is written. The versions are read afresh each time, and the
  // question is read again whenever the box's "not a version yet" state changes (typing, Save), so what it says is what a press does.
  const prepare = async (target: number, again = false) => {
    const mine = ++pgen.current;
    const box = unsaved();
    // `again` = the effect below re-asking because the box changed: a write failure's message must outlive it (rwr-history-changes, history-polish F-1)
    if (!again) { setErr(""); setNote(""); }
    setPreview({ target, unsaved: box, box, current: current ?? 0, s: "loading" });
    try {
      const p = await readVersions(path);
      if (!alive.current || mine !== pgen.current) return;
      setRows(p.versions); setTotal(p.total); setCurrent(p.current); setPending(p.unsaved); setNext(p.next);
      if (p.current == null) throw new Error("no versions");
      const willSave = p.unsaved || box;
      const cmp = await readCompare(path, p.current, target); // from the last version to the one asked for: + is what comes back, - what goes
      if (!alive.current || mine !== pgen.current) return;
      setPreview({ target, unsaved: willSave, box, current: p.current, s: "ready", cmp });
    } catch (e) {
      if (!alive.current || mine !== pgen.current) return;
      setPreview({ target, unsaved: box, box, current: current ?? 0, s: "failed", msg: historyProblem(e, "compare") });
    }
  };
  const open = (target: number) => { if (preview || busy || working.current) return; void prepare(target); };
  useEffect(() => { if (preview && preview.s === "ready" && !busy && !working.current && unsaved() !== preview.box) void prepare(preview.target, true); });
  const cancel = () => {
    const t = preview?.target;
    pgen.current++;
    setPreview(null);
    setErr(""); setNote(""); // a refused restore's message belongs to its question: it goes when the question is closed
    if (t != null) setTimeout(() => document.querySelector<HTMLElement>(`[data-testid=ver-restore-${t}]`)?.focus(), 0);
  };
  useEffect(() => { if (preview?.s === "ready") heading.current?.focus(); }, [preview?.s, preview?.target]);

  // the shared frame of a write: one at a time, for the same person only, after the box's own text is a version
  // (the callers - restore and create - each own their same-tick guard before they get here)
  // `check` runs after the person is confirmed and before anything is saved or sent: false = do nothing (it has said why)
  const write = async (f: () => Promise<void>, check?: () => Promise<boolean>): Promise<boolean> => {
    working.current = true; setBusy(true); setErr(""); setNote("");
    let ok = false;
    try {
      const same = await ifSamePerson(() => true);
      if (!same.ran) { if (alive.current) setErr(NOT_SAME); return false; }
      if (check && !(await check())) return false;
      if (!(await settle())) { if (alive.current) setErr("Nothing was changed: the text in the box could not be saved as a version first. The message above the box says why."); return false; }
      await f();
      ok = true;
    } catch (e) {
      // a RESTORE that did not answer in time (a snapshot never says "restore"); only for the person who started it, so a person switch
      // never shows the next person a message about a document they never touched (the toast outlives the tab on purpose)
      if (preview && (e === LATE || (e instanceof Error && e.message === "late"))) {
        let same = false;
        try { same = (await ifSamePerson(() => true)).ran; } catch { same = false; }
        if (same) toastRef.current({ message: "The restore may have happened. Your newer text is in the box and is saved on top of it.", ms: 20000 });
      }
      if (alive.current) setErr(e === LATE || (e instanceof Error && e.message === "late") ? "The History change did not answer within 30 seconds. It may still have happened: check the list. Your text is in the box and is saved next; the message above the box says if it could not be." : historyProblem(e, preview ? "restore" : "snapshot"));
    } finally {
      working.current = false;
      release?.(); // the box's held-back saves go now, against whatever hash adopt left
      if (alive.current) setBusy(false);
    }
    return ok;
  };

  // step two: do it
  const restore = async () => {
    const p = preview;
    if (!p || p.s !== "ready" || (p.cmp.identical && !p.unsaved) || working.current) return;
    if (unsaved() !== p.box) { void prepare(p.target); return; } // the box changed since the question was read: read it again, do nothing yet
    const ok = await write(async () => {
      let r: Awaited<ReturnType<typeof restoreTo>>;
      try { r = await deadline(restoreTo(path, p.target)); }
      catch (e) {
        if (e === LATE) {
          // no answer in time: the server may still have done it. Take whatever the file is now so the box's held saves use its hash.
          try { if ((await ifSamePerson(() => true)).ran) await adopt(); } catch { /* the message below says to check */ }
          throw new Error("late");
        }
        throw e;
      }
      // from here on only this person may read or say anything: a person who changed meanwhile gets nothing of this. The box takes the restored
      // text whether or not this panel is still open (another tab may have been chosen meanwhile): its saves are waiting for that hash.
      if (!(await ifSamePerson(() => true)).ran) return;
      if (alive.current) setPreview(null);
      if (r.restored) {
        let how: "replaced" | "kept" | "conflict" | "gone" = "replaced";
        try { how = await adopt(); } catch {
          if (alive.current) setErr(`Restored as v${r.version}, but this page could not load the restored text. Reopen the document before you edit it.`);
        }
        if (how === "gone" && !alive.current) return;
        toastRef.current({ message: `Restored v${r.from} as v${r.version}.${r.snapshot ? ` The text before is kept as "${r.snapshot.name}".` : ""}${how === "kept" ? " You typed while it ran: your newer text is still in the box and is autosaved; Save makes it a version." : ""}${how === "conflict" ? " You typed while it ran: your newer text is in the box but is NOT saved. Read the message above the box before you do anything else." : ""}`, ms: how === "conflict" ? 20000 : undefined });
      } else if (alive.current) setNote("That version has the same text as now: nothing was changed.");
      if (alive.current) await load();
      void reloadChanges?.(); // the document moved on: which changes were re-checked may have changed
    }, async () => {
      // the numbers the question gave are the numbers of this restore only while no version was added and the box's state is as asked
      const v = await readVersions(path);
      if (!alive.current) return false;
      if (v.current === p.current && (v.unsaved || p.box) === p.unsaved) return true; // the box's own changes are the guard at the top of restore() and the re-read effect
      await prepare(p.target);
      if (alive.current) setNote("The versions changed since the question was read (another session saved). It is asked again with the numbers as they are now; nothing was restored.");
      return false;
    });
    void ok; // a refusal closes nothing by itself: the question stays so the person can cancel or try again
  };

  const clean = name.trim().replace(/\s+/g, " "); // as the server's cleanName counts it
  const over = clean.length > NAME_MAX;
  const create = async () => {
    if (!clean || over || preview || working.current) return;
    const ok = await write(async () => {
      const s: Snapshot = await deadline(makeSnapshot(path, clean));
      if (alive.current) { setName(""); setNote(`Snapshot "${s.name}" created on v${s.version}.`); }
      await load();
    });
    return ok;
  };

  if (read.s === "loading") return <div className="hist" data-testid="hist-panel"><p className="meta" role="status">Loading the history...</p></div>;
  if (read.s === "failed") {
    return (
      <div className="hist" data-testid="hist-panel">
        <p className="docs-err" role="alert" data-testid="hist-err">Could not read the history of this document. Nothing was changed. <button type="button" onClick={() => { setRead({ s: "loading" }); void load(); }}>Try again</button></p>
      </div>
    );
  }
  const shown = (v: VersionRow) => v.snapshots;
  return (
    <div className="hist" data-testid="hist-panel">
      {err && <p className="docs-err" role="alert" data-testid="hist-err">{err}</p>}
      {note && <p className="meta" role="status" data-testid="hist-note">{note}</p>}
      {changes && <ChangesSection changes={changes} docRef={docRef} />}
      <section aria-labelledby="hist-h-snap" className="hist-sec">
        <h3 id="hist-h-snap" className="hist-h">Create version snapshot</h3>
        <label className="meta" htmlFor="hist-snap-name">A name for the newest version, to find it again</label>
        <textarea id="hist-snap-name" rows={2} autoComplete="off" data-testid="hist-snap-name" value={name} disabled={busy} aria-describedby="hist-snap-note"
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void create(); } }} />
        <p id="hist-snap-note" className={"meta" + (over ? " hist-over" : "")}>{over ? `${clean.length} characters: at most ${NAME_MAX}.` : `At most ${NAME_MAX} characters.`}</p>
        <div className="hist-acts">
          <button type="button" className="btn sm pri" data-testid="hist-snap-add" disabled={busy || !clean || over || !!preview} onClick={() => void create()}>Create version snapshot</button>
        </div>
      </section>
      <section aria-labelledby="hist-h-list" className="hist-sec">
        <h3 id="hist-h-list" className="hist-h">Versions <span className="meta" data-testid="hist-total">{plural(total, "version", "versions")}</span></h3>
        {pending && <p className="meta" data-testid="hist-pending">The latest text is saved but is not a version yet; it becomes one when you save, make a snapshot or restore.</p>}
        {rows.length === 0 ? <p className="meta">This document has no versions yet.</p> : (
          <ul className="hist-list" data-testid="hist-list">
            {rows.map((v) => {
              const isCur = v.version === current;
              const mine = preview?.target === v.version;
              return (
                <li key={v.version} className="hist-row" data-testid={"ver-" + v.version}>
                  <div className="hist-line">
                    <strong className="hist-n">v{v.version}</strong>
                    {isCur && <span className="pill run">current</span>}
                    <span className="hist-what">{whatChanged(v.message, v.version)}</span>
                    <span className="meta" title={new Date(v.saved_at).toString()}>{ago(v.saved_at, now) || "earlier"}</span>
                  </div>
                  {shown(v).length > 0 && (
                    <div className="hist-snaps" aria-label={`Snapshots on v${v.version}`}>
                      {shown(v).map((s) => <span key={s.id} className="hist-snap" data-testid={"snap-" + s.id}>{s.name}</span>)}
                    </div>
                  )}
                  {!isCur && !mine && (
                    <div className="hist-acts">
                      <button type="button" className="btn sm" data-testid={"ver-restore-" + v.version} disabled={busy || !!preview} onClick={() => void open(v.version)}>Restore v{v.version}</button>
                    </div>
                  )}
                  {mine && preview && <PreviewBox p={preview} busy={busy} heading={heading} onConfirm={() => void restore()} onCancel={cancel} />}
                </li>
              );
            })}
          </ul>
        )}
        {next != null && <div className="hist-acts"><button type="button" className="btn sm" data-testid="hist-more" disabled={more} onClick={() => void older()}>{more ? "Reading..." : "Show older versions"}</button></div>}
      </section>
    </div>
  );
}

function ChangesSection({ changes, docRef }: { changes: ChangesView; docRef: string }) {
  return (
    <section aria-labelledby="hist-h-chg" className="hist-sec" data-testid="hist-changes">
      <h3 id="hist-h-chg" className="hist-h">Proposed changes{changes.count != null && <> <span className="meta" data-testid="chg-total">{plural(changes.count, "proposed change", "proposed changes")}</span></>}</h3>
      {changes.s === "loading" && <p className="meta" role="status" data-testid="chg-loading">Reading the proposed changes...</p>}
      {changes.s === "failed" && (
        <p className="meta" data-testid="chg-failed">The list of proposed changes is unavailable right now. The versions and snapshots below are not affected. <button type="button" className="btn sm" onClick={() => void changes.reload()}>Try again</button></p>
      )}
      {changes.s === "ready" && changes.rows.length === 0 && <p className="meta" data-testid="chg-empty">No changes are proposed for this document.</p>}
      {changes.s === "ready" && changes.rows.length > 0 && (
        <ul className="hist-list" data-testid="chg-list">
          {changes.rows.map((c) => (
            <li key={c.n} className="hist-row" data-testid="chg-row">
              <div className="hist-line">
                <Link to={reviewHref(docRef, c.n)} className="hist-what chg-link" data-testid="chg-link">{c.title || "Untitled change"}</Link>
              </div>
              <div className="hist-line">
                <span className="meta" data-testid="chg-origin">{kindLabel(c.kind)}</span>
                <span className="meta" data-testid="chg-base">{c.base == null ? "written before the first version" : `based on v${c.base}`}</span>
                {c.recheck != null && <span className="pill wait" data-testid="chg-recheck">re-checked against v{c.recheck}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PreviewBox({ p, busy, heading, onConfirm, onCancel }: {
  p: Preview; busy: boolean; heading: React.RefObject<HTMLHeadingElement | null>; onConfirm: () => void; onCancel: () => void;
}) {
  const t = p.target;
  const cur = p.current + (p.unsaved ? 1 : 0);       // the version the current text is, once the box's own text is saved
  const lines = p.s === "ready" ? diffLines(p.cmp.diff) : [];
  const body = lines.filter((l) => l.kind !== "hunk");
  const shownLines = body.slice(0, DIFF_LINES);
  return (
    <div className="hist-confirm" role="group" aria-label={`Restore v${t}?`} data-testid="hist-preview" data-target={t}>
      <h4 className="hist-ph" tabIndex={-1} ref={heading}>Restore v{t}? Nothing has been changed yet.</h4>
      {p.s === "loading" && <p className="meta" role="status">Reading what would change...</p>}
      {p.s === "failed" && <p className="docs-err" role="alert">{p.msg}</p>}
      {p.s === "ready" && p.cmp.identical && !p.unsaved && <p>v{t} has the same text as now, so nothing would change.</p>}
      {p.s === "ready" && (!p.cmp.identical || p.unsaved) && (
        <>
          <ol className="hist-steps">
            {p.unsaved && <li>{p.box ? "The text in the box" : "The latest saved text"} is not a version yet. It is saved as a version first (v{cur}), so none of it is lost.</li>}
            <li>The text the document has now (v{cur}) is kept as a snapshot named &quot;Before restoring v{t}&quot;, so you can come back to it.</li>
            <li>v{t}&apos;s text is written as a new version, v{cur + 1}. Nothing is deleted: every version stays in the list, and you can go back to v{cur} the same way.</li>
          </ol>
          {p.cmp.identical ? <p className="meta" data-testid="hist-box-replaced">v{t} has the same text as the last saved version, but the text in the box is not that version: restoring replaces it with v{t}&apos;s text (the box text is kept as v{cur}).</p> : (
            <>
              <p className="meta" data-testid="hist-counts">Compared with {p.unsaved ? `the last saved version, v${p.current}` : "now"}: {plural(p.cmp.removed, "line", "lines")} would be taken out, {plural(p.cmp.added, "line", "lines")} would come back.</p>
              <pre className="hist-diff" data-testid="hist-diff" role="region" tabIndex={0} aria-label={`What restoring v${t} changes`}>
                {shownLines.map((l, i) => <span key={i} className={"hist-dl hist-" + l.kind}>{(l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  ") + l.text + "\n"}</span>)}
              </pre>
              {body.length > shownLines.length && <p className="meta">and {plural(body.length - shownLines.length, "more line", "more lines")}.</p>}
            </>
          )}
        </>
      )}
      <div className="hist-acts">
        {p.s === "ready" && !(p.cmp.identical && !p.unsaved) && (
          <button type="button" className="btn sm danger-line" data-testid="hist-restore-ok" disabled={busy} onClick={onConfirm}>Restore v{t} as a new version</button>
        )}
        <button type="button" className="btn sm" data-testid="hist-restore-cancel" disabled={busy} onClick={onCancel}>{p.s === "ready" && p.cmp.identical && !p.unsaved ? "Close" : "Cancel"}</button>
      </div>
    </div>
  );
}
