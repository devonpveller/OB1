// ideas() / idea(id) over the existing ideas / idea_revisions aggregate, extended into the
// idea refinery (D17 items 5-6), plus the refinery's held user sources and hidden set, and the
// user document listing (D12).
//
// WRITE PATHS: this module never writes `ideas` or `idea_revisions` - capture_idea and the owner-checked SQL
// functions (rw-p8a4-ideas, slot 370: idea_edit / idea_research / idea_promote, called by the MCP idea tools and
// by src/ideas/) are their only writers, and the database refuses any other (trg_ideas_write_guard). The
// refinery's own tables (refinery_hidden, refinery_user_sources, held_sources) are written
// here; hiding a node touches refinery_hidden and nothing else.
import type { Db } from "../db.ts";
import { Conflict, NotFound } from "./lifecycle.ts";
import { hiddenSourceIds, tombstoneAs, tombstoneForUrl, tombstoneOut } from "./sources.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS, isHiddenLifecycle, maskSourceRow, reduceIfHidden, reduceTombstone, seesHiddenSources } from "../logic/hidden.ts";
import { adminSeesOwnerless, FOREIGN_HELD_TARGET, FOREIGN_IDEA, FOREIGN_JOB } from "../../documents/ownership.ts";
import type { Who } from "../../sessions/repo.ts";
import { claimVisibleTo } from "./private_claims.ts";

// review RV1 (rw-p8a4-ideas): who is reading. A bare owner subject is a viewer with no documents key - stricter, never
// looser (FOREIGN_JOB then treats a document-inlet job as foreign).
export type IdeaViewer = string | Who;
const viewerOf = (v: IdeaViewer): Who => (typeof v === "string" ? { sub: v, key: "" } : v);

const IDEA_COLS = `i.id, i.title, i.status, i.summary, i.current_revision, i.created_at, i.updated_at,
  i.thread_root, i.last_job_id, i.dossier_source_id`;

interface IdeaRow {
  id: string;
  last_session_at?: string | null;
  dossier_at?: string | null;
  resurfaced_at?: string | null;
  title: string;
  status: string;
  summary: string;
  current_revision: number;
  created_at: string;
  updated_at: string;
  thread_root: string | null;
  last_job_id: string | null;
  dossier_source_id: string | null;
  document_path?: string | null;
}

// rw-p2b-workspace (operator 2026-10-28): ideas and their refineries are the user's front-end
// context - every read here is for the identity the seam resolved (owner_sub, the Authentik subject).
export async function ideas(db: Db, limit: number, owner: string) {
  // rw-p8a4-ideas: the ideas panel lists by state with the last session it spun off and its dossier's date (the
  // latest dossier delivered into its room, else the dossier source's), and when a parked idea resurfaced
  const rows = await db.query<IdeaRow>(
    `SELECT ${IDEA_COLS}, d.path AS document_path,
            (SELECT max(j.created_at) FROM public.research_jobs j
              WHERE j.refinery_id = i.id OR j.id::text = i.last_job_id
                 OR j.id::text IN (SELECT r.research_job_id FROM public.idea_revisions r WHERE r.idea_id = i.id)) AS last_session_at,
            COALESCE((SELECT max(e.created_at) FROM public.workspace_room_entries e
                        JOIN public.workspace_rooms wr ON wr.id = e.room_id
                       WHERE wr.subject_kind = 'idea' AND wr.subject_id = i.id AND wr.owner_sub = i.owner_sub AND e.kind = 'dossier'),
                     (SELECT s.created_at FROM public.sources s WHERE s.id = i.dossier_source_id),
                     (SELECT max(p.updated_at) FROM public.research_private_reports p
                       WHERE p.idea_id = i.id AND p.owner_sub = i.owner_sub)) AS dossier_at,
            CASE WHEN i.status = 'dormant' AND (i.metadata -> 'resurfaced' ->> 'at') IS NOT NULL
                       AND (i.dormant_at IS NULL OR (i.metadata -> 'resurfaced' ->> 'at')::timestamptz >= i.dormant_at)
                 THEN (i.metadata -> 'resurfaced' ->> 'at')::timestamptz END AS resurfaced_at
       FROM public.ideas i LEFT JOIN public.user_document_listings d ON d.refinery_id = i.id
      WHERE i.owner_sub = $2
      ORDER BY i.updated_at DESC LIMIT $1`,
    [limit, owner],
  );
  return {
    ideas: rows.map((r) => ({
      id: r.id, title: r.title, state: "current", status: r.status, summary: r.summary,
      current_revision: r.current_revision, updated_at: r.updated_at, document_path: r.document_path ?? null,
      last_session_at: r.last_session_at ?? null, dossier_at: r.dossier_at ?? null, resurfaced_at: r.resurfaced_at ?? null,
    })),
  };
}

// The refinery's sessions: jobs stamped with the refinery (research_jobs.refinery_id, set by
// the idea_revisions inlet trigger) and the jobs the aggregate itself points at.
async function sessionsOf(db: Db, i: IdeaRow) {
  return await db.query<{ id: string; status: string; origin: string; query: string; refinery_id: string | null;
    created_at: string; finished_at: string | null; session_id: string | null }>(
    `SELECT j.id, j.status, j.origin, j.query, j.refinery_id, j.created_at, j.finished_at, j.session_id
       FROM public.research_jobs j
      WHERE j.refinery_id = $1
         OR j.id::text = $2
         OR j.id::text IN (SELECT research_job_id FROM public.idea_revisions WHERE idea_id = $1)
      ORDER BY j.created_at`,
    [i.id, i.last_job_id ?? ""],
  );
}

// rw-hidden-source-reads: a list ordered by title must not place a hidden source's blanked row where its title would sort (that gives its
// alphabetical rank away): for a caller who is not an admin the hidden rows go last, in a neutral order (their id)
export function hiddenLast<T>(rows: T[], hidden: (r: T) => boolean, key: (r: T) => string): T[] {
  return [...rows.filter((r) => !hidden(r)), ...rows.filter(hidden).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))];
}

async function producedOf(db: Db, sessionIds: string[], dossierId: string | null, ideaId: string, claimOwner: string | null, seeHidden = false) { // V6 integration: the D2 subject (dossier) then seeHidden
  const sources = (await db.query<{ id: string; title: string; lifecycle: string }>(
    `SELECT DISTINCT s.id, s.title, public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS lifecycle
       FROM public.sources s
      WHERE s.id IN (SELECT ss.source_id FROM public.session_sources ss WHERE ss.session_id = ANY($1::uuid[]))
         OR s.id = $2::uuid
      ORDER BY s.title`,
    [sessionIds, dossierId],
  )).map((r) => reduceIfHidden(r, isHiddenLifecycle(r.lifecycle), seeHidden, ["id", "lifecycle"], { title: "" }));
  if (!seeHidden) sources.splice(0, sources.length, ...hiddenLast(sources, (r) => isHiddenLifecycle(r.lifecycle), (r) => r.id));
  const claims = await db.query<{ id: string; text: string; confidence: number }>(
    `SELECT x.id, x.text, x.confidence FROM (
       SELECT c.id, c.text, c.confidence, c.synthesis_id
         FROM public.claims c
        WHERE c.synthesis_id IN (SELECT ss.source_id FROM public.session_sources ss
                                  JOIN public.sources s ON s.id = ss.source_id AND s.content_type = 'research_synthesis'
                                 WHERE ss.session_id = ANY($1::uuid[]))
           OR c.synthesis_id = $2::uuid
           -- rw-report-isolation: a claim of the idea's PRIVATE report that a shared synthesis also filed (it stays
           -- shared, slot 570's "mixed" claim), through the owner's link back
           OR c.id IN (SELECT pc.claim_id FROM public.research_private_report_claims pc
                         JOIN public.research_private_reports p ON p.id = pc.report_id
                        WHERE p.idea_id = $3::uuid AND p.owner_sub = $4::text)
     ) x
      -- rw-hidden-source-reads (attempt 4, coordinator decision): the claims of a hidden dossier or synthesis go with it
      WHERE $5::boolean OR NOT EXISTS (SELECT 1 FROM public.sources y WHERE y.id = x.synthesis_id
              AND public.source_lifecycle_state(y.retraction_committed_at, y.unlinked_at) IN ('suppressed', 'unlinked', 'erased'))
      ORDER BY x.text LIMIT 200`,
    [sessionIds, dossierId, ideaId, claimOwner, seeHidden],
  );
  // rw-private-report-claims (slot 570): the claims drawn from the idea's private reports live in the owner's store;
  // the owner-checked read gives the owner theirs and nobody else anything. Read on its own (round 2, tester F2): when
  // the read is absent (slot 570 not applied, or reverted) or refused, the dossier still answers, without them.
  // rw-private-claim-d2-dossier: both claim reads here bind the D2 subject (null for a refused caller: the owner's link
  // back matches nothing and the private-store read is skipped), never the idea's owner as the raw subject.
  const own = claimOwner === null ? [] : await ownPrivateReportClaims(db, ideaId, claimOwner);
  const seen = new Set(claims.map((c) => c.id));
  const extra = own.filter((c) => !seen.has(c.id));
  const all = extra.length
    ? [...claims, ...extra].sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0)).slice(0, 200)
    : claims;
  return { sources, claims: all.map((c) => ({ ...c, confidence: Number(c.confidence) })) };
}

/** The owner's private-report claims of an idea (slot 570's owner-checked read), or none - fail closed - when the read
 *  is absent (42883: slot 570 not applied, or reverted) or refused (42501: this role may not run it). Any other error
 *  is the dossier's. In a savepoint, so a refusal never aborts the caller's transaction. */
export async function ownPrivateReportClaims(db: Db, ideaId: string, owner: string): Promise<Array<{ id: string; text: string; confidence: number }>> {
  return await db.tx(async (t) => {
    await t.query("SAVEPOINT prc_own");
    try {
      const rows = await t.query<{ id: string; text: string; confidence: number }>(
        `SELECT o.id, o.text, o.confidence FROM public.private_report_claims_of_idea($1::uuid, $2) o`, [ideaId, owner]);
      await t.query("RELEASE SAVEPOINT prc_own");
      return rows;
    } catch (e) {
      const code = (e as { fields?: { code?: string } }).fields?.code;
      if (code !== "42883" && code !== "42501") throw e;
      await t.query("ROLLBACK TO SAVEPOINT prc_own");
      console.warn(`[ideas] the owner's private-report claims are not readable (${code}); the dossier is served without them`);
      return [];
    }
  });
}

// rw-p8a4-ideas (ingestion model 2026-09-25, agreed 19:59): every source the user added, with its fold status, its
// SCOPED corroboration result - what the refinery's own sources (its sessions' and its user sources) corroborate it
// with; a held source has none: it stays private to its owner - and the trail to what was admitted found_via it.
// The sources a refinery lists (rw-imports-any-place): its own rows, and the ones another refinery holds that it names as a member
// (member_kind 'user_source': source_id is UNIQUE in refinery_user_sources, so a source of two ideas has its row in one of them). A
// member answers with THIS refinery's id, never the other one's, and a held source is listed only when both ideas are one person's.
export const USER_SOURCES = (id: string) => `SELECT u.source_id, u.refinery_id, u.status, u.added_at
         FROM public.refinery_user_sources u WHERE u.refinery_id = ${id}::uuid
       UNION ALL
       SELECT x.id, m.refinery_id, CASE WHEN mh.id IS NULL THEN 'active' ELSE 'held' END, m.added_at
         FROM public.refinery_members m
         CROSS JOIN LATERAL (SELECT CASE WHEN m.member_kind = 'user_source' THEN m.member_ref::uuid END AS id) x
         LEFT JOIN public.held_sources mh ON mh.id = x.id
        WHERE m.refinery_id = ${id}::uuid AND m.member_kind = 'user_source'
          AND NOT EXISTS (SELECT 1 FROM public.refinery_user_sources o WHERE o.refinery_id = m.refinery_id AND o.source_id = x.id)
          AND ((mh.id IS NULL AND EXISTS (SELECT 1 FROM public.sources ms WHERE ms.id = x.id))
               OR EXISTS (SELECT 1 FROM public.ideas a JOIN public.ideas b ON b.owner_sub = a.owner_sub WHERE a.id = m.refinery_id AND b.id = mh.refinery_id))`;

// the source is no longer in the shared library, so it is added to nothing
export class SourceWithdrawn extends Error {}

// A shared source becomes a source of this idea too (rw-imports-any-place). Done twice it changes nothing.
export async function attachUserSource(db: Db, refineryId: string, sourceId: string, who: { owner: string; by: string | null }): Promise<void> {
  await requireIdea(db, refineryId, who.owner);
  await db.tx(async (t) => {
    const there = await t.query(`SELECT s.id FROM public.sources s WHERE s.id = $1::uuid AND public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) = 'active'`, [sourceId]);
    if (!there.length) throw new SourceWithdrawn("the source is not in the shared library");
    await t.query(
      `INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'active', $3) ON CONFLICT DO NOTHING`,
      [refineryId, sourceId, who.by],
    );
    // the row is another idea's: this one names it as a member
    await t.query(
      `INSERT INTO public.refinery_members (refinery_id, member_kind, member_ref)
       SELECT $1::uuid, 'user_source', $2::text
        WHERE NOT EXISTS (SELECT 1 FROM public.refinery_user_sources o WHERE o.refinery_id = $1::uuid AND o.source_id = $2::uuid)
       ON CONFLICT DO NOTHING`,
      [refineryId, sourceId],
    );
  });
}

interface UserSourceRow {
  source_id: string; refinery_id: string; status: string; state: string; title: string; url: string | null; revision: number;
  givers: number; amount: number;
}
export async function userSources(db: Db, refineryId: string, viewerIn: IdeaViewer) {
  const viewer = viewerOf(viewerIn);
  const rows = await db.query<UserSourceRow>(
    `SELECT rus.source_id, rus.refinery_id, rus.status,
            COALESCE(CASE WHEN h.id IS NOT NULL THEN 'held' END,
                     public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at), 'erased') AS state,
            COALESCE(h.title, s.title, '') AS title, COALESCE(h.url, s.url) AS url,
            COALESCE(h.revision, (SELECT max(r.revision) FROM public.source_revisions r WHERE r.source_id = s.id), 1) AS revision,
            COALESCE(c.givers, 0)::int AS givers, COALESCE(c.amount, 0)::float8 AS amount
       FROM (${USER_SOURCES("$1")}) rus
       LEFT JOIN public.held_sources h ON h.id = rus.source_id
       LEFT JOIN public.sources s ON s.id = rus.source_id
       LEFT JOIN LATERAL (
         SELECT count(DISTINCT sc.from_source_id) AS givers, sum(sc.amount) AS amount
           FROM public.source_corroborations sc
           -- rw-hidden-source-reads (attempt 4, F1): a hidden giver (suppressed, cut loose, erased) lends a non-admin's
           -- figure nothing; an admin keeps the full count
           LEFT JOIN public.sources gs ON gs.id = sc.from_source_id
          WHERE sc.to_source_id = rus.source_id
            AND ($2::boolean OR (gs.id IS NOT NULL
                 AND public.source_lifecycle_state(gs.retraction_committed_at, gs.unlinked_at) NOT IN ('suppressed', 'unlinked', 'erased')))
            AND (sc.from_source_id IN (SELECT ss.source_id FROM public.session_sources ss
                                         JOIN public.research_jobs j ON j.session_id = ss.session_id WHERE j.refinery_id = $1)
                 OR sc.from_source_id IN (SELECT x.source_id FROM (${USER_SOURCES("$1")}) x))
       ) c ON s.id IS NOT NULL
      ORDER BY rus.added_at, rus.source_id`,
    [refineryId, seesHiddenSources(viewerIn)],
  );
  const ids = rows.map((r) => r.source_id);
  // review RV1: an admission recorded by ANOTHER user's research tree is withheld (FOREIGN_JOB, the leads() rule of
  // knowledge.ts - 07-MULTI-USER); a trail row whose job row is gone is skipped (fail closed). Both the admitted row and
  // the lead it was found through are judged.
  const admin = adminSeesOwnerless(viewer);
  const mine = (jobCol: string) => `(${jobCol} IS NULL OR EXISTS (SELECT 1 FROM public.research_jobs j
      WHERE j.id = ${jobCol} AND NOT ${FOREIGN_JOB("j", "$2", "$3", admin)}))`;
  const via = ids.length ? await db.query<{ from_id: string; trail_id: string; url: string; source_id: string | null; at: string }>(
    `/*limit:scan*/ SELECT COALESCE(l.source_id, a.found_via)::text AS from_id, a.id::text AS trail_id, a.url, a.source_id::text AS source_id, a.created_at AS at
       FROM public.research_admission_trail a
       LEFT JOIN public.research_admission_trail l ON l.id = a.found_via
      WHERE a.kind = 'admitted' AND (a.found_via::text = ANY($1::text[]) OR l.source_id::text = ANY($1::text[]))
        AND ${mine("a.job_id")} AND (l.id IS NULL OR ${mine("l.job_id")})
      ORDER BY a.created_at LIMIT 500`,
    [ids, viewer.sub, viewer.key],
  ) : [];
  // rw-hidden-source-reads: a hidden source's title and link, and the URLs found through it, are an admin's
  const seeHidden = seesHiddenSources(viewerIn);
  const hid = seeHidden ? new Set<string>() : await hiddenSourceIds(db, [...ids, ...via.map((v) => v.source_id ?? "")]);
  return rows.map(({ givers, amount, ...r }) => reduceIfHidden({
    ...r,
    corroboration: r.state === "held"
      ? { state: "not_run" as const, givers: 0, amount: 0 }
      : { state: "scoped" as const, givers: Number(givers), amount: Number(amount) },
    found_via: via.filter((v) => v.from_id === r.source_id).map((v) => ({ trail_id: v.trail_id, url: !seeHidden && v.source_id && hid.has(v.source_id) ? "" : v.url, source_id: v.source_id, at: v.at })),
  }, isHiddenLifecycle(r.state), seeHidden, ["source_id", "refinery_id", "status", "state", "found_via"], { title: "" }));
}

interface Link { kind: string; id: string; pin: number | null; reference_id?: string | null }

// P2a (D12: pins live in the reference record, the listing points at it): a link that carries a
// reference_id reads its pin FROM that record; a link without one keeps the pin it was written
// with (listings written before P2a; P2b's documents writer sets reference_id on every pinned link).
const RESOLVED_LINKS = (alias: string) => `COALESCE((
    SELECT jsonb_agg(CASE WHEN rr.id IS NOT NULL THEN l || jsonb_build_object('pin', rr.pinned_revision) ELSE l END ORDER BY o)
      FROM jsonb_array_elements(${alias}.outbound_links) WITH ORDINALITY AS e(l, o)
      LEFT JOIN public.reference_records rr ON rr.id::text = l ->> 'reference_id'), '[]'::jsonb)`;

// The context graph: a subgraph over the knowledge graph - the sources and claims of the
// refinery's sessions, its user sources, and every link picked up from its document. A link
// carries a pin only where the document pinned it; hidden is read from refinery_hidden only.
async function contextGraph(db: Db, refineryId: string, sessionIds: string[], docLinks: Link[], claimOwner: string | null, seeHidden = false) {
  const hidden = new Set((await db.query<{ k: string }>(
    `SELECT node_kind || ':' || node_ref AS k FROM public.refinery_hidden WHERE refinery_id = $1`, [refineryId],
  )).map((r) => r.k));
  const docSourceIds = docLinks.filter((l) => l.kind === "source").map((l) => l.id);
  const src = await db.query<{ id: string; title: string; state: string }>(
    `SELECT id, title, state FROM (
       SELECT s.id::text AS id, s.title, public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS state
         FROM public.sources s
        WHERE s.id IN (SELECT ss.source_id FROM public.session_sources ss WHERE ss.session_id = ANY($1::uuid[]))
           OR s.id::text = ANY($2::text[])
           OR s.id IN (SELECT rus.source_id FROM (${USER_SOURCES("$3")}) rus)
       UNION
       SELECT h.id::text, h.title, 'held' FROM public.held_sources h
        WHERE h.refinery_id = $3 OR h.id IN (SELECT rus.source_id FROM (${USER_SOURCES("$3")}) rus)
     ) x ORDER BY title`,
    [sessionIds, docSourceIds, refineryId],
  );
  if (!seeHidden) src.splice(0, src.length, ...hiddenLast(src, (s) => isHiddenLifecycle(s.state), (s) => s.id));
  const hiddenDoc = seeHidden ? new Set<string>() : await hiddenSourceIds(db, docLinks.filter((l) => l.kind === "source").map((l) => l.id));
  const ids = src.map((s) => s.id);
  const grounds = await db.query<{ claim_id: string; text: string; source_id: string }>(
    `SELECT c.id::text AS claim_id, left(c.text, 200) AS text, cs.source_id::text AS source_id
       FROM public.claim_sources cs JOIN public.claims c ON c.id = cs.claim_id
      WHERE cs.source_id::text = ANY($1::text[]) AND ${claimVisibleTo("c", "$2")}
        AND ($3::boolean OR NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")}) LIMIT 500`,
    [ids, claimOwner, seeHidden],
  );
  const nodes = [
    ...src.map((s) => reduceIfHidden({ kind: "source", id: s.id, title: s.title, state: s.state }, isHiddenLifecycle(s.state), seeHidden, ["kind", "id", "state"], { title: "" })),
    ...[...new Map(grounds.map((g) => [g.claim_id, g])).values()]
      .map((g) => ({ kind: "claim", id: g.claim_id, title: g.text, state: "current" })),
    ...docLinks.filter((l) => l.kind === "page").map((l) => ({ kind: "page", id: l.id, title: l.id, state: "current" })),
  ].map((n) => ({ ...n, hidden: hidden.has(`${n.kind}:${n.id}`) }));
  const links = [
    ...grounds.map((g) => ({ source: g.claim_id, target: g.source_id, kind: "grounds", pin: null })),
    ...docLinks.map((l) => reduceIfHidden({ source: "document", target: l.id, kind: "document_link", pin: l.pin ?? null }, l.kind === "source" && hiddenDoc.has(l.id), false, ["source", "target", "kind"])),
  ];
  return { nodes, links };
}

// P2b (D17 item 6, the pick-up rule): the refinery's context graph holds the links it PICKED UP
// from its document - written by the documents API while the refinery is not archived - never the
// document's live listing, so a link added while the refinery is archived is not in it until the
// refinery is reopened. The pin is the document's (the reference record it placed); a link the
// document never pinned has none.
// The pick-ups are front-end context (the user's document fed them, rw-p2b-workspace): read for the
// identity the seam resolved, never another user's.
async function pickedLinks(db: Db, refineryId: string, owner: string): Promise<Link[]> {
  return await db.query<Link>(
    `SELECT p.node_kind AS kind, p.node_ref AS id, COALESCE(rr.pinned_revision, p.pin) AS pin, p.reference_id::text AS reference_id
       FROM public.refinery_picked_links p LEFT JOIN public.reference_records rr ON rr.id = p.reference_id
      WHERE p.refinery_id = $1 AND p.owner_sub = $2 ORDER BY p.picked_at, p.node_kind, p.node_ref`,
    [refineryId, owner],
  );
}

// rw-private-claim-d2-dossier (tester attempt 1 Case 4, review 1 R1): a claim-kind ref in the picked-up links or the hidden set names a
// claim by id. FAIL CLOSED for a refused caller (claimOwner null): keep a claim ref only when it is a row of public.claims that is
// visible with no owner (a shared or mixed claim). Every other ref is dropped - a private-only row, and above all a ref with NO
// public.claims row: after slot 570 a private report's claims live in inlet_private_claims (or, withheld, in no table), and the
// promoted document's [[claim:<id>]] links (seed.ts) carry exactly those ids. The owner (claimOwner non-null) keeps all of theirs.
// Returns null = keep every claim ref, else the set of refs that may be kept.
async function keptClaimRefs(db: Db, refs: string[], claimOwner: string | null): Promise<Set<string> | null> {
  if (claimOwner !== null) return null;
  const uniq = [...new Set(refs)];
  if (!uniq.length) return new Set();
  const rows = await db.query<{ id: string }>(
    `/*limit:scan*/ SELECT c.id::text AS id FROM public.claims c WHERE c.id::text = ANY($1::text[]) AND ${claimVisibleTo("c", null)}`,
    [uniq],
  );
  return new Set(rows.map((r) => r.id));
}

// `claimOwner` is the D2 subject (rw-private-claim-d2-dossier): whose private-only claims the dossier and its context graph may
// show. The idea row itself stays the viewer's own (owner = viewer.sub). REQUIRED (review 1 FU-1): no default, so a caller cannot
// inherit the raw subject; the contract route passes the D2 subject (null for a refused caller), the seed passes the viewer's own.
export async function idea(db: Db, id: string, viewerIn: IdeaViewer, claimOwner: string | null) {
  const viewer = viewerOf(viewerIn);
  const owner = viewer.sub;
  const row = (await db.query<IdeaRow>(`SELECT ${IDEA_COLS} FROM public.ideas i WHERE i.id = $1 AND i.owner_sub = $2`, [id, owner]))[0];
  if (!row) return null;
  const revisions = await db.query<{ revision: number; summary: string; research_job_id: string | null; created_at: string }>(
    `SELECT revision, summary, research_job_id, created_at FROM public.idea_revisions WHERE idea_id = $1 ORDER BY revision`,
    [id],
  );
  const sessions = await sessionsOf(db, row);
  const sessionPoolIds = sessions.map((s) => s.session_id).filter((x): x is string => !!x);
  const doc = (await db.query<{ path: string; title: string; outbound_links: Link[] }>(
    `SELECT d.path, d.title, ${RESOLVED_LINKS("d")} AS outbound_links FROM public.user_document_listings d WHERE d.refinery_id = $1`, [id],
  ))[0] ?? null;
  const state = (await db.query<{ origin_kind: string; origin_document_id: string | null; path: string | null }>(
    `SELECT rs.origin_kind, rs.origin_document_id, d.path FROM public.refinery_state rs
       LEFT JOIN public.user_document_listings d ON d.id = rs.origin_document_id WHERE rs.refinery_id = $1`, [id],
  ))[0];
  const members = await db.query<{ member_kind: string; member_ref: string }>(
    `SELECT member_kind, member_ref FROM public.refinery_members WHERE refinery_id = $1 ORDER BY added_at`, [id],
  );
  const dossierRaw = row.dossier_source_id
    ? (await db.query<{ source_id: string; title: string; lifecycle: string }>(
      `SELECT id AS source_id, title, public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS lifecycle
         FROM public.sources WHERE id = $1`, [row.dossier_source_id],
    ))[0] ?? null
    : null;
  const dossier = dossierRaw && reduceIfHidden(dossierRaw, isHiddenLifecycle(dossierRaw.lifecycle), seesHiddenSources(viewerIn), ["source_id", "lifecycle"], { title: "" });
  // rw-report-isolation (operator 2026-11-02): the idea's research report is PRIVATE to its owner - filed in
  // research_private_reports (slot 390), never a shared source; the latest one is the dossier's report
  const reportRow = (await db.query<{ job_id: string | null; title: string; content: string; prose: string | null; claims: number; updated_at: string }>(
    `SELECT p.job_id::text AS job_id, p.title, p.content, p.metadata ->> 'prose_synthesis' AS prose, p.updated_at,
            -- rw-private-claim-d2-dossier: the count of the report's claims is itself a signal that private claims exist, so a refused
            -- caller ($3 NULL: not the D2 subject) is counted only the shared ones (a claim a shared synthesis also filed, "mixed")
            (SELECT count(*)::int FROM public.research_private_report_claims pc
              WHERE pc.report_id = p.id
                AND ($3::text IS NOT NULL OR EXISTS (SELECT 1 FROM public.claims cc WHERE cc.id = pc.claim_id AND cc.synthesis_id IS NOT NULL))) AS claims
       FROM public.research_private_reports p
      WHERE p.idea_id = $1::uuid AND p.owner_sub = $2
      ORDER BY p.updated_at DESC LIMIT 1`,
    [id, owner, claimOwner],
  ))[0] ?? null;
  // rw-p8a4-ideas: the idea's ONE long-lived room (workspace_rooms, slot 340; owner = the idea's owner), its
  // accreting draft a field on it; the Mattermost thread (thread_root) is the room's inlet, linked, never a mirror
  const roomRow = (await db.query<{ id: string; draft: string; draft_updated_at: string | null; entries: number; dossiers: number }>(
    `SELECT r.id::text AS id, r.draft, r.draft_updated_at,
            (SELECT count(*)::int FROM public.workspace_room_entries e WHERE e.room_id = r.id) AS entries,
            (SELECT count(*)::int FROM public.workspace_room_entries e WHERE e.room_id = r.id AND e.kind = 'dossier') AS dossiers
       FROM public.workspace_rooms r WHERE r.subject_kind = 'idea' AND r.subject_id = $1::uuid AND r.owner_sub = $2`,
    [id, owner],
  ))[0] ?? null;
  // every chat engaged from inside the refinery: its own room, and this user's rooms on the refinery's sessions
  const chats = await db.query<{ id: string }>(
    `SELECT r.id::text AS id FROM public.workspace_rooms r
      WHERE r.owner_sub = $2 AND ((r.subject_kind = 'idea' AND r.subject_id = $1::uuid)
         OR (r.subject_kind = 'session' AND r.subject_id = ANY($3::uuid[])))
      ORDER BY r.created_at`,
    [id, owner, sessions.map((s) => s.id)],
  );
  const picked = await pickedLinks(db, id, owner);
  const hiddenRows = await db.query<{ node_kind: string; node_ref: string; hidden_at: string }>(
    `SELECT node_kind, node_ref, hidden_at FROM public.refinery_hidden WHERE refinery_id = $1 ORDER BY hidden_at`, [id],
  );
  const kept = await keptClaimRefs(db, [...picked.filter((l) => l.kind === "claim").map((l) => l.id),
    ...hiddenRows.filter((h) => h.node_kind === "claim").map((h) => h.node_ref)], claimOwner);
  return {
    id: row.id, title: row.title, state: "current", state_detail: {}, status: row.status, summary: row.summary,
    current_revision: row.current_revision, created_at: row.created_at, updated_at: row.updated_at,
    revisions,
    sessions: sessions.map(({ session_id: _s, ...rest }) => rest),
    dossier,
    report: reportRow,
    draft: { state: roomRow?.draft ? "current" : "empty", text: roomRow?.draft ?? "", updated_at: roomRow?.draft_updated_at ?? null },
    room: {
      state: roomRow ? "current" : "not_opened", room_id: roomRow?.id ?? null, thread_root: row.thread_root,
      inlet: row.thread_root ? `mattermost:thread:${row.thread_root}` : null,
      entries: roomRow?.entries ?? 0, dossiers: roomRow?.dossiers ?? 0,
    },
    produced: await producedOf(db, sessionPoolIds, row.dossier_source_id, id, claimOwner, seesHiddenSources(viewerIn)),
    refinery: {
      origin: { kind: state?.origin_kind ?? "captured_idea", document_path: state?.path ?? null },
      members: {
        sessions: sessions.map((s) => s.id),
        document: doc ? { path: doc.path, title: doc.title } : null,
        podcasts: members.filter((m) => m.member_kind === "podcast" || m.member_kind === "podcast_request").map((m) => m.member_ref),
        exports: members.filter((m) => m.member_kind === "export").map((m) => m.member_ref),
        room: roomRow?.id ?? members.find((m) => m.member_kind === "room")?.member_ref ?? null,
        chats: chats.map((c) => c.id),
      },
      context_graph: await contextGraph(db, id, sessionPoolIds, picked.filter((l) => l.kind !== "claim" || !kept || kept.has(l.id)), claimOwner, seesHiddenSources(viewerIn)),
      hidden: hiddenRows.filter((h) => h.node_kind !== "claim" || !kept || kept.has(h.node_ref)),
      user_sources: await userSources(db, id, viewer),
      // D17 archive: a resting refinery (engagement skips it, nothing is deleted)
      archived: row.status === "archived",
    },
  };
}

// The refinery, if it is this owner's (another user's refinery answers exactly like none).
export async function requireIdea(db: Db, id: string, owner: string) {
  const r = await db.query<{ id: string }>(`SELECT id FROM public.ideas WHERE id = $1 AND owner_sub = $2`, [id, owner]);
  if (!r[0]) throw new NotFound("refinery not found (a user source needs a pre-existing refinery)");
}

export async function setHidden(db: Db, refineryId: string, kind: string, refIn: string, hidden: boolean, owner: string) {
  await requireIdea(db, refineryId, owner);
  // rw-p8a3-room round 2 (tester N3): a uuid ref is stored in its canonical lower-case form, so a hide typed in
  // any case matches the readers' rule (node_ref = <uuid>::text: kb.ts and the room's chat context)
  const ref = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(refIn.trim()) ? refIn.trim().toLowerCase() : refIn;
  if (hidden) {
    await db.query(
      `INSERT INTO public.refinery_hidden (refinery_id, node_kind, node_ref) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [refineryId, kind, ref],
    );
  } else {
    await db.query(`DELETE FROM public.refinery_hidden WHERE refinery_id = $1 AND node_kind = $2 AND node_ref = $3`, [refineryId, kind, ref]);
  }
  return { refinery_id: refineryId, node_kind: kind, node_ref: ref, hidden };
}

export interface HeldInput {
  title: string;
  content: string;
  url?: string;
  content_type?: string;
  by?: string;
  // rw-p5a-intake: provenance the intake records on the held source (metadata.intake: the add job, its
  // origin, the research service's fetch and egress); user_provided stays true whatever is passed
  metadata?: Record<string, unknown>;
  // rw-imports-any-place: the person's own choice, kept as metadata.who_sees so that it can be read from the row itself. Whatever it
  // says, the row stays the owner's: no research run moves a held source into the shared library (the operator, 2026-12-28). ABSENT = the person was never
  // asked about this text: a reader must treat it like only_me. A re-add's choice replaces the earlier one (the latest word counts).
  who_sees?: "only_me" | "everyone";
}

// Add a user-provided source: stored, chunked and embedded, state held, revision 1, owned by
// exactly one pre-existing refinery. A tombstoned URL is refused here too (held does not
// bypass the reopen path). Embeddings are computed BEFORE the transaction.
export async function addHeld(
  db: Db,
  refineryId: string,
  req: HeldInput,
  chunk: (t: string) => string[],
  embed: (t: string) => Promise<number[]>,
  opts: { dedupe?: boolean; owner: string; viewer?: Who },
) {
  await requireIdea(db, refineryId, opts.owner);
  if (req.url) {
    const tb = await tombstoneForUrl(db, req.url);
    // rw-cleanup-doors-scope: another person's run's attempts are not in what this caller is told (no viewer = none at all);
    // rw-hidden-source-reads: then the erased source's title and link are withheld (V6 integration: T7 scoping first, the reduction after)
    if (tb) throw new Conflict("this URL is tombstoned; it reopens through the admission call", { tombstone: reduceTombstone(tombstoneOut(opts.viewer ? await tombstoneAs(db, tb, opts.viewer) : { ...tb, attempts: [] })) });
  }
  // P2b (operator 20:09): the same file added again - in this or another refinery - is deduped onto
  // the held source it matches (same URL, or for an upload the same title and type), validated like
  // any candidate (the tombstone check above); when the contents differ the match gets a new
  // revision. Another refinery lists the match as a member, never a second copy.
  const match = opts.dedupe === false ? null : await sameHeld(db, req, opts.owner);
  if (match) return await dedupe(db, refineryId, match, req, chunk, embed, opts.viewer ?? opts.owner);
  const chunks = chunk(req.content);
  const vec = (v: number[]) => `[${v.join(",")}]`;
  const docVec = vec(await embed(`${req.title}\n\n${req.content}`));
  const chunkVecs: string[] = [];
  for (const ch of chunks) chunkVecs.push(vec(await embed(ch)));
  return await db.tx(async (t) => {
    const id = (await t.query<{ id: string }>(
      `INSERT INTO public.held_sources (refinery_id, url, title, content, content_type, content_hash, embedding, metadata, added_by)
       VALUES ($1, $2, $3, $4, $5, md5($4), $6::vector, $7::jsonb, $8) RETURNING id`,
      [refineryId, req.url ?? null, req.title, req.content, req.content_type ?? "manual", docVec,
        JSON.stringify({ ...(req.metadata ?? {}), user_provided: true, who_sees: req.who_sees }), req.by ?? null], // an undefined choice leaves no key
    ))[0].id;
    for (let i = 0; i < chunks.length; i++) {
      await t.query(
        `INSERT INTO public.held_source_chunks (held_source_id, idx, content, embedding) VALUES ($1, $2, $3, $4::vector)`,
        [id, i, chunks[i], chunkVecs[i]],
      );
    }
    await t.query(
      `INSERT INTO public.refinery_user_sources (refinery_id, source_id, status, added_by) VALUES ($1, $2, 'held', $3)`,
      [refineryId, id, req.by ?? null],
    );
    const src = (await userSources(t, refineryId, opts.viewer ?? opts.owner)).find((u) => u.source_id === id)!;
    return { source: src, chunks: chunks.length, embedded: true };
  });
}

// "The same file added again" (operator 20:09): matched across the OWNER'S refineries only. A held source
// is private to its owner until admitted (operator 2026-11-23, rw-held-owner-scope; this supersedes the
// 10-28 "held is a quality gate, not privacy" ruling): another user's held row is never matched, so it is
// never handed out as the answer and never rewritten - the second user gets a held row of their own.
async function sameHeld(db: Db, req: HeldInput, owner: string) {
  const rows = req.url
    ? await db.query<{ id: string; refinery_id: string; content_hash: string | null }>(
      `SELECT id::text AS id, refinery_id::text AS refinery_id, content_hash FROM public.held_sources
        WHERE url IS NOT NULL AND public.contract_url_norm(url) = public.contract_url_norm($1)
          AND NOT ${FOREIGN_IDEA("refinery_id", "$2")} ORDER BY created_at LIMIT 1`,
      [req.url, owner],
    )
    : await db.query<{ id: string; refinery_id: string; content_hash: string | null }>(
      `SELECT id::text AS id, refinery_id::text AS refinery_id, content_hash FROM public.held_sources
        WHERE url IS NULL AND lower(btrim(title)) = lower(btrim($1)) AND content_type = $2
          AND NOT ${FOREIGN_IDEA("refinery_id", "$3")} ORDER BY created_at LIMIT 1`,
      [req.title, req.content_type ?? "manual", owner],
    );
  return rows[0] ?? null;
}

async function dedupe(
  db: Db, refineryId: string, match: { id: string; refinery_id: string; content_hash: string | null }, req: HeldInput,
  chunk: (t: string) => string[], embed: (t: string) => Promise<number[]>, viewer: IdeaViewer,
) {
  const same = (await db.query<{ same: boolean }>(`SELECT md5($1) IS NOT DISTINCT FROM $2 AS same`, [req.content, match.content_hash]))[0].same;
  if (!same) await reviseHeld(db, match.id, req.title, req.content, chunk, embed, req.who_sees);
  else if (req.who_sees) await db.query(`UPDATE public.held_sources SET metadata = ${CHOICE("$2")} WHERE id = $1`, [match.id, req.who_sees]);
  if (match.refinery_id !== refineryId) {
    await db.query(
      `INSERT INTO public.refinery_members (refinery_id, member_kind, member_ref) VALUES ($1, 'user_source', $2) ON CONFLICT DO NOTHING`,
      [refineryId, match.id],
    );
  }
  const src = (await userSources(db, match.refinery_id, viewer)).find((u) => u.source_id === match.id)!;
  const chunks = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.held_source_chunks WHERE held_source_id = $1`, [match.id]))[0].n;
  return { source: src, chunks, embedded: true, deduped: true, revised: !same };
}

// metadata with the person's choice in it. No choice given (NULL): "everyone" was said of the text before this one, so it goes; "only_me" stays.
const CHOICE = (p: string) => `CASE WHEN ${p}::text IS NOT NULL THEN metadata || jsonb_build_object('who_sees', ${p}::text)
              WHEN metadata ->> 'who_sees' = 'everyone' THEN metadata - 'who_sees' ELSE metadata END`;

// A new revision of a held source: contents, chunks and embeddings replaced, revision + 1 (the
// P2b snapshot trigger keeps every earlier revision). Embeddings are computed before the transaction.
export async function reviseHeld(
  db: Db, id: string, title: string, content: string, chunk: (t: string) => string[], embed: (t: string) => Promise<number[]>, whoSees?: HeldInput["who_sees"],
): Promise<number> {
  const chunks = chunk(content);
  const vec = (v: number[]) => `[${v.join(",")}]`;
  const docVec = vec(await embed(`${title}\n\n${content}`));
  const chunkVecs: string[] = [];
  for (const ch of chunks) chunkVecs.push(vec(await embed(ch)));
  return await db.tx(async (t) => {
    const r = (await t.query<{ revision: number }>(
      `UPDATE public.held_sources SET title = $2, content = $3, content_hash = md5($3), embedding = $4::vector,
              metadata = ${CHOICE("$5")}, revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING revision`,
      [id, title, content, docVec, whoSees ?? null],
    ))[0];
    await t.query(`DELETE FROM public.held_source_chunks WHERE held_source_id = $1`, [id]);
    for (let i = 0; i < chunks.length; i++) {
      await t.query(
        `INSERT INTO public.held_source_chunks (held_source_id, idx, content, embedding) VALUES ($1, $2, $3, $4::vector)`,
        [id, i, chunks[i], chunkVecs[i]],
      );
    }
    return r.revision;
  });
}

// Remove a held source: outright, no tombstone (D5's erasure begins at active). Refused while a
// user document links it - the user resolves that in the document, by hand.
// rw-held-record-residuals: only a document whose owner can SEE the held source counts (F5) - another user's
// [[source:<id>]] is a link to nothing for that user (held sources are private to their owner until admitted), so
// it neither blocks nor is reported. And the source goes with every reference record that points at it (F6):
// a record is part of its held source (its selectors quote the owner's text), so none outlives it to be read as
// "erased" with that quote by whoever holds the record id. A holder row left on such a record (another user's
// legacy row, a note) keeps its place and number with no reference - the "resolved to no source" state.
export async function removeHeld(db: Db, refineryId: string, sourceId: string, owner: string) {
  await requireIdea(db, refineryId, owner);
  return await db.tx(async (t) => {
    const h = await t.query<{ id: string }>(
      `SELECT id FROM public.held_sources WHERE id = $1 AND refinery_id = $2 FOR UPDATE`, [sourceId, refineryId],
    );
    if (!h[0]) {
      const listed = await t.query<{ source_id: string }>(
        `SELECT source_id FROM public.refinery_user_sources WHERE source_id = $1 AND refinery_id = $2`, [sourceId, refineryId],
      );
      if (listed[0]) throw new Conflict("this source was folded in; D5's suppression and erasure apply");
      throw new NotFound("no held source with this id in this refinery");
    }
    const docs = await t.query<{ path: string }>(
      // qualified: inside the predicate an unqualified owner_sub would bind to its own ideas row
      `SELECT udl.path FROM public.user_document_listings udl
        WHERE udl.outbound_links @> jsonb_build_array(jsonb_build_object('id', $1::text))
          AND NOT ${FOREIGN_HELD_TARGET("$1::text", "udl.owner_sub")} ORDER BY udl.path`,
      [sourceId],
    );
    if (docs.length) {
      throw new Conflict("a user document links this held source; remove the link in the document first", {
        documents: docs.map((d) => d.path),
      });
    }
    await t.query(`DELETE FROM public.refinery_user_sources WHERE source_id = $1 AND refinery_id = $2`, [sourceId, refineryId]);
    // the same uuid in public.sources is an admitted source (P3a): its records are shared and stay
    const recs = `SELECT r.id FROM public.reference_records r WHERE r.source_id = $1
                     AND NOT EXISTS (SELECT 1 FROM public.sources s WHERE s.id = $1)`;
    await t.query(`UPDATE public.reference_holders SET reference_id = NULL WHERE reference_id IN (${recs})`, [sourceId]);
    await t.query(`DELETE FROM public.reference_records WHERE id IN (${recs})`, [sourceId]);
    await t.query(`DELETE FROM public.held_sources WHERE id = $1`, [sourceId]);
    return { source_id: sourceId, removed: true, tombstoned: false };
  });
}

// D12: id, title, path, updated, outbound links. Nothing else is selected, so nothing else can leak.
// User documents are per user (rw-p2b-workspace): only the requesting identity's are listed.
// rw-hidden-source-reads: `seeHidden` (an admin) - else the pin (a revision number) of a link to a hidden or erased source is null
export async function documents(db: Db, limit: number, owner: string, seeHidden = false) {
  const rows = await db.query<{ id: string; title: string; path: string; updated: string; outbound_links: Link[] }>(
    `SELECT d.id::text AS id, d.title, d.path, d.updated_at AS updated, ${RESOLVED_LINKS("d")} AS outbound_links
       FROM public.user_document_listings d WHERE d.owner_sub = $2 ORDER BY d.updated_at DESC LIMIT $1`,
    [limit, owner],
  );
  const hid = seeHidden ? new Set<string>() : await hiddenSourceIds(db, rows.flatMap((r) => (r.outbound_links ?? []).filter((l) => l.kind === "source").map((l) => l.id)));
  return {
    documents: rows.map((r) => ({
      id: r.id, title: r.title, path: r.path, updated: r.updated,
      outbound_links: (r.outbound_links ?? []).map((l) => reduceIfHidden({
        kind: l.kind, id: l.id, pin: l.pin ?? null, reference_id: l.reference_id ?? null,
      }, l.kind === "source" && hid.has(l.id), false, ["kind", "id", "reference_id"])),
    })),
  };
}
