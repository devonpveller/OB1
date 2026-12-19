// Screen 2, Documents (rwr-docs-list): the signed-in person's folders and documents. Active / Archived / Trash
// tabs; Open, Archive, Unarchive, Move to trash, Restore, Delete forever (typed DELETE, with what is lost and
// what stays), Empty the trash (typed), and an Undo toast after Archive or Move to trash.
//
// A title is a plain link to /documents/<path>: there is no dock or panel state that could leave it dead, so it
// opens after a close, a reload or a deep link alike. A trashed document has no link (it opens only after it is
// restored) and says when the nightly removes it (30 days, Q9).
//
// Everything is read and written through docs-data.ts (lib/api.ts); nothing is kept in the browser. The page is
// keyed by the signed-in subject, so another person on this page never sees the previous person's rows.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, isSubjectChanged } from "../../lib/api";
import { forgetSettingsRead } from "../../lib/settings-read";
import type { ScreenProps } from "../../routes";
import { Link } from "../../shell/Link";
import { TypedConfirm } from "../../shell/TypedConfirm";
import { navigate } from "../../lib/router";
import { getLastDocument, getLockedDocument, setLastDocument, setLockedDocument, stateEpoch } from "../../lib/state";
import { peekCached, rememberCached, syncKeptSubject, useKeptQuery } from "../../lib/kept-query";
import { KeptField } from "../../components/kept/KeptBox";
import {
  ago, archive, createDocument, createFolder, deleteForever, docHref, emptyTrash, foldersFor, goesText, hrefOfPath, linkedText, LIST_LIMIT,
  moveDoc, moveProblem, problem, readListing, whoIsSignedIn, readSort, restore, SORTS, sortRows, trash, unarchive, writeSort, type DocRow, type Listing, type Sort, type Tab,
} from "./docs-data";

export const DELETE_WORD = "DELETE";
// how long the list waits for the kept sort before it shows in Edited order (an object so a test can shorten it)
export const SORT_WAIT = { ms: 3000 };
const TABS: [Tab, string][] = [["active", "Active"], ["archived", "Archived"], ["trash", "Trash"]];
const FOOT: Record<Tab, string> = {
  active: "Closing a document never loses it: it stays here. Archive and Move to trash can both be undone.",
  archived: "Archived documents open read-only, with an Unarchive button.",
  trash: "Documents in the trash open only after you restore them. Each one goes by itself 30 days after it was trashed.",
};
const folderLabel = (f: string) => (f === "" ? "Unfiled" : f);

// The shell's Locked / Last document slot follows a document that moved, so its title never points at a path
// that is gone. A document moved to the trash (or deleted) is "no document" there, as the account keys say.
function retarget(from: string, to: string | null, title: string) {
  const lk = getLockedDocument(), ls = getLastDocument();
  if (lk?.id === from) setLockedDocument(to ? { id: to, title: lk.title || title, ref: lk.ref } : null);
  if (ls?.id === from) setLastDocument(to ? { id: to, title: ls.title || title, ref: ls.ref } : null);
}
// what the slots pointed at before a move, so Undo can put them back
function slotsBefore(path: string) {
  const lk = getLockedDocument(), ls = getLastDocument();
  return { locked: lk?.id === path ? lk : null, last: ls?.id === path ? ls : null };
}

type Load = { state: "loading" } | { state: "failed" } | { state: "ok"; data: Listing };
export type Ask = { kind: "one"; doc: DocRow } | { kind: "all"; n: number };

export const WHO_UNSURE = "We could not confirm who is signed in, so nothing was changed.";

export function Documents({ subject, whoAnswered }: ScreenProps) {
  if (!subject) {
    return (
      <section className="screen docs" data-testid="documents">
        <h1>Documents</h1>
        {whoAnswered
          ? <p className="meta" data-testid="docs-who-failed">Could not tell who you are, so nothing is shown.</p>
          : <p className="meta" role="status">Checking who you are...</p>}
      </section>
    );
  }
  syncKeptSubject(subject);
  return <DocumentsFor key={subject} subject={subject} />;
}

const NEW = "\u0000new"; // the chooser's "New folder..." radio (a folder name can never hold a NUL)

// A row of radios (a button with role radio each): arrows move the choice, one tab stop for the group
function Radios<T extends string>({ label, options, value, onPick, className, optClass, testid }:
  { label: string; options: { key: T; name: string }[]; value: T | null; onPick: (k: T) => void; className?: string; optClass: (on: boolean) => string; testid: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, options.findIndex((o) => o.key === value));
  const key = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const j = (i + d + options.length) % options.length;
    onPick(options[j].key); refs.current[j]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={className} data-testid={testid}>
      {options.map((o, i) => (
        <button key={o.key} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={value === o.key} tabIndex={i === at ? 0 : -1}
          className={optClass(value === o.key)} onClick={() => onPick(o.key)} onKeyDown={(e) => key(e, i)} data-testid={testid + "-opt"}>{o.name}</button>
      ))}
    </div>
  );
}

type Note = { text: string; undo?: () => void };

function DocumentsFor({ subject }: { subject: string }) {
  // the last list of this person's documents (memory only) shows at once and is read again in the background (rwr-r3-memory)
  const [load, setLoad] = useState<Load>(() => { const c = peekCached<Listing>("documents", "list"); return c ? { state: "ok", data: c } : { state: "loading" }; });
  const [tab, setTab] = useState<Tab>("active");
  const [folder, setFolder] = useState<string | null>(null); // null = All documents
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState<Ask | null>(null);
  const [making, setMaking] = useState<"" | "folder" | "doc">("");
  // the sort last read for this person (memory only, like the list): the list shows at once on a second open
  const [sort, setSort] = useState<Sort>(() => peekCached<{ sort: Sort }>("documents", "sort")?.sort ?? "edited");
  const [sortReady, setSortReady] = useState(() => peekCached("documents", "sort") !== undefined);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [dest, setDest] = useState<string | null>(null); // a folder ("" = Unfiled) or NEW
  const [newName, setNewName] = useState("");
  const [note, setNote] = useState<Note | null>(null);
  const live = useRef(true);
  const seq = useRef(0);
  // the line under the action bar is this component's state, so it goes with the person: this component is keyed by the subject, and
  // an answer that lands after the person changed (it has unmounted) shows nothing to the next person
  const say = useCallback((text: string, undo?: () => void) => { if (live.current) setNote({ text, undo }); }, []);

  // Before EACH write the person is asked for again (whoami) and the state epoch is compared with the one captured at the click: the shell only
  // notices a change of person on its own timer, and a loop or a queued write must not carry on under the next person's session.
  // A real change stops silently; a who-am-I that cannot be read (or names nobody) says WHO_UNSURE, with no server text, and writes nothing.
  const mayWrite = useCallback(async (epoch: number): Promise<boolean> => {
    if (!live.current || stateEpoch() !== epoch) return false;
    const who = await whoIsSignedIn();
    if (!live.current || stateEpoch() !== epoch) return false;
    if (who === subject) return true;
    if (who === null) setErr(WHO_UNSURE);
    return false;
  }, [subject]);

  const reload = useCallback(() => {
    const my = ++seq.current;
    readListing().then((data) => { if (live.current && my === seq.current) { rememberCached("documents", "list", data); setLoad({ state: "ok", data }); } },
      () => { if (live.current && my === seq.current) setLoad({ state: "failed" }); });
  }, []);
  useEffect(() => { live.current = true; reload(); return () => { live.current = false; }; }, [reload]);

  // the sort is kept on the server (ui.documents_sort): read once; a pick made before the read lands wins
  const sortVer = useRef(0);
  const sortTouched = useRef(false);
  const sortChain = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    // a read that hangs must not hold the list back for ever (the api has no timeout): after SORT_WAIT.ms the list shows in Edited order,
    // and a late answer still applies unless the person has picked a sort meanwhile
    const wait = setTimeout(() => { if (live.current) setSortReady(true); }, SORT_WAIT.ms);
    readSort().then(({ sort: s, version }) => { if (!live.current) return; sortVer.current = version; if (!sortTouched.current) { if (s) setSort(s); rememberCached("documents", "sort", { sort: s ?? "edited" }); } setSortReady(true); },
      () => { if (live.current) setSortReady(true); });
    return () => clearTimeout(wait);
  }, []);
  const pickSort = (s: Sort) => {
    sortTouched.current = true; setSort(s); rememberCached("documents", "sort", { sort: s });
    const epoch = stateEpoch();
    // one write at a time; a write of a previous person (epoch) or of an unmounted screen never runs
    sortChain.current = sortChain.current.then(async () => {
      if (!(await mayWrite(epoch))) return;
      try { sortVer.current = await writeSort(s, sortVer.current); }
      catch (e) {
        if (isSubjectChanged(e)) return; // rwr-callers-subject: the session is someone else's: nothing was written, and nothing is said
        try {
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          if (!(await mayWrite(epoch))) return; // before the re-read: it would take the NEXT person's version
          forgetSettingsRead();
          sortVer.current = (await readSort()).version;
          if (!(await mayWrite(epoch))) return;
          sortVer.current = await writeSort(s, sortVer.current);
        } catch (e2) { if (live.current && stateEpoch() === epoch && !isSubjectChanged(e2)) setErr("Your sort could not be kept for next time."); }
      }
    });
  };

  // one action at a time; the list is read again after it, whatever the answer
  // The guards are REFS, set synchronously, not render state: two clicks handled before React re-renders (the
  // tester's synthetic burst, F2) must not both act on stale props. One action at a time, and none while a
  // destructive confirmation is open.
  const busyRef = useRef(false);
  const askRef = useRef<Ask | null>(null);
  const openAsk = (a: Ask) => { if (busyRef.current || askRef.current) return; askRef.current = a; setAsk(a); setMoving(false); };
  const closeAsk = useCallback(() => { askRef.current = null; setAsk(null); }, []);
  // `making` (+ Folder, + New document) is not destructive and may run beside an open confirmation
  const run = useCallback(async (f: () => Promise<void>, fallback: string, making = false) => {
    if (busyRef.current || (askRef.current && !making)) return;
    busyRef.current = true;
    setBusy(true); setErr("");
    try { await f(); } catch (e) { if (live.current) setErr(problem(e, fallback)); }
    finally { busyRef.current = false; if (live.current) { setBusy(false); reload(); } }
  }, [reload]);
  // Undo changes the list under any open confirmation (F3): it closes the confirmation first, so a Delete
  // forever typed for a document that Undo is taking back out of the trash can never be sent
  const undo = (f: () => Promise<void>, fallback: string) => { closeAsk(); void run(f, fallback); };
  const letGo = () => { setPicked(new Set()); setMoving(false); };

  const doArchive = (d: DocRow) => run(async () => {
    const before = slotsBefore(d.path);
    const to = await archive(d.path);
    retarget(d.path, to, d.title);
    const epoch = stateEpoch();
    letGo();
    say(`Archived "${d.title || "(untitled)"}". You can undo this here or in What's shifting.`,
      () => { if (stateEpoch() !== epoch) return; undo(async () => { const back = await unarchive(to); undoSlots(back, before); say("Undone."); }, "The archive could not be undone."); });
  }, "The document could not be archived.");
  const doTrash = (d: DocRow) => run(async () => {
    const before = slotsBefore(d.path);
    const to = await trash(d.path);
    retarget(d.path, null, d.title);
    const epoch = stateEpoch();
    letGo();
    say(`Moved "${d.title || "(untitled)"}" to the trash. You can undo this for 30 days, here or in What's shifting.`,
      () => { if (stateEpoch() !== epoch) return; undo(async () => { const back = await restore(to); undoSlots(back, before); say("Undone."); }, "The move to the trash could not be undone."); });
  }, "The document could not be moved to the trash.");
  const doUnarchive = (d: DocRow) => run(async () => {
    const to = await unarchive(d.path);
    retarget(d.path, to, d.title);
    say(`Unarchived "${d.title || "(untitled)"}".`);
  }, "The document could not be unarchived.");
  const doRestore = (d: DocRow) => run(async () => {
    await restore(d.path);
    say(`Restored "${d.title || "(untitled)"}" to Active.`);
  }, "The document could not be restored.");

  // the ticked rows, archived or trashed together: only this person's own rows are ever in the list (the server answers for the signed-in
  // person alone), each one is sent on its own, and the line says how many went and which did not
  const bulk = (rows: DocRow[], kind: "archive" | "trash") => run(async () => {
    let n = 0; const bad: string[] = [];
    const epoch = stateEpoch();
    for (const d of rows) {
      if (!(await mayWrite(epoch))) return;
      try {
        const to = kind === "archive" ? await archive(d.path) : await trash(d.path);
        retarget(d.path, kind === "archive" ? to : null, d.title); n++;
      } catch (e) { bad.push(`"${d.title || "(untitled)"}" ${problem(e, "was not " + (kind === "archive" ? "archived" : "moved to the trash") + ".")}`); }
    }
    letGo();
    if (n) say((kind === "archive" ? "Archived " : "Moved to the trash: ") + n + (n === 1 ? " document." : " documents.") + " You can undo this for 30 days, here or in What's shifting.");
    if (bad.length) setErr(bad.join(" "));
  }, kind === "archive" ? "The documents could not be archived." : "The documents could not be moved to the trash.");

  // move rows to a folder (a name relative to the person's root; "" = Unfiled; `fresh`: make it first)
  const moveRows = (rows: DocRow[], target: string, fresh: boolean) => run(async () => {
    let to = target;
    const epoch = stateEpoch();
    if (fresh) {
      if (!(await mayWrite(epoch))) return;
      const r = await createFolder(target);
      const root = data?.root ?? "";
      to = root && r.path.startsWith(root + "/") ? r.path.slice(root.length + 1) : target;
    }
    let n = 0; const bad: string[] = [];
    for (const d of rows) {
      if (d.folder === to) { bad.push(`"${d.title || "(untitled)"}" is already in that folder.`); continue; }
      if (!(await mayWrite(epoch))) return;
      try { const p = await moveDoc(d.path, to); retarget(d.path, p, d.title); n++; } catch (e) { bad.push(moveProblem(e, d.title)); }
    }
    letGo();
    if (n) say(`Moved ${n} ${n === 1 ? "document" : "documents"} to "${folderLabel(to)}"${fresh ? " (new folder)" : ""}.`);
    if (bad.length) setErr(bad.join(" "));
  }, "The documents could not be moved.");

  const confirmDelete = () => {
    const a = askRef.current;
    if (!a) return;
    closeAsk();
    void run(async () => {
      if (a.kind === "one") {
        await deleteForever(a.doc.path);
        retarget(a.doc.path, null, a.doc.title);
        say("Deleted forever: 1 document. The trail keeps one line for it.");
      } else {
        const r = await emptyTrash();
        const n = typeof r.removed === "number" ? r.removed : 0;
        say(`Deleted forever: ${n} ${n === 1 ? "document" : "documents"}. The trail keeps one line for each.` + (r.failed ? ` ${r.failed} could not be removed.` : ""));
      }
    }, "Nothing was deleted: the request did not go through.");
  };

  const kept = useKeptQuery("documents"); // the filter box: its last query and recent ones are kept for me on the server (rwr-r3-memory)
  const data = load.state === "ok" ? load.data : null;
  // a one-document confirmation whose document is no longer in the trash (moved or removed meanwhile) closes
  useEffect(() => {
    const a = askRef.current;
    if (a?.kind === "one" && data && !data.docs.some((d) => d.path === a.doc.path && d.tab === "trash")) closeAsk();
  }, [data, closeAsk]);
  const off = busy || ask !== null; // one action at a time; nothing else while a destructive confirmation is open
  const inTab = data ? data.docs.filter((d) => d.tab === tab) : [];
  const inFolder = folder === null ? inTab : inTab.filter((d) => d.folder === folder);
  const needle = kept.text.trim().toLowerCase();
  const shown = sortRows(needle === "" ? inFolder : inFolder.filter((d) => d.title.toLowerCase().includes(needle)), sort);
  const fols = data ? foldersFor(data, tab) : [];
  const trashCount = data ? data.docs.filter((d) => d.tab === "trash").length : 0;
  // a ticked path that is no longer an active row of the list (it moved, was archived, trashed or deleted) is forgotten, so it can never
  // show ticked again if the same path comes back (Undo)
  useEffect(() => {
    if (!data) return;
    const live2 = new Set(data.docs.filter((d) => d.tab === "active").map((d) => d.path));
    setPicked((p) => (p.size === 0 || [...p].every((x) => live2.has(x)) ? p : new Set([...p].filter((x) => live2.has(x)))));
  }, [data]);
  const sel = shown.filter((d) => picked.has(d.path)); // only what is on screen counts: a ticked row the filter hides is not "selected"
  // the chooser belongs to a selection: when no row is ticked any more it closes (it must not reopen with the next tick)
  useEffect(() => { if (moving && sel.length === 0) setMoving(false); }, [moving, sel.length]);
  const allOn = shown.length > 0 && sel.length === shown.length;
  const tick = (path: string) => setPicked((p) => { const n = new Set(p); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const tickAll = () => setPicked((p) => { const n = new Set(p); for (const d of shown) { if (allOn) n.delete(d.path); else n.add(d.path); } return n; });
  const folderNames = data ? foldersFor(data, "active").map((f) => f.folder) : [];
  const newOk = dest === NEW ? newName.trim() !== "" : dest !== null;
  const openMove = (rows: DocRow[]) => {
    if (off || rows.length === 0) return;
    setPicked(new Set(rows.map((d) => d.path)));
    setDest(folderNames.find((f) => rows.some((d) => d.folder !== f)) ?? folderNames[0] ?? NEW);
    setNewName(""); setMoving(true);
  };
  // dragging a row onto a folder of the panel moves it (and the other ticked rows, when the dragged one is ticked)
  const dragging = useRef<string | null>(null);
  const drop = (target: string) => {
    const path = dragging.current; dragging.current = null;
    const row = data?.docs.find((d) => d.path === path && d.tab === "active");
    if (!row || off) return;
    const rows = picked.has(row.path) ? sel : [row]; // the ticked rows that are SHOWN, the same ones "n selected" counts
    void moveRows(rows, target, false);
  };
  const ready = data !== null && sortReady;

  return (
    <section className="screen docs" data-testid="documents">
      <div className="docs-head">
        <h1>Documents</h1>
        <span className="meta">Click a title to open it. Closing a document never loses it: it stays here.</span>
        <div className="docs-make">
          <button type="button" className="btn" data-testid="new-folder" aria-expanded={making === "folder"} onClick={() => setMaking(making === "folder" ? "" : "folder")}>+ Folder</button>
          <button type="button" className="btn pri" data-testid="new-doc" aria-expanded={making === "doc"} onClick={() => setMaking(making === "doc" ? "" : "doc")}>+ New document</button>
        </div>
      </div>
      {making === "folder" && (
        <NewFolder onCancel={() => setMaking("")} busy={busy} onMake={(name) => run(async () => {
          const r = await createFolder(name);
          const root = data?.root ?? "";
          const rel = root && r.path.startsWith(root + "/") ? r.path.slice(root.length + 1) : name;
          setMaking(""); setFolder(rel); setTab("active");
          say(r.created ? `Made the folder "${rel}".` : `The folder "${rel}" is already there.`);
        }, "The folder could not be made.", true)} />
      )}
      {making === "doc" && (
        <NewDocument folder={folder ?? ""} busy={busy} onCancel={() => setMaking("")}
          onMake={(title, f) => run(async () => {
            const made = await createDocument(title, f);
            setMaking("");
            // the file is saved but its listing row was not written (207, listing.ok false): until the reconcile pass
            // lists it, its page would say "no such document" - say so here instead of opening it (review R2)
            // its address is its opaque id, read back from the state (the create answers with the path only)
            const href = made.listed ? await hrefOfPath(made.path) : null;
            if (href) navigate(href);
            else say(`Saved "${title}". It shows in your documents once the listing catches up (a minute or so).`);
          }, "The document could not be made.", true)} />
      )}
      {err && <p className="docs-err" role="alert" data-testid="docs-error">{err}</p>}

      {!ready && load.state !== "failed" && <p className="meta" role="status" data-testid="docs-loading">Loading...</p>}
      {load.state === "failed" && <p className="meta" data-testid="docs-failed">Could not load your documents. <button type="button" onClick={reload}>Try again</button></p>}
      {ready && data && (
        <div className="docs-body">
          <nav className="card docs-folders" aria-label="Folders" data-testid="folders">
            <div className="sec">Folders</div>
            <button type="button" className={"folder" + (folder === null ? " fon" : "")} aria-pressed={folder === null} onClick={() => setFolder(null)} data-testid="folder-all">
              <span>All documents</span><span className="count">{inTab.length}</span>
            </button>
            {fols.map((f) => (
              <button type="button" key={f.folder} className={"folder" + (folder === f.folder ? " fon" : "")} aria-pressed={folder === f.folder}
                onClick={() => setFolder(f.folder)} data-testid="folder"
                onDragOver={(e) => { if (dragging.current && !off) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); drop(f.folder); }}>
                <span className="folder-name">{folderLabel(f.folder)}</span><span className="count">{f.count}</span>
              </button>
            ))}
            <div className="docs-hint meta" data-testid="folders-hint">To file a document: drag a row onto a folder here, or tick rows and use <b>Move to folder…</b> above the list.</div>
          </nav>
          <div className="card docs-table">
            <div className="docs-tabs" role="group" aria-label="Show">
              {TABS.map(([t, label]) => (
                <button type="button" key={t} className={"tab" + (tab === t ? " tabon" : "")} aria-pressed={tab === t} data-testid={"tab-" + t}
                  onClick={() => { setTab(t); closeAsk(); setPicked(new Set()); setMoving(false); }}>{label}</button>
              ))}
              {tab === "trash" && trashCount > 0 && (
                <button type="button" className="btn sm danger-line docs-empty-btn" disabled={off} onClick={() => openAsk({ kind: "all", n: trashCount })} data-testid="empty-trash">Empty the trash…</button>
              )}
              {/* the artboard's box: right of the tabs, 220 px, no label, no line (Documents.dc.html) */}
              <KeptField kept={kept} ariaLabel="Filter documents" placeholder="Filter by title" className="kq-field-docs" testid="docs-filter" />
            </div>
            <div className="docs-bar" data-testid="docs-bar">
              <span className="docs-sel" data-testid="sel-line">{sel.length ? `${sel.length} selected` : "Tick documents to file or archive them"}</span>
              {tab === "active" && <>
                <button type="button" className="btn sm pri" disabled={off || sel.length === 0} onClick={() => openMove(sel)} data-testid="sel-move">Move to folder…</button>
                <button type="button" className="btn sm" disabled={off || sel.length === 0} onClick={() => void bulk(sel, "archive")} data-testid="sel-arch">Archive</button>
                <button type="button" className="btn sm" disabled={off || sel.length === 0} onClick={() => void bulk(sel, "trash")} data-testid="sel-trash">Move to trash</button>
              </>}
              <div className="docs-sort"><span className="meta">Sort by</span>
                <Radios label="Sort documents" testid="sort" value={sort} onPick={pickSort} options={SORTS.map(([key, name]) => ({ key, name }))}
                  className="sg-row" optClass={(on) => "sg" + (on ? " sgon" : "")} />
              </div>
            </div>
            {moving && tab === "active" && sel.length > 0 && (
              <div className="mvp" role="group" aria-label="Move to folder" data-testid="move-chooser">
                <strong>Move {sel.length === 1 ? "1 document" : sel.length + " documents"} to which folder?</strong>
                <Radios label="Folder" testid="dest" value={dest} onPick={(k) => setDest(k)} className="mvp-opts"
                  options={[...folderNames.map((f) => ({ key: f, name: folderLabel(f) })), { key: NEW, name: "New folder…" }]}
                  optClass={(on) => "fopt" + (on ? " foptn" : "")} />
                {dest === NEW && <input aria-label="New folder name" placeholder="Name of the new folder" value={newName} onChange={(e) => setNewName(e.target.value)} className="mvp-name"
                  autoComplete="off" data-testid="move-new-name" maxLength={80} autoFocus />}
                <div className="mvp-go">
                  <button type="button" className="btn sm pri" disabled={off || !newOk} onClick={() => void moveRows(sel, dest === NEW ? newName.trim() : dest ?? "", dest === NEW)} data-testid="move-go">Move</button>
                  <button type="button" className="btn sm" onClick={() => setMoving(false)} data-testid="move-cancel">Cancel</button>
                  <span className="meta">Folders only organise the list: nothing in the documents changes.</span>
                </div>
              </div>
            )}
            {note && (
              <div className="okline" role="status" data-testid="docs-ok">
                <span>{note.text}</span>
                {note.undo && <button type="button" className="btn sm" onClick={() => { const f = note.undo; setNote(null); f?.(); }} data-testid="docs-undo">Undo</button>}
                <Link to="/removals" className="okline-link" data-testid="docs-removals">What's shifting</Link>
                <button type="button" className="btn sm" onClick={() => setNote(null)} data-testid="docs-ok-hide">OK</button>
              </div>
            )}
            {/* keyed per confirmation: a word typed for one never carries over to another (review R1) */}
            {ask && <KeyedDeleteAsk ask={ask} onConfirm={confirmDelete} onCancel={closeAsk} />}
            {shown.length === 0
              ? <p className="empty docs-empty" data-testid="docs-empty">{needle !== "" && inFolder.length > 0 ? "No document has that in its title." : emptyText(tab, folder, data.docs.length === 0)}</p>
              : (
                // focusable so a keyboard user can scroll it sideways even when every button in it is disabled (a confirmation is open)
                <div className="docs-scroll" tabIndex={0} role="region" aria-label="Documents table" data-testid="docs-scroll">
                  <table>
                    <thead><tr>
                      <th scope="col" className="tk-col"><button type="button" className={"tk" + (allOn ? " tkon" : "")} role="checkbox" aria-checked={allOn} aria-label="Select all shown" onClick={tickAll} data-testid="select-everything">{allOn ? "✓" : ""}</button></th>
                      <th scope="col">Title</th><th scope="col">Folder</th><th scope="col">Edited</th><th scope="col">Linked to</th><th scope="col"><span className="sr-only">Actions</span></th>
                    </tr></thead>
                    <tbody>
                      {shown.map((d) => (
                        <tr key={d.path} data-testid="doc-row" data-tab={d.tab} draggable={d.tab === "active" && !off} title={d.tab === "active" ? "Drag onto a folder to move it" : undefined}
                          onDragStart={(e) => { dragging.current = d.path; try { e.dataTransfer?.setData("text/plain", "document"); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; } catch { /* a synthetic event has none */ } }}
                          onDragEnd={() => { dragging.current = null; }}>
                          <td className="tk-col"><button type="button" className={"tk" + (picked.has(d.path) ? " tkon" : "")} role="checkbox" aria-checked={picked.has(d.path)} aria-label={`Select ${d.title || "(untitled)"}`} onClick={() => tick(d.path)} data-testid="tick">{picked.has(d.path) ? "✓" : ""}</button></td>
                          <td>{d.tab === "trash"
                            ? <span className="ttl-off" data-testid="doc-title">{d.title || "(untitled)"}</span>
                            : <Link to={docHref(d.ref)} className="ttl" data-testid="doc-title">{d.title || "(untitled)"}</Link>}</td>
                          <td className="meta">{folderLabel(d.folder)}</td>
                          <td className="meta" data-testid="doc-when">{d.tab === "trash" ? [ago(d.updated) && "trashed " + ago(d.updated), goesText(d.updated)].filter(Boolean).join(" · ") : ago(d.updated)}</td>
                          <td className="meta">{linkedText(d.links)}</td>
                          <td className="docs-acts">
                            {d.tab === "active" && <>
                              <button type="button" className="btn sm" disabled={off} onClick={() => openMove([d])} title="Choose a folder for this document" data-testid="act-move">Move…<span className="sr-only"> {d.title}</span></button>
                              <button type="button" className="btn sm" disabled={off} onClick={() => doArchive(d)} title="You can undo this" data-testid="act-archive">Archive<span className="sr-only"> {d.title}</span></button>
                              <button type="button" className="btn sm quiet" disabled={off} onClick={() => doTrash(d)} title="You can undo this" data-testid="act-trash">Move to trash<span className="sr-only"> {d.title}</span></button>
                            </>}
                            {d.tab === "archived" && <button type="button" className="btn sm" disabled={off} onClick={() => doUnarchive(d)} data-testid="act-unarchive">Unarchive<span className="sr-only"> {d.title}</span></button>}
                            {d.tab === "trash" && <>
                              <button type="button" className="btn sm" disabled={off} onClick={() => doRestore(d)} data-testid="act-restore">Restore<span className="sr-only"> {d.title}</span></button>
                              <button type="button" className="btn sm danger-line" disabled={off} onClick={() => openAsk({ kind: "one", doc: d })} data-testid="act-delete">Delete forever…<span className="sr-only"> {d.title}</span></button>
                            </>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            <div className="docs-foot">
              <span className="meta">{FOOT[tab]}{data.capped ? ` Showing your newest ${LIST_LIMIT} documents.` : ""}</span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

// Undo of an archive or a trash move: the document is back at `back`; the slots that pointed at it before do again.
function undoSlots(back: string, before: ReturnType<typeof slotsBefore>) {
  if (before.locked) setLockedDocument({ id: back, title: before.locked.title, ref: before.locked.ref });
  if (before.last) setLastDocument({ id: back, title: before.last.title, ref: before.last.ref });
}

function emptyText(tab: Tab, folder: string | null, none: boolean): string {
  if (none) return "You have no documents yet. + New document makes one.";
  const where = folder === null ? "" : ` in ${folderLabel(folder)}`;
  return tab === "active" ? `No active documents${where}.` : tab === "archived" ? `No archived documents${where}.` : `The trash is empty${where}.`;
}

// The confirmation, keyed by what it confirms: a different target is a NEW TypedConfirm, so a word typed for one
// confirmation never arms another (review R1). Exported so a test can switch the target directly: the UI's own
// guards make a switch unreachable, which is why the key needs its own test (tester F1).
export const askKey = (a: Ask) => (a.kind === "one" ? "one\u0000" + a.doc.path : "all");
export function KeyedDeleteAsk(p: { ask: Ask; onConfirm: () => void; onCancel: () => void }) {
  return <DeleteAsk key={askKey(p.ask)} {...p} />;
}

// Delete forever (one) and Empty the trash (all): what goes and what stays, then the typed word.
function DeleteAsk({ ask, onConfirm, onCancel }: { ask: Ask; onConfirm: () => void; onCancel: () => void }) {
  const id = useId();
  const one = ask.kind === "one";
  const n = one ? 1 : ask.n;
  const q = one ? `Delete "${ask.doc.title || "(untitled)"}" forever?` : `Empty the trash: delete ${n} ${n === 1 ? "document" : "documents"} forever?`;
  return (
    <section className="docs-warn" aria-labelledby={id} data-testid="delete-ask">
      <h2 id={id}>{q}</h2>
      <p>This cannot be undone. Check what goes and what stays first.</p>
      <dl className="lostbox" data-testid="lost-stays">
        <dt>Lost</dt>
        <dd data-testid="lost">{one ? "the document's text and every saved version of it, and its links to sources and ideas." : "their text and every saved version of them, and their links to sources and ideas."}</dd>
        <dt>Stays</dt>
        <dd data-testid="stays">{`the sources and claims ${one ? "it" : "they"} cited stay in the Library; one line per document stays in Removals and trail saying it was deleted (never its text).`}</dd>
      </dl>
      <TypedConfirm word={DELETE_WORD} prompt={one ? "Type the word to delete this document forever." : "Type the word to empty your trash. Only your own trash is emptied."}
        confirmLabel={one ? "Delete forever" : `Delete ${n} forever`} onConfirm={onConfirm} onCancel={onCancel} cancelLabel="Keep them" />
    </section>
  );
}

function NewFolder({ onMake, onCancel, busy }: { onMake: (name: string) => void; onCancel: () => void; busy: boolean }) {
  const [name, setName] = useState("");
  const id = useId();
  const ok = name.trim() !== "";
  return (
    <form className="card docs-form" data-testid="folder-form" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onMake(name.trim()); }}>
      <label htmlFor={id}>Folder name</label>
      <input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" data-testid="folder-name" autoFocus />
      <div className="typed-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!ok || busy} data-testid="folder-ok">Make the folder</button>
      </div>
    </form>
  );
}

// The new document goes into the folder selected on the left (All documents = Unfiled): the folder list is the
// one place a folder is chosen (no second list control here - the picker owns list UI, rwr-picker-r2's guard).
function NewDocument({ folder, onMake, onCancel, busy }:
  { folder: string; onMake: (title: string, folder: string) => void; onCancel: () => void; busy: boolean }) {
  const [title, setTitle] = useState("");
  const id = useId();
  const ok = title.trim() !== "";
  return (
    <form className="card docs-form" data-testid="doc-form" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onMake(title.trim(), folder); }}>
      <label htmlFor={id + "t"}>Title</label>
      <input id={id + "t"} value={title} onChange={(e) => setTitle(e.target.value)} autoComplete="off" data-testid="doc-name" autoFocus />
      <p className="meta" data-testid="doc-folder">In the folder: {folderLabel(folder)}. Pick another folder on the left first to put it there.</p>
      <div className="typed-actions">
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" disabled={!ok || busy} data-testid="doc-ok">Make the document</button>
      </div>
    </form>
  );
}
