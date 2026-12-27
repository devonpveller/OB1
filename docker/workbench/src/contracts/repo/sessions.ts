// session(id), the jobs queue view, and the snapshot the stream emits. Research jobs carry no
// metadata, so a metadata filter returns nothing (fail closed).
import { importRows } from "../../intake/repo.ts";
import type { Db } from "../db.ts";
import { adminSeesOwnerless, FOREIGN_IDEA, FOREIGN_JOB, OR_PRIVATE_WHILE_ACTING, OWNERLESS_FOREIGN, PRIVATE_RUN_OF_OTHER, SERVICE_PROMPT_SHARED, type Viewer } from "../../documents/ownership.ts";
// rw-p4b-sessions round 2: a steer branch's text (a person's words) reads as another user's for anyone
// who may not act on its session and did not make the steer (sessions/repo.ts)
import { STEER_TEXT_HIDDEN, type Who } from "../../sessions/repo.ts";

interface JobRow {
  private_other?: boolean;
  id: string;
  status: string;
  origin: string;
  origin_claimed: string | null;
  caller: string | null;
  inlet_ref: Record<string, unknown> | null;
  refinery_id: string | null;
  query: string;
  progress: Record<string, unknown>;
  result: Record<string, unknown> | null;
  session_id: string | null;
  thread_id: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
}

const TERMINAL = new Set(["done", "error", "cancelled"]);

export function isTerminal(status: string): boolean {
  return TERMINAL.has(status);
}

function arrayLen(v: unknown): number {
  return Array.isArray(v) ? v.length : 0;
}

function gapsOf(result: Record<string, unknown> | null): string[] {
  const g = result?.gaps;
  if (!Array.isArray(g)) return [];
  return g.map((x) => typeof x === "string" ? x : String((x as Record<string, unknown>)?.query ?? (x as Record<string, unknown>)?.text ?? JSON.stringify(x)))
    .slice(0, 50);
}

export function shapeSession(r: JobRow) {
  const running = r.status === "queued" || r.status === "running";
  return {
    id: r.id,
    state: running ? "loading" : "current",
    state_detail: running
      ? { action: String(r.progress?.phase ?? r.status), message: String(r.progress?.message ?? "") }
      : r.error ? { error: r.error } : {},
    status: r.status, origin: r.origin, origin_claimed: r.origin_claimed, caller: r.caller,
    inlet_ref: r.inlet_ref, refinery_id: r.refinery_id, query: r.query, progress: r.progress ?? {},
    session_id: r.session_id, thread_id: r.thread_id,
    created_at: r.created_at, started_at: r.started_at, finished_at: r.finished_at,
    result_summary: {
      claims: arrayLen(r.result?.claims),
      cited_sources: arrayLen(r.result?.cited_sources),
      gaps: gapsOf(r.result),
    },
  };
}

// rw-p2b-workspace (operator 2026-10-28): the text a user typed to start research is the user's own
// (research_prompts); the job and everything it produces are shared. A job started from the workspace
// shows its query to its owner only - to anyone else the query reads as empty.
// rw-p4b-sessions round 3 (tester t-p4b-sessions2: the timeline gave every user an admin's steer text):
// THE one rule for a research job's question - the owner rule above AND the steer-text rule (a steer's
// text is its actor's and of who may act on the session: sessions/repo.ts STEER_TEXT_HIDDEN). `who` is the
// request's identity (its admin flag), `actorParam` the SQL parameter holding who.actor.
// rw-boundary-core (plan 09 2.7): the service: exemption only for a 'service' job (or an admin, D5); a derived job's
// question is everyone's (OWNERLESS_FOREIGN never holds for it).
export const OWN_QUERY = (alias: string, ownerParam: string, who: Who, actorParam: string) =>
  `CASE WHEN EXISTS (SELECT 1 FROM public.research_prompts p WHERE p.job_id IN (${alias}.id, coalesce(${alias}.root_job_id, ${alias}.id))
                     AND p.owner_sub <> ${ownerParam} AND NOT (p.owner_sub LIKE 'service:%' AND ${SERVICE_PROMPT_SHARED(alias, ownerParam)}))
              OR ${OWNERLESS_FOREIGN(alias, ownerParam)}
              OR ${STEER_TEXT_HIDDEN(alias, ownerParam, actorParam, who)}
              -- rw-mcp-identity round 3 (review F6, defence in depth): an idea job of ANOTHER owner's idea never shows its
              -- query, even without a research_prompts row (the trigger normally adds one)
              OR ${FOREIGN_IDEA(`${alias}.refinery_id`, ownerParam)}
        THEN '' ELSE ${alias}.query END`;

// A job is shared research output; its private fields (the original prompt, inlet_ref, refinery_id,
// thread_id) are selected for its owner only - for anyone else the SQL itself answers them empty
// (documents/ownership.ts), so the JSON read and the event stream carry one owner-filtered row.
export async function session(db: Db, id: string, who: Viewer) {
  const rows = await db.query<JobRow>(
    `SELECT j.id, j.status, j.origin, j.origin_claimed, j.caller,
            CASE WHEN o.others THEN NULL ELSE j.inlet_ref END AS inlet_ref,
            CASE WHEN o.others THEN NULL ELSE j.refinery_id END AS refinery_id,
            CASE WHEN o.others THEN '' ELSE j.query END AS query,
            CASE WHEN o.others THEN jsonb_build_object('phase', j.progress -> 'phase') ELSE j.progress END AS progress,
            -- round 4 (tester attempt 1, Case 7): ALLOW-LIST for anyone but the owner - the counts of the
            -- shared output only (claims, cited sources); no gaps, needs, queries or prose
            CASE WHEN o.others THEN jsonb_build_object('claims', j.result -> 'claims', 'cited_sources', j.result -> 'cited_sources') ELSE j.result END AS result,
            j.session_id,
            CASE WHEN o.others THEN NULL ELSE j.thread_id END AS thread_id,
            j.created_at, j.started_at, j.finished_at, CASE WHEN o.others THEN NULL ELSE j.error END AS error,
            -- rw-research-run-steer (operator 2026-11-29, option A): research formed from another person's idea or document
            (${PRIVATE_RUN_OF_OTHER("j", "$2", "$3")}${OR_PRIVATE_WHILE_ACTING("j", who)}) AS private_other
       FROM public.research_jobs j CROSS JOIN LATERAL (SELECT ${FOREIGN_JOB("j", "$2", "$3", adminSeesOwnerless(who))}
                                                              OR ${STEER_TEXT_HIDDEN("j", "$2", "$4", who)} AS others) o
      WHERE j.id = $1`,
    [id, who.sub, who.key, (who as Who).actor ?? who.sub],
  );
  const row = rows[0];
  if (!row || row.private_other) return null; // option A: the same "no session with this id" as a missing one
  // rw-owner-private-view (D2): an admin impersonating the owner reads the neutral text, as anyone else does
  return shapeSession(await withOwnText(db, row, (who as { impersonating?: unknown }).impersonating ? "" : who.sub));
}

// rw-inlet-owner (slot 440, round 3): a research tree seeded with private mail or a podcast transcript carries neutral
// text in its shared rows; its own text (the synthesis, progress messages, the error) is its owner's, kept in an
// owner-only store. The owner reads it here as before; the database answers no row for anyone else (or when slot 440 is
// not applied, or the subject is a service). The QUESTION stays the neutral one even for the owner: a job's question is
// read through the one rule (OWN_QUERY) only, and the owner-only store keeps the original.
async function withOwnText(db: Db, row: JobRow, sub: string): Promise<JobRow> {
  if (!sub || sub.startsWith("service:")) return row;
  try {
    const own = await db.query<{ result: Record<string, unknown> | null; progress: Record<string, unknown> | null; error: string | null }>(
      `SELECT result, progress, error FROM public.inlet_private_job($1::uuid, $2)`, [row.id, sub]);
    const o = own[0];
    if (!o) return row;
    return { ...row, result: o.result ?? row.result, progress: o.progress ?? row.progress, error: o.error ?? row.error };
  } catch (e) {
    // 42883: slot 440 is not applied (no such function); 42501: this role may not read the owner-only store - either way
    // the shared (neutral) text is what is shown: fail closed
    const code = (e as { fields?: { code?: string } }).fields?.code;
    if (code === "42883" || code === "42501") return row;
    throw e;
  }
}

// The kinds a caller gets when it names none (the two queues P0 shipped). The kinds P2b registered
// (init-documents.sql) are answered when named: the title bar's progress indicators ask for them.
const DEFAULT_KINDS = new Set(["import", "research"]);

// jobs(state): the import queue and the research queue (and, when asked, pages waiting for a
// compile and held user sources), newest first, one shape.
export async function jobs(db: Db, state: string | null, kinds: string[], limit: number, who: Viewer) {
  const want = (k: string) => kinds.length === 0 ? DEFAULT_KINDS.has(k) : kinds.includes(k);
  const out: unknown[] = [];
  if (want("import")) {
    // rw-p5a-intake (07-MULTI-USER): an import is its subject's front-end history - the subject's own only
    // (intake/repo.ts, the intake panel's one owner rule); job ids of other users' imports are not listed
    const rows = await importRows(db, who as unknown as { sub: string }, "import", state, limit);
    out.push(...rows.map((r) => ({
      kind: "import", id: r.id, status: r.status, state: r.state, created_at: r.created_at, updated_at: r.updated_at,
      detail: { source_id: r.detail.source_id ?? null, target_notebook: r.detail.target_notebook ?? null, error: r.detail.error ?? null,
                staged: r.detail.staged ?? false, committed: r.detail.committed ?? false, duplicate: r.detail.duplicate ?? false },
    })));
  }
  if (want("research")) {
    const rows = await db.query<{ id: string; status: string; created_at: string; updated_at: string; detail: Record<string, unknown> }>(
      `SELECT id, status, created_at, updated_at,
              jsonb_build_object('origin', origin,
                                 'query', CASE WHEN o.others THEN '' ELSE left(j.query, 200) END,
                                 'refinery_id', CASE WHEN o.others THEN NULL ELSE j.refinery_id END,
                                 'phase', progress ->> 'phase', 'error', CASE WHEN o.others THEN NULL ELSE error END,
                                 -- rwr-research-sources: the run's source mode (null = not chosen: an inlet other than Start)
                                 'sources', j.options ->> 'sources') AS detail
         FROM public.research_jobs j CROSS JOIN LATERAL (SELECT ${FOREIGN_JOB("j", "$3", "$4", adminSeesOwnerless(who))}
                                                                OR ${STEER_TEXT_HIDDEN("j", "$3", "$5", who)} AS others) o
        WHERE ($1::text IS NULL OR j.status = $1) AND NOT (${PRIVATE_RUN_OF_OTHER("j", "$3", "$4")}${OR_PRIVATE_WHILE_ACTING("j", who)})
        ORDER BY j.created_at DESC LIMIT $2`,
      [state, limit, who.sub, who.key, (who as Who).actor ?? who.sub],
    );
    out.push(...rows.map((r) => ({ kind: "research", state: isTerminal(r.status) ? "current" : "loading", ...r })));
  }
  if (want("compile") && (state === null || state === "pending")) {
    // a page marked pending-compile (D13) that has not been recompiled since the mark
    const rows = await db.query<{ id: string; created_at: string; updated_at: string; detail: Record<string, unknown> }>(
      `SELECT m.source_id::text AS id, m.marked_at AS created_at, m.marked_at AS updated_at,
              jsonb_build_object('page_ref', m.page_ref, 'reason', m.reason) AS detail
         FROM public.page_compile_marks m
         LEFT JOIN public.wiki_pages w ON w.slug = m.page_ref
        WHERE w.slug IS NULL OR m.marked_at >= w.updated_at
        ORDER BY m.marked_at DESC LIMIT $1`,
      [limit],
    );
    out.push(...rows.map((r) => ({ kind: "compile", status: "pending", state: "loading", ...r })));
  }
  if (want("held") && (state === null || state === "held")) {
    const rows = await db.query<{ id: string; created_at: string; updated_at: string; detail: Record<string, unknown> }>(
      `SELECT rus.source_id::text AS id, rus.added_at AS created_at, COALESCE(h.updated_at, rus.added_at) AS updated_at,
              jsonb_build_object('refinery_id', rus.refinery_id, 'title', COALESCE(h.title, '')) AS detail
         FROM public.refinery_user_sources rus LEFT JOIN public.held_sources h ON h.id = rus.source_id
        WHERE rus.status = 'held' AND NOT ${FOREIGN_IDEA("rus.refinery_id", "$2")}
        ORDER BY rus.added_at DESC LIMIT $1`,
      [limit, who.sub],
    );
    out.push(...rows.map((r) => ({ kind: "held", status: "held", state: "current", ...r })));
  }
  return { jobs: out };
}
