// rwr-r4-home-chat round 2: THE QUESTION THAT WAS SENT is ONE value with a state, not three loose things (a ref, the box, a card). Pure: no React, no network.
//   none      nothing is pending
//   sending   the guard passed and the POST is out (or about to be): the words and the ids of the chat's entries BEFORE it
//   refused   the workbench itself refused it (the route's own code or a 4xx): NOT written, so "not kept" is true
//   blocked   the person or the page was not confirmed BEFORE the write: no POST was made, so "sent to no one" is true. Only from `none` / a settled state.
//   maybe     the answer to a POST did not come back (or was not the chat server's): it MAY be in the chat. It ends ONLY by (1) finding the question in the
//             chat (landed), (2) the person pressing Send knowingly (begin), (3) leaving. A failed check, a failing whoami, being signed out, another person:
//             none of them turns it into anything that says "not sent" or offers to send; they only add a NOTE about why this check did not work.
//   landed    the question is in the chat
// The state machine below is the whole rule; `test/ask-state.test.ts` drives it with random sequences.
import type { AskWhy } from "./chat-data";

export type LostHow = "dropped" | "limit" | "not-chat" | "status";
export type Why = "other" | "out" | "unknown" | "moved";
export type Note =
  | { kind: "not-seen" }                         // the chat was read just now and the question is not in it YET (a write can land seconds later)
  | { kind: "unread" }                           // the chat could not be read
  | { kind: "who"; act: "read" | "send"; why: Why }; // who is signed in could not be confirmed: nothing was read / nothing new was sent

export type AskState =
  | { k: "none" }
  | { k: "sending"; words: string; known: string[]; since: number }
  | { k: "refused"; words: string; why: AskWhy; status: number }
  | { k: "blocked"; words: string; why: Why }
  | { k: "maybe"; words: string; known: string[]; since: number; how: LostHow; status: number; note: Note | null }
  | { k: "landed"; words: string };

export type Ev =
  | { t: "begin"; words: string; known: string[]; since: number }
  | { t: "answered" }
  | { t: "refused"; why: AskWhy; status: number }
  | { t: "lost"; how: LostHow; status: number }
  | { t: "entries"; entries: readonly { id: string; kind: string; body: string; at: string }[] } // entries of the chat arrived from the server, by any path
  | { t: "checked"; r: "not-seen" | "unread" }                                                    // a Check again's read is over and the question was not in it, or it failed
  | { t: "typed" }                                                                                  // the person went on: what the last read showed is no longer the latest thing
  | { t: "blocked"; act: "read" | "send"; why: Why; words: string }
  | { t: "leave" };

export const NONE: AskState = { k: "none" };

/** A note about what a read showed is true only while that read is the latest thing that happened. */
const withoutReadNote = (s: Extract<AskState, { k: "maybe" }>): AskState => (s.note && s.note.kind !== "who" ? { ...s, note: null } : s);

export function step(s: AskState, e: Ev): AskState {
  switch (e.t) {
    case "begin": return s.k === "sending" ? s : { k: "sending", words: e.words, known: e.known, since: e.since }; // one at a time; a maybe is replaced only here, by a knowing press
    case "answered": return s.k === "sending" ? { k: "landed", words: s.words } : s;
    case "refused": return s.k === "sending" ? { k: "refused", words: s.words, why: e.why, status: e.status } : s;
    case "lost": return s.k === "sending" ? { k: "maybe", words: s.words, known: s.known, since: s.since, how: e.how, status: e.status, note: null } : s;
    case "entries": // EVERY arrival is judged for a maybe: the question is in the chat, or what an earlier read showed is out of date
      if (s.k !== "maybe") return s;
      return landedIn(e.entries, s.known, s.words, s.since) ? { k: "landed", words: s.words } : withoutReadNote(s);
    case "checked":
      return s.k === "maybe" ? { ...s, note: { kind: e.r === "unread" ? "unread" : "not-seen" } } : s;
    case "typed":
      return s.k === "maybe" ? withoutReadNote(s) : s;
    case "blocked":
      if (s.k === "maybe") return { ...s, note: { kind: "who", act: e.act, why: e.why } };   // a maybe stands, whatever the guard says
      if (e.act === "send" && s.k !== "sending") return { k: "blocked", words: e.words, why: e.why };
      return s;
    case "leave": return NONE;
  }
}

/** How far before the click (on the server's clock) an entry may be stamped and still be the one this click wrote: the server's clock is read from the
 *  answers' Date header, which is cut to whole seconds and taken before the answer travelled, so it is never later than the true time; 2 s covers the cut. */
export const SINCE_SLACK_MS = 2000;

/** Is `words` in the chat as the entry this send wrote: kind "user", an id the page did not have at the click, the same words, and stamped by the server no
 *  earlier than the click (less the slack). An entry with no readable stamp never counts. Nothing is read before the send to tell this. */
export function landedIn(entries: readonly { id: string; kind: string; body: string; at: string }[], known: readonly string[], words: string, since: number): boolean {
  const seen = new Set(known);
  const w = words.trim();
  return entries.some((e) => e.kind === "user" && !seen.has(e.id) && e.body.trim() === w && Date.parse(e.at) >= since - SINCE_SLACK_MS);
}

/** The box belongs to the person: after a landing it is cleared only when it still holds exactly the words that landed. */
export const boxAfterLanding = (box: string, words: string): string => (box.trim() === words.trim() ? "" : box);
/** How the box compares with the words that were sent: every sentence about "the box" is derived from this. */
export const boxVs = (box: string, words: string): "same" | "changed" => (box.trim() === words.trim() ? "same" : "changed");

/** Does the card of this state tell the person nothing was sent? Only a state in which no POST was made may. */
export const saysNotSent = (s: AskState): boolean => s.k === "blocked";
/** Does a SEND action exist on the card of this state? A maybe card has none (by type: its button only reads). */
export const offersSend = (s: AskState, box: string): boolean =>
  (s.k === "refused" || s.k === "blocked") && boxVs(box, s.words) === "same";
