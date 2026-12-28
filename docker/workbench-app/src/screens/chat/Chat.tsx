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
import { moveCount, navigate, replaceUrl, useRoute } from "../../lib/router";
import { getLockedDocument, stateEpoch, subscribeState } from "../../lib/state";
import { ideaDocument } from "./used-data";
import { ItemPicker, PickerResults, type PickerItem } from "../../components/picker";
import { titles } from "../../lib/recent";
import { itemUrl, searchMyDocuments } from "../library/library-data";
import { readIdeas, type IdeaRow } from "../ideas/ideas-data";
import { readRuns, type RunRow } from "../research/runs-data";
import { words, type Words } from "../../components/failure";
import { focusIfFree } from "../../lib/focus";
import { GuardedFailure, useRetryFocus, whyNotRead, type Blocked } from "../../components/failure/GuardedFailure";
import { READ_FIX, readDetails, readKindOf, readWithin, type ReadKind } from "../../components/failure/read-failure";
import { isLost, WRITE_LIMIT } from "../../lib/lost-answer";
import { UnreadableAnswer } from "../../lib/failure-text";
import { AskFailure } from "./AskFailure";
import { chatAskStore, listChatRead, newChatRead, peekAskStore } from "./ask-store";
import {
  backTo, canSee, docFact, findDocument, goesToText, isKind, KIND_WORD, LIST_CAP, MAX_QUESTION, openRoom, readRoom, readRooms,
  readSourceTitle, Refused, saveRevision, NoPoint, steer, steerPoint, steerProblem, type Cite, type Entry, type IdeaDocState, type Kind, type Room, type RoomRow,
} from "./chat-data";
import { UsedPanel, rowDomId } from "./UsedPanel";
import { isSharedCite, sourceKey, type StateOf } from "./used-model";
import { chipLabel, readSourceStates, type ChipState } from "../library/library-data";
import "./chat.css";

type Load<T> = { state: "loading" } | { state: "failed"; kind: ReadKind; details: string[] } | { state: "ok"; data: T };
// a chat that did not open: a READ that failed (Retry reads again), or opening it (a write that is safe to repeat) that got no usable answer
type OpenFailed = { state: "failed"; kind: ReadKind; details: string[]; again: () => Promise<void>; lost: boolean; blocked: Blocked | null };
// what the person can choose: a chat on a subject, or on one of their documents (which is looked up first, by its path)
export type Choice = { kind: Kind; id: string | null } | { doc: string };
// the choice that is under way, or how it ended badly. null = no choice is out: the screen shows the chat the address names
type Pending = null | { state: "waiting" } | { state: "refused" } | OpenFailed | { state: "no-doc"; why: ReadKind | "gone"; details: string[]; again: () => Promise<void> };
type Say = { entry: string; text: string; tone: "ok" | "err" } | null;

// An open that got no usable answer: the chat may be there or not. The card's second line is picked from WHAT CAME BACK, never one cause for all of them. (The
// kinds that are not here are the server's own refusals, which are not "lost": their line is the read table's.)
export const OPEN_UNSURE: Words = words("No usable answer came back, so this chat may or may not have been opened.");
export const OPEN_LOST_FIX: Partial<Record<ReadKind, Words>> = {
  server: words("No. The server answered with an error after the request was sent; it is not something in your settings."),
  unreachable: words("No. The connection dropped and no answer came; it is not something in your settings."),
  timeout: words("No. The server did not answer within the time this page waits; it is not something in your settings."),
  unreadable: words("No. What came back was not the server's usual answer (for example a sign-in page); it is not something in your settings."),
};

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
  // the title of each row. `unread`: a read of it failed or was refused, so the row shows the fallback or "No longer available"
  const [names, setNames] = useState<Record<string, { title: string; gone: boolean; unread?: boolean }>>({});
  // A title that was read always replaces an unread one. It replaces a title already read only when it comes from the newest read of that chat.
  const nameRow = useCallback((id: string, n: { title: string; gone: boolean; unread?: boolean }, newest: boolean) =>
    setNames((all) => (!newest && all[id] && (n.unread || !all[id].unread) ? all : { ...all, [id]: n })), []);
  // `view` is the chat the address names (read by loadRoom); `pending` is the choice that is out, drawn in its place
  const [view, setView] = useState<{ state: "none" } | { state: "loading" } | { state: "refused" } | OpenFailed | { state: "ok"; room: Room }>({ state: "none" });
  const [pending, setPending] = useState<Pending>(null);
  const open = pending ?? view;
  const [changing, setChanging] = useState(false);
  const live = useRef(true);
  const epoch = useRef(stateEpoch());
  const stale = () => !live.current || epoch.current !== stateEpoch();
  const search = typeof window === "undefined" ? "" : window.location.search;
  const roomId = clean.current ? params().get("room") : null;
  const about = clean.current ? params().get("about") : null;

  // EVERY READ THAT DRAWS IS NUMBERED, and only the newest one of its kind may change what is on the screen, whether it succeeds, fails or runs out of
  // time (the rule of Home's useCard). Kinds: the list of chats, the open chat; the pickers' lists number theirs below.
  const listTurn = useRef(0);
  const viewTurn = useRef(0);
  // A list that fails never replaces a list already known (a refresh after an ask keeps what is on the screen). One that never answers is cancelled at the
  // read limit, and the card says so.
  const loadList = useCallback((): Promise<void> => {
    const mine = ++listTurn.current;
    const latest = () => mine === listTurn.current && !stale();
    return readWithin((sig) => readRooms(sig)).then(
      (rows) => { if (latest()) setList({ state: "ok", data: rows }); },
      (e) => { if (latest()) setList((l) => (l.state === "ok" ? l : { state: "failed", kind: readKindOf(e), details: readDetails(e) })); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const listFocus = useRetryFocus(list.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="chat-row"]') ?? document.querySelector<HTMLElement>('[data-testid="new-chat"]'));
  useEffect(() => { live.current = true; loadList(); return () => { live.current = false; }; }, [loadList]);

  // each chat in the list says what it is about: the kind at once (it is in the list), the title once the chat has been read
  const rows = list.state === "ok" ? list.data : [];
  const rowsKey = rows.map((r) => r.id).join(",");
  const naming = useRef(new Set<string>()); // the chats whose title was asked for: one title read per chat
  useEffect(() => {
    const todo = rows.filter((r) => !names[r.id] && !naming.current.has(r.id)).slice(0, LIST_CAP);
    todo.forEach((r) => naming.current.add(r.id));
    let at = 0;
    const next = async () => {
      while (at < todo.length && !stale()) {
        const r = todo[at++];
        const still = listChatRead(r.id); // false once the chat was read for the screen: this one is the older then
        // Its entries go to nobody once it is the older one. Its TITLE (or that it has none) is always written where there is none yet: the screen's read
        // writes no title when it fails, so a row must not be left waiting for it.
        try {
          const room = await readRoom(r.id, (es, how) => { if (!stale() && still()) peekAskStore(r.id)?.take(es, how); });
          if (!stale()) nameRow(r.id, { title: room.subject.title, gone: room.subject.gone }, false);
        } catch (e) {
          if (!stale()) nameRow(r.id, { title: "", gone: e instanceof Refused, unread: true }, false);
        }
      }
    };
    void Promise.all([next(), next(), next()]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsKey]);

  // What went wrong when a chat did not open, as the card's state. A READ that failed is a read (Retry reads again); opening a chat on a subject is a WRITE
  // that the server answers with the one chat already there when it was opened before, so repeating it never makes a second one: a lost answer to it gets
  // the open's own words (OPEN_UNSURE, OPEN_LOST_FIX), and Retry opens it again (find-or-create).
  const failedOpen = (e: unknown, again: () => Promise<void>, wrote: boolean): OpenFailed =>
    ({ state: "failed", kind: readKindOf(e), details: readDetails(e), again, lost: wrote && (isLost(e) || e instanceof UnreadableAnswer), blocked: null });

  // ONE CHOICE OF CHAT AT A TIME, numbered, whatever door it comes through (a subject, a document, ?about=, a card's Retry, New chat, a chat in the list, Back).
  //   The latest wins. A choice that is no longer the latest sends nothing more, shows nothing and takes nobody anywhere.
  //   A choice that finishes always takes its waiting line or card away, whether or not the address changes.
  //   Then the keyboard goes to ONE place (`land`), only if nothing holds it: the open chat (its row in the list, else the box, else New chat), or the card's Retry.
  // Before the POST the person is checked (the server's own answer, signedState) and the page's epoch must not have moved. Every await has a limit: the document
  // lookup (READ_LIMIT_MS), who-am-I (WHOAMI_LIMIT), the write (WRITE_LIMIT, its request aborted).
  const turn = useRef(0);
  const land = useRef<"chat" | "card" | "new" | null>(null);
  const posting = useRef(new Map<string, Promise<string>>());
  const settled = useRef<string | null>(null); // the chat whose read the view shows the result of
  const viewNow = useRef(view);
  viewNow.current = view;
  /** Something newer than any choice that is out: it is abandoned, with its waiting line or card. */
  const abandon = useCallback(() => { turn.current++; setPending(null); }, []);
  // Any change of the address (also to the same one) is newer than a choice made before it: Back, a link, a chat picked in the list, and a choice's own.
  // This effect stands BEFORE the ?about= one, so an address that is itself a choice is abandoned first and chosen after, in one commit
  const moves = moveCount();
  const seenMoves = useRef(moves);
  useEffect(() => {
    if (seenMoves.current === moves) return;
    seenMoves.current = moves;
    abandon(); land.current = "chat";
  }, [moves, abandon]);
  // the same subject asked for while its POST is out shares that POST
  const postOpen = (kind: Kind, id: string | null): Promise<string> => {
    const key = kind + ":" + (id ?? "");
    let p = posting.current.get(key);
    if (!p) posting.current.set(key, (p = readWithin((sig) => openRoom(kind, id, sig), WRITE_LIMIT.ms).finally(() => posting.current.delete(key))));
    return p;
  };
  // `retry`: the card stays (its button is locked) while its own choice runs again
  const choose = async (c: Choice, retry = false): Promise<void> => {
    const mine = ++turn.current;
    const latest = () => mine === turn.current && !stale();
    setChanging(false);
    if (!retry) setPending({ state: "waiting" });
    // the card of this choice. Its Retry runs only while nothing newer was chosen: a press that was still asking who is signed in must not come back as the latest
    const card = (p: Exclude<Pending, null>) => { land.current = "card"; setPending(p); };
    const again = (next: Choice) => () => (mine === turn.current ? choose(next, true) : Promise.resolve());
    let target: { kind: Kind; id: string | null };
    if ("doc" in c) {
      const got = await findDocument(c.doc);
      if (!latest()) return;
      if (got.id === null) return card({ state: "no-doc", why: got.why, details: got.details, again: again(c) });
      target = { kind: "document", id: got.id };
    } else target = c;
    const why = await whyNotRead(subject, epoch.current);
    if (!latest()) return;
    if (why) return card({ state: "failed", kind: "refused", details: [], again: again(target), lost: false, blocked: why });
    try {
      const rid = await postOpen(target.kind, target.id);
      if (stale()) return;
      void loadList(); // it is open on the server, whether or not the person still wants it
      if (mine !== turn.current) return;
      const here = params().get("room") === rid;
      if (params().get("about")) replaceUrl("/chat?room=" + encodeURIComponent(rid)); else navigate("/chat?room=" + encodeURIComponent(rid));
      // the change of address (also to the same one) has taken the waiting line or card away and said where the keyboard goes
      if (here && viewNow.current.state !== "ok") void loadRoom(rid); // the address did not change, so nothing else reads it
    } catch (e) {
      if (!latest()) return;
      card(e instanceof Refused ? { state: "refused" } : failedOpen(e, again(target), true));
    }
  };

  // ?about=<kind>:<id> (or "library") opens the caller's chat on that subject, then the address names the chat
  useEffect(() => {
    if (!about) return;
    const [k, ...rest] = about.split(":");
    const id = rest.join(":");
    if (!isKind(k) || (k !== "library" && !id)) { setPending({ state: "refused" }); return; }
    void choose({ kind: k, id: k === "library" ? null : id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [about]);

  // `quiet` is the card's Retry: the card stays while it reads, and the keyboard is moved when the read ENDS (not before: the card's button is locked then)
  // Only the newest read of the open chat changes anything. An older one that ends late (also of the SAME chat: a row clicked again, another chat and back,
  // Retry then the row) changes no view, card, keyboard or typed text, and hands its entries to nobody.
  const loadRoom = useCallback((id: string, quiet = false): Promise<void> => {
    const mine = ++viewTurn.current;
    const latest = () => mine === viewTurn.current && !stale() && params().get("room") === id;
    const newest = newChatRead(id);
    if (!quiet) setView({ state: "loading" });
    const ended = () => { settled.current = id; if (quiet) land.current = "chat"; };
    // the card's Retry asks who is signed in first: it reads only while nothing newer was read, so it can never take the screen from a later read
    const again = () => (mine === viewTurn.current ? loadRoom(id, true) : Promise.resolve());
    // every read of the open chat hands its entries to the chat's store, which judges them against the sent question before the chat is drawn
    return readWithin((sig) => readRoom(id, (es, how) => { if (!stale() && newest() && !sig.aborted) chatAskStore(subject, id).take(es, how); }, sig)).then(
      (room) => {
        // the row's title is not the view: a good answer names its row also when the person has moved to another chat meanwhile
        if (!stale()) nameRow(id, { title: room.subject.title, gone: room.subject.gone }, newest());
        if (latest()) { ended(); setView({ state: "ok", room }); }
      },
      (e) => { if (latest()) { ended(); setView(e instanceof Refused ? { state: "refused" } : failedOpen(e, again, false)); } },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!roomId) { setView({ state: "none" }); return; }
    void loadRoom(roomId);
  }, [roomId, about, loadRoom, search]);

  const go = (id: string) => {
    setChanging(false);
    const here = params().get("room") === id;
    navigate("/chat?room=" + encodeURIComponent(id));
    if (here && viewNow.current.state !== "ok") void loadRoom(id);
  };
  // New chat, and "Change what it is about": the person has gone on, so what was out is abandoned; closing gives the keyboard back to New chat
  const change = (on: boolean) => { abandon(); setChanging(on); if (!on) land.current = "new"; };
  // where the keyboard goes when a choice has ended, once that place is drawn. Only if nothing holds it (focusIfFree)
  useEffect(() => {
    const want = land.current;
    if (!want) return;
    const q = (s: string) => document.querySelector<HTMLElement>(s);
    const newChat = q('[data-testid="new-chat"]');
    let to: HTMLElement | null = newChat;
    if (want === "card") to = q('[data-testid="chat-open-card"] [data-testid="fc-retry"]') ?? newChat;
    if (want === "chat") {
      if (pending !== null) return; // the change of address takes the waiting line or card away in this same commit: wait for the draw without it
      if (open.state === "loading" || open.state === "waiting") return;
      const room = params().get("room");
      // the address names no chat (Back to /chat): wait until the one drawn before it is gone
      if (!room && open.state !== "none") return;
      // the address names a chat: wait until what is drawn is THAT chat (not the one drawn before it)
      if (room && (open.state === "none" || (open.state === "ok" ? open.room.id !== room : settled.current !== room))) return;
      if (open.state === "ok") to = q('[data-testid="chat-row"][aria-current]') ?? q('[data-testid="compose-text"]:not(:disabled)') ?? newChat;
      else to = q('[data-testid="chat-open-card"] [data-testid="fc-retry"]') ?? newChat;
    }
    land.current = null;
    focusIfFree(to);
  });

  return (
    <div className="screen chat" data-testid="chat">
      <h1 className="sr-only">Chat</h1>
      <div className="chat-grid">
        <aside className="card chat-list" aria-label="Your chats" data-testid="chat-list">
          <button type="button" className="btn chat-new" data-testid="new-chat" onClick={() => change(!changing)} aria-expanded={changing}>+ New chat</button>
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
          {changing && <AboutPicker key="about" subject={subject} onChoose={choose} onCancel={() => change(false)} />}
          {open.state === "none" && !changing && <p className="empty" data-testid="chat-none">Pick a chat on the left, or start a new one.</p>}
          {(open.state === "loading" || open.state === "waiting") && <p className="meta" role="status" data-testid="chat-open-loading">Opening the chat...</p>}
          {open.state === "refused" && <p className="card refused" role="alert" data-testid="chat-refused">This chat is not available to you. It may have been removed, or it is not one you can open.</p>}
          {open.state === "no-doc" && (
            <div data-testid="chat-open-card">
              <div data-testid="about-doc-failed">
                <GuardedFailure subject={subject} what={words("That document could not be opened for a chat.")} kind={open.why === "gone" ? "refused" : open.why} details={open.details}
                  fix={open.why === "gone" ? words("No. It may have been moved or removed; it is not something in your settings.") : READ_FIX[open.why]}
                  next={words("Nothing was changed and no chat was opened. Retry looks the document up again; if it is gone, choose another one.")}
                  read={open.again} retryTimeoutMs={OPEN_LOCK_MS} />
              </div>
            </div>
          )}
          {open.state === "failed" && (
            <div data-testid="chat-open-card">
            <div data-testid="chat-open-failed">
              {open.blocked
                ? <GuardedFailure subject={subject} what={words("The chat was not opened: the person signed in could not be confirmed.")} kind="refused" details={[]}
                    fix={words("No. It is not something in your settings; reload the page if a different person is signed in.")}
                    next={words("Nothing was sent and nothing was opened. Retry checks who is signed in and opens it.")} read={open.again} retryTimeoutMs={OPEN_LOCK_MS} />
                : open.lost
                  ? <GuardedFailure subject={subject} what={OPEN_UNSURE} kind={open.kind} details={open.details}
                      fix={OPEN_LOST_FIX[open.kind] ?? READ_FIX[open.kind]}
                      next={words("Retry opens the chat on the same thing again. If it was opened the first time, Retry finds that one, so nothing is doubled.")}
                      read={open.again} retryTimeoutMs={OPEN_LOCK_MS} />
                  : <GuardedFailure subject={subject} what={words("The chat could not be opened.")} kind={open.kind} details={open.details} read={open.again} retryTimeoutMs={OPEN_LOCK_MS} />}
            </div>
            </div>
          )}
          {open.state === "ok" && <OpenChat key={open.room.id} room={open.room} subject={subject} onChange={() => change(true)} onAsked={loadList} onChoose={choose} />}
        </section>
      </div>
    </div>
  );
}

const KIND_CLASS: Record<Kind, string> = { idea: "k-idea", session: "k-run", document: "k-doc", library: "k-all", choice: "k-choice", source: "k-src" };
const THIS_ONE: Partial<Record<Kind, string>> = { document: " (this document)", idea: " (this idea)", source: " (this source)" };

// ── change what it is about / start a chat ──
function AboutPicker({ subject, onChoose, onCancel }: { subject: string; onChoose: (c: Choice) => void; onCancel: () => void }) {
  const [which, setWhich] = useState<"" | "document" | "source" | "idea" | "run">("");
  const [ideas, setIdeas] = useState<Load<IdeaRow[]>>({ state: "loading" });
  const [runs, setRuns] = useState<Load<RunRow[]>>({ state: "loading" });
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // each list is read with a time limit; a failure keeps its kind and its lines for the card, and Retry reads again WITHOUT blanking the card
  // only the newest read of each list may change it (another subject and back reads again while the first read is still out)
  const ideasTurn = useRef(0);
  const runsTurn = useRef(0);
  const loadIdeas = (): Promise<void> => {
    const mine = ++ideasTurn.current;
    const latest = () => live.current && mine === ideasTurn.current;
    return readWithin((sig) => readIdeas(sig)).then(
      (d) => { if (latest()) setIdeas({ state: "ok", data: d }); },
      (e) => { if (latest()) setIdeas({ state: "failed", kind: readKindOf(e), details: readDetails(e) }); });
  };
  const loadRuns = (): Promise<void> => {
    const mine = ++runsTurn.current;
    const latest = () => live.current && mine === runsTurn.current;
    return readWithin((sig) => readRuns(sig)).then(
      (d) => { if (latest()) setRuns({ state: "ok", data: d.runs }); },
      (e) => { if (latest()) setRuns({ state: "failed", kind: readKindOf(e), details: readDetails(e) }); });
  };
  useEffect(() => {
    if (which === "idea") { setIdeas({ state: "loading" }); void loadIdeas(); }
    if (which === "run") { setRuns({ state: "loading" }); void loadRuns(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [which]);
  const ideasFocus = useRetryFocus(ideas.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="about-idea"]'));
  const runsFocus = useRetryFocus(runs.state === "failed", () => document.querySelector<HTMLElement>('[data-testid="about-run"]'));
  return (
    <section className="card about" aria-label="What the chat is about" data-testid="about">
      <h2>What should the chat be about?</h2>
      <p className="meta">This opens a different chat. The one you have stays in your list.</p>
      <div className="about-kinds" role="group" aria-label="Subjects">
        <button type="button" data-testid="about-library" onClick={() => onChoose({ kind: "library", id: null })}>The library</button>
        <button type="button" data-testid="about-document" aria-pressed={which === "document"} onClick={() => setWhich("document")}>A document</button>
        <button type="button" data-testid="about-idea" aria-pressed={which === "idea"} onClick={() => setWhich("idea")}>An idea</button>
        <button type="button" data-testid="about-run" aria-pressed={which === "run"} onClick={() => setWhich("run")}>A research run</button>
        <button type="button" data-testid="about-source" aria-pressed={which === "source"} onClick={() => setWhich("source")}>A source</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      {which === "idea" && (ideas.state === "loading" ? <p className="meta" role="status">Loading...</p> : ideas.state === "failed"
        ? <div data-testid="about-ideas-failed" ref={ideasFocus.box}><GuardedFailure subject={subject} what={words("Your ideas could not be read.")} kind={ideas.kind} details={ideas.details} read={() => { ideasFocus.mark(); return loadIdeas(); }} /></div>
        : ideas.data.length === 0 ? <p className="empty">You have no ideas yet.</p>
          : <ul className="plain" data-testid="about-ideas">{ideas.data.map((i) => <li key={i.id}><button type="button" className="chat-row conv" data-testid="about-idea-row" onClick={() => onChoose({ kind: "idea", id: i.id })}><span className="chat-title">{i.title}</span></button></li>)}</ul>)}
      {which === "run" && (runs.state === "loading" ? <p className="meta" role="status">Loading...</p> : runs.state === "failed"
        ? <div data-testid="about-runs-failed" ref={runsFocus.box}><GuardedFailure subject={subject} what={words("Your research runs could not be read.")} kind={runs.kind} details={runs.details} read={() => { runsFocus.mark(); return loadRuns(); }} /></div>
        : runs.data.length === 0 ? <p className="empty">You have no research runs yet.</p>
          : <ul className="plain" data-testid="about-runs">{runs.data.map((r) => <li key={r.id}><button type="button" className="chat-row conv" data-testid="about-run-row" onClick={() => onChoose({ kind: "session", id: r.id })}><span className="chat-title">{r.question || "A research run"}</span></button></li>)}</ul>)}
      {which === "document" && (
        <ItemPicker mode="single" title="Which document?" subtitle="The chat reads that document's text and its references, nothing else."
          scope={{ kind: "library+mine" }} onlyKinds={["document"]} mineSearch={searchMyDocuments} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) onChoose({ doc: sel[0].id }); }} />
      )}
      {which === "source" && (
        <ItemPicker mode="single" title="Which source?" subtitle="The chat reads that one source, nothing else."
          scope={{ kind: "library" }} onlyKinds={["source"]} confirmLabel={() => "Chat about it"}
          onCancel={() => setWhich("")} onConfirm={(sel: PickerItem[]) => { if (sel[0]) onChoose({ kind: "source", id: sel[0].id }); }} />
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

function OpenChat({ room, subject, onChange, onAsked, onChoose }: { room: Room; subject: string; onChange: () => void; onAsked: () => void; onChoose: (c: Choice) => void }) {
  // the sent question and the box of THIS chat are kept in ask-store.ts (they outlive this component: a change of chat loses neither)
  const store = chatAskStore(subject, room.id);
  const view = useSyncExternalStore(store.subscribe, store.get);
  const askS = view.ask, text = view.text, sending = view.busy;
  const setText = (t: string) => store.setText(t);
  const entries = view.entries; // only what came through the store's `take`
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
  const [mode, setMode] = useState<Mode>("ask");
  const [asked, setAsked] = useState("");       // the search the Search results mode is showing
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

  // The ask is a WRITE (the question and the answer are written together); the whole of it, and what is known about it, is ask-store.ts and ask-state.ts:
  // person check, page check, POST, with nothing asynchronous between the last check and the POST; a lost answer is read back; a maybe ends only by finding the
  // question, by a knowing Send, or by leaving; the box is cleared only when it still holds exactly the words that landed.
  const landings = useRef(view.landings);
  useEffect(() => { if (view.landings === landings.current) return; landings.current = view.landings; onAsked(); }, [view.landings, onAsked]);
  const send = async () => {
    const q = text.trim();
    if (!q) return;
    if (mode === "search") { setAsked(q); return; }
    setSay(null);
    await store.send(q, entries);
  };
  const retrySend = () => { setSay(null); return store.retry(entries); };
  const checkAgain = () => { setSay(null); return store.check(); };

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
            extra={(i) => i.kind === "source" ? <button type="button" data-testid="hit-chat" onClick={() => onChoose({ kind: "source", id: i.id })}>Chat about this source</button> : null} />
          <MyDocuments key={"docs-" + asked} q={asked} onChoose={onChoose} />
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
function MyDocuments({ q, onChoose }: { q: string; onChoose: (c: Choice) => void }) {
  const [rows, setRows] = useState<PickerItem[] | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    searchMyDocuments(q, new AbortController().signal).then((r) => { if (live.current) setRows(r); }, () => { if (live.current) setRows([]); });
    return () => { live.current = false; };
  }, [q]);
  if (!rows || rows.length === 0) return null;
  return (
    <div data-testid="search-docs">
      <h3>Your documents</h3>
      <ul className="plain">
        {rows.slice(0, 10).map((d) => <li key={d.id} className="doc-hit"><span className="chat-title" data-testid="doc-hit">{d.title}</span> <button type="button" data-testid="doc-hit-chat" onClick={() => onChoose({ doc: d.id })}>Chat about this document</button></li>)}
      </ul>
    </div>
  );
}
