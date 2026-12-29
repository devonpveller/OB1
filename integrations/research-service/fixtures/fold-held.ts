/**
 * fold-held.ts - TEST SUPPORT, not part of the service (fixtures/ is not in its image): the call of the database function
 * public.fold_held_source, which moves a held source into the shared `sources`. No run calls it any more (rw-imports-any-place:
 * a held source is one person's own); the function stays in the database, and these tests still hold it to its rules.
 */
import type { QueryClient } from "../harness.ts";
import { safeReasonText, safeScholarlyRecord } from "../scholarly.ts";

export class TombstonedError extends Error {
  constructor(readonly url: string, message: string) { super(message); this.name = "TombstonedError"; }
}

/**
 * The fold's move (public.fold_held_source). A tombstoned URL makes the sources gate raise
 * OBT01; that is surfaced as TombstonedError so the caller routes the D5 reopening path.
 */
/**
 * The fold's credibility record as it may be STORED (attempt 3, tester near-miss: the stamp path
 * scrubbed its reasons and the fold path did not). fold_held_source writes it to the source's
 * metadata.credibility and to the folded trail event, so every reason line goes through
 * safeReasonText and a scholarly record through safeScholarlyRecord, as in stampSourceCredibility.
 */
export function safeFoldCredibility(credibility: unknown): unknown {
  if (!credibility || typeof credibility !== "object" || Array.isArray(credibility)) return credibility;
  const c = { ...(credibility as Record<string, unknown>) };
  if (Array.isArray(c.reasons)) c.reasons = c.reasons.map((r) => safeReasonText(String(r)));
  if (c.scholarly && typeof c.scholarly === "object") c.scholarly = safeScholarlyRecord(c.scholarly as Record<string, unknown>);
  return c;
}

export async function foldHeld(client: QueryClient, heldId: string, credibility: unknown, jobId: string | null): Promise<string> {
  try {
    const r = await client.queryObject<{ id: string }>(
      `SELECT public.fold_held_source($1::uuid, $2::jsonb, $3::uuid) AS id`,
      [heldId, JSON.stringify(safeFoldCredibility(credibility)), jobId],
    );
    return r.rows[0].id;
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (/tombstoned url refused|OBT01/i.test(m) || (e as { fields?: { code?: string } })?.fields?.code === "OBT01") {
      throw new TombstonedError("", m);
    }
    throw e;
  }
}
