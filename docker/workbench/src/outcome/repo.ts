// What an import turned into and what it connected to (rwr-import-joinup). Every function takes the identity seam's subject (`sub`) and reads
// THAT person's rows; a job or batch that is not theirs answers null, exactly as one that does not exist (the route's one 404).
//
// NOTHING IS CACHED OR STORED HERE (so there is no migration): every figure is a count taken from the rows the pipeline wrote, at the moment of the
// read - passages from source_chunks / held_source_chunks, claims from claim_sources, topics and names from source_entities, copies from the
// owner's own items, held sources and the shared sources. A changed pipeline row changes the next read; nothing can go stale.
//
// Where a connection may point (anchor acceptance 2):
//   an item kept as Only me, or held in an idea of the person's   -> only the person's OWN private items and held sources (never a shared page)
//   an item in the shared library                                 -> only active shared sources (never ANY private item, the person's own included)
import type { Db } from "../contracts/db.ts";
import { claimVisibleTo } from "../contracts/repo/private_claims.ts";
import { CLAIM_OF_HIDDEN_SYNTHESIS } from "../contracts/logic/hidden.ts";
import { decisionOf, type DecisionRow, type DecisionView } from "../batch/repo.ts";
import {
  type Counted, entityCounts, type EntityRow, gapSpokenTo, MAX_GAPS_SHOWN, MAX_PRIVATE_CANDIDATES, MAX_SOURCES_SHOWN, MAX_TEXT_CHARS, MAX_TOPICS_SHOWN,
  MIN_SHARED_ENTITIES, sumCounts, terms, textsConnect, TOPIC_TYPES,
} from "./logic.ts";

export const NO_SUCH_IMPORT = "no such import";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string): boolean => UUID.test(s);

export type LandedKind = "shared" | "own_private" | "held" | "withdrawn" | "none";
export interface Connections {
  gaps: { id: string; text: string; state: string }[];
  sources: { kind: "shared" | "own_private" | "held"; id: string; title: string }[];
  topics: { name: string; links: number }[]; // a shared page's topics, and how many other shared pages each one joins it to
}
export interface JobOutcome extends Counted {
  job_id: string;
  status: string;
  batch: { id: string; position: number } | null;
  who_sees: "only_me" | "everyone" | null;
  landed: { kind: LandedKind; id: string | null; title: string | null };
  reading: string | null; // the entity worker's state for a shared source (pending | processing | complete ...), else null
  quality: DecisionView | null;
  connections: Connections;
}
export interface BatchOutcomeItem {
  position: number;
  input: string;
  outcome: string;
  reason: string | null;
  existing: { kind: string; id: string } | null;
  result: JobOutcome | null;
}
export interface BatchOutcome {
  id: string;
  kind: string;
  who_sees: string;
  created_at: string;
  totals: Counted & { lines: number; shared: number; kept_private: number; skipped: number; left_out: number };
  items: BatchOutcomeItem[];
}

interface JobRow extends DecisionRow {
  id: string; status: string; mode: string; url: string | null; filename: string | null; source_id: string | null; held_source_id: string | null;
  doc_path: string | null; batch_id: string | null; item_position: number | null; landed_kind: string | null; landed_id: string | null; who_sees: string | null;
}

// the job, when it is the subject's (j.owner_sub = $2 exactly: no ownerless reading here) - and the batch item that made it, when the batch is theirs too
const JOB_SQL = `SELECT j.id::text AS id, j.status, j.mode, j.url, j.filename, j.source_id::text AS source_id, j.held_source_id::text AS held_source_id,
       -- the target document: the one the add named, or the document of the refinery it joined (the person's own listing of it)
       COALESCE(j.doc_path, (SELECT l.path FROM public.user_document_listings l WHERE l.refinery_id = j.refinery_id AND l.owner_sub = j.owner_sub)) AS doc_path,
       b.id::text AS batch_id, i.position AS item_position, i.landed_kind, i.landed_id::text AS landed_id, b.who_sees,
       i.decision, i.reason_code, i.score_value, i.score_floor, i.score_version, i.factors, coalesce(i.rescored, 0) AS rescored, i.promoted_at, i.url_key
  FROM public.import_jobs j
  -- rw-imports-any-place: the batch is the item's (a job with a target carries no batch_id of its own)
  LEFT JOIN (public.import_batch_items i JOIN public.import_batches b ON b.id = i.batch_id) ON i.job_id = j.id AND b.owner_sub = j.owner_sub
 WHERE j.id = $1::uuid AND j.owner_sub = $2 AND j.mode IN ('add', 'import')`;

const lifecycleActive = (alias: string) => `public.source_lifecycle_state(${alias}.retraction_committed_at, ${alias}.unlinked_at) = 'active'`;

interface Item {
  kind: LandedKind;
  id: string | null;
  title: string | null;
  url_key: string | null;
  hash: string | null;
  text: string;
}
const NONE: Item = { kind: "none", id: null, title: null, url_key: null, hash: null, text: "" };

async function resolveItem(db: Db, sub: string, r: JobRow): Promise<Item> {
  if (r.landed_kind === "own_private" && r.landed_id) {
    const p = (await db.query<{ id: string; title: string; url_key: string | null; content_hash: string; text: string }>(
      `SELECT id::text AS id, title, url_key, content_hash, left(content, $3) AS text FROM public.library_private_items WHERE id = $1::uuid AND owner_sub = $2`,
      [r.landed_id, sub, MAX_TEXT_CHARS],
    ))[0];
    return p ? { kind: "own_private", id: p.id, title: p.title, url_key: p.url_key, hash: p.content_hash, text: p.text } : NONE;
  }
  const sharedId = r.landed_kind === "shared" ? r.landed_id : (r.batch_id ? null : r.source_id);
  if (sharedId) {
    const s = (await db.query<{ id: string; title: string; url_key: string | null; active: boolean; text: string }>(
      `SELECT s.id::text AS id, s.title, public.contract_url_key(s.url) AS url_key, (${lifecycleActive("s")}) AS active, left(coalesce(s.content, ''), $2) AS text
         FROM public.sources s WHERE s.id = $1::uuid`,
      [sharedId, MAX_TEXT_CHARS],
    ))[0];
    if (!s) return NONE;
    return s.active
      ? { kind: "shared", id: s.id, title: s.title, url_key: s.url_key, hash: null, text: s.text }
      : { kind: "withdrawn", id: null, title: null, url_key: null, hash: null, text: "" };
  }
  if (r.held_source_id) {
    // a held source is its idea's: the idea must be the subject's own
    const h = (await db.query<{ id: string; title: string; url_key: string | null; content_hash: string | null; text: string }>(
      `SELECT h.id::text AS id, h.title, public.contract_url_key(h.url) AS url_key, h.content_hash, left(h.content, $3) AS text
         FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id WHERE h.id = $1::uuid AND i.owner_sub = $2`,
      [r.held_source_id, sub, MAX_TEXT_CHARS],
    ))[0];
    return h ? { kind: "held", id: h.id, title: h.title, url_key: h.url_key, hash: h.content_hash, text: h.text } : NONE;
  }
  return NONE;
}

// the rows the pipeline wrote for a shared source, counted now
async function sharedCounts(db: Db, sub: string, id: string): Promise<{ c: Pick<Counted, "passages" | "claims" | "topics" | "names" | "matched">; reading: string | null }> {
  const passages = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.source_chunks WHERE source_id = $1::uuid`, [id]))[0].n;
  const claims = (await db.query<{ n: number }>(
    `SELECT count(DISTINCT cs.claim_id)::int AS n
       FROM public.claim_sources cs JOIN public.claims c ON c.id = cs.claim_id
      WHERE cs.source_id = $1::uuid AND cs.edge_type = 'states' AND c.status = 'active'
        AND ${claimVisibleTo("c", "$2")} AND NOT ${CLAIM_OF_HIDDEN_SYNTHESIS("c")}`,
    [id, sub],
  ))[0].n;
  const ents = await db.query<EntityRow>(
    `SELECT e.entity_type, count(*)::int AS n,
            (count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.source_entities o JOIN public.sources os ON os.id = o.source_id
                                              WHERE o.entity_id = se.entity_id AND o.source_id <> se.source_id AND ${lifecycleActive("os")})))::int AS matched
       FROM public.source_entities se JOIN public.entities e ON e.id = se.entity_id WHERE se.source_id = $1::uuid GROUP BY e.entity_type`,
    [id],
  );
  const reading = (await db.query<{ status: string }>(`SELECT status FROM public.source_extraction_queue WHERE source_id = $1::uuid`, [id]))[0]?.status ?? null;
  const ec = entityCounts(ents);
  return { c: { passages, claims, topics: ec.topics, names: ec.names, matched: ec.matched }, reading };
}

// other copies of this address (or this exact text) the subject may see: their own private items, their own held sources, the active shared sources
async function copies(db: Db, sub: string, it: Item): Promise<number> {
  if (it.kind === "none" || it.kind === "withdrawn") return 0;
  return (await db.query<{ n: number }>(
    `/*limit:scan*/ SELECT ((SELECT count(*) FROM public.library_private_items p WHERE p.owner_sub = $1 AND p.id::text <> $4
                AND (($2::text IS NOT NULL AND p.url_key = $2) OR ($3::text IS NOT NULL AND p.content_hash = $3)))
           + (SELECT count(*) FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
               WHERE i.owner_sub = $1 AND h.id::text <> $4
                 AND (($2::text IS NOT NULL AND h.url IS NOT NULL AND public.contract_url_key(h.url) = $2) OR ($3::text IS NOT NULL AND h.content_hash = $3)))
           + (SELECT count(*) FROM public.sources s
               WHERE s.id::text <> $4 AND $2::text IS NOT NULL AND s.url IS NOT NULL AND public.contract_url_key(s.url) = $2 AND ${lifecycleActive("s")}))::int AS n`,
    [sub, it.url_key, it.hash, it.id],
  ))[0].n;
}

// The person's other private texts, read ONCE per read (rwr-joinup-batch-speed). They are the same for every line of a batch (the owner's newest
// MAX_PRIVATE_CANDIDATES + 1 items and held sources: one more than shown, so a line that is itself among them still has MAX_PRIVATE_CANDIDATES
// others), so a batch read asks for them once and each line only drops itself. Each text is turned into words the first time a line needs it and
// kept: a batch of 100 lines costs 200 tokenisations and one 4 MB read, not 20,000 tokenisations and 400 MB.
interface Cand { kind: "own_private" | "held"; id: string; title: string; text: string; words?: Set<string> }
export interface Reads { cands: Promise<Cand[]> | null }
export const newReads = (): Reads => ({ cands: null });
function candidates(db: Db, sub: string, reads: Reads): Promise<Cand[]> {
  reads.cands ??= db.query<Cand>(
    `SELECT kind, id, title, text FROM (
       SELECT 'own_private' AS kind, p.id::text AS id, p.title, left(p.content, $2) AS text, p.created_at FROM public.library_private_items p
        WHERE p.owner_sub = $1
       UNION ALL
       SELECT 'held', h.id::text, h.title, left(h.content, $2), h.created_at FROM public.held_sources h JOIN public.ideas i ON i.id = h.refinery_id
        WHERE i.owner_sub = $1
     ) x ORDER BY created_at DESC, id LIMIT $3`,
    [sub, MAX_TEXT_CHARS, MAX_PRIVATE_CANDIDATES + 1],
  );
  return reads.cands;
}

async function connections(db: Db, sub: string, it: Item, docPath: string | null, reads: Reads): Promise<Connections & { links: number | null }> {
  const out: Connections & { links: number | null } = { gaps: [], sources: [], topics: [], links: null };
  if (it.kind === "none" || it.kind === "withdrawn") return out;
  const mine = terms(it.text);
  // gaps in the target document: the person's own, still wanted, that this text speaks to
  if (docPath && it.kind !== "shared") {
    const gaps = await db.query<{ id: string; text: string; state: string }>(
      `SELECT id::text AS id, text, state FROM public.document_gaps WHERE owner_sub = $1 AND doc_path = $2 AND state IN ('open', 'researching')
        ORDER BY created_at DESC, id LIMIT 200`,
      [sub, docPath],
    );
    out.gaps = gaps.filter((g) => gapSpokenTo(g.text, mine)).slice(0, MAX_GAPS_SHOWN);
  }
  if (it.kind === "shared") {
    // shared connects to shared: active sources that carry at least MIN_SHARED_ENTITIES of the same topics and names
    const rows = await db.query<{ id: string; title: string; total: number }>(
      `SELECT o.id::text AS id, o.title, (count(*) OVER ())::int AS total FROM public.source_entities a
         JOIN public.source_entities b ON b.entity_id = a.entity_id AND b.source_id <> a.source_id
         JOIN public.sources o ON o.id = b.source_id AND ${lifecycleActive("o")}
        WHERE a.source_id = $1::uuid GROUP BY o.id, o.title HAVING count(*) >= $2 ORDER BY count(*) DESC, o.id LIMIT $3`,
      [it.id, MIN_SHARED_ENTITIES, MAX_SOURCES_SHOWN],
    );
    out.sources = rows.map((r) => ({ kind: "shared" as const, id: r.id, title: r.title }));
    out.links = rows[0]?.total ?? 0;
    out.topics = await db.query<{ name: string; links: number }>(
      `SELECT e.canonical_name AS name, count(DISTINCT o.id)::int AS links FROM public.source_entities a
         JOIN public.entities e ON e.id = a.entity_id AND lower(e.entity_type) = ANY($2::text[])
         JOIN public.source_entities b ON b.entity_id = a.entity_id AND b.source_id <> a.source_id
         JOIN public.sources o ON o.id = b.source_id AND ${lifecycleActive("o")}
        WHERE a.source_id = $1::uuid GROUP BY e.id, e.canonical_name ORDER BY count(DISTINCT o.id) DESC, e.canonical_name LIMIT $3`,
      [it.id, [...TOPIC_TYPES], MAX_TOPICS_SHOWN],
    );
    return out;
  }
  // private connects to the person's own private only: their other items and their held sources, by the words they share
  const cands = (await candidates(db, sub, reads)).filter((c) => c.id !== it.id).slice(0, MAX_PRIVATE_CANDIDATES);
  let links = 0;
  for (const c of cands) {
    if (!textsConnect(mine, c.words ??= terms(c.text))) continue;
    if (links++ < MAX_SOURCES_SHOWN) out.sources.push({ kind: c.kind, id: c.id, title: c.title });
  }
  out.links = links;
  return out;
}

export async function jobOutcome(db: Db, sub: string, jobId: string, reads: Reads = newReads()): Promise<JobOutcome | null> {
  if (!sub || !isUuid(jobId)) return null;
  const r = (await db.query<JobRow>(JOB_SQL, [jobId.toLowerCase(), sub]))[0];
  if (!r) return null;
  const it = await resolveItem(db, sub, r);
  let counts: Pick<Counted, "passages" | "claims" | "topics" | "names" | "matched"> = { passages: null, claims: null, topics: null, names: null, matched: null };
  let reading: string | null = null;
  if (it.kind === "shared" && it.id) {
    const s = await sharedCounts(db, sub, it.id);
    counts = s.c;
    reading = s.reading;
  } else if (it.kind === "held" && it.id) {
    counts.passages = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.held_source_chunks WHERE held_source_id = $1::uuid`, [it.id]))[0].n;
  }
  const { links, ...found } = await connections(db, sub, it, r.doc_path, reads);
  const whoSees = r.who_sees === "only_me" || r.who_sees === "everyone" ? r.who_sees : null;
  return {
    job_id: r.id, status: r.status, batch: r.batch_id && r.item_position !== null ? { id: r.batch_id, position: r.item_position } : null, who_sees: whoSees,
    landed: { kind: it.kind, id: it.id, title: it.title }, reading, ...counts, links, duplicates: await copies(db, sub, it),
    quality: r.decision ? decisionOf(r) : null, connections: found,
  };
}

export async function batchOutcome(db: Db, sub: string, id: string): Promise<BatchOutcome | null> {
  if (!sub || !isUuid(id)) return null;
  const b = (await db.query<{ id: string; kind: string; who_sees: string; created_at: string }>(
    `SELECT id::text AS id, kind, who_sees, created_at FROM public.import_batches WHERE id = $1::uuid AND owner_sub = $2`, [id.toLowerCase(), sub],
  ))[0];
  if (!b) return null;
  const rows = await db.query<{ position: number; input: string; outcome: string; reason: string | null; job_id: string | null; existing_kind: string | null; existing_id: string | null }>(
    `SELECT position, input, outcome, reason, job_id::text AS job_id, existing_kind, existing_id::text AS existing_id FROM public.import_batch_items WHERE batch_id = $1::uuid ORDER BY position`,
    [b.id],
  );
  const items: BatchOutcomeItem[] = [];
  const reads = newReads(); // the person's other texts are read once for the whole batch
  for (const r of rows) { // one at a time: the pool is small and a batch is at most 100 lines
    items.push({
      position: r.position, input: r.input, outcome: r.outcome, reason: r.reason,
      existing: r.existing_kind && r.existing_id ? { kind: r.existing_kind, id: r.existing_id } : null,
      result: r.job_id ? await jobOutcome(db, sub, r.job_id, reads) : null,
    });
  }
  const done = items.flatMap((i) => (i.result ? [i.result] : []));
  const skipped = items.filter((i) => i.outcome === "skipped").length;
  const sums = sumCounts(done);
  return {
    id: b.id, kind: b.kind, who_sees: b.who_sees, created_at: b.created_at,
    totals: {
      ...sums, duplicates: sums.duplicates + skipped, lines: items.length, skipped, left_out: items.filter((i) => i.outcome === "left_out").length,
      shared: done.filter((d) => d.landed.kind === "shared").length, kept_private: done.filter((d) => d.landed.kind === "own_private" || d.landed.kind === "held").length,
    },
    items,
  };
}
