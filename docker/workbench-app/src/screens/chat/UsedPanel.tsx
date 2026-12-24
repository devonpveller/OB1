// "Used in this chat" (rwr-chat-used-panel; canvas Chat.dc.html): the side panel that says what a chat's answers relied on and lets a person
// tick sources and claims and act on exactly the ticked rows: Add to references, Add to Coverage, Save for reading, Flag it. It replaces the
// per-citation and per-answer buttons of the old chat.
//
// The rules this keeps (each has a test):
//  - nothing is ticked for the person; a tick belongs to the ITEM (its key), never to a row number, so a new answer, a re-order or a filter
//    cannot move it, and switching to another chat (a new panel) drops every tick;
//  - the four buttons act on the ticked rows only; with nothing ticked they are off and the hint says why (aria-disabled, so a keyboard
//    person still lands on them and hears the reason);
//  - a button that starts a write locks every button from the first press until the answer, on every path (a ref, not just state);
//  - the rows are written ONE AT A TIME and the page's epoch and the signed-in person are checked before EACH write (used-data runBatch);
//  - some rows may succeed and some fail: the panel says which, un-ticks the ones that went through, keeps the failed ones ticked, and Retry
//    sends only the failed ones: a row that went through is never written a second time (the page remembers it; for a flag the person's own open flags are read first,
//    and the server keeps one open flag per person and item);
//  - the words are the app's own: no server text, no title in a failure, nothing kept in the browser, nothing in the page title or address;
//  - a private or held source is named by state and has no tick and no Flag: nothing of it can be added, saved or flagged from here;
//  - the lists scroll inside the panel and the action bar stays above them; on a narrow screen the panel can be folded away so it never traps
//    the reply box; it does not rebuild while an answer is being asked (rows only change when an answer has arrived).
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getLockedDocument, subscribeState } from "../../lib/state";
import { signedState } from "../document-editor/editor-data";
import { searchMyDocuments } from "../library/library-data";
import { FailureCard } from "../../components/failure";
import type { DocFact, Entry, Room } from "./chat-data";
import {
  flagOnce, GUARD_TIMEOUT, readClaimsBatch, readFlagSnapshot, readFlaggedForDisplay, runBatch, within, writeCoverage, writeRefs, writeSave,
  type Action, type Guard, type Why,
} from "./used-data";
import {
  ACTION_WORD, askOk, CERTAINTY, askQuestion, ASK_FAILED, ASK_LOADING, ASK_NONE, cameIn, cardFor, CHECKING_SOURCES, claimsEmpty, CLAIMS_CARD, COUNT_LINE, docName, DOC_SEARCH_CAP, docShown, EMPTY_CLAIMS, EMPTY_SOURCES, FLAG_WORD, flagLabel, FOOT, hintFor, IDEA_DOC_CARD,
  noteFor, progressLine, READING_CLAIMS, rowLine, STATES_CARD, tickLabel, type Last as SayLast, type Placed,
} from "./used-say";
import { claimRows, keepTicks, sharedSourceIds, sourceRows, type ClaimsRead, type StateOf, type UsedRow } from "./used-model";

type Doc = { path: string; title: string };
type Last = SayLast & { target: Doc | null; keys: string[] };

function CheckBox({ on, label, disabled, onToggle, id }: { on: boolean; label: string; disabled?: boolean; onToggle: () => void; id: string }) {
  return (
    <button type="button" role="checkbox" id={id} className={"used-cb" + (on ? " on" : "")} aria-checked={on} aria-label={label} aria-disabled={disabled ? true : undefined}
      data-testid="used-tick" onClick={() => { if (!disabled) onToggle(); }}>{on ? "✓" : ""}</button>
  );
}

export const rowDomId = (key: string) => "used-" + key.replace(/[^A-Za-z0-9_-]/g, "_");

export function UsedPanel({ room, entries, subject, titleOf, doc, onVanished, retryIdeaDoc, stateOf, retryStates, stale }: { room: Room; entries: Entry[]; subject: string; titleOf: Record<string, string | null>; doc: DocFact; onVanished: () => void; retryIdeaDoc: () => void; stateOf: StateOf; retryStates: () => void; stale: () => boolean }) {
  const uid = useId();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [claims, setClaims] = useState<ReadonlyMap<string, ClaimsRead>>(() => new Map());
  const [reading, setReading] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const stopRef = useRef(false);
  const [stopping, setStopping] = useState(false); // Stop was pressed: shown at once, before the request in hand answers
  const [runFrom, setRunFrom] = useState<"ticks" | "row">("ticks");
  const stopEl = useRef<HTMLButtonElement | null>(null);
  const noteEl = useRef<HTMLDivElement | null>(null);
  const [noteFocus, setNoteFocus] = useState(0); // the pressed Stop had the focus and went away: the result note takes it
  const busyRef = useRef<Action | null>(null);
  const [placed, setPlaced] = useState<Map<string, Placed>>(() => new Map());
  const [note, setNote] = useState("");
  const [lasts, setLasts] = useState<Last[]>([]);
  const [askRef, setAskRef] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [docs, setDocs] = useState<Doc[] | "failed" | null>(null);
  const [open, setOpen] = useState(true);
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set());
  // focus after Retry: when a card (and the button that had the focus) goes away, focus goes to the card's own control (data-return), never to the page body
  const returnTo = useRef<string | null>(null);
  const panelEl = useRef<HTMLElement | null>(null);
  useEffect(() => { const clear = () => { returnTo.current = null; }; document.addEventListener("pointerdown", clear, true); return () => document.removeEventListener("pointerdown", clear, true); }, []);
  useEffect(() => { const ret = returnTo.current; if (!ret) return; const a = document.activeElement; if (!a || a === document.body) { panelEl.current?.querySelector<HTMLElement>(`[data-testid="${ret}"]`)?.focus(); returnTo.current = null; } });
  const manualPick = useRef(false);
  const lastAction = useRef<Action | null>(null);
  const barEls = useRef<Partial<Record<Action, HTMLButtonElement | null>>>({});
  const askSearchEl = useRef<HTMLInputElement | null>(null);
  const [focusReq, setFocusReq] = useState<{ a: Action; n: number } | null>(null);
  const doneRef = useRef<Set<string>>(new Set()); // rows that went through, for references, Coverage and Save (a flag has no memory here: flagOnce asks the server)
  const inflight = useRef<Set<string>>(new Set());
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);

  // ── the rows ──
  const sources = useMemo(() => sourceRows(entries, titleOf, stateOf), [entries, titleOf, stateOf]);
  const claimList = useMemo(() => claimRows(entries, claims), [entries, claims]);
  const all = useMemo(() => [...sources, ...claimList], [sources, claimList]);
  const live = useMemo(() => keepTicks(ticked, all), [ticked, all]);
  const tickedRows = all.filter((r) => live.has(r.key));
  const nT = tickedRows.length, nClaims = tickedRows.filter((r) => r.kind === "claim").length;

  // the claims placed in the cited passages: read once per cited shared source, a few at a time, and shown when the whole batch is in
  // (the panel changes once per answer, never row by row, and never while the answer is still being asked)
  // only a source whose state is known to be active has its claims read: a hidden, cut-loose or erased one is named by state and nothing of it is read
  const ids = useMemo(() => sharedSourceIds(entries).filter((id) => stateOf[id.toLowerCase()] === "active"), [entries, stateOf]);
  const unknownStates = sharedSourceIds(entries).filter((id) => stateOf[id.toLowerCase()] === "unknown");
  const statesPending = sharedSourceIds(entries).filter((id) => { const st = stateOf[id.toLowerCase()]; return st === undefined || st === "checking"; });
  useEffect(() => {
    const need = ids.filter((id) => !claims.has(id.toLowerCase()) && !inflight.current.has(id.toLowerCase()));
    if (!need.length) return;
    need.forEach((id) => inflight.current.add(id.toLowerCase()));
    setReading((n) => n + 1);
    void readClaimsBatch(need, stale).then((m) => {
      need.forEach((id) => inflight.current.delete(id.toLowerCase()));
      if (stale()) return;
      setClaims((prev) => new Map([...prev, ...m]));
      setReading((n) => n - 1);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(","), retryTick]);
  const failedReads = ids.filter((id) => claims.get(id.toLowerCase())?.state === "failed");
  const emptyClaims = claimsEmpty({ nClaims: claimList.length, reading, unread: ids.filter((id) => !claims.has(id.toLowerCase())).length, failedReads: failedReads.length, statesPending: statesPending.length, statesUnknown: unknownStates.length });
  const retryReads = async () => {
    setClaims((prev) => { const m = new Map(prev); for (const id of failedReads) m.delete(id.toLowerCase()); return m; });
    setRetryTick((n) => n + 1);
  };

  // what the person has already flagged (from this visit or an earlier one): read once here, and again before a retry. The page's memory of its own
  // writes goes with the panel; the server's list does not.
  // For the rows' labels only (a write never uses this: flagOnce reads for itself): what the person has flagged already, from this visit or an earlier one.
  const seedFlags = (f: Set<string>) => setFlagged((cur) => new Set([...cur, ...f]));
  useEffect(() => { void readFlaggedForDisplay(guard).then((f) => { if (f && !stale()) seedFlags(f); }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // keyboard: focus goes somewhere sensible after the question, Cancel and the note's OK
  useEffect(() => { if (noteFocus) noteEl.current?.focus(); }, [noteFocus]);
  useEffect(() => { if (focusReq) { barEls.current[focusReq.a]?.focus(); setFocusReq(null); } }, [focusReq]);
  useEffect(() => { if (askRef) askSearchEl.current?.focus(); }, [askRef]);
  // the lock changes while the question is open: unless the person picked a document themselves, the selection follows the lock, so the sentence and the choice agree
  useEffect(() => { if (askRef && !manualPick.current) setChosen(locked?.id ?? null); }, [locked?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // where each action goes (the artboard: a document chat is bound to its document; an idea's goes to the idea's document; a library chat
  // asks, with the locked one chosen for the person; a run, choice or source chat asks and has no Coverage)
  const present: Doc | null = doc.kind === "present" ? { path: doc.path, title: doc.title } : null; // the document this chat is bound to (a document chat) or the idea's document
  const blocked = doc.kind === "gone"; // the document or idea this chat is bound to is gone: nothing goes to it, and nothing goes to another document from here
  const refsTarget: Doc | null = present;
  const lockedDoc: Doc | null = locked ? { path: locked.id, title: locked.title } : null;
  const covTarget: Doc | null = present ?? (room.kind === "library" ? lockedDoc : null);
  const refsWaiting = doc.kind === "loading";

  // ── the hint and which buttons are on ──
  const off = {
    refs: nT === 0 || refsWaiting || blocked, coverage: nClaims === 0 || !covTarget, save: nT === 0, flag: nT === 0,
  } satisfies Record<Action, boolean>;
  const hint = hintFor({ nTicked: nT, nClaims, roomKind: room.kind, doc, hasCoverageTarget: !!covTarget });

  // ── the guard and the one write path ──
  const guard: Guard = async () => {
    if (stale()) return "stale";
    const st = await within(signedState(subject), "unknown" as const, GUARD_TIMEOUT.ms);
    if (stale()) return "stale";
    return st === "same" ? "ok" : st === "other" ? "changed" : st === "out" ? "signed-out" : "unknown";
  };
  const fromOf = (r: UsedRow): { kind: "document" | "source"; ref: string } => (room.kind === "document" && present ? { kind: "document", ref: present.path } : { kind: "source", ref: r.sourceId });

  // rows whose answer was lost, by action, target and row. They outlive the cards: only an answer about that very row settles it
  const unsettled = useRef(new Set<string>());
  const run = async (action: Action, rows: UsedRow[], target: Doc | null, from: "ticks" | "row" = "ticks"): Promise<void> => {
    if (busyRef.current || rows.length === 0) return; // locked from the first press (a ref: two presses in one tick cannot both start)
    busyRef.current = action; lastAction.current = action; stopRef.current = false; setStopping(false); setRunFrom(from); setProgress(null); setBusy(action); setNote("");
    const snap = action === "flag" ? await readFlagSnapshot(rows, guard) : undefined; // once per kind of row, right before the batch
    const write = (r: UsedRow) => action === "refs" ? writeRefs(target!.path, r) : action === "coverage" ? writeCoverage(target!.path, r) : action === "save" ? writeSave(r) : flagOnce(r, fromOf(r), snap!);
    const tag = action === "refs" ? "refs|" + target!.path : action === "coverage" ? "cov|" + target!.path : action;
    const res = await runBatch(rows, write, guard, action === "flag" ? new Set<string>() : doneRef.current, tag, { onProgress: (n, total) => setProgress({ n, total }), stop: () => stopRef.current }); // flags: the server's own list decides, not a memory here
    const hadStop = !!stopEl.current && document.activeElement === stopEl.current;
    busyRef.current = null; setBusy(null); setProgress(null); setStopping(false);
    if (hadStop) setNoteFocus((n) => n + 1);
    if (res.stale) return; // the person changed or the chat was left: nothing is shown from this run (the panel is dropped)
    let done = 0, already = 0, notStarted = 0, unknown = 0;
    const fails = new Map<Why, string[]>();
    const nextPlaced = new Map(placed);
    const okKeys = new Set<string>();
    for (const r of rows) {
      let x = res.rows.get(r.key);
      if (!x) continue;
      const slot = tag + "|" + r.key;
      if (unsettled.current.has(slot) && x.state !== "done" && x.state !== "already" && x.why && CERTAINTY[x.why] === "not-sent") x = { state: "failed", why: "maybe" }; // nothing was answered about this row (Stop, a read that failed, a change of person ...): it is still not known
      if (x.why === "maybe") unsettled.current.add(slot); else if (x.state === "done" || x.state === "already" || (x.why && CERTAINTY[x.why] === "refused")) unsettled.current.delete(slot);
      nextPlaced.set(r.key, { action, state: x.state, why: x.why });
      if (x.state === "done") { done++; okKeys.add(r.key); } else if (x.state === "already") { already++; okKeys.add(r.key); }
      else if (x.why === "stopped") notStarted++;
      else if (x.why === "maybe") { unknown++; fails.set("maybe", [...(fails.get("maybe") ?? []), r.key]); }
      else if (x.why) fails.set(x.why, [...(fails.get(x.why) ?? []), r.key]);
    }
    setPlaced(nextPlaced);
    setTicked((t) => { const n = new Set(t); okKeys.forEach((k) => n.delete(k)); return n; });
    if (action === "flag") setFlagged((f) => { const n = new Set(f); for (const k of okKeys) n.add(k); return n; });
    setNote(noteFor({ action, done, already, notStarted, unknown, total: rows.length, from, target }));
    const bound = !!target && target.path === present?.path;
    if (bound && fails.has("no-document")) onVanished(); // a bound document that answers "not there" is gone for this chat: no other document is offered
    setLasts(() => [...fails.entries()].map(([why, keys]) => ({ action, target, keys, why, bound, idea: room.kind === "idea", from, partial: done + already > 0 })));
  };

  const keysToRows = (keys: string[]) => all.filter((r) => keys.includes(r.key));
  const press = (action: Action) => {
    if (busyRef.current || off[action]) return;
    const rows = action === "coverage" ? tickedRows.filter((r) => r.kind === "claim") : tickedRows;
    if (action === "refs") {
      if (refsTarget) { void run("refs", rows, refsTarget); return; }
      manualPick.current = false; setAskRef(true); setQ(""); setChosen(lockedDoc?.path ?? null); return; // asks which document BEFORE anything is sent
    }
    void run(action, rows, action === "coverage" ? covTarget : null);
  };
  const flagOne = (r: UsedRow) => { if (!busyRef.current && !flagged.has(r.key)) void run("flag", [r], null, "row"); };
  const retry = (l: Last) => run(l.action, keysToRows(l.keys), l.target, l.from);

  // ── the document question ──
  useEffect(() => {
    if (!askRef) return;
    let on = true;
    const t = setTimeout(() => {
      searchMyDocuments(q, new AbortController().signal).then(
        (r) => { if (on && !stale()) setDocs(r.map((d) => ({ path: d.id, title: d.title }))); },
        () => { if (on && !stale()) setDocs("failed"); },
      );
    }, q ? 250 : 0);
    return () => { on = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askRef, q]);
  const choices: Doc[] = (() => {
    const list = Array.isArray(docs) ? docs : [];
    const head = lockedDoc && (!q || lockedDoc.title.toLowerCase().includes(q.trim().toLowerCase())) ? [lockedDoc] : [];
    return [...head, ...list.filter((d) => !head.some((h) => h.path === d.path))];
  })();
  const SHOWN = 8;
  const pickedDoc = choices.find((d) => d.path === chosen) ?? (chosen && lockedDoc?.path === chosen ? lockedDoc : null);

  const toggle = (k: string) => { setNote(""); setTicked((t) => { const n = new Set(t); if (n.has(k)) n.delete(k); else n.add(k); return n; }); };
  const rowView = (r: UsedRow) => {
    const p = placed.get(r.key);
    return (
      <li key={r.key} className="used-row" data-testid="used-row" data-key={r.key} data-kind={r.kind} data-private={r.priv ? "true" : undefined}>
        <CheckBox id={rowDomId(r.key)} on={live.has(r.key)} disabled={r.priv} label={tickLabel(r.title, r.noTick, r.priv)} onToggle={() => toggle(r.key)} />
        <span className="used-main">
          <span data-testid="used-title">{r.title}</span>
          <span className="meta used-came" data-testid="used-came">came up in {cameIn(r.answer, r.n)}</span>
          {r.note && <span className="meta">{r.note}</span>}
          {p && (() => { const l = rowLine(p); return <span className={l.tone === "err" ? "used-line err" : "used-line meta"} data-testid="used-row-line">{l.text}</span>; })()}
        </span>
        {!r.priv && <button type="button" className="fl used-flag" data-testid="used-flag" aria-disabled={busy !== null || flagged.has(r.key) ? true : undefined}
          aria-label={flagLabel(r.title, flagged.has(r.key))} onClick={() => flagOne(r)}>{FLAG_WORD(flagged.has(r.key))}</button>}
      </li>
    );
  };

  const bar: { a: Action; cls: string; id: string }[] = [
    { a: "refs", cls: "btn sm amb", id: "act-refs" }, { a: "coverage", cls: "btn sm amb", id: "act-coverage" },
    { a: "save", cls: "btn sm", id: "act-save" }, { a: "flag", cls: "btn sm", id: "act-flag" },
  ];
  // the card's props are built as an object (what, noFixLine and next come from the literal tables above), so no variable sits in a what= attribute
  const failCards = lasts.map((l) => <div key={l.action + l.why} data-return={"act-" + l.action}><FailureCard {...cardFor(l, () => retry(l))} /></div>);
  return (
    <section ref={panelEl} onFocusCapture={(e) => { const w = (e.target as HTMLElement).closest("[data-return]"); returnTo.current = w ? w.getAttribute("data-return") : null; }} className={"card used" + (open ? "" : " used-collapsed")} aria-label="Used in this chat" data-testid="used" data-busy={busy ?? undefined}>
      <div className="used-head">
        <span className="used-title-h">Used in this chat</span>
        <span className="meta used-count" data-testid="used-count">{COUNT_LINE(nT)}</span>
        <button type="button" className="fl used-toggle" data-testid="used-toggle" aria-expanded={open} aria-controls={uid + "-body"} onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"}</button>
      </div>
      <div className="used-body" id={uid + "-body"}>
        <div className="used-bar" role="group" aria-label="What to do with the ticked rows" data-testid="used-bar">
          {bar.map((b) => (
            <button key={b.a} ref={(el) => { barEls.current[b.a] = el; }} type="button" className={b.cls} data-testid={b.id} aria-disabled={off[b.a] || busy !== null ? true : undefined} aria-describedby={uid + "-hint"}
              onClick={() => press(b.a)}>{ACTION_WORD[b.a]}</button>
          ))}
        </div>
        <span className="meta used-hint" id={uid + "-hint"} data-testid="used-hint">{busy ? progressLine(busy, progress?.n ?? 0, progress?.total ?? 0, { from: runFrom, stopping }) : hint}</span>
        {busy && <button ref={stopEl} type="button" className="fl used-stop" data-testid="used-stop" aria-disabled={stopping ? true : undefined} onClick={() => { stopRef.current = true; setStopping(true); }}>Stop</button>}
        <div className="used-scroll" data-testid="used-scroll">
        {askRef && nT > 0 && (
          <div className="used-ask" role="group" aria-labelledby={uid + "-askq"} data-testid="used-ask">
            <span className="meta used-ask-q" id={uid + "-askq"}>{askQuestion(!!lockedDoc && chosen === lockedDoc.path)}</span>
            <input ref={askSearchEl} type="search" className="used-search" data-testid="used-ask-search" aria-label="Search your documents" placeholder="Search your documents" value={q} onChange={(e) => setQ(e.target.value)} />
            <div role="radiogroup" aria-label="Which document" className="used-radios" data-testid="used-radios">
              {docs === null && <span className="meta" role="status">{ASK_LOADING}</span>}
              {docs === "failed" && <span className="err" role="alert">{ASK_FAILED}</span>}
              {choices.slice(0, SHOWN).map((d) => (
                <label key={d.path} className="used-radio" data-testid="used-doc">
                  <input type="radio" name={uid + "-doc"} checked={chosen === d.path} onChange={() => { manualPick.current = true; setChosen(d.path); }} />
                  <span className="used-doc-name">{docName(d.title, lockedDoc?.path === d.path)}</span>
                </label>
              ))}
              {Array.isArray(docs) && choices.length === 0 && <span className="meta">{ASK_NONE}</span>}
              {choices.length > SHOWN && <span className="meta">{docShown(SHOWN, choices.length, Array.isArray(docs) && docs.length >= DOC_SEARCH_CAP)}</span>}
            </div>
            <div className="used-ask-actions">
              <button type="button" className="btn sm pri" data-testid="used-ask-ok" aria-disabled={!pickedDoc || busy !== null ? true : undefined}
                onClick={() => { if (pickedDoc && !busyRef.current) { setAskRef(false); setFocusReq({ a: "refs", n: Date.now() }); void run("refs", tickedRows, pickedDoc); } }}>{askOk(pickedDoc?.title ?? null)}</button>
              <button type="button" className="btn sm" data-testid="used-ask-cancel" onClick={() => { setAskRef(false); setFocusReq({ a: "refs", n: Date.now() }); }}>Cancel</button>
            </div>
          </div>
        )}
        <div role="status" aria-live="polite" className="used-live">
          {note && (
            <div className="used-note" data-testid="used-note" ref={noteEl} tabIndex={-1}><span>{note}</span><button type="button" className="fl" data-testid="used-note-ok" onClick={() => { setNote(""); setFocusReq({ a: lastAction.current ?? "save", n: Date.now() }); }}>OK</button></div>
          )}
        </div>
        {failCards}
        {doc.kind === "unreadable" && nT > 0 && (
          <div data-return="act-refs"><FailureCard fixable={false} {...IDEA_DOC_CARD} testid="used-idea-failure" onRetry={async () => retryIdeaDoc()} /></div>
        )}
        <div className="used-lists" data-testid="used-lists" tabIndex={-1}>
          <span className="lab">Sources {"·"} <span data-testid="used-n-sources">{sources.length}</span></span>
          <ul className="plain used-ul" data-testid="used-sources" aria-label="Sources used">{sources.map(rowView)}</ul>
          {sources.length === 0 && <span className="meta used-empty" data-testid="used-no-sources">{EMPTY_SOURCES}</span>}
          <span className="lab used-lab-2">Claims {"·"} <span data-testid="used-n-claims">{claimList.length}</span></span>
          <ul className="plain used-ul" data-testid="used-claims" aria-label="Claims used">{claimList.map(rowView)}</ul>
          {emptyClaims === "none" && <span className="meta used-empty" data-testid="used-no-claims">{EMPTY_CLAIMS}</span>}
          {emptyClaims === "checking" && <span className="meta used-empty" role="status" data-testid="used-checking">{CHECKING_SOURCES}</span>}
          {reading > 0 && <span className="meta used-empty" role="status" data-testid="used-reading">{READING_CLAIMS}</span>}
          {failedReads.length > 0 && reading === 0 && (
            <div data-return="used-lists"><FailureCard fixable={false} {...CLAIMS_CARD} testid="used-claims-failure" onRetry={retryReads} /></div>
          )}
        </div>
        {unknownStates.length > 0 && (
          <div data-return="used-lists"><FailureCard fixable={false} {...STATES_CARD} testid="used-states-failure" onRetry={async () => retryStates()} /></div>
        )}
        </div>
        <span className="meta used-foot">{FOOT}</span>
      </div>
    </section>
  );
}
