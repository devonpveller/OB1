// Screen 6, Chat (rwr-chat): the person's chats, each saying what it is about; the open chat's header (what it is about, what it can
// see, where its citations go, the way back, change what it is about); the messages with what each answer came from; the "Used in this
// chat" panel beside them (rwr-chat-used-panel: UsedPanel.tsx - the ticks and the four actions); the answer actions that only an answer
// can have (steer a choice's run, save an answer as an idea's revision); and Search results mode (a search, no model call). Everything is for ONE known subject: the screen lives under a key made of the last
// known subject, so a different person on the page (an admin acting as someone, a sign-in change) drops the chat list, the open chat,
// every title read, the draft, the dialogs and the statuses at once, and reads again for the new person. A chat's subject and text are
// shown here and nowhere else: not in the page title, the URL, a toast or the browser's storage (the screen keeps nothing).
// A refusal (a chat that is missing, someone else's, or refused for this identity) is ONE message, never an empty chat.
import { useTextCheck } from "../../components/textcheck/TextCheck";
import { already, QUIET } from "../../components/textcheck/words";
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Link } from "../../shell/Link";
import { navigate, replaceUrl, useRoute } from "../../lib/router";
import { getLockedDocument, stateEpoch, subscribeState } from "../../lib/state";
import { ideaDocument } from "./used-data";
import { ItemPicker, PickerResults, type PickerItem } from "../../components/picker";
import { titles } from "../../lib/recent";
import { itemUrl, searchMyDocuments } from "../library/library-data";
import { readIdeas, type IdeaRow } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import { words } from "../../components/failure";
import { GuardedFailure, useRetryFocus, whyNotRead, type Blocked } from "../../components/failure/GuardedFailure";
import { readDetails, readKindOf, readWithin, type ReadKind } from "../../components/failure/read-failure";
import { isLost, LOST_UNSURE, WRITE_LIMIT } from "../../lib/lost-answer";
import { UnreadableAnswer } from "../../lib/failure-text";
import { AskFailure } from "./AskFailure";
import { boxAfterLanding, NONE, step as askStep, type AskState, type Ev as AskEv } from "./ask-state";
import {
  ask, backTo, canSee, checkAsked, knownNow, docFact, documentId, goesToText, isKind, KIND_WORD, LIST_CAP, MAX_QUESTION, openRoom, readRoom, readRooms,
  readSourceTitle, Refused, saveRevision, NoPoint, steer, steerPoint, steerProblem, type Cite, type Entry, type IdeaDocState, type Kind, type Room, type RoomRow,
} from "./chat-data";
import { UsedPanel, rowDomId } from "./UsedPanel";
import { isSharedCite, sourceKey, type StateOf } from "./used-model";
import { chipLabel, readSourceStates, type ChipState } from "../library/library-data";
import "./chat.css";

type Load<T> = { state: "loading" } | { state: "failed"; kind: ReadKind; details: string[] } | { state: "ok"; data: T };
// a chat that did not open: a READ that failed (Retry reads again), or opening it (a write that is safe to repeat) that got no usable answer
type OpenFailed = { state: "failed"; kind: ReadKind; details: string[]; again: () => Promise<void>; lost: boolean; blocked: Blocked | null };
type Say = { entry: string; text: string; tone: "ok" | "err" } | null;

export function Chat({ subject, whoAnswered, onRetry = () => window.location.reload() }: { subject: string | null; whoAnswered: boolean; onRetry?: () => void }) {
  // the page's state was reset (a sign-out and back in as the SAME person raises the epoch): the screen starts afresh, as it does for a new person, so nothing
  // here keeps an old epoch and goes dead (a panel that answers "sign in again" after the person has signed in)
  const epochNow = useSyncExternalStore(subscribeState, stateEpoch);
  const last = useRef<string | null>(null);
  if (subject) last.current = subject;
  const known = subject ?? last.current;
  // a DIFFERENT person than the one this screen was last drawn for: the previous person's ?room= address means nothing to them, so it is
  // dropped (no read of it, no refusal shown) instead of being read as theirs
  const seen = useRef<string | null>(null);
  const switched = seen.current !== null && known !== null && seen.current !== known;
  if (known) seen.current = known;
  if (!known) {
    return (
      <div className="screen chat" data-testid="chat">
        <h1 className="sr-only">Chat</h1>
        {whoAnswered
          ? <p className="meta" data-testid="chat-failed-who">Could not tell who you are, so nothing is shown. <button type="button" onClick={onRetry}>Try again</button></p>
          : <p className="meta" role="status" data-testid="chat-waiting">Checking who you are...</p>}
      </div>
    );
  }
  return <ChatScreen key={known + "|" + epochNow} switched={switched} subject={known} />;
}

const params = () => new URLSearchParams(window.location.search);
// The Retry of an open stays locked until it answers: whoami, then the write (cut at WRITE_LIMIT), so the card's own 30 s unlock is longer here
const OPEN_LOCK_MS = 90000;

function ChatScreen({ switched, subject }: { switched: boolean; subject: string }) {
  useRoute(); // the address (?room=) is the state: a popstate re-renders this screen even when it is mounted without the shell
  const clean = useRef(!switched);
  useEffect(() => { if (switched) replaceUrl("/chat"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!clean.current && window.location.search === "") clean.current = true;
  const [list, setList] = useState<Load<RoomRow[]>>({ state: "loading" });
  const [names, setNames] = useState<Record<string, { title: string; gone: boolean }>>({});
  const [open, setOpen] = useState<{ state: "none" } | { state: "loading" } | { state: "refused" } | OpenFailed | { state: "ok"; room: Room }>({ state: "none" });
  const [changing, setChanging] = useState(false);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  const stale = () => !live.current || epoch.current !== stateEpoch();
  const search = typeof window === "undefined" ? "" : window.location.search;
  const roomId = clean.current ? params().get("room") : null;
  const about = clean.current ? params().get("about") : null;

  // A list that fails never replaces a list already known (a refresh after an ask keeps what is on the screen). One that never answers is cancelled at the
  // read limit, and the card says so.
  const loadList = useCallback((): Promise<void> => readWithin((sig) => readRooms(sig)).then(
    (rows) => { if (!stale()) setList({ state: "ok", data: rows }); },
    (e) => { if (!stale()) setList((l) => (l.state === "ok" ? l : { state: "failed", kind: readKindOf(e), details: readDetails(e) })); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ), []);
  const listFocus = useRetryFocus(list.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="chat-row"]') ?? document.querySelector<HTMLElement>('[data-testid="new-chat"]'));
  useEffect(() => { live.current = true; loadList(); return () => { live.current = false; }; }, [loadList]);

  // each chat in the list says what it is about: the kind at once (it is in the list), the title once the chat has been read
  const rows = list.state === "ok" ? list.data : [];
  const rowsKey = rows.map((r) => r.id).join(",");
  useEffect(() => {
    const todo = rows.filter((r) => !names[r.id]).slice(0, LIST_CAP);
    let at = 0;
    const next = async () => {
      while (at < todo.length && !stale()) {
        const r = todo[at++];
        try {
          const room = await readRoom(r.id);
          if (!stale()) setNames((n) => ({ ...n, [r.id]: { title: room.subject.title, gone: room.subject.gone } }));
        } catch (e) {
          if (!stale()) setNames((n) => ({ ...n, [r.id]: { title: "", gone: e instanceof Refused } }));
        }
      }
    };
    void Promise.all([next(), next(), next()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsKey]);

  // What went wrong when a chat did not open, as the card's state. A READ that failed is a read (Retry reads again); opening a chat on a subject is a WRITE
  // that the server answers with the one chat already there when it was opened before, so repeating it never makes a second one: a lost answer to it is
  // said with the shared words, and Retry opens it again (find-or-create).
  const failedOpen = (e: unknown, again: () => Promise<void>, wrote: boolean): OpenFailed =>
    ({ state: "failed", kind: readKindOf(e), details: readDetails(e), again, lost: wrote && (isLost(e) || e instanceof UnreadableAnswer), blocked: null });

  // opening or reusing the caller's chat on a subject. BEFORE the write the person is checked (the server's own answer, signedState) and the page's epoch must
  // not have moved; either failing sends nothing and says so. The write is cut at WRITE_LIMIT (its request is aborted).
  const opening = useRef(false); // one open at a time, from the first click to the answer
  const openOn = async (kind: Kind, id: string | null, quiet: boolean): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    try { await openOnce(kind, id, quiet); } finally { opening.current = false; }
  };
  const openOnce = async (kind: Kind, id: string | null, quiet: boolean): Promise<void> => {
    if (!quiet) setOpen({ state: "loading" });
    const again = () => openOn(kind, id, true);
    const why = await whyNotRead(subject, epoch.current);
    if (stale()) return;
    if (why) { setOpen({ state: "failed", kind: "refused", details: [], again, lost: false, blocked: why }); return; }
    try {
      const rid = await readWithin((sig) => openRoom(kind, id, sig), WRITE_LIMIT.ms);
      if (stale()) return;
      if (params().get("about")) replaceUrl("/chat?room=" + encodeURIComponent(rid)); else navigate("/chat?room=" + encodeURIComponent(rid));
      void loadList();
    } catch (e) {
      if (!stale()) setOpen(e instanceof Refused ? { state: "refused" } : failedOpen(e, again, true));
    }
  };

  // ?about=<kind>:<id> (or "library") opens the caller's chat on that subject, then the address names the chat
  useEffect(() => {
    if (!about) return;
    const [k, ...rest] = about.split(":");
    const id = rest.join(":");
    if (!isKind(k) || (k !== "library" && !id)) { setOpen({ state: "refused" }); return; }
    void openOn(k, k === "library" ? null : id, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [about]);

  const loadRoom = useCallback((id: string, quiet = false): Promise<void> => {
    if (!quiet) setOpen({ state: "loading" });
    return readWithin((sig) => readRoom(id, sig)).then(
      (room) => { if (!stale() && params().get("room") === id) { setOpen({ state: "ok", room }); setNames((n) => ({ ...n, [id]: { title: room.subject.title, gone: room.subject.gone } })); } },
      (e) => { if (!stale() && params().get("room") === id) setOpen(e instanceof Refused ? { state: "refused" } : failedOpen(e, () => loadRoom(id, true), false)); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!roomId) { if (!about) setOpen({ state: "none" }); return; }
    void loadRoom(roomId);
  }, [roomId, about, loadRoom, search]);

  const go = (id: string) => { setChanging(false); navigate("/chat?room=" + encodeURIComponent(id)); };
  const start = async (kind: Kind, id: string | null) => { setChanging(false); await openOn(kind, id, false); };
  const openFocus = useRetryFocus(open.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="chat-row"][aria-current]') ?? document.querySelector<HTMLElement>('[data-testid="compose-text"]') ?? document.querySelector<HTMLElement>('[data-testid="new-chat"]'));

  return (
    <div className="screen chat" data-testid="chat">
      <h1 className="sr-only">Chat</h1>
      <div className="chat-grid">
        <aside className="card chat-list" aria-label="Your chats" data-testid="chat-list">
          <button type="button" className="btn chat-new" data-testid="new-chat" onClick={() => setChanging((c) => !c)} aria-expanded={changing}>+ New chat</button>
          <span className="meta chat-help">Every chat is about something. The label says what.</span>
          {list.state === "loading" && <p className="meta" role="status" data-testid="chat-loading">Loading...</p>}
          {list.state === "failed" && (
            <div data-testid="chat-list-failed" ref={listFocus.box}>
              <GuardedFailure subject={subject} what={words("Your chats could not be read.")} kind={list.kind} details={list.details} read={() => { listFocus.mark(); return loadList(); }} />
            </div>
          )}
          {list.state === "ok" && rows.length === 0 && <p className="empty" data-testid="chat-empty">You have no chats yet. Start one with New chat.</p>}
          {rows.length > 0 && (
            <ul className="plain" data-testid="chat-rows">
              {rows.map((r) => {
                const n = names[r.id];
                return (
                  <li key={r.id}>
                    <button type="button" className={"chat-row conv" + (roomId === r.id ? " csel" : "")} data-testid="chat-row" data-room={r.id} data-kind={r.kind} aria-current={roomId === r.id ? "true" : undefined} onClick={() => go(r.id)}>
                      <span className={"kind " + KIND_CLASS[r.kind]} data-testid="chat-row-kind">{KIND_WORD[r.kind]}</span>
                      <span className="chat-title" data-testid="chat-row-title">{n ? (n.gone ? "No longer available" : n.title || (r.kind === "library" ? "The library" : "")) : "..."}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="chat-main" aria-label="The open chat">
          {changing && <AboutPicker key="about" subject={subject} onStart={start} onCancel={() => setChanging(false)} />}
          {open.state === "none" && !changing && <p className="empty" data-testid="chat-none">Pick a chat on the left, or start a new one.</p>}
          {open.state === "loading" && <p className="meta" role="status" data-testid="chat-open-loading">Opening the chat...</p>}
          {open.state === "refused" && <p className="card refused" role="alert" data-testid="chat-refused">This chat is not available to you. It may have been removed, or it is not one you can open.</p>}
          {open.state === "failed" && (
            <div data-testid="chat-open-failed" ref={openFocus.box}>
              {open.blocked
                ? <GuardedFailure subject={subject} what={words("The chat was not opened: the person signed in could not be confirmed.")} kind="refused" details={[]}
                    fix={words("No. It is not something in your settings; reload the page if a different person is signed in.")}
                    next={words("Nothing was sent and nothing was opened. Retry checks who is signed in and opens it.")} read={() => { openFocus.mark(); return open.again(); }} retryTimeoutMs={OPEN_LOCK_MS} />
                : open.lost
                  ? <GuardedFailure subject={subject} what={words(LOST_UNSURE)} kind={open.kind} details={open.details}
                      fix={words("No. The connection dropped or the server was busy; it is not something in your settings.")}
                      next={words("Retry opens the chat on the same thing again. If it was opened the first time, Retry finds that one, so nothing is doubled.")}
                      read={() => { openFocus.mark(); return open.again(); }} retryTimeoutMs={OPEN_LOCK_MS} />
                  : <GuardedFailure subject={subject} what={words("The chat could not be opened.")} kind={open.kind} details={open.details} read={() => { openFocus.mark(); return open.again(); }} retryTimeoutMs={OPEN_LOCK_MS} />}
            </div>
          )}
          {open.state === "ok" && <OpenChat key={open.room.id} room={open.room} subject={subject} onChange={() => setChanging(true)} onAsked={loadList} onStart={start} />}
        </section>
      </div>
    </div>
  );
}

const KIND_CLASS: Record<Kind, string> = { idea: "k-idea", session: "k-run", document: "k-doc", library: "k-all", choice: "k-choice", source: "k-src" };
const THIS_ONE: Partial<Record<Kind, string>> = { document: " (this document)", idea: " (this idea)", source: " (this source)" };

// ── change what it is about / start a chat ──
function AboutPicker({ subject, onStart, onCancel }: { subject: string; onStart: (k: Kind, id: string | null) => void; onCancel: () => void }) {
  const [which, setWhich] = useState<"" | "document" | "source" | "idea" | "run">("");
  const [ideas, setIdeas] = useState<Load<IdeaRow[]>>({ state: "loading" });
  const [runs, setRuns] = useState<Load<RunRow[]>>({ state: "loading" });
  // a document that could not be opened for a chat: kept so Retry can look it up again
  const [docFail, setDocFail] = useState<PickerItem | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // each list is read with a time limit; a failure keeps its kind and its lines for the card, and Retry reads again WITHOUT blanking the card
  const loadIdeas = (): Promise<void> => readWithin((sig) => readIdeas(sig)).then(
    (d) => { if (live.current) setIdeas({ state: "ok", data: d }); },
    (e) => { if (live.current) setIdeas({ state: "failed", kind: readKindOf(e), details: readDetails(e) }); });
  const loadRuns = (): Promise<void> => readWithin((sig) => readRuns(sig)).then(
    (d) => { if (live.current) setRuns({ state: "ok", data: d.runs }); },
    (e) => { if (live.current) setRuns({ state: "failed", kind: readKindOf(e), details: readDetails(e) }); });
  useEffect(() => {
    if (which === "idea") { setIdeas({ state: "loading" }); void loadIdeas(); }
    if (which === "run") { setRuns({ state: "loading" }); void loadRuns(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [which]);
  const ideasFocus = useRetryFocus(ideas.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="about-idea"]'));
  const runsFocus = useRetryFocus(runs.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="about-run"]'));
  const pickDoc = async (i: PickerItem): Promise<void> => {
    const id = await documentId(i.id);
    if (!live.current) return;
    if (!id) { setDocFail(i); setWhich(""); return; }
    setDocFail(null);
    onStart("document", id);
  };
  const docFocus = useRetryFocus(docFail !== null, () => document.querySelector<HTMLElement>('[data-testid="about-document"]'));
  return (
    <section className="card about" aria-label="What the chat is about" data-testid="about">
      <h2>What should the chat be about?</h2>
      <p className="meta">This opens a different chat. The one you have stays in your list.</p>
      <div className="about-kinds" role="group" aria-label="Subjects">
        <button type="button" data-testid="about-library" onClick={() => onStart("library", null)}>The library</button>
        <button type="button" data-testid="about-document" aria-pressed={which === "document"} onClick={() => { setDocFail(null); setWhich("document"); }}>A document</button>
        <button type="button" data-testid="about-idea" aria-pressed={which === "idea"} onClick={() => { setDocFail(null); setWhich("idea"); }}>An idea</button>
        <button type="button" data-testid="about-run" aria-pressed={which === "run"} onClick={() => { setDocFail(null); setWhich("run"); }}>A research run</button>
        <button type="button" data-testid="about-source" aria-pressed={which === "source"} onClick={() => { setDocFail(null); setWhich("source"); }}>A source</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      {docFail && (
        <div data-testid="about-doc-failed" ref={docFocus.box}>
          <GuardedFailure subject={subject} what={words("That document could not be opened for a chat.")} kind="server" details={[]}
            fix={words("No. It may have been moved or removed, or the server did not answer; it is not something in your settings.")}
            next={words("Nothing was changed and no chat was opened. Retry looks the document up again; if it is gone, choose another one.")}
            read={() => { docFocus.mark(); return pickDoc(docFail); }} />
        </div>
      )}
      {which === "idea" && (ideas.state === "loading" ? <p className="meta" role="status">Loading...</p> : ideas.state === "failed"
        ? <div data-testid="about-ideas-failed" ref={ideasFocus.box}><GuardedFailure subject={subject} what={words("Your ideas could not be read.")} kind={ideas.kind} details={ideas.details} read={() => { ideasFocus.mark(); return loadIdeas(); }} /></div>
        : ideas.data.length === 0 ? <p className="empty">You have no ideas yet.</p>
          : <ul className="plain" data-testid="about-ideas">{ideas.data.map((i) => <li key={i.id}><button type="button" className="chat-row conv" data-testid="about-idea-row" onClick={() => onStart("idea", i.id)}><span className="chat-title">{i.title}</span></button></li>)}</ul>)}
      {which === "run" && (runs.state === "loading" ? <p className="meta" role="status">Loading...</p> : runs.state === "failed"
        ? <div data-testid="about-runs-failed" ref={runsFocus.box}><GuardedFailure subject={subject} what={words("Your research runs could not be read.")} kind={runs.kind} details={runs.details} read={() => { runsFocus.mark(); return loadRuns(); }} /></div>
        : runs.data.length === 0 ? <p className="empty">You have no research runs yet.</p>
          : <ul className="plain" data-testid="about-runs">{runs.data.map((r) => <li key={r.id}><button type="button" className="chat-row conv" data-testid="about-run-row" onClick={() => onStart("session", r.id)}><span className="chat-title">{r.question || "A research run"}</span></button></li>)}</ul>)}
      {which === "document" && (
        <ItemPicker mode="single" title="Which document?" subtitle="The chat reads that document's text and its references, nothing else."
          scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) void pickDoc(sel[0]); }} />
      )}
      {which === "source" && (
        <ItemPicker mode="single" title="Which source?" subtitle="The chat reads that one source, nothing else."
          scope={{ kind: "library" }} onlyKinds={["source"]} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) onStart("source", sel[0].id); }} />
      )}
    </section>
  );
}

// ── the open chat ──
// what an answer says it came from: a shared source is named by its title, anything private by its state (never its title)
function citeLabel(c: Cite, titleOf: Record<string, string | null>, stateOf: StateOf): string {
  if (c.held) return "Your held source";
  switch (c.kind) {
    case "document": return "This document";
    case "private_source": return "Your private source";
    case "thought": return "Your thought";
    case "choice": return "The run's choice";
    default: {
      // a hidden, cut-loose, erased or unavailable source is named by its state instead of its title; an unknown state never shows a title either
      const st = stateOf[c.sourceId.toLowerCase()];
      if (st === "suppressed" || st === "unlinked" || st === "erased" || st === "unavailable" || st === "unknown") return chipLabel({ kind: "source", id: c.sourceId }, st);
      return titleOf[c.sourceId] || "A source in the library";
    }
  }
}
// the panel row a citation [n] stands for (a shared source; a private one has a named, untickable row; the chat's own subject has none)
const rowKeyOf = (c: Cite): string | null => (isSharedCite(c) ? sourceKey(c.sourceId) : c.kind === "document" || c.kind === "choice" || !c.sourceId ? null : `private:${c.kind}:${c.sourceId.toLowerCase()}`);

function Body({ text, entry, cites }: { text: string; entry: string; cites: Cite[] }) {
  const parts = text.split(/(\[\d{1,2}\])/);
  return (
    <p className="chat-text" data-testid="msg-text">
      {parts.map((p, i) => {
        const m = /^\[(\d{1,2})\]$/.exec(p);
        const n = m ? Number(m[1]) : 0;
        if (m && n >= 1 && n <= cites.length) {
          // a click on [n] moves focus to that source's row in "Used in this chat" (its tick). The chat's own subject has no row, and a folded panel
          // shows none: then to the citation's name in the "from" line under the answer
          const k = rowKeyOf(cites[n - 1]);
          return <button type="button" key={i} className="cite-ref" aria-label={"Citation " + n} data-testid="cite-ref" onClick={() => {
            const row = k ? document.getElementById(rowDomId(k)) : null;
            row?.focus();
            if (!row || document.activeElement !== row) document.getElementById(`cite-${entry}-${cites[n - 1].n}`)?.focus();
          }}>[{n}]</button>;
        }
        return <span key={i}>{p}</span>;
      })}
    </p>
  );
}

type Mode = "ask" | "search";

function OpenChat({ room, subject, onChange, onAsked, onStart }: { room: Room; subject: string; onChange: () => void; onAsked: () => void; onStart: (k: Kind, id: string | null) => void }) {
  const [entries, setEntries] = useState<Entry[]>(room.entries);
  const [titleOf, setTitleOf] = useState<Record<string, string | null>>({});
  const locked = useSyncExternalStore(subscribeState, getLockedDocument);
  const [ideaDoc, setIdeaDoc] = useState<IdeaDocState>(room.kind === "idea" ? "loading" : null);
  const [vanished, setVanished] = useState(false); // the bound document answered "not there" while the panel was open: the header and the panel both read it (docFact)
  const doc = docFact(room, ideaDoc, vanished);
  const [ideaTick, setIdeaTick] = useState(0);
  useEffect(() => {
    if (room.kind !== "idea" || !room.subject.id) { setIdeaDoc(null); return; }
    void ideaDocument(room.subject.id).then((d) => { if (!stale()) setIdeaDoc(d); });
    // (Retry sets the state back to "loading" and raises ideaTick)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ideaTick]);
  const [stateOf, setStateOf] = useState<Record<string, ChipState | undefined>>({});
  const [statesTick, setStatesTick] = useState(0);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<Mode>("ask");
  const [asked, setAsked] = useState("");       // the search the Search results mode is showing
  const [sending, setSending] = useState(false);
  // the question that was sent: ONE value with a state (ask-state.ts); the card, the lock on Send and every sentence about the box come from it
  const [askS, setAskS] = useState<AskState>(NONE);
  const askRef = useRef<AskState>(NONE);
  const dispatch = (e: AskEv) => { askRef.current = askStep(askRef.current, e); setAskS(askRef.current); };
  const [say, setSay] = useState<Say>(null);
  const [confirm, setConfirm] = useState<string | null>(null); // the entry whose "Save as a revision" is awaiting its yes
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  const stale = () => !live.current || epoch.current !== stateEpoch();
  const uid = useId();
  const titlesAsked = useRef<Set<string>>(new Set());
  const statesAsked = useRef<Set<string>>(new Set());
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  // the title of each shared source an answer cites (a citation's label); a private or held cite is never asked for
  const shared = [...new Set(entries.flatMap((e) => e.cites.filter(isSharedCite).map((c) => c.sourceId)))];
  // the state of each cited shared source is read FIRST (one read for up to 200): a title is asked for only when the source is active
  const needStates = shared.filter((id) => !(id.toLowerCase() in stateOf) && !statesAsked.current.has(id.toLowerCase()));
  const needStatesKey = needStates.join(",");
  useEffect(() => {
    if (!needStates.length) return;
    needStates.forEach((id) => statesAsked.current.add(id.toLowerCase()));
    readSourceStates(needStates).then(
      (m) => { if (!stale()) setStateOf((p) => ({ ...p, ...Object.fromEntries(m) })); },
      () => { if (!stale()) setStateOf((p) => ({ ...p, ...Object.fromEntries(needStates.map((id) => [id.toLowerCase(), "unknown" as ChipState])) })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needStatesKey, statesTick]);
  const retryStates = () => {
    setStateOf((p) => Object.fromEntries(Object.entries(p).filter(([id, s]) => { if (s === "unknown") { statesAsked.current.delete(id); return false; } return true; })));
    setStatesTick((n) => n + 1);
  };
  const wanted = shared.filter((id) => stateOf[id.toLowerCase()] === "active" && !(id in titleOf));
  const wantedKey = wanted.join(",");
  // at most four reads at once, and the titles are shown in groups (not one render per title: a chat can have two hundred sources)
  useEffect(() => {
    const todo = wanted.filter((id) => !titlesAsked.current.has(id));
    todo.forEach((id) => titlesAsked.current.add(id));
    let at = 0, buf: Record<string, string | null> = {}, timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => { timer = null; if (stale()) return; const b = buf; buf = {}; setTitleOf((m) => ({ ...m, ...b })); };
    const worker = async () => {
      while (at < todo.length && !stale()) {
        const id = todo[at++];
        buf[id] = await readSourceTitle(id);
        if (!timer) timer = setTimeout(flush, 120);
      }
    };
    void Promise.all([worker(), worker(), worker(), worker()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedKey]);

  const s = room.subject;
  const back = backTo(room);
  const subjectTitle = (room.kind === "library" ? "The library" : s.gone ? "No longer available" : s.title || KIND_WORD[room.kind]) + (s.gone ? "" : THIS_ONE[room.kind] ?? "");
  // Use this: steer is drawn on the choice chat only (canvas Chat.dc.html, "Research choice"); a research-run chat has no steer here
  const runId = room.kind === "choice" ? (room.goesTo.id ?? s.id) : null;

  // The ask is a WRITE (the question and the answer are written together). BEFORE it: the person signed in is still the one this screen was drawn for (the
  // server's own answer, signedState) and the page's epoch has not moved; either failing sends nothing (state `blocked`). The ids of the chat's entries as the
  // server holds them NOW are kept (`known`): the question has landed only when a NEW entry of kind user with these words is there.
  // AFTER it: a known refusal says what the route said (`refused`); a LOST answer (lib/lost-answer.ts) is read back; if the question is in the chat it is shown,
  // else the state is `maybe`, which ends only by finding the question, by the person pressing Send knowingly, or by leaving. A failing whoami, being signed out
  // or a failed read only add a note to it; its one button reads the chat and there is no send action on that card.
  // The box belongs to the person: after a landing it is cleared only if it still holds exactly the words that landed.
  const asking = useRef(false); // one ask-related action at a time (send, check), set at once: a second click in the same tick does nothing
  const textRef = useRef(text); textRef.current = text;
  const entriesRef = useRef(entries); entriesRef.current = entries;
  const adopt = (entriesNow: Entry[], words: string) => { setEntries(entriesNow); setText((box) => boxAfterLanding(box, words)); onAsked(); };
  const sendInner = async (q: string): Promise<void> => {
    const why = await whyNotRead(subject, epoch.current);
    if (stale()) return;
    if (why) { dispatch({ t: "blocked", act: "send", why, words: q }); return; }
    const known = await knownNow(room.id, entriesRef.current);
    if (stale()) return;
    dispatch({ t: "begin", words: q, known });
    const out = await ask(room.id, q);
    if (stale()) return;
    if (out.ok) { dispatch({ t: "answered" }); adopt([...entriesRef.current, ...out.entries], q); return; }
    if (out.why !== "lost") { dispatch({ t: "refused", why: out.why, status: out.status }); return; }
    dispatch({ t: "lost", how: out.how, status: out.status });
    const seen = await checkAsked(room.id, q, known);
    if (stale()) return;
    dispatch({ t: "checked", r: seen.kind === "landed" ? "landed" : seen.kind === "unread" ? "unread" : "not-seen" });
    if (seen.kind === "landed") adopt(seen.entries, q);
  };
  const withAsk = async (run: () => Promise<void>): Promise<void> => {
    if (asking.current) return;
    asking.current = true;
    setSending(true); setSay(null);
    try { await run(); } finally { asking.current = false; if (live.current) setSending(false); }
  };
  // Retry of a refusal or a blocked send: sends what the box holds NOW, and only when that is still the sent words (the card is not offered otherwise)
  const retrySend = (): Promise<void> => withAsk(async () => {
    const s0 = askRef.current;
    if ((s0.k !== "refused" && s0.k !== "blocked") || textRef.current.trim() !== s0.words) return;
    await sendInner(s0.words);
  });
  // "Check again" on a maybe card: reads the chat and sends NOTHING
  const checkAgain = (): Promise<void> => withAsk(async () => {
    const s0 = askRef.current;
    if (s0.k !== "maybe") return;
    const why = await whyNotRead(subject, epoch.current);
    if (stale()) return;
    if (why) { dispatch({ t: "blocked", act: "read", why, words: s0.words }); return; }
    const seen = await checkAsked(room.id, s0.words, s0.known);
    if (stale()) return;
    dispatch({ t: "checked", r: seen.kind === "landed" ? "landed" : seen.kind === "unread" ? "unread" : "not-seen" });
    if (seen.kind === "landed") adopt(seen.entries, s0.words);
  });
  const send = async () => {
    const q = text.trim();
    if (!q) return;
    if (mode === "search") { setAsked(q); return; }
    await withAsk(async () => {
      const s0 = askRef.current;
      // the same words while a maybe stands: look in the chat FIRST; if the question is there show it and send nothing; otherwise send once (they pressed Send)
      if (s0.k === "maybe" && s0.words === q) {
        const why = await whyNotRead(subject, epoch.current);
        if (stale()) return;
        if (why) { dispatch({ t: "blocked", act: "send", why, words: q }); return; }
        const seen = await checkAsked(room.id, s0.words, s0.known);
        if (stale()) return;
        if (seen.kind === "landed") { dispatch({ t: "checked", r: "landed" }); adopt(seen.entries, q); return; }
      }
      await sendInner(q);
    });
  };

  // rw-research-text-check: the answer is looked at before it becomes a steer; the window opens only when something private is found
  const steering = useRef(""), step = useRef("");
  const check = useTextCheck({
    place: "chat", scope: room.id,
    before: async () => { const p = await steerPoint(runId ?? ""); if (!p.ok) throw new NoPoint(p.why); step.current = p.stepId; }, // the run may move on while the window is open
    start: ([words], review, signal) => steer(runId ?? "", step.current, words, review, signal),
    started: ({ repeated }) => setSay({ entry: steering.current, tone: "ok", text: repeated ? already(repeated, "text") : "A steer from this answer was added to the run." }),
    explain: steerProblem,
    say: (text) => setSay(text ? { entry: steering.current, tone: "err", text } : null),
  });
  const useAsSteer = (e: Entry, from: HTMLElement) => {
    if (!runId || busy || check.busy) return;
    steering.current = e.id;
    check.go([e.body], from);
  };

  const saveAsRevision = async (e: Entry) => {
    if (busy) return;
    setConfirm(null); setSay(null); setBusy(true);
    const r = await saveRevision(s.id ?? "", e.body);
    if (stale()) return;
    setBusy(false);
    setSay({ entry: e.id, tone: r.ok ? "ok" : "err", text: r.message });
  };

  const off = room.chat !== "on";
  const noAsk = mode === "ask" && (off || s.gone);
  const quiet = mode === "ask" && !off && !s.gone; // the usual hint is read to a screen reader only; a hint that changes what the box does is shown

  return (
    <div className="chat-open" data-testid="chat-open" data-kind={room.kind}>
      {check.dialog}
      <header className="card chat-head" data-testid="chat-head">
        <div className="chat-head-main">
          <h2 className="chat-head-row" data-testid="chat-about"><span className="meta">This chat is about</span><span className={"kind " + KIND_CLASS[room.kind]} data-testid="head-kind">{KIND_WORD[room.kind]}</span></h2>
          <span className="chat-head-title" data-testid="head-title">{subjectTitle}</span>
          {s.private && <span className="meta" data-testid="head-private">Private to you.</span>}
          <span className="meta">It can see: <span data-testid="head-see">{canSee(room)}</span></span>
          <span className="meta">Citations go to: <b data-testid="head-goes">{goesToText(room, { lockedTitle: locked?.title, doc })}</b></span>
          {room.kind === "document" && doc.kind === "present" && <span className="meta chat-bound" data-testid="head-bound">Bound to this document; locking another document does not change it.</span>}
        </div>
        <div className="chat-head-actions">
          {back && <Link to={back.to} className="btn sm" data-testid="head-back">{back.label}</Link>}
          <button type="button" className="btn sm" data-testid="change-about" onClick={onChange}>Change what it is about</button>
        </div>
      </header>

      {s.gone && <p className="note" role="status" data-testid="subject-gone">What this chat was about is no longer available. Earlier messages stay; new questions are refused.</p>}

      <div className="chat-body">
        <section className="card chat-talk" aria-label="Messages and reply">
          <ol className="chat-msgs" aria-label="Messages" data-testid="msgs">
            {entries.length === 0 && <li className="empty" data-testid="msgs-empty">Nothing asked yet.</li>}
            {entries.map((e) => (
              <li key={e.id} className={"msg " + e.kind} data-testid="msg" data-kind={e.kind} data-entry={e.id}>
                <h3 className="msg-who sr-only">{e.kind === "user" ? "You" : e.kind === "dossier" ? "Dossier" : "Answer"}</h3>
                {e.kind === "assistant" ? <Body text={e.body} entry={e.id} cites={e.cites} /> : <p className="chat-text" data-testid="msg-text">{e.body}</p>}
                {e.kind === "assistant" && e.local === "private-local" && <p className="meta" data-testid="msg-local">This answer used your private items and came from the local model.</p>}
                {e.kind === "assistant" && e.cites.length > 0 && (
                  <span className="meta chat-from" data-testid="cites">from{" "}
                    <span className="cite" data-testid="cites-chip">
                      {e.cites.map((c, k) => {
                        const label = citeLabel(c, titleOf, stateOf);
                        return (
                          <span key={c.n} id={`cite-${e.id}-${c.n}`} tabIndex={-1} className="cite-i" data-testid="cite" data-source={c.sourceId} data-kind={c.kind}>
                            {k > 0 && ", "}<span className="cite-n">[{c.n}]</span>{" "}
                            {isSharedCite(c) ? <Link to={itemUrl("source", c.sourceId)} data-testid="cite-link">{label}</Link> : <span data-testid="cite-label">{label}</span>}
                            {c.private && <span> (only you can see this)</span>}
                          </span>
                        );
                      })}
                    </span>
                  </span>
                )}
                {e.kind === "assistant" && (runId || room.kind === "idea") && (
                  <div className="msg-actions" role="group" aria-label="What to do with this answer" data-testid="actions">
                    {runId && <button type="button" className="btn sm pri" data-testid="act-steer" disabled={busy || check.busy} aria-describedby={uid + "q" + e.id} onClick={(ev) => useAsSteer(e, ev.currentTarget)}>Use this: steer</button>}
                    {room.kind === "idea" && <button type="button" className="btn sm" data-testid="act-revision" disabled={busy} onClick={() => setConfirm(e.id)}>Save as a revision of the idea</button>}
                  </div>
                )}
                {e.kind === "assistant" && runId && <p className="meta quiet-line" id={uid + "q" + e.id} data-testid="steer-quiet">{QUIET.chat}{steering.current === e.id && check.working}</p>}
                {confirm === e.id && (
                  <div key={"confirm-" + e.id} className="confirm" role="group" aria-label="Confirm the new revision" data-testid="confirm-revision" data-entry={e.id}>
                    <p>This answer becomes the idea's next wording. Earlier runs stay with theirs.</p>
                    <div className="confirm-actions">
                      <button type="button" className="danger" data-testid="confirm-yes" onClick={() => void saveAsRevision(e)}>Save as a revision</button>
                      <button type="button" data-testid="confirm-no" onClick={() => setConfirm(null)}>Cancel</button>
                    </div>
                  </div>
                )}
                <div role="status" aria-live="polite" className="msg-say" data-testid={"say"}>{say && say.entry === e.id && <p className={say.tone === "err" ? "err" : "meta"} data-testid="say-text">{say.text}</p>}</div>
              </li>
            ))}
          </ol>

          <form className="chat-reply" data-testid="compose" onSubmit={(ev) => { ev.preventDefault(); void send(); }}>
            <div className="chat-modes" role="group" aria-label="What the box does">
              <button type="button" className="fl" data-testid="mode-ask" aria-pressed={mode === "ask"} onClick={() => setMode("ask")}>Ask</button>
              <button type="button" className="fl" data-testid="mode-search" aria-pressed={mode === "search"} onClick={() => setMode("search")}>Search results</button>
            </div>
            <div className="chat-replybar">
              <label htmlFor={uid + "-q"} className="meta">{mode === "ask" ? "Reply" : "Search"}</label>
              <input type="text" id={uid + "-q"} data-testid="compose-text" maxLength={MAX_QUESTION} value={text} onChange={(ev) => setText(ev.target.value)}
                placeholder={mode === "ask" ? PLACEHOLDER[room.kind] : "What to search for"} disabled={sending || noAsk} aria-describedby={uid + "-hint"} autoComplete="off" />
              <button type="submit" className="btn pri sm" data-testid="compose-send" disabled={sending || !text.trim() || noAsk}>{sending ? "Asking" : mode === "search" ? "Search" : "Send"}</button>
            </div>
            <p className={"meta" + (quiet ? " sr-only" : "")} id={uid + "-hint"} data-testid="compose-hint">
              {mode === "search"
                ? "Search results mode lists what the library holds on this. It does not ask the model and adds nothing to the chat."
                : off ? "Chat is not switched on on this server, so questions are refused."
                  : s.gone ? "What this chat was about is gone, so new questions are refused."
                    : "The model answers from what this chat can see and cites it."}
            </p>
            <div role="status" aria-live="polite" data-testid="compose-problem-box">{(askS.k === "refused" || askS.k === "blocked" || askS.k === "maybe") && (
              <div data-testid="compose-problem"><AskFailure s={askS} box={text} ideaId={room.kind === "idea" ? s.id : null} send={retrySend} check={checkAgain} /></div>
            )}</div>
          </form>
        </section>

        <UsedPanel room={room} entries={entries} subject={subject} titleOf={titleOf} doc={doc} onVanished={() => setVanished(true)} retryIdeaDoc={() => { setIdeaDoc("loading"); setIdeaTick((n) => n + 1); }} stateOf={stateOf} retryStates={retryStates} stale={stale} />
      </div>

      {mode === "search" && asked && (
        <section className="card" aria-label="Search results" data-testid="search-mode">
          <PickerResults key={asked} query={asked} limit={10} label={"Results for " + asked} testId="chat-search"
            open={(item, content) => item.kind === "source"
              ? <Link to={itemUrl("source", item.id)} className="row" data-testid="hit" onClick={() => titles.remember("source", item.id, item.title)}>{content}</Link>
              : <Link to="/library" className="row" data-testid="hit">{content}</Link>}
            extra={(i) => i.kind === "source" ? <button type="button" data-testid="hit-chat" onClick={() => onStart("source", i.id)}>Chat about this source</button> : null} />
          <MyDocuments key={"docs-" + asked} q={asked} onStart={onStart} />
        </section>
      )}
    </div>
  );
}

const PLACEHOLDER: Record<Kind, string> = {
  document: "Ask about this document", library: "Ask the whole library", session: "Ask about this run", choice: "Tell it what matters to you",
  idea: "Refine the idea", source: "Ask about this source",
};

// your own documents that match the search (the shared search never returns a document): each can open a chat about it
function MyDocuments({ q, onStart }: { q: string; onStart: (k: Kind, id: string | null) => void }) {
  const [rows, setRows] = useState<PickerItem[] | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    searchMyDocuments(q, new AbortController().signal).then((r) => { if (live.current) setRows(r); }, () => { if (live.current) setRows([]); });
    return () => { live.current = false; };
  }, [q]);
  if (!rows || rows.length === 0) return null;
  const chat = async (path: string) => { const id = await documentId(path); if (id) onStart("document", id); };
  return (
    <div data-testid="search-docs">
      <h3>Your documents</h3>
      <ul className="plain">
        {rows.slice(0, 10).map((d) => <li key={d.id} className="doc-hit"><span className="chat-title" data-testid="doc-hit">{d.title}</span> <button type="button" data-testid="doc-hit-chat" onClick={() => void chat(d.id)}>Chat about this document</button></li>)}
      </ul>
    </div>
  );
}
