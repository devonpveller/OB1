// rwr-r4-home-chat round 3: the sent question and the box of EACH chat, kept in memory for the person on this page, and the three things that can be done with
// them (Send, Retry, Check again). It lives outside the screen on purpose: changing chat, or leaving the screen and coming back, loses neither the question nor
// the typed text, and a press that has started is carried out (same person, same page) wherever the person has moved to meanwhile. A chat's words are never shown
// in another chat (one store per chat id), never written to the browser, and dropped with the person (a state reset, or another subject asking for a store).
//
// THE SEND PATH: person check, page (epoch) check, POST. NOTHING asynchronous comes between the last check and the POST: no read of the chat before it (what
// landed is told apart afterwards, from the ids the page had at the click and the server's own stamp: ask-state.ts `landedIn`).
//
// THE CHAT'S ENTRIES come in through `take` and nowhere else (chat-data.ts hands every read and every answer to it): each arrival is judged against the sent
// question (ask-state.ts "entries"), whatever brought it, so the card can never say "not there" beside a thread that shows it.
//
// Every await on the way has a limit: whoami (WHOAMI_LIMIT, editor-data signedState), the ask (ASK_LIMIT_MS), each read back (READ_BACK_MS, at most three).
import { serverNow } from "../../lib/api";
import { onStateReset, stateEpoch } from "../../lib/state";
import { whyNotRead } from "../../components/failure/GuardedFailure";
import { ask, readAgain, type Entry, type Take } from "./chat-data";
import { boxAfterLanding, landedIn, NONE, step, type AskState, type Ev } from "./ask-state";

export type AskView = { ask: AskState; text: string; entries: Entry[]; landings: number; busy: boolean };

export class ChatAskStore {
  private view: AskView = { ask: NONE, text: "", entries: [], landings: 0, busy: false };
  private subs = new Set<() => void>();
  constructor(readonly subject: string, readonly epoch: number, readonly roomId: string) {}

  get = (): AskView => this.view;
  subscribe = (f: () => void): (() => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<AskView>) { this.view = { ...this.view, ...p }; this.subs.forEach((f) => f()); }
  // the one place the state moves: whatever brought it to "landed", the box is cleared only if it still holds exactly those words
  private dispatch(e: Ev) {
    const before = this.view.ask, next = step(before, e);
    if (next === before) return;
    this.set(next.k === "landed" && before.k !== "landed"
      ? { ask: next, text: boxAfterLanding(this.view.text, next.words), landings: this.view.landings + 1 }
      : { ask: next });
  }
  setText = (text: string) => { this.set({ text }); this.dispatch({ t: "typed" }); };
  /** THE one door for entries from the server. "all" = the whole chat as read: it replaces what was held, keeping only entries newer than everything in it
   *  (an answer that arrived after that read was made). "new" = what one answer added. */
  take: Take = (entries, how) => {
    if (this.dead()) return;
    const top = entries.reduce((n, e) => Math.max(n, e.seq), 0);
    const kept = this.view.entries.filter((e) => (how === "all" ? e.seq > top : !entries.some((x) => x.id === e.id)));
    const all = [...entries, ...kept].sort((a, b) => a.seq - b.seq);
    this.set({ entries: all });
    this.dispatch({ t: "entries", entries: all });
  };

  // the page was reset (the person signed out, or another one is here): this store is dead, nothing more is sent or said from it
  private dead = () => this.epoch !== stateEpoch();
  private state = (): AskState => this.view.ask;
  // one action at a time for this chat (set at once: a second click in the same tick does nothing)
  private async once(run: () => Promise<void>): Promise<void> {
    if (this.view.busy) return;
    this.set({ busy: true });
    try { await run(); } finally { this.set({ busy: false }); }
  }
  private async post(words: string, known: string[], since: number): Promise<void> {
    const why = await whyNotRead(this.subject, this.epoch); // the person, then the page's epoch ...
    if (this.dead()) return;
    if (why) { this.dispatch({ t: "blocked", act: "send", why, words }); return; }
    this.dispatch({ t: "begin", words, known, since });
    const out = await ask(this.roomId, words, this.take);   // ... then the POST, at once
    if (this.dead()) return;
    if (out.ok) { this.dispatch({ t: "answered" }); return; }
    if (out.why !== "lost") { this.dispatch({ t: "refused", why: out.why, status: out.status }); return; }
    this.dispatch({ t: "lost", how: out.how, status: out.status });
    this.dispatch({ t: "entries", entries: this.view.entries }); // a read may have brought the question while the POST was out
    await this.look();
  }
  // read the chat for the maybe's question: `take` judges what it holds; if it is still a maybe the card learns how the read went
  private async look(): Promise<void> {
    if (this.state().k !== "maybe") return;
    const newest = newChatRead(this.roomId);
    // Once the chat has been read again from the screen, this check is the older read: it says nothing about how it went. One thing it may still say,
    // because it can never stop being true: the question IS in the chat (so a Send that looks first never sends it a second time).
    const read = await readAgain(this.roomId, (entries, how) => {
      const s = this.state();
      if (newest() || (s.k === "maybe" && landedIn(entries, s.known, s.words, s.since))) this.take(entries, how);
    });
    if (this.dead() || !newest()) return;
    this.dispatch({ t: "checked", r: read ? "not-seen" : "unread" });
  }

  /** Send: `shown` are the entries on the page at the click. */
  send(words: string, shown: readonly Entry[]): Promise<void> {
    const since = serverNow(), known = shown.map((e) => e.id); // at the click
    return this.once(async () => {
      const s = this.view.ask;
      // the same words while a maybe stands: look in the chat FIRST; if the question is there it is shown and nothing is sent; otherwise send once (they pressed Send)
      if (s.k === "maybe" && s.words === words) {
        const why = await whyNotRead(this.subject, this.epoch);
        if (this.dead()) return;
        if (this.state().k === "landed") return; // it was found while the who-am-I was out: it is shown, nothing is sent
        if (why) { this.dispatch({ t: "blocked", act: "send", why, words }); return; }
        await this.look();
        if (this.dead()) return;
        if (this.state().k === "landed") return;
      }
      await this.post(words, known, since);
    });
  }
  /** Retry of a refusal or of a blocked send: only while the box holds the sent words. */
  retry(shown: readonly Entry[]): Promise<void> {
    const since = serverNow(), known = shown.map((e) => e.id);
    return this.once(async () => {
      const s = this.view.ask;
      if ((s.k !== "refused" && s.k !== "blocked") || this.view.text.trim() !== s.words) return;
      await this.post(s.words, known, since);
    });
  }
  /** "Check again" on a maybe: reads the chat and sends NOTHING. */
  check(): Promise<void> {
    return this.once(async () => {
      const s = this.view.ask;
      if (s.k !== "maybe") return;
      const why = await whyNotRead(this.subject, this.epoch);
      if (this.dead()) return;
      if (why) { this.dispatch({ t: "blocked", act: "read", why, words: s.words }); return; }
      await this.look();
    });
  }
}

const stores = new Map<string, ChatAskStore>(); // by chat id; only the current person's, on the current page
onStateReset(() => stores.clear());

// THE READS OF ONE CHAT ARE NUMBERED: a read that is old when it ends hands the store nothing, so it cannot change the thread or a card.
const reads = new Map<string, number>();
/** A read for the open chat, or a Check again: every earlier read of this chat is old from now. Ask the answer whether this one still is the newest. */
export function newChatRead(roomId: string): () => boolean {
  const mine = (reads.get(roomId) ?? 0) + 1;
  reads.set(roomId, mine);
  return () => reads.get(roomId) === mine;
}
/** A read for the title in the list of chats: a later read of the open chat makes it old; it makes none old. */
export function listChatRead(roomId: string): () => boolean {
  const seen = reads.get(roomId) ?? 0;
  return () => (reads.get(roomId) ?? 0) === seen;
}

/** The chat's store if it has one (a read that is only for the list of chats makes none). */
export const peekAskStore = (roomId: string): ChatAskStore | undefined => stores.get(roomId);

export function chatAskStore(subject: string, roomId: string): ChatAskStore {
  const epoch = stateEpoch();
  for (const [k, v] of stores) if (v.subject !== subject || v.epoch !== epoch) stores.delete(k); // another person, or a reset page: their words are dropped
  let s = stores.get(roomId);
  if (!s) stores.set(roomId, (s = new ChatAskStore(subject, epoch, roomId)));
  return s;
}
