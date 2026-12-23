// WHAT IS KNOWN ABOUT A START (rw-research-text-check). "Nothing has started" may be said only when that is known, so a sentence that
// says it takes a `Nothing`, and only `Starts` below makes one: when no start sent from this place is still without an answer. A
// value made anywhere else does not type-check (test/text-check-words.test.ts). Three outcomes of one start:
//   refused   the server itself said no, or nothing was sent
//   unknown   no answer, a broken one, or the server's word that it does not know
//   started   it runs, and only the workbench's own note of it is missing
// `once`: the server's word that the research service starts the same text only once.
import { ApiError } from "../../lib/api";

export type Refused = { readonly kind: "refused"; readonly error: unknown };
export type Unknown = { readonly kind: "unknown"; readonly once: boolean };
export type Started = { readonly kind: "started"; readonly once: boolean };

const code = (e: unknown) => (e instanceof ApiError ? String(e.body?.code ?? "") : "");
// the refusals that the server words itself, whatever their status; a bare 5xx (it may come from a proxy) is no word at all
const NO = ["not_started", "start_refused", "text_not_reviewed", "text_needs_look", "text_not_checked", "text_refused"];
export function outcomeOf(e: unknown): Refused | Unknown | Started {
  const once = e instanceof ApiError && e.body?.once === true;
  if (code(e) === "start_not_noted") return { kind: "started", once };
  if (e instanceof ApiError && code(e) !== "start_unknown" && (NO.includes(code(e)) || (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 499))) return { kind: "refused", error: e };
  return { kind: "unknown", once };
}
/** For what failed before a start was sent. */
export const notSent = (error: unknown): Refused => ({ kind: "refused", error });
/** The server looked again and will not start this text unseen. */
export const needsLook = (e: unknown) => ["text_needs_look", "text_not_checked"].includes(code(e));
/** This page is older than the server. */
export const outOfDate = (e: unknown) => code(e) === "text_not_reviewed";

declare const known: unique symbol;
export type Nothing = { readonly [known]: "nothing started" };
export type Perhaps = { readonly [known]: "an earlier start had no answer" };
export type Past = Nothing | Perhaps;
const NOTHING = {} as Nothing, PERHAPS = {} as Perhaps;
export const isNothing = (p: Past): p is Nothing => p === NOTHING;

/** The starts sent from one place, by their words. A start counts as open from the moment it is sent, whoever is still looking when
 *  its answer comes, and one without an answer stays open - through refusals, failed checks and closed windows - until the same
 *  words get an answer that says they run. */
export class Starts {
  private open = new Set<string>();
  private round = 0;
  /** Call the result with what became of it. */
  begin(words: string): (o: Refused | Unknown | Started | "runs") => void {
    const had = this.open.has(words), round = this.round;
    this.open.add(words);
    return (o) => {
      if (round !== this.round) return; // another person, another document
      if (o === "runs" || (o.kind === "refused" && !had)) this.open.delete(words);
    };
  }
  past(): Past { return this.open.size ? PERHAPS : NOTHING; }
  forget(): void { this.open.clear(); this.round++; }
}

/** What a start's answer says besides "yes": this research was there already, still running or ended a short while ago. */
export type Repeated = "running" | "done";
export const repeatedOf = (data: unknown): Repeated | undefined => {
  const r = (data as { repeated?: unknown } | null)?.repeated;
  return r === "running" || r === "done" ? r : undefined;
};
