// WHAT IS KNOWN ABOUT A START (rw-research-text-check). "Nothing has started" may be said only when that is known, so a sentence that
// says it takes a `Nothing`, and only `Starts` below makes one: when no start sent from this place is still without an answer. A
// value made anywhere else does not type-check (test/text-check-words.test.ts). Three outcomes of one start:
//   refused   the server itself said no, or nothing was sent
//   unknown   no answer, a broken one, or the server's word that it does not know
//   started   it runs, and only the workbench's own note of it is missing
// `onceForS`: the server's word that the research service starts the same research only once, for so many seconds from its start.
import { ApiError } from "../../lib/api";

export type Refused = { readonly kind: "refused"; readonly error: unknown };
export type Unknown = { readonly kind: "unknown"; readonly onceForS: number | null };
export type Started = { readonly kind: "started"; readonly onceForS: number | null };

const code = (e: unknown) => (e instanceof ApiError ? String(e.body?.code ?? "") : "");
// the refusals that the server words itself, whatever their status; a bare 5xx (it may come from a proxy) is no word at all
const NO = ["not_started", "start_refused", "text_not_reviewed", "text_needs_look", "text_not_checked", "text_refused"];
export function outcomeOf(e: unknown): Refused | Unknown | Started {
  const s = e instanceof ApiError ? e.body?.once_for_s : null, onceForS = typeof s === "number" && s > 0 ? s : null;
  if (code(e) === "start_not_noted") return { kind: "started", onceForS };
  if (e instanceof ApiError && code(e) !== "start_unknown" && (NO.includes(code(e)) || (e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 499))) return { kind: "refused", error: e };
  return { kind: "unknown", onceForS };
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
  private open = new Map<string, number>(); // the words, and when they were first sent
  private round = 0;
  /** Call the result with what became of it. */
  begin(words: string, now = Date.now()): (o: Refused | Unknown | Started | "runs") => void {
    const had = this.open.has(words), round = this.round;
    if (!had) this.open.set(words, now);
    return (o) => {
      if (round !== this.round) return; // another person, another document
      if (o === "runs" || (o.kind === "refused" && !had)) this.open.delete(words);
    };
  }
  /** Until when pressing again starts nothing twice, or null when that cannot be said. Counted from this page's FIRST start of these
   *  words: the run was made after it, so its time ends after this one. Less than a minute left is not worth saying. */
  until(words: string, onceForS: number | null, now = Date.now()): Date | null {
    const first = this.open.get(words);
    return onceForS === null || first === undefined || first + onceForS * 1000 < now + 60_000 ? null : new Date(first + onceForS * 1000);
  }
  past(): Past { return this.open.size ? PERHAPS : NOTHING; }
  forget(): void { this.open.clear(); this.round++; }
}

/** What a start's answer says besides "yes": this research was there already, still running or ended a short while ago. */
export type Repeated = { state: "running" } | { state: "done"; again: Date | null }; // again: from when the same words start anew
export const repeatedOf = (data: unknown, now = Date.now()): Repeated | undefined => {
  const d = data as { repeated?: unknown; again_in_s?: unknown } | null;
  if (d?.repeated === "running") return { state: "running" };
  return d?.repeated === "done" ? { state: "done", again: typeof d.again_in_s === "number" ? new Date(now + d.again_in_s * 1000) : null } : undefined;
};
