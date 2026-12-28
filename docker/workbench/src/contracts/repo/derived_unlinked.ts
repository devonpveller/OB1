// rw-cleanup-doors-scope: the caller's view of a source's connections, and the ONE derived state every read door shares.
import type { Db } from "../db.ts";
import {
  type Eyes, eyesOf, FOREIGN_DOC, FOREIGN_HELD_TARGET, FOREIGN_LEAD, HIDDEN_EVENTS_CTE, HIDDEN_RUN_SETS_CTE, type Viewer,
} from "../../documents/ownership.ts";
import { claimIdVisibleTo } from "./private_claims.ts";
import { DEPENDENCE_OF_SET, noJit } from "./dependence_set.ts";

export type Caller = Viewer & { actor?: string; admin?: boolean; impersonating?: unknown };

// FOREIGN_CONNECTION (rw-cleanup-doors-scope): the row `d` of source_dependence() is ANOTHER USER'S private work, one predicate per
// kind. Needs the CTEs of HIDDEN_RUN_SETS_CTE(sub, key) and then HIDDEN_EVENTS_CTE in the same statement (hidden_sessions,
// hidden_reports, hidden_events).
//   trail_event                       the event was written by a run hidden from the caller (rw-own-runs-complete)
//   document_link, reference_record   FOREIGN_DOC on the document (the listing row's path / the holder's path)
//   report_session, report_citation   the session rule (documents/ownership.ts: tied to a job and no tied job is seen by the caller)
//   claim_edge                        the claim is private-only and not the D2 subject's (claimIdVisibleTo, rw-private-claim-d2)
//   found_via_lead                    the lead source's finding job is another user's (FOREIGN_LEAD)
// `sub` / `key` / `claimOwner` are bound parameters ($n). The shared kinds (chunk, citing_page, entity_grounding)
// are never foreign. `claimOwner` is the D2 subject, its OWN parameter: NULL = a non-owner's view (fail closed).
export const FOREIGN_CONNECTION = (d: string, sub: string, key: string, claimOwner: string, eyes: Eyes) => `(
     (${d}.kind = 'document_link' AND ${FOREIGN_DOC(`${d}.ref`, sub, key)})
  OR (${d}.kind = 'reference_record' AND ${FOREIGN_DOC(`${d}.detail ->> 'holder_ref'`, sub, key)})
  OR (${d}.kind = 'report_session' AND ${d}.ref::text IN (SELECT id FROM hidden_sessions))
  OR (${d}.kind = 'report_citation' AND ${d}.ref::text IN (SELECT id FROM hidden_reports))
  OR (${d}.kind = 'claim_edge' AND NOT ${claimIdVisibleTo(`(${d}.detail ->> 'claim_id')::uuid`, claimOwner)})
  OR (${d}.kind = 'found_via_lead' AND ${FOREIGN_LEAD(`${d}.ref`, sub, key, eyes)})
  OR (${d}.kind = 'trail_event' AND ${d}.ref::text IN (SELECT id FROM hidden_events)))`;


// R2 (operator decision 2026-12-04, option A). A suppressed source whose every blocking connection is another user's private work
// (the caller's scoped blocking is 0, the real one is above 0) reads, on EVERY door (listing, dependence, trail, references), as the null
// world's database reads it after the settle that unlinked it:
//   * lifecycle 'unlinked' (and the trail entries' / reference's state and lifecycle with it);
//   * unlinked_at = the time of the LATEST 'suppressed' or 'severed' trail event of the source (a settle runs at the end of a suppress and
//     of a sever, in the transaction that wrote those events, so the null world's unlinked_at is that transaction's time); a source with no
//     such event (suppressed by SQL) falls back to retraction_committed_at;
//   * one read-time 'unlinked' trail event {blocking: 0} at that same time, placed right after that event, id -<anchor event id> (a
//     negative id cannot collide with a stored one).
// Nothing is ever written; the real unlinked_at stays NULL. Accepted residual R2: the null world can differ when the caller's last visible
// link went without a settle, when a settle left no 'severed' event, or when other people's 'severed' events for their own links exist.
// A source nothing holds (real blocking 0) is not derived: it reads as stored. ONE query for any number of ids, and the connections of all of
// them are read once (rw-cleanup-sources-speed), so the work does not grow with the number of ids.
export interface DerivedUnlinked {
  at: Date;
  at_json: string;
  anchor_id: string | null;
  dependenceRow: { kind: string; ref: string; detail: Record<string, unknown> };
}
export async function derivedUnlinked(db: Db, who: Caller, claimOwner: string | null, ids: string[]): Promise<Map<string, DerivedUnlinked>> {
  const want = [...new Set(ids)];
  const out = new Map<string, DerivedUnlinked>();
  if (!want.length) return out;
  const eyes = eyesOf(who);
  const rows = await noJit(db, (d0) => d0.query<{ id: string; at: Date; at_json: string; anchor_id: string | null }>(
    // rw-cleanup-sources-speed: the connections of ALL the ids are read once (dependence_set.ts), then the blocking test and the foreign test run
    // over that set - before, source_blocking_dependence() and source_dependence() ran again for every id. `dep` is MATERIALIZED (inlined it would be
    // evaluated again for every candidate). The two tests keep their own registry join (the blocking count joins INNER, so an unregistered kind is not
    // counted there; the foreign test joins LEFT and counts it, as before).
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyes)},
     ${HIDDEN_EVENTS_CTE("$1", "$2", eyes.acting, "ev_te.source_id = ANY($4::uuid[])")},
     sus AS (SELECT s.id, s.retraction_committed_at AS rc FROM public.sources s
              WHERE s.id = ANY($4::uuid[]) AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'suppressed'),
     dep AS MATERIALIZED (${DEPENDENCE_OF_SET("(SELECT array_agg(x.id) FROM sus x)")}),
     cand AS (SELECT c.id, c.rc FROM sus c
               WHERE EXISTS (SELECT 1 FROM dep d JOIN public.contract_registry_entries k ON k.registry = 'dependence_kinds' AND k.key = d.kind
                              WHERE d.source_id = c.id AND COALESCE((k.definition ->> 'blocks_erase')::boolean, true)))
     SELECT c.id::text AS id, a.at, to_jsonb(a.at) #>> '{}' AS at_json, a.anchor_id::text AS anchor_id
       FROM cand c
      CROSS JOIN LATERAL (
        SELECT COALESCE((SELECT max(e.created_at) FROM public.source_trail_events e WHERE e.source_id = c.id AND e.kind IN ('suppressed', 'severed')), c.rc) AS at,
               (SELECT e2.id FROM public.source_trail_events e2 WHERE e2.source_id = c.id AND e2.kind IN ('suppressed', 'severed')
                 ORDER BY e2.created_at DESC, e2.id DESC LIMIT 1) AS anchor_id) a
      WHERE NOT EXISTS (
        SELECT 1 FROM dep d
          LEFT JOIN public.contract_registry_entries k ON k.registry = 'dependence_kinds' AND k.key = d.kind
         WHERE d.source_id = c.id
           AND COALESCE((k.definition ->> 'blocks_erase')::boolean, true)
           AND NOT ${FOREIGN_CONNECTION("d", "$1", "$2", "$3", eyes)}
           AND NOT (d.kind = 'document_link' AND EXISTS (
                 SELECT 1 FROM public.user_document_listings hl WHERE hl.path = d.ref AND ${FOREIGN_HELD_TARGET("c.id", "hl.owner_sub")})))`,
    [who.sub, who.key, claimOwner, want],
  ));
  for (const r of rows) {
    out.set(r.id, {
      at: r.at, at_json: r.at_json, anchor_id: r.anchor_id,
      dependenceRow: { kind: "trail_event", ref: r.anchor_id ? `-${r.anchor_id}` : "0", detail: { at: r.at_json, kind: "unlinked" } },
    });
  }
  return out;
}

// rw-trail-doors-scope: the 'severed' trail events a person's OWN cleanup wrote carry that person's refs in their detail
// ({kind, ref, claims[], pages[]} - lifecycle.ts sever()). GET trail returns them to everyone, so the read masks them with the SAME
// per-kind predicates as FOREIGN_CONNECTION (not a second list): an event whose connection is another user's private work keeps its
// kind, time and order, and its ref, claims[] and pages[] are withheld (null / []), and so is detail.kind (operator decision 2026-12-05: others see only that a connection was removed). On a kept event, a claim the caller may not read
// and a page of a report hidden from the caller are dropped from claims[] / pages[]. Nothing is written; the stored event is unchanged.
export interface SeveredDetail { kind?: unknown; ref?: unknown; claims?: unknown; pages?: unknown }
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
// the holder path of a reference_record ref ("<holder_kind>:<holder_ref>#<reference id>", init-references.sql source_dependence)
const holderOf = (ref: string) => ref.slice(ref.indexOf(":") + 1).replace(/#[0-9a-f-]{36}$/i, "");
export async function maskSevered<T extends { context: Record<string, unknown> }>(
  db: Db, who: Caller, claimOwner: string | null, events: T[],
): Promise<T[]> {
  if (!events.length) return events;
  const eyes = eyesOf(who);
  const detail = events.map((e) => e.context as SeveredDetail);
  const claimIds = [...new Set(detail.flatMap((d) => strs(d.claims)).filter((c) => UUID_ANY.test(c)))];
  const reportIds = [...new Set(detail.flatMap((d) => strs(d.pages)).map((p) => p.replace(/^content\/source\//, "")).filter((p) => UUID_ANY.test(p)))];
  const rows = await db.query<{ n: number }>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyes)},
     ${HIDDEN_EVENTS_CTE("$1", "$2", eyes.acting, "false")},
     d(n, kind, ref, detail) AS (
       SELECT u.n, u.kind, u.ref, jsonb_build_object('claim_id', u.claim_id, 'holder_ref', u.holder_ref)
         FROM unnest($4::int[], $5::text[], $6::text[], $7::text[], $8::text[]) AS u(n, kind, ref, claim_id, holder_ref))
     SELECT d.n FROM d WHERE ${FOREIGN_CONNECTION("d", "$1", "$2", "$3", eyes)}`,
    [who.sub, who.key, claimOwner, detail.map((_d, i) => i),
      detail.map((d) => String(d.kind ?? "")), detail.map((d) => String(d.ref ?? "")),
      detail.map((d) => { const c = strs(d.claims)[0]; return c && UUID_ANY.test(c) ? c : null; }),
      detail.map((d) => (d.kind === "reference_record" ? holderOf(String(d.ref ?? "")) : null))],
  );
  const foreign = new Set(rows.map((r) => Number(r.n)));
  const hiddenClaims = new Set(claimIds.length
    ? (await db.query<{ id: string }>(`/*limit:scan*/ SELECT u.c::text AS id FROM unnest($2::uuid[]) AS u(c) WHERE NOT ${claimIdVisibleTo("u.c", "$1")}`, [claimOwner, claimIds])).map((r) => r.id)
    : []);
  const hiddenReports = new Set(reportIds.length
    ? (await db.query<{ id: string }>(`/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyes)} SELECT id FROM hidden_reports WHERE id = ANY($3::text[])`, [who.sub, who.key, reportIds])).map((r) => r.id)
    : []);
  return events.map((e, i) => {
    const d = e.context as SeveredDetail;
    if (foreign.has(i)) return { ...e, context: { ...e.context, kind: null, ref: null, claims: [], pages: [] } };
    const claims = strs(d.claims), pages = strs(d.pages);
    const keepClaims = claims.filter((c) => !hiddenClaims.has(c)), keepPages = pages.filter((p) => !hiddenReports.has(p.replace(/^content\/source\//, "")));
    return keepClaims.length === claims.length && keepPages.length === pages.length ? e : { ...e, context: { ...e.context, claims: keepClaims, pages: keepPages } };
  });
}
