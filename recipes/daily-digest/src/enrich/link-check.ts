/**
 * rw-link-lookup-repair: the nightly count of links whose address could not be looked up.
 *
 * The research service refuses a digest article as `link_lookup_failed` when no name-lookup service answered (as against
 * `link_not_public`: an answer was judged). That is not a verdict on the article: a gap dive (the same night's, or a later night's carryover) may ask again and succeed. This
 * module counts it and says when the night is DEGRADED (at least 3 links tried and none could be looked up) so that the
 * routine's result file, its day record, the digest mail's brief and the link report all carry the same figures.
 * Pure: no network, no clock.
 */

/** The research service's refusal reason (OB1 research-service boundary.ts Refusal). */
export const LOOKUP_REFUSAL = "link_lookup_failed";
/** A night is degraded when at least this many links were tried and none could be looked up. */
export const DEGRADED_MIN_TRIED = 3;

export interface LinkCheck {
  /** links the boundary answered for (accepted or refused); a submit that errored is not counted */
  tried: number;
  /** of those, refused because no name-lookup service answered */
  couldNotCheck: number;
  /** tried >= 3 and none could be looked up */
  degraded: boolean;
}

export class LinkCheckTally {
  #tried = 0;
  #failed = 0;
  #seen = new Set<string>();
  /** One boundary answer: `refused` is the refusal reason, or null when the link was accepted. `lookups` is how many
   *  names the research service really looked up for it (its door answer says; absent = it did not say). A link counts
   *  as TRIED only when a lookup was really asked for it: accepted (it was looked up), refused because the lookup
   *  failed, or refused with lookups > 0. A link refused before any lookup (an id or identity in its path, a private
   *  host) is not tried here, so it cannot hide a night in which no lookup worked. `key` names the link: the same link
   *  answered again (submitted again after a model outage) counts once, by its first answer. */
  answered(refused: string | null, opts: { lookups?: number; key?: string } = {}): void {
    if (opts.key !== undefined) {
      if (this.#seen.has(opts.key)) return;
      this.#seen.add(opts.key);
    }
    const lookedUp = refused === null || refused === LOOKUP_REFUSAL || (opts.lookups ?? 0) > 0;
    if (!lookedUp) return;
    this.#tried++;
    if (refused === LOOKUP_REFUSAL) this.#failed++;
  }
  get value(): LinkCheck {
    return { tried: this.#tried, couldNotCheck: this.#failed, degraded: this.#tried >= DEGRADED_MIN_TRIED && this.#failed === this.#tried };
  }
}

/** The one sentence the operator reads (mail, report, routine row); empty when every link could be checked. */
export function linkCheckLine(c: LinkCheck | undefined | null): string {
  if (!c || c.couldNotCheck <= 0) return "";
  const n = c.couldNotCheck, of = c.tried;
  const head = `${n} of ${of} article link${of === 1 ? "" : "s"} could not be checked when the digest tried them (no name lookup service gave a usable answer)`;
  // only what is known when the count is made: a gap dive of the same night may send a failed link again and succeed, so
  // nothing here says that the links are, or are not, tried again, or that nothing was researched
  const after = "Open or add the ones you still want.";
  return c.degraded
    ? `DEGRADED: ${head}: none of the links could be looked up. ${after}`
    : `${head}. ${after}`;
}

/** What link-enrich does with one boundary answer (a job id, or a refusal): count it, and say whether it is a refusal and
 *  whether that refusal is "the address could not be looked up". Pure, so the wiring is tested by running it. */
export function noteBoundaryAnswer(
  t: LinkCheckTally,
  a: { jobId: string } | { refused: string; lookups?: number },
  key?: string,
): { refused: false } | { refused: true; note: string; lookupFailed: boolean } {
  const refused = "refused" in a ? a.refused : null;
  t.answered(refused, { lookups: "refused" in a ? a.lookups : undefined, key });
  return refused === null ? { refused: false } : { refused: true, note: `boundary: ${refused}`, lookupFailed: refused === LOOKUP_REFUSAL };
}

/** The podcast result file's content: the outcome and detail as before, plus the night's link check. */
export function resultWith(
  base: { date: string; at: string; outcome: string; detail?: string },
  t: LinkCheckTally,
): { date: string; at: string; outcome: string; detail?: string; links: LinkCheck } {
  return { ...base, links: t.value };
}
