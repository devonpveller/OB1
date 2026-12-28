// rw-hidden-source-reads (operator decision 2026-11-30): a source that is HIDDEN (suppressed, or cut loose = unlinked)
// or ERASED is hidden from everyone who is not an admin. A non-admin sees that it is hidden or erased and why (its
// state, lifecycle and reason) and nothing else about it: no title, link, domain, excerpt or text. ONE rule decides who
// is an admin (seesHiddenSources) and ONE reduction (the functions below) is applied on READ by every route and tool
// that can serve a source's fields. The stored suppression_context and tombstone rows are unchanged (the reduction is on
// read only).
//
// Who is an admin: decided once, from the identity the seam resolved, in the style of identity/private_view.ts rule D2.
//   * a signed-in user (kind "user") whose token names the admin group and who acts as themselves: yes;
//   * an admin impersonating someone (their subject is the person's, audited): NO - the act-as view is the person's view;
//   * a service (the mcp lane included), an on-behalf caller, a header identity, an anonymous caller: NO;
//   * the single-user default identity (sign-in not configured) is NOT an admin for this read (coordinator decision 2026-12-02): it gets the
//     same hiding as anyone else.
// Fail closed: anything that is not exactly one of the above reads the reduced view.
import type { Identity } from "../../middleware/identity.ts";

export function seesHiddenSources(who: unknown): boolean {
  const w = who as Partial<Identity> | null | undefined;
  if (!w || typeof w !== "object") return false;
  if (w.impersonating) return false;
  if (w.kind === "user") return w.admin === true && !!w.sub && w.actor === w.sub;
  return false;
}

// the lifecycle states whose source is hidden from a non-admin (erased: only its tombstone is left)
const HIDDEN = new Set(["suppressed", "unlinked", "erased"]);
export const isHiddenLifecycle = (l: unknown): boolean => typeof l === "string" && HIDDEN.has(l);
// SQL: the states above, for an expression that holds a lifecycle string
export const HIDDEN_LIFECYCLES_SQL = `('suppressed', 'unlinked', 'erased')`;
// D1 (operator 2026-12-02): the claims of a hidden source go with it. SQL: true for a claim (alias) whose synthesis - the report or dossier it was
// filed from - is a hidden (suppressed or cut loose) source. An erased source's claims lose their synthesis_id (ON DELETE SET NULL) and stay as knowledge.
export const CLAIM_OF_HIDDEN_SYNTHESIS = (alias: string) =>
  `EXISTS (SELECT 1 FROM public.sources hsy WHERE hsy.id = ${alias}.synthesis_id AND hsy.retraction_committed_at IS NOT NULL)`;

// D1 round 9 (attempt 8 FAIL): source_corroborations.claim_text is the synthesis LINE a corroboration was judged on (research-service/entailment.ts
// citedLines: the whole line, tags and citations removed, whitespace not collapsed, bullets kept, cut to 2000 chars), NOT the claim's text (claim-list.ts
// cleanClaimText: one segment, collapsed, bullets stripped), so text equality can never be complete. SQL: true for a corroboration row (alias) whose line
// belongs to a hidden (suppressed or cut loose) synthesis. Keyed on PROVENANCE first - the job that recorded it (sc.job_id): the synthesis that job
// persisted (result.curator.persist.synthesis_id) is hidden, or a claim the job filed (result.curator.claims.filed) was filed from a hidden synthesis -
// and, as a fail-closed backstop for a row with no job, on NORMALISED TEXT: a hidden claim's text (lower-cased, all white space incl. NBSP collapsed)
// lies inside the line, or the line (>= 1900 chars: the 2000-char cut) is a prefix of it.
const NORM = (e: string) => `lower(btrim(regexp_replace(${e}, '[\\s\\u00a0]+', ' ', 'g')))`;
export const CORROBORATION_LINE_OF_HIDDEN = (alias: string) =>
  `(EXISTS (SELECT 1 FROM public.research_jobs cj
             WHERE cj.id = ${alias}.job_id
               AND (EXISTS (SELECT 1 FROM public.sources cjs
                             WHERE cjs.id::text = cj.result -> 'curator' -> 'persist' ->> 'synthesis_id' AND cjs.retraction_committed_at IS NOT NULL)
                    OR EXISTS (SELECT 1 FROM public.claims cjc
                                WHERE ${CLAIM_OF_HIDDEN_SYNTHESIS("cjc")}
                                  AND cjc.id::text IN (SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(cj.result -> 'curator' -> 'claims' -> 'filed') = 'array'
                                                                                            THEN cj.result -> 'curator' -> 'claims' -> 'filed' ELSE '[]'::jsonb END)))))
    OR EXISTS (SELECT 1 FROM public.claims cht
                WHERE ${CLAIM_OF_HIDDEN_SYNTHESIS("cht")} AND length(${NORM("cht.text")}) > 0
                  AND (position(${NORM("cht.text")} IN ${NORM(`${alias}.claim_text`)}) > 0
                       OR (length(${NORM(`${alias}.claim_text`)}) >= 1900 AND left(${NORM("cht.text")}, length(${NORM(`${alias}.claim_text`)})) = ${NORM(`${alias}.claim_text`)}))))`;

// What a non-admin reads of a hidden or erased source: the state and the reason, as a state_detail. `reason` for a
// hidden (suppressed / cut loose) source; reason_type, note for an erased one (the note is the reason's own text).
export function reducedStateDetail(detail: Record<string, unknown> | undefined | null, lifecycle: string | null | undefined): Record<string, unknown> {
  const d = detail ?? {};
  if (lifecycle === "erased") {
    const out: Record<string, unknown> = {};
    if ("reason_type" in d) out.reason_type = d.reason_type;
    if ("note" in d) out.note = d.note;
    if ("reason" in d) out.reason = d.reason;
    return out;
  }
  return "reason" in d ? { reason: d.reason } : {};
}

// THE allow-list reducer for a ROW THAT DESCRIBES A SOURCE (round 3, coordinator stopping rule): every key of the row is null unless the caller
// names it in `keep` (ids, lifecycle, state and the like), and `fixed` sets the few values that must be fixed rather than null (a title is "",
// a flag is false). A field a row gains later is therefore masked until someone names it: a new field or a new route cannot leak by default.
// Every route or repo function that emits such a row for a source that may be hidden or erased goes through this (the inventory is in the
// findings and is checked by hidden_inventory_test.ts).
export function maskSourceRow<T extends object>(row: T, keep: readonly string[], fixed: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(row)) out[k] = keep.includes(k) ? (row as Record<string, unknown>)[k] : null;
  return { ...out, ...fixed };
}

// the same, applied only when the source is hidden or erased and the caller is not an admin; any other row is returned as it was
export function reduceIfHidden<T extends object>(row: T, hidden: boolean, seeHidden: boolean, keep: readonly string[], fixed: Record<string, unknown> = {}): T {
  return (hidden && !seeHidden ? maskSourceRow(row, keep, fixed) : row) as T;
}

// rw-hidden-source-reads (review 1, blocker): a source's leaf page in the vault is `source/<uuid>.md` (under the vault root, or
// `content/source/<uuid>.md`): its file carries the title, link and text, and its git history every earlier version. The id a vault
// path names as a leaf, lower-cased (a path is matched whatever its letter case, its `./` and `//` and backslashes), else null.
export function sourceLeafId(path: string): string | null {
  const parts = String(path).replace(/\\/g, "/").split("/").filter((p) => p.length > 0 && p !== ".");
  if (parts.length < 2 || parts[parts.length - 2].toLowerCase() !== "source") return null;
  const m = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.md$/i.exec(parts[parts.length - 1]);
  return m ? m[1].toLowerCase() : null;
}

// review 1, finding 5: a bibliography ordered by title or author must not place a hidden source's row where its real title sorts (that gives its
// alphabetical rank away). The ordering is handed the visible items only; the hidden ones follow, in a neutral order (their id).
export async function orderHiddenLast<T>(items: T[], hidden: (t: T) => boolean, idOf: (t: T) => string, order: (visible: T[]) => Promise<T[]>): Promise<T[]> {
  const ordered = await order(items.filter((t) => !hidden(t)));
  const tail = items.filter(hidden).sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
  return [...ordered, ...tail];
}

// the keys of a stored context or trail detail that a non-admin reads of a hidden source (review 1, finding 6: a KEEP-list, so a key added to the
// suppression snapshot later reaches nobody by default): who and when it was hidden, the counts, why, and the event's own bookkeeping.
// Everything else - the title, link, text, any new key - is dropped, at any depth. The removal-time score (score_at_removal: value, version) is NOT kept
// (operator decision D2, 2026-12-02: a hidden source's score figures are an admin's, as quality() is); likewise a tombstone's fingerprint (a hash of the
// erased text) and confidence.
const CONTEXT_KEEP = new Set([
  "suppressed_by", "suppressed_at", "retracted_by", "notebooks", "citing_pages",
  "reason", "reason_type", "note", "from", "to", "door", "blocking", "kind", "ref", "claims", "pages",
  "tombstone_id", "source_id", "contesting", "path", "outcome", "batch_run_id", "eraser_kind",
]);
export function reduceContext<T>(v: T): unknown {
  if (Array.isArray(v)) return v.map(reduceContext);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (CONTEXT_KEEP.has(k)) o[k] = reduceContext(x);
    }
    return o;
  }
  return v;
}

// the trail's reduction of one entry's context (V6 landing fix 1). A reopen_attempt event's top-level session_id is T7's (rw-cleanup-doors-scope):
// trail() has already masked it to null when the run is another person's, and it names the caller's own run otherwise - nothing of the source.
// So for that kind alone the key is carried through as trail() left it (null stays null; an absent key stays absent); every other key, and
// session_id at any depth or on any other kind, goes through the keep-list above.
export function reduceTrailContext(kind: string, ctx: unknown): unknown {
  const reduced = reduceContext(ctx);
  if (kind !== "reopen_attempt" || !ctx || typeof ctx !== "object" || Array.isArray(ctx) || !Object.hasOwn(ctx, "session_id")) return reduced;
  return { session_id: (ctx as Record<string, unknown>).session_id, ...(reduced as Record<string, unknown>) };
}

// the reduced tombstone: its state, reason and dates stay; the title and link of what was erased are null
// the keys of a tombstone a non-admin reads (the reason, the eraser, the dates, the attempts); its title and link are null
const TOMBSTONE_KEEP = ["id", "source_id", "reason_type", "note", "batch_run_id", "eraser_kind", "eraser_run_id", "eraser_user", "score_version",
  "erased_at", "lifted_at", "lifted_by", "readmitted_source_id", "attempts", "may_lift", "erased_by_you"] as const;
export function reduceTombstone<T extends object>(t: T): T & { title: null; url: null } {
  return maskSourceRow(t, TOMBSTONE_KEEP, { title: null, url: null }) as T & { title: null; url: null };
}

// the reduced reference answer for a hidden or erased source (state, lifecycle, version, reason: nothing about the source)
export function reduceReference(r: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!r) return r;
  const lifecycle = (r.lifecycle ?? null) as string | null;
  const hidden = isHiddenLifecycle(lifecycle) || (r.state === "erased");
  if (!hidden) return r;
  // ids, kind, state and lifecycle only; the source's own revision count and the revision the caller asked for are null with the rest
  return maskSourceRow(r, ["id", "kind", "state", "lifecycle"], {
    state_detail: reducedStateDetail(r.state_detail as Record<string, unknown>, lifecycle ?? "erased"), source: null, held: null,
    tombstone: r.tombstone ? reduceTombstone(r.tombstone as object) : null,
    record: r.record && typeof r.record === "object" ? stripRecord(r.record as Record<string, unknown>) : null,
  });
}

// a reference RECORD of a hidden source: its ids stay; its anchor (the quote and position), the revision it was pinned at and the chunk are the source's
function stripRecord(rec: Record<string, unknown>): Record<string, unknown> {
  return maskSourceRow(rec, ["id", "source_id", "scope", "provenance", "state", "created_by", "created_at"]);
}

// rw-own-runs-complete: a source's rolling total as this caller may see it. A corroboration a hidden run recorded is not summed:
// the total is then the source's own figure (every giver left out) plus the lines the caller may see, capped as the function caps
// it. Figures only: no claim text is read here. `seen(jobColumn)` is the caller's run rule.
export const SEEN_ROLLING_TOTAL = (id: string, kind: string, mf: string, seen: (job: string) => string) =>
  `CASE WHEN EXISTS (SELECT 1 FROM public.source_corroborations hc WHERE hc.to_source_id = ${id} AND NOT ${seen("hc.job_id")})
        THEN LEAST(1::float8, public.source_rolling_total(${id}, ${kind}, ${mf},
               ARRAY(SELECT ac.from_source_id FROM public.source_corroborations ac WHERE ac.to_source_id = ${id}))
             + COALESCE((SELECT sum(vc.amount ORDER BY vc.amount DESC) FROM public.source_corroborations vc
                           JOIN public.sources vg ON vg.id = vc.from_source_id AND vg.retraction_committed_at IS NULL
                                AND (${mf} IS NULL OR vg.metadata @> ${mf})
                          WHERE vc.to_source_id = ${id} AND vc.from_source_id <> ${id} AND ${seen("vc.job_id")}), 0::float8))
        ELSE public.source_rolling_total(${id}, ${kind}, ${mf}) END`;
