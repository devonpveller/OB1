// Research reports in the shared library (rwr-lib-reports-api, V9): reports as Discover nodes, one report's side card, and for a
// source or a claim the reports that cite it ("Cited by reports") or produced it ("Produced by reports"). Read-only.
//
// WHICH REPORTS A CALLER SEES (operator decision 2026-12-15, "Share every report"):
//   * a SHARED report is every ACTIVE research_synthesis row of public.sources (a hidden, cut-loose or erased one is nobody's node),
//     whatever kind of run produced it - a typed question, research from someone's own idea or document, a Start-dialog run, a
//     service or derived run, or no run at all. A finished report is shared knowledge; only the RUN stays private: the run is named
//     (run_id), and its question and what it started from are given, only when it is the caller's own run (ownRun, the runs list's rule).
//   * a PRIVATE report is a research_private_reports row (slot 390 / 796). It is seen by its owner only, and "the owner" is rule D2
//     (routes/claim_owner.ts claimOwnerOf, identity/private_view.ts): the identity the seam resolved, signed in as itself - an admin
//     signed in as themselves is the owner of their OWN private reports. An admin ACTING AS someone, an on-behalf caller, a service and
//     a header identity get null here: no private report at all, in any list, count, join or nested field. The `owner` parameter ($1)
//     IS that value (null = none). The match is exact (letter case counts); a private report with no owner (NULL or '') is nobody's.
// A private report is in the SAME statement as the shared ones and passes the owner filter there, so no count, total, join or page
// can carry one to anyone else: every number below is computed over the rows the caller may see, never over a wider set.
//
// Links: a report CITES the sources its metadata.source_ids names (the curator's stamp, both tables: research-curator index.ts),
// counted and joined only when that source is an active shared source (never a synthesis); a shared report PRODUCED the claims
// whose claims.synthesis_id is it; a private report produced the claims research_private_report_claims links to it (slot 390 / 570).
// A claim is answered for only when the caller may see it (claimVisibleTo: a shared claim, or a private-only one of the caller's
// own private report; never a claim of a hidden synthesis: CLAIM_OF_HIDDEN_SYNTHESIS) or when one of the caller's own private reports
// produced it. No claim TEXT is ever returned: ids, counts and report titles only.
//
// BOUNDED WORK: each read is ONE statement whatever the number of reports (the side card adds at most RUN_CANDIDATES run checks).
// "Cited by" answers at most REPORTS_PER_ITEM reports per source or claim, with the exact total beside them. Cited ids are read out of
// each report's metadata ONCE, lower-cased and cast to uuid (CITED_UUIDS), so a source is found by its primary key and "Cited by" is a
// hash join (fix round 1, D1/D2: the text comparison cost a sequential scan of sources per report, 8.4 s / 23.5 s at live size).
import type { Db } from "../db.ts";
import type { Identity } from "../../middleware/identity.ts";
import { FOREIGN_IDEA, JOBS_OF_SYNTHESIS } from "../../documents/ownership.ts";
import { claimVisibleTo } from "./private_claims.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS } from "../logic/hidden.ts";
import { ownRun } from "./research_runs.ts";

export const REPORTS_MAX = 200;
export const REPORTS_DEFAULT = 100;
export const LINKED_IDS_MAX = 200;
export const REPORTS_PER_ITEM = 20;
export const RUN_CANDIDATES = 5;

const ACTIVE = (a: string) => `public.source_lifecycle_state(${a}.retraction_committed_at, ${a}.unlinked_at) = 'active'`;
// the distinct source ids a report row `r` cites, lower-cased and as uuid (a value that is not an array names none; an element that is
// not a uuid is NULL - the CASE decides before the cast, so a bad element never reaches it)
export const CITED_UUIDS = (r: string) =>
  `(SELECT DISTINCT CASE WHEN x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN lower(x)::uuid END AS sid
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${r}.metadata -> 'source_ids') = 'array' THEN ${r}.metadata -> 'source_ids' ELSE '[]'::jsonb END) x)`;

// The reports the caller sees. $1 = the D2 owner (null = no private report). Needs nothing else.
export const VISIBLE_REPORTS_CTE = `
  rep AS (
    SELECT y.id, false AS private, coalesce(y.title, '') AS title, coalesce(y.researched_on, y.created_at::date) AS day, y.created_at AS at,
           coalesce(y.metadata, '{}'::jsonb) AS metadata, NULL::uuid AS idea_id, NULL::uuid AS job_id, NULL::text AS question
      FROM public.sources y
     WHERE y.content_type = 'research_synthesis' AND ${ACTIVE("y")}
    UNION ALL
    SELECT p.id, true, coalesce(p.title, ''), coalesce(p.researched_on, p.created_at::date), p.updated_at,
           coalesce(p.metadata, '{}'::jsonb), p.idea_id, p.job_id, coalesce(p.research_query, '')
      FROM public.research_private_reports p
     WHERE $1::text IS NOT NULL AND p.owner_sub = $1::text)`;

// the counts of one visible report row `r` (the caller's view of them): each cited id is a primary-key lookup
const SOURCES_OF = (r: string) =>
  `(SELECT count(*) FROM ${CITED_UUIDS(r)} ci JOIN public.sources s ON s.id = ci.sid
     WHERE s.content_type <> 'research_synthesis' AND ${ACTIVE("s")})::int`;
const CLAIMS_OF = (r: string) =>
  `(CASE WHEN ${r}.private THEN (SELECT count(*) FROM public.research_private_report_claims pc WHERE pc.report_id = ${r}.id)
         ELSE (SELECT count(*) FROM public.claims c WHERE c.synthesis_id = ${r}.id AND c.status = 'active' AND ${claimVisibleTo("c", "$1")}) END)::int`;

export interface ReportNode { id: string; kind: "report"; title: string; date: string; sources: number; claims: number; private: boolean }
interface NodeRaw { id: string; private: boolean; title: string; day: string; sources: number; claims: number; total: number | bigint }
const node = (r: NodeRaw): ReportNode => ({
  id: r.id, kind: "report", title: r.title, date: String(r.day), sources: Number(r.sources), claims: Number(r.claims), private: !!r.private,
});

// $1 owner, $2 limit
export const REPORTS_SQL = `/*limit:scan*/ 
  WITH ${VISIBLE_REPORTS_CTE},
  page AS (SELECT r.* FROM rep r ORDER BY r.at DESC, r.id LIMIT $2)
  SELECT page.id::text AS id, page.private, page.title, page.day::text AS day,
         ${SOURCES_OF("page")} AS sources, ${CLAIMS_OF("page")} AS claims,
         (SELECT count(*) FROM rep) AS total
    FROM page ORDER BY page.at DESC, page.id`;

/** The reports the caller sees, newest first, at most `limit`, with the exact total of what the caller sees. */
export async function reportNodes(db: Db, _who: Identity, owner: string | null, limit: number) {
  const rows = await db.query<NodeRaw>(REPORTS_SQL, [owner, limit]);
  return { total: rows.length ? Number(rows[0].total) : 0, limit, reports: rows.map(node) };
}

// $1 owner, $2 the report id
export const CARD_SQL = `/*limit:scan*/ 
  WITH ${VISIBLE_REPORTS_CTE}
  SELECT r.id::text AS id, r.private, r.title, r.day::text AS day, r.question, r.idea_id::text AS idea_id,
         ${SOURCES_OF("r")} AS sources, ${CLAIMS_OF("r")} AS claims,
         -- the run(s) behind it, as root ids: a private report's own job; a shared report's jobs by the one tie (JOBS_OF_SYNTHESIS)
         ARRAY(SELECT DISTINCT coalesce(j.root_job_id, j.id)::text FROM public.research_jobs j
                WHERE (r.private AND j.id = r.job_id) OR (NOT r.private AND j.id IN ${JOBS_OF_SYNTHESIS("r.id")})
                ORDER BY 1 LIMIT ${RUN_CANDIDATES}) AS roots,
         -- a private report's idea, while it is still its owner's ($1 is that owner; a shared report has no idea_id)
         (r.idea_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.ideas i WHERE i.id = r.idea_id)
           AND NOT ${FOREIGN_IDEA("r.idea_id", "$1")}) AS own_idea
    FROM rep r WHERE r.id = $2::uuid LIMIT 1`;

export interface StartedFrom { kind: string; id: string }
export interface ReportCard extends ReportNode { question: string | null; started_from: StartedFrom | null; run_id: string | null }

/** One report's side card, or null when the caller does not see it (another person's private report and a missing one alike). */
export async function reportCard(db: Db, who: Identity, owner: string | null, id: string): Promise<ReportCard | null> {
  const r = (await db.query<NodeRaw & { question: string | null; idea_id: string | null; roots: string[]; own_idea: boolean }>(
    CARD_SQL, [owner, id],
  ))[0];
  if (!r) return null;
  // "Open the run": only the caller's OWN run (the runs list's rule, ownRun); anyone else's run is never named
  let run: Awaited<ReturnType<typeof ownRun>> = null;
  for (const root of (r.roots ?? []).slice(0, RUN_CANDIDATES)) {
    run = await ownRun(db, who, root);
    if (run) break;
  }
  let started: StartedFrom | null = r.private && r.idea_id && r.own_idea ? { kind: "idea", id: r.idea_id } : null;
  if (!started && run) started = await startedFrom(db, who, run.id);
  return {
    ...node(r),
    // the question: a private report's own (its owner is the caller), else the caller's own run's; never another person's run's
    question: r.private ? (r.question ?? "") : run ? run.question : null,
    started_from: started,
    run_id: run ? run.id : null,
  };
}

// what the caller's OWN run was started from: its idea (when it is still the caller's), else its inlet (kind and id)
async function startedFrom(db: Db, who: Identity, runId: string): Promise<StartedFrom | null> {
  const j = (await db.query<{ refinery_id: string | null; own_idea: boolean; kind: string | null; ref: string | null }>(
    `SELECT j.refinery_id::text AS refinery_id,
            (j.refinery_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.ideas i WHERE i.id = j.refinery_id) AND NOT ${FOREIGN_IDEA("j.refinery_id", "$2")}) AS own_idea,
            j.inlet_ref ->> 'kind' AS kind, j.inlet_ref ->> 'id' AS ref
       FROM public.research_jobs j WHERE j.id = $1::uuid`, [runId, who.sub],
  ))[0];
  if (!j) return null;
  if (j.refinery_id && j.own_idea) return { kind: "idea", id: j.refinery_id };
  if (j.kind && j.ref) return { kind: j.kind, id: j.ref };
  return null;
}

// $1 owner, $2 the ids (uuid[]), $3 the per-id cap
export const LINKED_SQL = `/*limit:scan*/ 
  WITH ${VISIBLE_REPORTS_CTE},
  src AS (SELECT s.id FROM public.sources s
           WHERE s.id = ANY($2::uuid[]) AND s.content_type <> 'research_synthesis' AND ${ACTIVE("s")}),
  clm AS (SELECT c.id, c.synthesis_id FROM public.claims c
           WHERE c.id = ANY($2::uuid[]) AND c.status = 'active' AND ${claimVisibleTo("c", "$1")}
             -- a claim of a hidden (suppressed / cut-loose) synthesis goes with it, for every caller (as the library's waiting-claims)
             AND NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")}),
  -- a claim the caller's OWN private report produced (its private claim, or a shared one it also filed)
  own_link AS (SELECT pc.claim_id, pc.report_id FROM public.research_private_report_claims pc
                JOIN rep r ON r.private AND r.id = pc.report_id
               WHERE pc.claim_id = ANY($2::uuid[])),
  -- every visible report's cited ids, read ONCE per report (the cost grows with reports, not reports x ids), kept when asked for
  cites AS (SELECT r.id AS rid, ci.sid FROM rep r CROSS JOIN LATERAL ${CITED_UUIDS("r")} ci WHERE ci.sid = ANY($2::uuid[])),
  items AS (SELECT id AS item, 'source' AS kind FROM src
            UNION SELECT id, 'claim' FROM clm
            UNION SELECT claim_id, 'claim' FROM own_link),
  link AS (SELECT s.id AS item, ct.rid FROM src s JOIN cites ct ON ct.sid = s.id
           UNION SELECT c.id, r.id FROM clm c JOIN rep r ON NOT r.private AND r.id = c.synthesis_id
           UNION SELECT l.claim_id, l.report_id FROM own_link l),
  ranked AS (SELECT l.item, r.id AS rid, r.title, r.day, r.private, r.at,
                    row_number() OVER (PARTITION BY l.item ORDER BY r.at DESC, r.id) AS n,
                    count(*) OVER (PARTITION BY l.item) AS total
               FROM link l JOIN rep r ON r.id = l.rid)
  SELECT i.item::text AS id, i.kind, coalesce(k.total, 0) AS total,
         k.rid::text AS rid, k.title, k.day::text AS day, k.private
    FROM items i LEFT JOIN ranked k ON k.item = i.item AND k.n <= $3
   ORDER BY i.item, k.at DESC NULLS LAST, k.rid`;

export interface ReportRef { id: string; title: string; date: string; private: boolean }
export interface LinkedItem { id: string; kind: string; relation: string; total: number; reports: ReportRef[] }

/** For each named source or claim the caller may see: the reports that cite it (a source) or produced it (a claim). Any other id
 * (missing, hidden, another person's private claim, a report id, a synthesis) is simply absent. `ids`: distinct lower-case uuids. */
export async function linkedReports(db: Db, _who: Identity, owner: string | null, ids: string[]) {
  if (!ids.length) return { per_item: REPORTS_PER_ITEM, items: [] as LinkedItem[] };
  const rows = await db.query<{ id: string; kind: string; total: number | bigint; rid: string | null; title: string | null; day: string | null; private: boolean | null }>(
    LINKED_SQL, [owner, ids, REPORTS_PER_ITEM],
  );
  const out = new Map<string, LinkedItem>();
  for (const r of rows) {
    let it = out.get(r.id);
    if (!it) {
      it = { id: r.id, kind: r.kind, relation: r.kind === "source" ? "cited_by" : "produced_by", total: Number(r.total), reports: [] };
      out.set(r.id, it);
    }
    if (r.rid) it.reports.push({ id: r.rid, title: r.title ?? "", date: String(r.day ?? ""), private: !!r.private });
  }
  return { per_item: REPORTS_PER_ITEM, items: [...out.values()] };
}
