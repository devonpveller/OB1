// Every sentence inside the "Used in this chat" panel (rwr-chat-used-panel), in ONE place and ONE pure module: no React, no reads, no writes.
// The panel gives it FACTS (what is ticked, which document the chat goes to, what each row's write came to) and prints what it answers; it chooses no
// sentence of its own (test/chat-used-say.test.ts scans UsedPanel.tsx for that). The header of the chat reads the same document fact (chat-data docFact),
// so the header and the panel cannot tell two stories about the same document or idea.
import { words, wordsTable } from "../../components/failure";
import type { FailureCardProps, Words } from "../../components/failure";
import type { DocFact } from "./chat-data";
import type { Action, Why } from "./used-data";

export const ACTION_WORD: Record<Action, string> = { refs: "Add to references", coverage: "Add to Coverage", save: "Save for reading", flag: "Flag it" };
export const ALREADY_WORD: Record<Action, string> = { refs: "already there", coverage: "already on its list", save: "already saved for reading", flag: "already flagged" };
export const BUSY_WORD: Record<Action, string> = { refs: "Adding", coverage: "Adding", save: "Saving", flag: "Flagging" };
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// ── a row's own line after an action ──
export const ROW_WHY: Record<Why, string> = {
  gone: "it is no longer available", full: "that list is full", "no-document": "that document is not available", refused: "it was not accepted",
  failed: "it could not be sent just now", maybe: "the answer was lost, so it is not known whether it was saved", "too-long": "this claim is longer than the 2,000 characters Coverage takes: nothing was sent", "flags-unread": "your own flags could not be read first, so nothing was sent", "flags-timeout": "your own flags did not answer within 12 seconds, so nothing was sent", stopped: "not started: you pressed Stop", forbidden: "the server said you may not do this", "flags-incomplete": "you have more open flags of this kind than the page can read, so nothing was sent", "not-claim": "only claims go to Coverage", changed: "not sent: the person signed in changed",
  "signed-out": "not sent: you are signed out", unknown: "not sent: could not tell who is signed in",
};
export type Placed = { action: Action; state: "done" | "already" | "failed" | "skipped"; why?: Why };
export function rowLine(p: Placed): { tone: "err" | "meta"; text: string } {
  if (p.state !== "done" && p.state !== "already") return { tone: "err", text: `${ACTION_WORD[p.action]}: ${ROW_WHY[p.why ?? "failed"]}.` };
  return { tone: "meta", text: `${p.state === "already" ? "Already " : ""}${p.action === "refs" ? "added to references" : p.action === "coverage" ? "added to Coverage" : p.action === "save" ? "saved for reading" : "flagged"}.` };
}

// ── a row that cannot be ticked ──
export const PRIVATE_NOTE = "Only you can see this. It cannot be added, saved or flagged here.";
export const PRIVATE_NO_TICK = "only you can see this";
export const NO_TICK: Record<string, string> = { suppressed: "this source is hidden", unlinked: "this source was cut loose from the library", erased: "this source was erased", unavailable: "this source is no longer available to you" };
export const NO_TICK_OTHER = "this source cannot be used here";
export const tickLabel = (title: string, noTick: string | null, priv: boolean) => priv ? `${title}: ${noTick ?? "it cannot be ticked"}, so it cannot be ticked` : `Tick ${title}`;
export const flagLabel = (title: string, flagged: boolean) => `${flagged ? "Flagged ✓" : "Flag it"}: ${title}`;
export const FLAG_WORD = (flagged: boolean) => (flagged ? "Flagged ✓" : "Flag it");
export const cameIn = (answer: number, n: number | null) => `answer ${answer}` + (n ? ` · [${n}]` : "");

// ── the hint above the lists ──
export type HintFacts = { nTicked: number; nClaims: number; roomKind: string; doc: DocFact; hasCoverageTarget: boolean };
export function hintFor(f: HintFacts): string {
  const idea = f.roomKind === "idea";
  if (f.nTicked === 0) return "Tick sources or claims; the buttons act on the ticked ones only.";
  if (f.doc.kind === "loading") return "Looking up the idea's document...";
  if (f.doc.kind === "gone" && f.doc.whose === "idea") return "This idea is no longer available, so nothing can be added to its document from here, and nothing is sent to another document.";
  if (f.doc.kind === "gone") return idea ? "The idea's document is no longer available, so nothing can be added to it from here, and nothing is sent to another document." : "This chat's document is no longer available, so nothing can be added to it from here, and nothing is sent to another document.";
  if (f.doc.kind === "unreadable") return "The idea's document could not be read, so Add to Coverage is off. Retry reads it again.";
  if (!f.hasCoverageTarget) return "Add to Coverage needs a document: this chat has none, so it is off.";
  return f.nClaims === 0 ? "Add to Coverage works on ticked claims." : `Ready: acting on ${f.nTicked} ticked.`;
}
export const WORKING = "Working on the ticked rows...";
export const WORKING_ROW = "Working on this item...";
export const STOPPING = "Stopping after this one...";
export const progressLine = (action: Action, n: number, total: number, o: { from: "ticks" | "row"; stopping: boolean }) => (o.stopping ? STOPPING : o.from === "row" ? WORKING_ROW : total > 1 ? `${BUSY_WORD[action]} ${n} of ${total}...` : WORKING);
export const COUNT_LINE = (n: number) => (n ? `${n} ticked` : "nothing ticked");

// ── the note after a batch ──
export type NoteFacts = { action: Action; done: number; already: number; notStarted: number; unknown: number; total: number; from: "ticks" | "row"; target: { title: string } | null };
const PAST: Record<Action, string> = { refs: "added", coverage: "added", save: "saved", flag: "flagged" };
export function noteFor(f: NoteFacts): string {
  const bits: string[] = [];
  const where = f.target ? ` ${f.action === "refs" ? "to the references of" : "to the Coverage of"} “${f.target.title}”` : "";
  if (f.done) bits.push(`${f.action === "save" ? "Saved" : f.action === "flag" ? "Flagged" : "Added"} ${f.done}${f.action === "coverage" ? " claim" + (f.done === 1 ? "" : "s") : ""}${f.action === "refs" || f.action === "coverage" ? where : f.action === "save" ? " for reading (Library, Saved)" : ""}.`);
  if (f.done && f.action === "refs") bits.push("They wait in its References tab until you place them.");
  if (f.done && f.action === "flag") bits.push("See Cleanup, Flagged by you.");
  if (f.already) bits.push(`${plural(f.already, "item")} ${f.already === 1 ? "was" : "were"} ${ALREADY_WORD[f.action]}.`);
  if (f.unknown) bits.push(`${plural(f.unknown, "item")} may or may not have been ${PAST[f.action]}.`);
  if (f.notStarted) bits.push(f.from === "row" ? "Stopped: this item was not started." : `Stopped: ${f.done + f.already} of ${f.total} done, ${f.notStarted} not started${f.unknown ? `, ${f.unknown} not known` : ""}. The rest stay ticked.`);
  return bits.join(" ");
}

// ── the failure cards (the app's sentences, one literal per action and cause: the card refuses anything else) ──
// CERTAINTY: what the page KNOWS about a row after a write came to this cause. A sentence that says a row was "not saved", "not added", "not flagged" or
// that "nothing was sent" can only be built for a cause that is "refused" (the server answered no) or "not-sent" (the page never sent it): the table
// of those sentences is typed by DeniedKey, so a key for an unknown outcome ("maybe") does not compile in it. An unknown outcome has its own table, and every
// one of its sentences says "may or may not".
export type Certainty = "done" | "refused" | "unknown" | "not-sent";
export const CERTAINTY = {
  gone: "refused", full: "refused", "no-document": "refused", refused: "refused", failed: "refused", forbidden: "refused",
  maybe: "unknown",
  "too-long": "not-sent", "not-claim": "not-sent", "flags-unread": "not-sent", "flags-timeout": "not-sent", "flags-incomplete": "not-sent", stopped: "not-sent",
  changed: "not-sent", "signed-out": "not-sent", unknown: "not-sent",
} as const satisfies Record<Why, Exclude<Certainty, "done">>;
export type DeniedWhy = { [W in Why]: (typeof CERTAINTY)[W] extends "refused" | "not-sent" ? W : never }[Why];
export type MaybeWhy = Exclude<Why, DeniedWhy>;
export const isDenied = (w: Why): w is DeniedWhy => CERTAINTY[w] !== "unknown";
export type DeniedKey = `${Action}:${DeniedWhy}${"" | "-bound" | "-idea"}${"" | "-rest"}`;
type RowKey = `flag:${DeniedWhy}`;

const NOT_DONE = wordsTable({
  "refs:failed": words("Some of the ticked items were not added to the references: the server did not take them just now."),
  "coverage:failed": words("Some of the ticked claims were not added to Coverage: the server did not take them just now."),
  "save:failed": words("Some of the ticked items were not saved for reading: the server did not take them just now."),
  "flag:failed": words("Some of the ticked items were not flagged: the server did not take them just now."),
  "coverage:too-long": words("Some of the ticked claims are longer than the 2,000 characters Coverage takes, so they were not sent."),
  "flag:forbidden": words("Some of the ticked items were not flagged: the server said you may not do this."),
  "coverage:forbidden": words("Some of the ticked claims were not added to Coverage: the server said you may not do this."),
  "flag:flags-timeout": words("Some of the ticked items were not flagged: your own flags did not answer within 12 seconds, so a second flag could not be told from the first."),
  "flag:flags-unread": words("Some of the ticked items were not flagged: your own flags could not be read first, so a second flag could not be told from the first."),
  "flag:flags-incomplete": words("Some of the ticked items were not flagged: you have more open flags of this kind than the page can read (the newest 500), so it cannot tell whether they are already flagged."),
  "refs:no-document-bound": words("This chat's document is no longer available, so the ticked items were not added to it. Nothing is sent to another document."),
  "coverage:no-document-bound": words("This chat's document is no longer available, so the ticked claims were not added to its Coverage. Nothing is sent to another document."),
  "refs:no-document-bound-rest": words("This chat's document is no longer available, so the rest of the ticked items were not added to it. Nothing is sent to another document."),
  "coverage:no-document-bound-rest": words("This chat's document is no longer available, so the rest of the ticked claims were not added to its Coverage. Nothing is sent to another document."),
  "refs:no-document-idea": words("The idea's document is no longer available, so the ticked items were not added to it. Nothing is sent to another document."),
  "coverage:no-document-idea": words("The idea's document is no longer available, so the ticked claims were not added to its Coverage. Nothing is sent to another document."),
  "refs:no-document-idea-rest": words("The idea's document is no longer available, so the rest of the ticked items were not added to it. Nothing is sent to another document."),
  "coverage:no-document-idea-rest": words("The idea's document is no longer available, so the rest of the ticked claims were not added to its Coverage. Nothing is sent to another document."),
  "refs:gone": words("Some of the ticked items are no longer available, so they were not added to the references."),
  "coverage:gone": words("Some of the ticked claims are no longer available, so they were not added to Coverage."),
  "save:gone": words("Some of the ticked items are no longer available, so they were not saved for reading."),
  "flag:gone": words("Some of the ticked items are no longer available, so they were not flagged."),
  "refs:full": words("That document's to-place list is full, so some of the ticked items were not added."),
  "save:full": words("Your Saved list is full, so some of the ticked items were not saved. Nothing was removed to make room."),
  "refs:no-document": words("That document is not available, so the ticked items were not added to its references."),
  "coverage:no-document": words("That document is not available, so the ticked claims were not added to its Coverage."),
  "refs:no-document-rest": words("That document is not available, so the rest of the ticked items were not added to its references."),
  "coverage:no-document-rest": words("That document is not available, so the rest of the ticked claims were not added to its Coverage."),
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
} satisfies Partial<Record<DeniedKey, Words>>, words("Some of the ticked items were not handled."));
// one row's own Flag it (nothing is ticked for it): the same truths in words that do not say "ticked"
const NOT_DONE_ROW = wordsTable({
  "flag:failed": words("This item was not flagged: the server did not take it just now."),
  "flag:forbidden": words("This item was not flagged: the server said you may not do this."),
  "flag:flags-timeout": words("This item was not flagged: your own flags did not answer within 12 seconds, so a second flag could not be told from the first."),
  "flag:flags-unread": words("This item was not flagged: your own flags could not be read first, so a second flag could not be told from the first."),
  "flag:flags-incomplete": words("This item was not flagged: you have more open flags of this kind than the page can read (the newest 500), so it cannot tell whether it is already flagged."),
  "flag:gone": words("This item is no longer available, so it was not flagged."),
  "flag:refused": words("This item was not accepted as a flag."),
  "flag:changed": words("It was not flagged: the person signed in changed."),
  "flag:signed-out": words("It was not flagged: you are signed out."),
  "flag:unknown": words("It was not flagged: the app could not tell who is signed in."),
} satisfies Partial<Record<RowKey, Words>>, words("This item was not flagged."));
// an unknown outcome: the answer was lost, so the page does not know; every sentence says so
const MAYBE_WHAT = wordsTable({
  refs: words("Some of the ticked items may or may not have been added to the references: the answer did not come back."),
  coverage: words("Some of the ticked claims may or may not have been added to Coverage: the answer did not come back."),
  save: words("Some of the ticked items may or may not have been saved for reading: the answer did not come back."),
  flag: words("Some of the ticked items may or may not have been flagged: the answer did not come back."),
}, words("Some of the ticked items may or may not have been handled: the answer did not come back."));
const MAYBE_WHAT_ROW = words("This item may or may not have been flagged: the answer did not come back.");
const MAYBE_NO_FIX = wordsTable({
  refs: words("No. It is not something in your settings: the connection dropped or the server was busy, and the server may have added them."),
  coverage: words("No. It is not something in your settings: the connection dropped or the server was busy, and the server may have added them."),
  save: words("No. It is not something in your settings: the connection dropped or the server was busy, and the server may have saved them."),
  flag: words("No. It is not something in your settings: the connection dropped or the server was busy, and the server may have saved the flag."),
}, words("No. It is not something in your settings."));
const MAYBE_NEXT = wordsTable({
  refs: words("Retry sends them again; one that the server kept is reported as already there."),
  coverage: words("Retry sends them again; one that the server kept is reported as already on its list."),
  save: words("Retry sends them again; the server keeps one copy of an item, so a repeat does not make a second one."),
  flag: words("Retry first reads your own flags and sends only the ones that are not there; if your flags cannot be read, it sends nothing."),
}, words("Retry sends them again."));
const MAYBE_NEXT_ROW = words("Retry first reads your own flags and sends the flag only if it is not there; if your flags cannot be read, it sends nothing.");
const NO_FIX = wordsTable({
  failed: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
  "too-long": words("No. Coverage takes shorter texts; this claim cannot be added there from here."),
  "forbidden": words("No. The server decides who may do this, and it said you may not; nothing in your settings changes that here."),
  "flags-timeout": words("No. It is not something in your settings: the server did not answer the read of your flags in time."),
  "flags-unread": words("No. It is not something in your settings: the server did not answer the read of your flags, or answered with something the page could not use."),
  "flags-incomplete": words("No. The page reads at most the newest 500 of your open flags of one kind, and the server does not page them."),
  "no-document-bound": words("No. The document may have been moved or removed; this chat stays bound to it."),
  "no-document-idea": words("No. The idea's document may have been moved or removed; the idea stays bound to it."),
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
  "too-long": words("Nothing was cut and sent in its place. The rows stay ticked; untick them."),
  "forbidden": words("The rows stay ticked. Untick them: a retry would be refused the same way."),
  "flags-timeout": words("Nothing was sent for these rows. They stay ticked; Retry reads your flags again first."),
  "flags-unread": words("Nothing was sent for these rows. They stay ticked; Retry reads your flags again first."),
  "flags-incomplete": words("Nothing was sent for these rows. They stay ticked; untick them, or take back some of your open flags."),
  "no-document-bound": words("Nothing more can be added from this chat. The rows stay ticked."),
  "no-document-idea": words("Nothing more can be added from this chat. The rows stay ticked."),
  gone: words("They stay ticked so you can see which. Untick them: Retry would not bring them back."),
  full: words("The ones that fitted are done. The rest stay ticked; add them again once there is room."),
  "no-document": words("Nothing more was sent. The rows stay ticked; choose another document and try again."),
  refused: words("The rest stay ticked. Untick the ones that were not accepted."),
  changed: words("Nothing more was sent. The rest stay ticked."),
  "signed-out": words("Nothing more was sent. The rest stay ticked; Retry checks again once you are signed in."),
  unknown: words("Nothing more was sent. The rest stay ticked; Retry checks again."),
}, words("The rest stay ticked."));
const NEXT_ROW = wordsTable({
  failed: words("Retry sends it again."),
  "forbidden": words("A retry would be refused the same way."),
  "flags-timeout": words("Nothing was sent. Retry reads your flags again first."),
  "flags-unread": words("Nothing was sent. Retry reads your flags again first."),
  "flags-incomplete": words("Nothing was sent. Take back some of your open flags first."),
  gone: words("Retry would not bring it back."),
  refused: words("Nothing more can be done with it from here."),
  changed: words("Nothing more was sent."),
  "signed-out": words("Nothing more was sent. Retry checks again once you are signed in."),
  unknown: words("Nothing more was sent. Retry checks again."),
}, words("Nothing more was sent."));
const RETRYABLE = new Set<Why>(["failed", "maybe", "flags-unread", "flags-timeout", "signed-out", "unknown"]);

// what a failure card is about: the action, the cause, where it came from (the ticked rows, or one row's own Flag it), whether the chat's document was the
// cause, and whether some of the batch had already gone through (then "the rest" is what was not done, never "the ticked items")
export type Last = { action: Action; why: Why; bound: boolean; idea: boolean; from: "ticks" | "row"; partial: boolean };
type Sentences = { what: Words; noFixLine: Words; next: Words };
type CardOpts = { bound: boolean; idea: boolean; from: "ticks" | "row"; partial: boolean };
export function notDone(action: Action, why: DeniedWhy, o: CardOpts): Sentences {
  const bound = o.bound && why === "no-document" && !o.idea;
  const idea = o.bound && why === "no-document" && o.idea;
  const rest = o.partial && why === "no-document" ? "-rest" : "";
  const row = o.from === "row" && action === "flag";
  const key = `${action}:${why}${bound ? "-bound" : idea ? "-idea" : ""}${rest}` as DeniedKey;
  return { what: row ? NOT_DONE_ROW(`flag:${why}`) : NOT_DONE(key), noFixLine: NO_FIX(bound ? "no-document-bound" : idea ? "no-document-idea" : why), next: row ? NEXT_ROW(why) : NEXT(bound ? "no-document-bound" : idea ? "no-document-idea" : why) };
}
export function maybeDone(action: Action, o: { from: "ticks" | "row" }): Sentences {
  const row = o.from === "row" && action === "flag";
  return { what: row ? MAYBE_WHAT_ROW : MAYBE_WHAT(action), noFixLine: MAYBE_NO_FIX(action), next: row ? MAYBE_NEXT_ROW : MAYBE_NEXT(action) };
}
// the props of a failure card: what, noFixLine and next come only from the literal tables above
export function cardFor(l: Last, onRetry: (() => Promise<unknown>) | undefined): FailureCardProps {
  const t = isDenied(l.why) ? notDone(l.action, l.why, l) : maybeDone(l.action, l);
  return { ...t, fixable: false, testid: "used-failure", onRetry: RETRYABLE.has(l.why) ? onRetry : undefined };
}
// the two cards about what could not be read for the lists
export const IDEA_DOC_CARD = {
  what: words("The idea's document could not be read, so its references and Coverage cannot go there directly."),
  noFixLine: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
  next: words("Add to references asks which document in the meantime. Retry reads the idea's document again."),
};
export const CLAIMS_CARD = {
  what: words("The claims of some cited sources could not be read."),
  noFixLine: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
  next: words("The sources are listed and can be used; only their claims are missing here. Retry reads them again."),
};
export const STATES_CARD = {
  what: words("The state of some cited sources could not be checked, so their titles and claims are not shown."),
  noFixLine: words("No. It is not something in your settings: it is usually a dropped connection or a server that is busy."),
  next: words("The sources are listed and can still be ticked; the server checks each one again when you act on it. Retry checks them again."),
};

// ── the lists ──
export const EMPTY_SOURCES = "No source used yet. Sources the answers rely on appear here.";
export const EMPTY_CLAIMS = "No claim used yet.";
export const CHECKING_SOURCES = "Checking the cited sources...";
// "No claim used yet." is said only after a COMPLETE read: every cited source's state is known, every claim read finished and none failed; while a read is
// pending, hanging, failed or the state of a source could not be checked, the panel says that (or its card does) and never claims there are none
export type ClaimsFacts = { nClaims: number; reading: number; unread: number; failedReads: number; statesPending: number; statesUnknown: number };
export function claimsEmpty(f: ClaimsFacts): "none" | "checking" | null {
  if (f.nClaims > 0 || f.reading > 0 || f.unread > 0) return null;
  if (f.statesPending > 0) return "checking";
  if (f.failedReads > 0 || f.statesUnknown > 0) return null;
  return "none";
}
export const READING_CLAIMS = "Reading the claims of the cited sources...";
export const FOOT = "Nothing is ticked for you. The lists grow as the chat goes on; the bar stays here.";

// ── the question "which document" ──
export const askQuestion = (lockedChosen: boolean) => `Which document gets these references?${lockedChosen ? " The locked one is chosen for you." : ""}`;
export const ASK_LOADING = "Looking for your documents...";
export const ASK_FAILED = "Your documents could not be read just now. Nothing was added.";
export const ASK_NONE = "No document matches. Nothing was added.";
// the document search stops at DOC_SEARCH_CAP matches (library-data searchMyDocuments): at the cap, there are more than the ones counted
export const DOC_SEARCH_CAP = 50;
export const docShown = (shown: number, of: number, capped: boolean) => (capped ? `Showing ${shown} of the first ${DOC_SEARCH_CAP} matches. Search to narrow.` : `Showing ${shown} of ${of}. Search to narrow.`);
export const docName = (title: string, locked: boolean) => title + (locked ? " (locked)" : "");
export const askOk = (title: string | null) => (title ? `Add to “${title}”` : "Add to the document");
