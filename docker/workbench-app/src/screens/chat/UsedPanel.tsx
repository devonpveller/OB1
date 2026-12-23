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
//    sends only the failed ones: a row that went through is never written a second time (the page remembers it; a flag has no dedupe on the server);
//  - the words are the app's own: no server text, no title in a failure, nothing kept in the browser, nothing in the page title or address;
//  - a private or held source is named by state and has no tick and no Flag: nothing of it can be added, saved or flagged from here;
//  - the lists scroll inside the panel and the action bar stays above them; on a narrow screen the panel can be folded away so it never traps
//    the reply box; it does not rebuild while an answer is being asked (rows only change when an answer has arrived).
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getLockedDocument, subscribeState } from "../../lib/state";
import { signedState } from "../document-editor/editor-data";
import { searchMyDocuments } from "../library/library-data";
import { FailureCard, words, wordsTable } from "../../components/failure";
import type { FailureCardProps } from "../../components/failure";
import type { Entry, Room } from "./chat-data";
import {
  ACTION_WORD, flagOnce, readClaimsBatch, readFlagSnapshot, readFlaggedForDisplay, runBatch, writeCoverage, writeRefs, writeSave,
  type Action, type Guard, type RowResult, type Why,
} from "./used-data";
import { came, claimRows, keepTicks, sharedSourceIds, sourceRows, type ClaimsRead, type StateOf, type UsedRow } from "./used-model";

type Doc = { path: string; title: string };
type Placed = { action: Action; state: RowResult["state"]; why?: Why };
type Last = { action: Action; target: Doc | null; keys: string[]; why: Why; bound: boolean };

const ROW_WHY: Record<Why, string> = {
  gone: "it is no longer available", full: "that list is full", "no-document": "that document is not available", refused: "it was not accepted",
  failed: "it could not be sent just now", maybe: "the answer was lost, so it is not known whether it was saved", "too-long": "this claim is longer than the 2,000 characters Coverage takes: nothing was sent", "flags-unread": "your own flags could not be read first, so nothing was sent", "flags-timeout": "your own flags did not answer within 12 seconds, so nothing was sent", stopped: "not started: you pressed Stop", forbidden: "the server said you may not do this", "flags-incomplete": "you have more open flags of this kind than the page can read, so nothing was sent", "not-claim": "only claims go to Coverage", changed: "not sent: the person signed in changed",
  "signed-out": "not sent: you are signed out", unknown: "not sent: could not tell who is signed in",
};
const ALREADY_WORD: Record<Action, string> = { refs: "already there", coverage: "already on its list", save: "already saved for reading", flag: "already flagged" };
const BUSY_WORD: Record<Action, string> = { refs: "Adding", coverage: "Adding", save: "Saving", flag: "Flagging" };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// What happened (the app's sentences, one literal per action and cause: the card refuses anything else)
const WHAT = wordsTable({
  "refs:failed": words("Some of the ticked items were not added to the references: the server did not take them just now."),
  "coverage:failed": words("Some of the ticked claims were not added to Coverage: the server did not take them just now."),
  "save:failed": words("Some of the ticked items were not saved for reading: the server did not take them just now."),
  "flag:failed": words("Some of the ticked items were not flagged: the server did not take them just now."),
  "flag:maybe": words("Some of the ticked items may or may not have been flagged: the answer did not come back."),
  "coverage:too-long": words("Some of the ticked claims are longer than the 2,000 characters Coverage takes, so they were not sent."),
  "flag:forbidden": words("Some of the ticked items were not flagged: the server said you may not do this."),
  "coverage:forbidden": words("Some of the ticked claims were not added to Coverage: the server said you may not do this."),
  "flag:flags-timeout": words("Some of the ticked items were not flagged: your own flags did not answer within 12 seconds, so a second flag could not be told from the first."),
  "flag:flags-unread": words("Some of the ticked items were not flagged: your own flags could not be read first, so a second flag could not be told from the first."),
  "flag:flags-incomplete": words("Some of the ticked items were not flagged: you have more open flags of this kind than the page can read (the newest 500), so it cannot tell whether they are already flagged."),
  "refs:no-document-bound": words("This chat's document is no longer available, so the ticked items were not added to it. Nothing is sent to another document."),
  "coverage:no-document-bound": words("This chat's document is no longer available, so the ticked claims were not added to its Coverage. Nothing is sent to another document."),
  "refs:gone": words("Some of the ticked items are no longer available, so they were not added to the references."),
  "coverage:gone": words("Some of the ticked claims are no longer available, so they were not added to Coverage."),
  "save:gone": words("Some of the ticked items are no longer available, so they were not saved for reading."),
  "flag:gone": words("Some of the ticked items are no longer available, so they were not flagged."),
  "refs:full": words("That document's to-place list is full, so some of the ticked items were not added."),
  "save:full": words("Your Saved list is full, so some of the ticked items were not saved. Nothing was removed to make room."),
  "refs:no-document": words("That document is not available, so the ticked items were not added to its references."),
  "coverage:no-document": words("That document is not available, so the ticked claims were not added to its Coverage."),
  "coverage:refused": words("Some of the ticked claims were not accepted by Coverage."),
  "flag:refused": words("Some of the ticked items were not accepted as flags."),
  "refs:refused": words("Some of the ticked items were not accepted as references."),
  "save:refused": words("Some of the ticked items were not accepted."),
  "refs:changed": words("The rest were not added: the person signed in changed."),
  "coverage:changed": words("The rest were not added to Coverage: the person signed in changed."),
  "save:changed": words("The rest were not saved: the person signed in changed."),
  "flag:changed": words("The rest were not flagged: the person signed in changed."),
  "refs:signed-out": words("The rest were not added: you are signed out."),
  "coverage:signed-out": words("The rest were not added to Coverage: you are signed out."),
  "save:signed-out": words("The rest were not saved: you are signed out."),
  "flag:signed-out": words("The rest were not flagged: you are signed out."),
  "refs:unknown": words("The rest were not added: the app could not tell who is signed in."),
  "coverage:unknown": words("The rest were not added to Coverage: the app could not tell who is signed in."),
  "save:unknown": words("The rest were not saved: the app could not tell who is signed in."),
  "flag:unknown": words("The rest were not flagged: the app could not tell who is signed in."),
}, words("Some of the ticked items were not handled."));
const NO_FIX = wordsTable({
  failed: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
  maybe: words("No. It is not something in your settings: the connection dropped or the server was busy, and the server may have saved the flag."),
  "too-long": words("No. Coverage takes shorter texts; this claim cannot be added there from here."),
  "forbidden": words("No. The server decides who may do this, and it said you may not; nothing in your settings changes that here."),
  "flags-timeout": words("No. It is not something in your settings: the server did not answer the read of your flags in time."),
  "flags-unread": words("No. It is not something in your settings: the server did not answer the read of your flags, or answered with something the page could not use."),
  "flags-incomplete": words("No. The page reads at most the newest 500 of your open flags of one kind, and the server does not page them."),
  "no-document-bound": words("No. The document may have been moved or removed; this chat stays bound to it."),
  gone: words("No. Those items are gone, or were never yours to use."),
  full: words("Not from here. Make room first (place or remove some references in that document's References tab, or take items off your Saved list), then press the button again."),
  "no-document": words("No. The document may have been moved or removed."),
  refused: words("No. The server would not take them, and nothing in your settings changes that."),
  changed: words("No. Nothing was sent under the other person."),
  "signed-out": words("Not from here. Sign in again, then press the button again."),
  unknown: words("No. It is not something in your settings."),
}, words("No. It is not something in your settings."));
const NEXT = wordsTable({
  failed: words("The ones that went through are done and are not sent again. The rest stay ticked; Retry sends only those."),
  maybe: words("Retry first reads your own flags and sends only the ones that are not there; if your flags cannot be read, it sends nothing."),
  "too-long": words("Nothing was cut and sent in its place. The rows stay ticked; untick them."),
  "forbidden": words("The rows stay ticked. Untick them: a retry would be refused the same way."),
  "flags-timeout": words("Nothing was sent. The rows stay ticked; Retry reads your flags again first."),
  "flags-unread": words("Nothing was sent. The rows stay ticked; Retry reads your flags again first."),
  "flags-incomplete": words("Nothing was sent. The rows stay ticked; untick them, or take back some of your open flags."),
  "no-document-bound": words("Nothing more can be added from this chat. The rows stay ticked."),
  gone: words("They stay ticked so you can see which. Untick them: Retry would not bring them back."),
  full: words("The ones that fitted are done. The rest stay ticked; add them again once there is room."),
  "no-document": words("Nothing more was sent. The rows stay ticked; choose another document and try again."),
  refused: words("The rest stay ticked. Untick the ones that were not accepted."),
  changed: words("Nothing more was sent. The rest stay ticked."),
  "signed-out": words("Nothing more was sent. The rest stay ticked; Retry checks again once you are signed in."),
  unknown: words("Nothing more was sent. The rest stay ticked; Retry checks again."),
}, words("The rest stay ticked."));
const RETRYABLE = new Set<Why>(["failed", "maybe", "flags-unread", "flags-timeout", "signed-out", "unknown"]);

function CheckBox({ on, label, disabled, onToggle, id }: { on: boolean; label: string; disabled?: boolean; onToggle: () => void; id: string }) {
  return (
    <button type="button" role="checkbox" id={id} className={"used-cb" + (on ? " on" : "")} aria-checked={on} aria-label={label} aria-disabled={disabled ? true : undefined}
      data-testid="used-tick" onClick={() => { if (!disabled) onToggle(); }}>{on ? "✓" : ""}</button>
  );
}

export const rowDomId = (key: string) => "used-" + key.replace(/[^A-Za-z0-9_-]/g, "_");

export function UsedPanel({ room, entries, subject, titleOf, ideaDoc, retryIdeaDoc, stateOf, retryStates, stale }: { room: Room; entries: Entry[]; subject: string; titleOf: Record<string, string | null>; ideaDoc: "loading" | "failed" | "gone" | Doc | null; retryIdeaDoc: () => void; stateOf: StateOf; retryStates: () => void; stale: () => boolean }) {
  const uid = useId();
  const [ticked, setTicked] = useState<Set<string>>(() => new Set());
  const [claims, setClaims] = useState<ReadonlyMap<string, ClaimsRead>>(() => new Map());
  const [reading, setReading] = useState(0);
  const [retryTick, setRetryTick] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const stopRef = useRef(false);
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
  const [vanished, setVanished] = useState(false); // the document this chat is bound to was found missing while the panel was open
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
  useEffect(() => { if (focusReq) { barEls.current[focusReq.a]?.focus(); setFocusReq(null); } }, [focusReq]);
  useEffect(() => { if (askRef) askSearchEl.current?.focus(); }, [askRef]);
  // the lock changes while the question is open: unless the person picked a document themselves, the selection follows the lock, so the sentence and the choice agree
  useEffect(() => { if (askRef && !manualPick.current) setChosen(locked?.id ?? null); }, [locked?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // where each action goes (the artboard: a document chat is bound to its document; an idea's goes to the idea's document; a library chat
  // asks, with the locked one chosen for the person; a run, choice or source chat asks and has no Coverage)
  const own: Doc | null = room.kind === "document" && room.subject.path ? { path: room.subject.path, title: room.subject.title } : null;
  const ideaD: Doc | null = typeof ideaDoc === "object" && ideaDoc ? ideaDoc : null;
  const docBlocked = (room.kind === "document" && (!own || vanished)) || (room.kind === "idea" && vanished); // the document this chat is bound to is gone: nothing goes to it, and nothing goes to another document from here
  const ideaFailed = room.kind === "idea" && ideaDoc === "failed";
  const ideaGone = room.kind === "idea" && ideaDoc === "gone";
  const blocked = docBlocked || ideaGone;
  const refsTarget: Doc | null = blocked ? null : (own ?? (room.kind === "idea" ? ideaD : null));
  const lockedDoc: Doc | null = locked ? { path: locked.id, title: locked.title } : null;
  const covTarget: Doc | null = blocked ? null : (own ?? (room.kind === "idea" ? ideaD : room.kind === "library" ? lockedDoc : null));
  const refsWaiting = room.kind === "idea" && ideaDoc === "loading";

  // ── the hint and which buttons are on ──
  const off = {
    refs: nT === 0 || refsWaiting || blocked, coverage: nClaims === 0 || !covTarget, save: nT === 0, flag: nT === 0,
  } satisfies Record<Action, boolean>;
  const hint = nT === 0 ? "Tick sources or claims; the buttons act on the ticked ones only."
    : refsWaiting ? "Looking up the idea's document..."
      : ideaGone ? "This idea is no longer available, so nothing can be added to its document from here, and nothing is sent to another document."
       : docBlocked ? (room.kind === "idea" ? "The idea's document is no longer available, so nothing can be added to it from here, and nothing is sent to another document." : "This chat's document is no longer available, so nothing can be added to it from here, and nothing is sent to another document.")
        : ideaFailed ? "The idea's document could not be read, so Add to Coverage is off. Retry reads it again."
          : !covTarget ? "Add to Coverage needs a document: this chat has none, so it is off."
            : nClaims === 0 ? "Add to Coverage works on ticked claims." : `Ready: acting on ${nT} ticked.`;

  // ── the guard and the one write path ──
  const guard: Guard = async () => {
    if (stale()) return "stale";
    const st = await signedState(subject);
    if (stale()) return "stale";
    return st === "same" ? "ok" : st === "other" ? "changed" : st === "out" ? "signed-out" : "unknown";
  };
  const fromOf = (r: UsedRow): { kind: "document" | "source"; ref: string } => (own ? { kind: "document", ref: own.path } : { kind: "source", ref: r.sourceId });

  const run = async (action: Action, rows: UsedRow[], target: Doc | null): Promise<void> => {
    if (busyRef.current || rows.length === 0) return; // locked from the first press (a ref: two presses in one tick cannot both start)
    busyRef.current = action; lastAction.current = action; stopRef.current = false; setProgress(null); setBusy(action); setNote("");
    const snap = action === "flag" ? await readFlagSnapshot(rows, guard) : undefined; // once per kind of row, right before the batch
    const write = (r: UsedRow) => action === "refs" ? writeRefs(target!.path, r) : action === "coverage" ? writeCoverage(target!.path, r) : action === "save" ? writeSave(r) : flagOnce(r, fromOf(r), snap!);
    const tag = action === "refs" ? "refs|" + target!.path : action === "coverage" ? "cov|" + target!.path : action;
    const res = await runBatch(rows, write, guard, action === "flag" ? new Set<string>() : doneRef.current, tag, { onProgress: (n, total) => setProgress({ n, total }), stop: () => stopRef.current }); // flags: the server's own list decides, not a memory here
    busyRef.current = null; setBusy(null); setProgress(null);
    if (res.stale) return; // the person changed or the chat was left: nothing is shown from this run (the panel is dropped)
    let done = 0, already = 0, notStarted = 0;
    const fails = new Map<Why, string[]>();
    const nextPlaced = new Map(placed);
    const okKeys = new Set<string>();
    for (const r of rows) {
      const x = res.rows.get(r.key);
      if (!x) continue;
      nextPlaced.set(r.key, { action, state: x.state, why: x.why });
      if (x.state === "done") { done++; okKeys.add(r.key); } else if (x.state === "already") { already++; okKeys.add(r.key); }
      else if (x.why === "stopped") notStarted++;
      else if (x.why) fails.set(x.why, [...(fails.get(x.why) ?? []), r.key]);
    }
    setPlaced(nextPlaced);
    setTicked((t) => { const n = new Set(t); okKeys.forEach((k) => n.delete(k)); return n; });
    if (action === "flag") setFlagged((f) => { const n = new Set(f); for (const k of okKeys) n.add(k); return n; });
    const bits: string[] = [];
    const where = target ? ` ${action === "refs" ? "to the references of" : "to the Coverage of"} “${target.title}”` : "";
    if (done) bits.push(`${action === "save" ? "Saved" : action === "flag" ? "Flagged" : "Added"} ${done}${action === "coverage" ? " claim" + (done === 1 ? "" : "s") : ""}${action === "refs" || action === "coverage" ? where : action === "save" ? " for reading (Library, Saved)" : ""}.`);
    if (done && action === "refs") bits.push("They wait in its References tab until you place them.");
    if (done && action === "flag") bits.push("See Cleanup, Flagged by you.");
    if (already) bits.push(`${plural(already, "item")} ${already === 1 ? "was" : "were"} ${ALREADY_WORD[action]}.`);
    if (notStarted) bits.push(`Stopped: ${done + already} of ${rows.length} done, ${notStarted} not started. The rest stay ticked.`);
    setNote(bits.join(" "));
    const bound = !!target && (target.path === own?.path || target.path === ideaD?.path);
    if (bound && fails.has("no-document")) setVanished(true); // a bound document that answers "not there" is gone for this chat: no other document is offered
    setLasts(() => [...fails.entries()].map(([why, keys]) => ({ action, target, keys, why, bound })));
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
  const flagOne = (r: UsedRow) => { if (!busyRef.current && !flagged.has(r.key)) void run("flag", [r], null); };
  const retry = (l: Last) => run(l.action, keysToRows(l.keys), l.target);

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
        <CheckBox id={rowDomId(r.key)} on={live.has(r.key)} disabled={r.priv} label={r.priv ? `${r.title}: ${r.noTick ?? "it cannot be ticked"}, so it cannot be ticked` : `Tick ${r.title}`} onToggle={() => toggle(r.key)} />
        <span className="used-main">
          <span data-testid="used-title">{r.title}</span>
          <span className="meta used-came" data-testid="used-came">came up in {came(r)}</span>
          {r.note && <span className="meta">{r.note}</span>}
          {p && p.state !== "done" && p.state !== "already" && <span className="used-line err" data-testid="used-row-line">{ACTION_WORD[p.action]}: {ROW_WHY[p.why ?? "failed"]}.</span>}
          {p && (p.state === "done" || p.state === "already") && <span className="used-line meta" data-testid="used-row-line">{p.state === "already" ? "Already " : ""}{p.action === "refs" ? "added to references" : p.action === "coverage" ? "added to Coverage" : p.action === "save" ? "saved for reading" : "flagged"}.</span>}
        </span>
        {!r.priv && <button type="button" className="fl used-flag" data-testid="used-flag" aria-disabled={busy !== null || flagged.has(r.key) ? true : undefined}
          aria-label={`${flagged.has(r.key) ? "Flagged ✓" : "Flag it"}: ${r.title}`} onClick={() => flagOne(r)}>{flagged.has(r.key) ? "Flagged ✓" : "Flag it"}</button>}
      </li>
    );
  };

  const bar: { a: Action; cls: string; id: string }[] = [
    { a: "refs", cls: "btn sm amb", id: "act-refs" }, { a: "coverage", cls: "btn sm amb", id: "act-coverage" },
    { a: "save", cls: "btn sm", id: "act-save" }, { a: "flag", cls: "btn sm", id: "act-flag" },
  ];
  // the card's props are built as an object (what, noFixLine and next come from the literal tables above), so no variable sits in a what= attribute
  const failCards = lasts.map((l) => {
    const props: FailureCardProps = {
      what: WHAT(`${l.action}:${l.why}${l.bound && l.why === "no-document" ? "-bound" : ""}`), fixable: false, noFixLine: NO_FIX(l.bound && l.why === "no-document" ? "no-document-bound" : l.why), next: NEXT(l.bound && l.why === "no-document" ? "no-document-bound" : l.why), testid: "used-failure",
      onRetry: RETRYABLE.has(l.why) ? () => retry(l) : undefined,
    };
    return <div key={l.action + l.why} data-return={"act-" + l.action}><FailureCard {...props} /></div>;
  });
  return (
    <section ref={panelEl} onFocusCapture={(e) => { const w = (e.target as HTMLElement).closest("[data-return]"); returnTo.current = w ? w.getAttribute("data-return") : null; }} className={"card used" + (open ? "" : " used-collapsed")} aria-label="Used in this chat" data-testid="used" data-busy={busy ?? undefined}>
      <div className="used-head">
        <span className="used-title-h">Used in this chat</span>
        <span className="meta used-count" data-testid="used-count">{nT ? `${nT} ticked` : "nothing ticked"}</span>
        <button type="button" className="fl used-toggle" data-testid="used-toggle" aria-expanded={open} aria-controls={uid + "-body"} onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"}</button>
      </div>
      <div className="used-body" id={uid + "-body"}>
        <div className="used-bar" role="group" aria-label="What to do with the ticked rows" data-testid="used-bar">
          {bar.map((b) => (
            <button key={b.a} ref={(el) => { barEls.current[b.a] = el; }} type="button" className={b.cls} data-testid={b.id} aria-disabled={off[b.a] || busy !== null ? true : undefined} aria-describedby={uid + "-hint"}
              onClick={() => press(b.a)}>{ACTION_WORD[b.a]}</button>
          ))}
        </div>
        <span className="meta used-hint" id={uid + "-hint"} data-testid="used-hint">{busy ? (progress && progress.total > 1 ? `${BUSY_WORD[busy]} ${progress.n} of ${progress.total}...` : "Working on the ticked rows...") : hint}</span>
        {busy && <button type="button" className="fl used-stop" data-testid="used-stop" onClick={() => { stopRef.current = true; }}>Stop</button>}
        <div className="used-scroll" data-testid="used-scroll">
        {askRef && nT > 0 && (
          <div className="used-ask" role="group" aria-labelledby={uid + "-askq"} data-testid="used-ask">
            <span className="meta used-ask-q" id={uid + "-askq"}>Which document gets these references?{lockedDoc && chosen === lockedDoc.path ? " The locked one is chosen for you." : ""}</span>
            <input ref={askSearchEl} type="search" className="used-search" data-testid="used-ask-search" aria-label="Search your documents" placeholder="Search your documents" value={q} onChange={(e) => setQ(e.target.value)} />
            <div role="radiogroup" aria-label="Which document" className="used-radios" data-testid="used-radios">
              {docs === null && <span className="meta" role="status">Looking for your documents...</span>}
              {docs === "failed" && <span className="err" role="alert">Your documents could not be read just now. Nothing was added.</span>}
              {choices.slice(0, SHOWN).map((d) => (
                <label key={d.path} className="used-radio" data-testid="used-doc">
                  <input type="radio" name={uid + "-doc"} checked={chosen === d.path} onChange={() => { manualPick.current = true; setChosen(d.path); }} />
                  <span className="used-doc-name">{d.title}{lockedDoc?.path === d.path ? " (locked)" : ""}</span>
                </label>
              ))}
              {Array.isArray(docs) && choices.length === 0 && <span className="meta">No document matches. Nothing was added.</span>}
              {choices.length > SHOWN && <span className="meta">{`Showing ${SHOWN} of ${choices.length}. Search to narrow.`}</span>}
            </div>
            <div className="used-ask-actions">
              <button type="button" className="btn sm pri" data-testid="used-ask-ok" aria-disabled={!pickedDoc || busy !== null ? true : undefined}
                onClick={() => { if (pickedDoc && !busyRef.current) { setAskRef(false); setFocusReq({ a: "refs", n: Date.now() }); void run("refs", tickedRows, pickedDoc); } }}>{pickedDoc ? `Add to “${pickedDoc.title}”` : "Add to the document"}</button>
              <button type="button" className="btn sm" data-testid="used-ask-cancel" onClick={() => { setAskRef(false); setFocusReq({ a: "refs", n: Date.now() }); }}>Cancel</button>
            </div>
          </div>
        )}
        <div role="status" aria-live="polite" className="used-live">
          {note && (
            <div className="used-note" data-testid="used-note"><span>{note}</span><button type="button" className="fl" data-testid="used-note-ok" onClick={() => { setNote(""); setFocusReq({ a: lastAction.current ?? "save", n: Date.now() }); }}>OK</button></div>
          )}
        </div>
        {failCards}
        {ideaFailed && nT > 0 && (() => {
          const props: FailureCardProps = {
            what: words("The idea's document could not be read, so its references and Coverage cannot go there directly."), fixable: false,
            noFixLine: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
            next: words("Add to references asks which document in the meantime. Retry reads the idea's document again."),
            testid: "used-idea-failure", onRetry: async () => retryIdeaDoc(),
          };
          return <div data-return="act-refs"><FailureCard {...props} /></div>;
        })()}
        <div className="used-lists" data-testid="used-lists" tabIndex={-1}>
          <span className="lab">Sources {"·"} <span data-testid="used-n-sources">{sources.length}</span></span>
          <ul className="plain used-ul" data-testid="used-sources" aria-label="Sources used">{sources.map(rowView)}</ul>
          {sources.length === 0 && <span className="meta used-empty" data-testid="used-no-sources">No source used yet. Sources the answers rely on appear here.</span>}
          <span className="lab used-lab-2">Claims {"·"} <span data-testid="used-n-claims">{claimList.length}</span></span>
          <ul className="plain used-ul" data-testid="used-claims" aria-label="Claims used">{claimList.map(rowView)}</ul>
          {claimList.length === 0 && reading === 0 && failedReads.length === 0 && <span className="meta used-empty" data-testid="used-no-claims">No claim used yet.</span>}
          {reading > 0 && <span className="meta used-empty" role="status" data-testid="used-reading">Reading the claims of the cited sources...</span>}
          {failedReads.length > 0 && reading === 0 && (
            <div data-return="used-lists"><FailureCard testid="used-claims-failure" what={words("The claims of some cited sources could not be read.")} fixable={false}
              noFixLine={words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy.")}
              next={words("The sources are listed and can be used; only their claims are missing here. Retry reads them again.")} onRetry={retryReads} /></div>
          )}
        </div>
        {unknownStates.length > 0 && (() => {
          const props: FailureCardProps = {
            what: words("The state of some cited sources could not be checked, so their titles and claims are not shown."), fixable: false,
            noFixLine: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
            next: words("The sources are listed and can still be ticked; the server checks each one again when you act on it. Retry checks them again."),
            testid: "used-states-failure", onRetry: async () => retryStates(),
          };
          return <div data-return="used-lists"><FailureCard {...props} /></div>;
        })()}
        <span className="meta used-foot">Nothing is ticked for you. The lists grow as the chat goes on; the bar stays here.</span>
        </div>
      </div>
    </section>
  );
}
