/**
 * rw-link-lookup-repair: the nightly count of links whose address could not be looked up.
 *
 * The research service refuses a digest article as `link_lookup_failed` when no name-lookup service answered (as against
 * `link_not_public`: an answer was judged). That is not a verdict on the article: it is tried again the next night. This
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
  /** One boundary answer: `refused` is the refusal reason, or null when the link was accepted. */
  answered(refused: string | null): void {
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
  const head = `${n} of ${of} article link${of === 1 ? "" : "s"} could not be checked tonight (the name lookup service did not answer)`;
  return c.degraded
    ? `DEGRADED: ${head} - none of the links was looked up, so no article was researched. They are tried again tomorrow night.`
    : `${head}; they are tried again tomorrow night.`;
}
