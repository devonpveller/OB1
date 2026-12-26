// rwr-r4-home-chat round 3: the sent question and the box of EACH chat, kept in memory for the person on this page, and the three things that can be done with
// them (Send, Retry, Check again). It lives outside the screen on purpose: changing chat, or leaving the screen and coming back, loses neither the question nor
// the typed text, and a press that has started is carried out (same person, same page) wherever the person has moved to meanwhile. A chat's words are never shown
// in another chat (one store per chat id), never written to the browser, and dropped with the person (a state reset, or another subject asking for a store).
//
// THE SEND PATH: person check, page (epoch) check, POST. NOTHING asynchronous comes between the last check and the POST: no read of the chat before it (what
// landed is told apart afterwards, from the ids the page had at the click and the server's own stamp: ask-state.ts `landedIn`).
//
// Every await on the way has a limit: whoami (WHOAMI_LIMIT, editor-data signedState), the ask (ASK_LIMIT_MS), each read back (READ_BACK_MS, at most three).
import { serverNow } from "../../lib/api";
import { onStateReset, stateEpoch } from "../../lib/state";
import { whyNotRead } from "../../components/failure/GuardedFailure";
import { ask, checkAsked, type Entry } from "./chat-data";
import { boxAfterLanding, NONE, step, type AskState, type Ev } from "./ask-state";

export type AskView = { ask: AskState; text: string; arrived: Entry[]; landings: number; busy: boolean };

/** The entries of a chat as read, with the ones that arrived since, once each, in the chat's order. */
export function mergeEntries(read: Entry[], arrived: Entry[]): Entry[] {
  if (!arrived.length) return read;
  const byId = new Map(read.map((e) => [e.id, e]));
  for (const e of arrived) if (!byId.has(e.id)) byId.set(e.id, e);
  return byId.size === read.length ? read : [...byId.values()].sort((a, b) => a.seq - b.seq);
}

export class ChatAskStore {
  private view: AskView = { ask: NONE, text: "", arrived: [], landings: 0, busy: false };
  private subs = new Set<() => void>();
  constructor(readonly subject: string, readonly epoch: number, readonly roomId: string) {}

  get = (): AskView => this.view;
  subscribe = (f: () => void): (() => void) => { this.subs.add(f); return () => { this.subs.delete(f); }; };
  private set(p: Partial<AskView>) { this.view = { ...this.view, ...p }; this.subs.forEach((f) => f()); }
  private dispatch(e: Ev) { this.set({ ask: step(this.view.ask, e) }); }
  setText = (text: string) => this.set({ text });
  /** a chat just read that already holds everything that arrived needs no copy of it any more */
  seen(read: readonly Entry[]) {
    const ids = new Set(read.map((e) => e.id));
    if (this.view.arrived.length && this.view.arrived.every((e) => ids.has(e.id))) this.set({ arrived: [] });
  }

  // the page was reset (the person signed out, or another one is here): this store is dead, nothing more is sent or said from it
  private dead = () => this.epoch !== stateEpoch();
  private landed(entries: Entry[], words: string) {
    this.set({ arrived: mergeEntries(this.view.arrived, entries), text: boxAfterLanding(this.view.text, words), landings: this.view.landings + 1 });
  }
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
    const out = await ask(this.roomId, words);              // ... then the POST, at once
    if (this.dead()) return;
    if (out.ok) { this.dispatch({ t: "answered" }); this.landed(out.entries, words); return; }
    if (out.why !== "lost") { this.dispatch({ t: "refused", why: out.why, status: out.status }); return; }
    this.dispatch({ t: "lost", how: out.how, status: out.status });
    await this.look();
  }
  // read the chat for the maybe's question; the state learns what that read showed (or that it could not be read)
  private async look(): Promise<boolean> {
    const s = this.view.ask;
    if (s.k !== "maybe") return false;
    const seen = await checkAsked(this.roomId, s.words, s.known, s.since);
    if (this.dead()) return false;
    this.dispatch({ t: "checked", r: seen.kind === "landed" ? "landed" : seen.kind === "unread" ? "unread" : "not-seen" });
    if (seen.kind !== "landed") return false;
    this.landed(seen.entries, s.words);
    return true;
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
        if (why) { this.dispatch({ t: "blocked", act: "send", why, words }); return; }
        if (await this.look()) return;
        if (this.dead()) return;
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

export function chatAskStore(subject: string, roomId: string): ChatAskStore {
  const epoch = stateEpoch();
  for (const [k, v] of stores) if (v.subject !== subject || v.epoch !== epoch) stores.delete(k); // another person, or a reset page: their words are dropped
  let s = stores.get(roomId);
  if (!s) stores.set(roomId, (s = new ChatAskStore(subject, epoch, roomId)));
  return s;
}
