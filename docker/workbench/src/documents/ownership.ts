// Ownership at the query (rw-p2b-workspace round 3, tester attempt 2 F7): per-user front-end context
// is filtered by the request's subject_sub WHERE IT IS READ - in SQL and in the repositories - so a
// row or field of another user is never fetched, whatever shape (JSON, an event stream, a count)
// carries the answer out. The owner-scope response walk (middleware/owner-scope.ts) stays only as a
// backstop under these.
//
// Per user (07-MULTI-USER, operator 2026-10-28): user documents (documents/<key>/..., or a pre-P2b
// documents/<file> whose listing row the user owns), ideas (refineries) and membership of them, the
// ORIGINAL prompt and its link to the user. Shared: everything research produces.
//
// A research job is research output: shared. Every user sees it in lists and can open it; its
// PRIVATE fields - the original prompt (query), what it was started from (inlet_ref), which refinery
// it belongs to (refinery_id) and the chat thread (thread_id) - are answered to its owner only and
// are absent (null / "") for anyone else. A job is another user's when that user's original prompt
// is recorded for it (research_prompts), or its refinery or inlet document is another user's.
// rw-identity: a job started from Open WebUI on behalf of a user carries that user's research_prompts
// row (the research service writes it, origin owui only); agent-started research is recorded under a
// service identity (owner_sub service:<caller>) - a service is not a user, so its prompt is shared.
import type { Context, Next } from "hono";
import type { Db } from "../contracts/db.ts";
import { DOCUMENTS_ROOT } from "./paths.ts";
import { ENCODED_DOTS } from "../util/paths.ts";
import { type Identity, identityConfig, seamIdentity } from "../middleware/identity.ts";
import { seesHiddenSources, sourceLeafId } from "../contracts/logic/hidden.ts";
import { hiddenSourceIds } from "../contracts/repo/sources.ts";
import { claimVisibleTo } from "../contracts/repo/private_claims.ts";

// rw-identity round 3 (operator 2026-10-28: all existing private content is the one operator's): who
// owns a research job with no recorded owner (started before rw-identity; init-identity.sql back-fills
// them when WORKSPACE_DEFAULT_SUB is known at deploy). WORKSPACE_DEFAULT_SUB when set; unset and no
// sign-in = the one default identity (exactly the single-user behaviour); unset with sign-in = nobody
// (null) - then only an admin, not impersonating, reads them.
export function ownerlessOwner(env = (k: string) => Deno.env.get(k)): string | null {
  const d = (env("WORKSPACE_DEFAULT_SUB") ?? "").trim();
  if (d) return d;
  const cfg = identityConfig(env);
  return cfg.signIn ? null : cfg.defaultSub;
}
export function adminSeesOwnerless(who: unknown): boolean {
  const w = who as { admin?: boolean; impersonating?: unknown };
  return !!w?.admin && !w?.impersonating && ownerlessOwner() === null;
}
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const ROOT = (j: string) => `coalesce(${j}.root_job_id, ${j}.id)`;
// job `j` has no recorded owner (its root has no research_prompts row) and that owner is not `sub`.
// rw-boundary-core (plan 09 2.7): a DERIVED job is nobody's - the request boundary formed its question from public
// words only (slot 420 refuses it a prompt row), so it is shown to everyone, never "ownerless foreign".
export const OWNERLESS_FOREIGN = (j: string, sub: string, adminSees = false) => {
  const o = ownerlessOwner();
  const notMine = adminSees ? "false" : o === null ? "true" : `(${sub} <> ${lit(o)})`;
  return `(${j}.request_kind <> 'derived' AND NOT EXISTS (SELECT 1 FROM public.research_prompts own_r WHERE own_r.job_id IN (${j}.id, ${ROOT(j)})) AND ${notMine})`;
};

// rw-boundary-core (plan 09 2.7, decision D5): a SERVICE's prompt (owner_sub service:<caller>) is shared only on a
// job the research service recorded as request_kind 'service' (a RESEARCH_SERVICE_CALLERS caller: no personal data),
// or to an admin (the signed-in admin flag the identity seam records in workspace_users; an admin impersonating
// someone reads as that someone). Every other service:-owned prompt - the shared key's above all - is hidden.
export const SERVICE_PROMPT_SHARED = (j: string, sub: string) =>
  `(${j}.request_kind = 'service' OR EXISTS (SELECT 1 FROM public.workspace_users own_u WHERE own_u.sub = ${sub} AND own_u.is_admin))`;

// The caller as the SQL needs it: the subject (owner_sub) and its directory key in documents/.
export interface Viewer {
  sub: string;
  key: string;
}

// `p` (a text expression) is a documents/ path that is NOT the viewer's. The root `documents/` is matched in ANY letter case
// (rwr-cleanup-counts-scoped review 1, F4: a legacy_note holder at `Documents/<other>/x.md` is reachable through POST
// contract/references, the same rule as isDocumentsPath / ownsDocumentPaths below); the listing rows are lower-case, so the
// path is compared with its root lower-cased and the rest byte-exact.
export const FOREIGN_DOC = (p: string, sub: string, key: string) => {
  const norm = `('${DOCUMENTS_ROOT}/' || substr(${p}, ${DOCUMENTS_ROOT.length + 2}))`;
  return `(lower(left(COALESCE(${p}, ''), ${DOCUMENTS_ROOT.length + 1})) = '${DOCUMENTS_ROOT}/' AND split_part(${p}, '/', 2) <> ${key}
     AND NOT EXISTS (SELECT 1 FROM public.user_document_listings own_l WHERE own_l.owner_sub = ${sub}
                      AND own_l.path IN (${norm}, regexp_replace(${norm}, '^${DOCUMENTS_ROOT}/\.(trash|archive)/', '${DOCUMENTS_ROOT}/'))))`;
};

// `id` (an expression) is an idea (refinery) another user owns.
export const FOREIGN_IDEA = (id: string, sub: string) =>
  `EXISTS (SELECT 1 FROM public.ideas own_i WHERE own_i.id::text = (${id})::text AND own_i.owner_sub <> ${sub})`;

// rw-held-owner-scope round 2: a reference RECORD whose target is another user's HELD source. `src` is the
// SQL expression of the record's source id. A held row that exists, is not the caller's, and has no admitted
// source behind it makes the record unreadable: the caller meets it as a MISSING record (never as an erased
// one). No held row at all (a genuinely erased source) is NOT foreign. One predicate for every record lookup.
export const FOREIGN_HELD_TARGET = (src: string, sub: string) =>
  `(EXISTS (SELECT 1 FROM public.held_sources fh WHERE fh.id::text = (${src})::text AND ${FOREIGN_IDEA("fh.refinery_id", sub)})
    AND NOT EXISTS (SELECT 1 FROM public.sources fs WHERE fs.id::text = (${src})::text))`;

// research job `j` belongs to another user (see the header).
// rw-report-isolation: ALSO when it is the research of another user's idea by the database's one rule
// (research_job_report_owner, slot 390: the idea's branch, its refinery, a revision stamped with the job, or the root
// of its tree) - an idea job tied to its idea only by a revision stamp carries no refinery_id, and its result holds
// the idea's private report. An idea job whose idea has no owner is no one's (foreign to all).
// rw-research-run-steer: the part of the rule that says the job's RESEARCH is another person's idea or document (not its
// prompt, not "no recorded owner"): the idea the job is for, the report owner, an idea or document inlet. The sessions and
// flow reads answer "not found" for exactly this (operator 2026-11-29, option A), and FOREIGN_JOB carries the same text.
export const PRIVATE_RESEARCH_OF_OTHER = (j: string, sub: string, key: string) =>
  `(${FOREIGN_IDEA(`${j}.refinery_id`, sub)}
     OR EXISTS (SELECT 1 FROM public.research_job_report_owner(${j}.id) own_f WHERE own_f.owner_sub IS DISTINCT FROM ${sub})
     OR (${j}.inlet_ref ->> 'kind' = 'refinery' AND ${FOREIGN_IDEA(`${j}.inlet_ref ->> 'id'`, sub)})
     OR ${FOREIGN_DOC(`${j}.inlet_ref ->> 'id'`, sub, key)})`;

// rw-research-run-steer: the run (its ROOT) is another person's private research - the job-level arms above, or a hand-back of an idea /
// document / Gmail / Google activity / brainstorm inlet owned by someone else (run_private_to_other, slot 780). ONE predicate for every
// read that names, lists or opens a run: option A says a non-owner cannot tell it exists. No admin exemption.
export const PRIVATE_RUN_OF_OTHER = (j: string, sub: string, key: string) =>
  `(${PRIVATE_RESEARCH_OF_OTHER(j, sub, key)} OR ${HANDED_BACK_BY_OTHER(j, sub)})`;
// its hand-back arm alone, for a read that has already asked PRIVATE_RESEARCH_OF_OTHER (FOREIGN_JOB carries it) - rw-leads-one-source
export const HANDED_BACK_BY_OTHER = (j: string, sub: string) => `public.run_private_to_other(${ROOT(j)}, ${sub})`;

export const FOREIGN_JOB = (j: string, sub: string, key: string, adminSees = false) =>
  `(EXISTS (SELECT 1 FROM public.research_prompts own_p WHERE own_p.job_id IN (${j}.id, ${ROOT(j)}) AND own_p.owner_sub <> ${sub}
             AND NOT (own_p.owner_sub LIKE 'service:%' AND ${SERVICE_PROMPT_SHARED(j, sub)}))
     OR ${OWNERLESS_FOREIGN(j, sub, adminSees)}
     OR ${PRIVATE_RESEARCH_OF_OTHER(j, sub, key)})`;

// ── my own run, and what acting as someone never reads (rw-own-runs-complete) ──────────────────────────────────
// ACTING AS ANOTHER PERSON: the identity seam's two facts, nothing else (the chats' and podcasts' rule, operator 2026-12-06 and
// 2026-12-17): an admin impersonating someone, or any caller whose actor is not the person acted for (an on-behalf caller).
export const actsForAnother = (who: { sub: string; actor?: string; impersonating?: unknown }): boolean =>
  !!who.impersonating || (who.actor !== undefined && who.actor !== who.sub);
// what such a caller is told where a private report would be: that there is one, and nothing about it
export const PRIVATE_REPORT_WITHHELD = "There is a private report here. It can't be read while acting as another person.";

// job `j`'s report is private to one person, by the database's one rule (research_job_report_owner, slots 390 / 420 / 796): a private
// idea run or a personal request. A derived job's report is shared knowledge, so the function is not asked for it (it answers no row).
export const PRIVATE_REPORT_RUN = (j: string) =>
  `(${j}.request_kind IS DISTINCT FROM 'derived' AND EXISTS (SELECT 1 FROM public.research_job_report_owner(${j}.id)))`;
// appended inside a NOT (...) / an OR list: the private-report run is not there for a caller acting as its owner. "" otherwise.
export const OR_PRIVATE_WHILE_ACTING = (j: string, who: { sub: string; actor?: string; impersonating?: unknown }) =>
  actsForAnother(who) ? ` OR ${PRIVATE_REPORT_RUN(j)}` : "";

// THE rule for "this run is mine", for the list of my runs and for every door that starts from "my run" (the runs list, detail,
// document, archive; a podcast made from a run): my prompt is recorded on the job or its root; or I own it by slot 780's
// run_owned_by (I started it, or it was formed from my idea, document or other inlet); or its private report is mine.
// It says nothing about another person's claim on the same job: every caller adds NOT FOREIGN_JOB beside it.
export const RUN_IS_MINE = (j: string, sub: string) =>
  `(EXISTS (SELECT 1 FROM public.research_prompts mine_p WHERE mine_p.job_id IN (${j}.id, ${ROOT(j)}) AND mine_p.owner_sub = ${sub})
     OR public.run_owned_by(${j}.id, ${sub}) = 'mine'
     OR (${j}.request_kind IS DISTINCT FROM 'derived'
         AND EXISTS (SELECT 1 FROM public.research_job_report_owner(${j}.id) mine_r WHERE mine_r.owner_sub = ${sub})))`;

// the body of a room entry `e` (boolean parameter `acting`, text parameter `withheld`): a dossier entry is the research's report
// copied into the idea's room (idea_deliver_dossier). While acting as someone, a private report's copy is the one sentence; a
// dossier whose job can't be found is not known to be shared, so it is too.
export const DOSSIER_BODY = (e: string, acting: number, withheld: number) =>
  `CASE WHEN $${acting}::boolean AND ${e}.kind = 'dossier' AND NOT EXISTS (SELECT 1 FROM public.research_jobs dos_j
          WHERE dos_j.id::text = ${e}.meta ->> 'job_id' AND NOT ${PRIVATE_REPORT_RUN("dos_j")})
        THEN $${withheld}::text ELSE ${e}.body END`;

// MADE-FROM THINGS, decided by what a thing is BUILT ON, never by a list of the kinds that are private: for a caller acting as
// someone, a thing is theirs to meet only when every part it records is known to be readable to them. An input that records no
// parts (a room transcript, an episode with no request), a part of an unknown type and a part that can't be found are all not
// known to be, so all are refused.
const UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const uuidOrNull = (text: string) => `(CASE WHEN lower(${text}) ~ '${UUID_PATTERN}' THEN (${text})::uuid END)`;
// the run named by the text expression `id` exists and its report is not private
export const SHARED_RUN = (id: string) =>
  `EXISTS (SELECT 1 FROM public.research_jobs sr_j WHERE sr_j.id = ${uuidOrNull(id)} AND NOT ${PRIVATE_REPORT_RUN("sr_j")})`;
// ROOMS. Declared here, not in rooms/repo.ts: the ideas repo asks it too, and that module reaches the database pool, which reads its
// settings when it is first imported
// rwr-chat-actas-refuse (operator 2026-12-06): while the caller acts as another person, a document or choice room is not theirs to see.
// rw-own-runs-complete: and so is the room on a run whose report is private (its chat was answered about that run), or on a run that
// can't be found. The clause is in every read of a room or its transcript (by id, the list, the entries, the history, the write lock)
// so the room is unreachable as one thing; the refusal is the one a room that does not exist gets. $n is the "acting as another
// person" flag.
// a session room whose run is gone and that holds nothing has nothing to quote; one with entries can't be told apart from a
// private run's, so it is refused
const EMPTY_ROOM_OF_NO_RUN = `(NOT EXISTS (SELECT 1 FROM public.research_jobs gone_j WHERE gone_j.id = r.subject_id)
     AND NOT EXISTS (SELECT 1 FROM public.workspace_room_entries gone_e WHERE gone_e.room_id = r.id))`;
export const NOT_PRIVATE_WHEN_ACTING = (n: number) =>
  `($${n}::boolean = false OR r.subject_kind NOT IN ('document', 'choice'))
     AND ($${n}::boolean = false OR r.subject_kind <> 'session' OR ${SHARED_RUN("r.subject_id::text")} OR ${EMPTY_ROOM_OF_NO_RUN})`;
// one recorded part `x` (jsonb {type, id}) of an input. An idea and its document are what the person wrote (documents stay
// readable while acting, operator 2026-12-06), a topic page and an added source are shared knowledge; a claim is shared only
// when its run is, or when it is a shared claim (an idea's claims come from its private reports). "report" is not here.
const SHARED_ITEM = (x: string) =>
  `CASE ${x} ->> 'type'
     WHEN 'idea' THEN true
     WHEN 'document' THEN true
     WHEN 'topic' THEN true
     WHEN 'source' THEN EXISTS (SELECT 1 FROM public.sources si_s WHERE si_s.id = ${uuidOrNull(`${x} ->> 'id'`)})
     WHEN 'run' THEN ${SHARED_RUN(`${x} ->> 'id'`)}
     WHEN 'claim' THEN CASE WHEN strpos(${x} ->> 'id', '#') > 0 THEN ${SHARED_RUN(`split_part(${x} ->> 'id', '#', 1)`)}
          ELSE EXISTS (SELECT 1 FROM public.claims si_c WHERE ${claimVisibleTo("si_c", null)} AND si_c.id = ${uuidOrNull(`${x} ->> 'id'`)}) END
     ELSE false END`;
// a podcast request's recorded input `i` (jsonb) is built on nothing private: the thing it names is among its parts, and every
// part is shared
export const BUILT_ON_SHARED = (i: string) =>
  `(CASE WHEN jsonb_typeof(${i} -> 'source' -> 'items') IS DISTINCT FROM 'array' THEN false ELSE COALESCE(
      EXISTS (SELECT 1 FROM jsonb_array_elements(${i} -> 'source' -> 'items') bos_h WHERE bos_h ->> 'type' = ${i} -> 'source' ->> 'kind')
      AND (${i} -> 'source' ->> 'kind' <> 'run' OR ${SHARED_RUN(`${i} -> 'source' ->> 'id'`)})
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${i} -> 'source' -> 'items') bos_x WHERE NOT COALESCE(${SHARED_ITEM("bos_x")}, false)),
      false) END)`;
// episode `e` is built on nothing private, by the request its own owner recorded
export const EPISODE_BUILT_ON_SHARED = (e: string) =>
  `EXISTS (SELECT 1 FROM public.podcast_render_requests made_r
            WHERE made_r.id = ${e}.request_id AND made_r.requester_sub = ${e}.owner_sub AND ${BUILT_ON_SHARED("made_r.input")})`;

// The ids among `ids` a caller acting as someone is not told: every one that is not a run known to have a shared report (a
// queued id with no job row included). Empty for a person acting as themselves, and then nothing is asked.
export async function withheldRunIds(
  db: Db,
  who: { sub: string; actor?: string; impersonating?: unknown },
  ids: Array<string | null | undefined>,
): Promise<Set<string>> {
  const want = actsForAnother(who) ? [...new Set(ids.filter((x): x is string => typeof x === "string" && x !== ""))] : [];
  if (!want.length) return new Set();
  const shared = new Set(
    (await db.query<{ id: string }>(
      `/*limit:scan*/ SELECT wr_j.id::text AS id FROM public.research_jobs wr_j WHERE wr_j.id = ANY($1::uuid[]) AND NOT ${PRIVATE_REPORT_RUN("wr_j")}`,
      [want.filter((x) => new RegExp(UUID_PATTERN).test(x.toLowerCase()))],
    )).map((r) => r.id),
  );
  return new Set(want.filter((x) => !shared.has(x.toLowerCase())));
}

// The same answer with the run id of every private run taken out (`empty` keeps the field's shape: null where the field may be
// null, "" where it is a string). For a person acting as themselves the rows are answered as they are.
export async function withoutPrivateRunIds<T extends object>(
  db: Db,
  who: { sub: string; actor?: string; impersonating?: unknown },
  rows: T[],
  empty: null | "",
): Promise<T[]> {
  const idOf = (r: T) => (r as { job_id?: unknown }).job_id;
  const hidden = await withheldRunIds(db, who, rows.map((r) => idOf(r) as string));
  return hidden.size ? rows.map((r) => (hidden.has(idOf(r) as string) ? { ...r, job_id: empty } : r)) : rows;
}
export const withoutPrivateRunId = async <T extends object>(
  db: Db,
  who: { sub: string; actor?: string; impersonating?: unknown },
  row: T,
  empty: null | "",
): Promise<T> => (await withoutPrivateRunIds(db, who, [row], empty))[0];

// ── research sessions and reports: whose they are (rwr-cleanup-counts-scoped; reused by rw-cleanup-doors-scope) ──
// ONE rule for "this session / this report belongs to another user's research run", beside FOREIGN_JOB. A session is
// linked to its job by the links PRODUCTION writes - the same three init-report-isolation.sql:249-258 and
// init-private-report-claims.sql read:
//   * the job result's curator hand-off (research_jobs.result -> curator -> persist ->> session_id / synthesis_id),
//   * the typed 'filed' event (research_job_events type 'filed', payload ->> session_id / synthesis_id),
//   * for the research service's STAGING session, research_admission_trail (job_id, session_id).
// NEVER research_jobs.session_id: nothing writes it (init-research-jobs.sql:36). A report (a research_synthesis source)
// belongs to the jobs whose hand-off / 'filed' event names it and to the jobs of every session it is a member of.
// `s` / `y` are SQL expressions (a session id, a synthesis id) as text or uuid.
export const JOBS_OF_SESSION = (s: string) => `(
    SELECT j.id FROM public.research_jobs j WHERE j.result -> 'curator' -> 'persist' ->> 'session_id' = (${s})::text
    UNION SELECT j.id FROM public.research_job_events e JOIN public.research_jobs j ON j.id = e.job_id
           WHERE e.type = 'filed' AND e.payload ->> 'session_id' = (${s})::text
    UNION SELECT j.id FROM public.research_admission_trail t JOIN public.research_jobs j ON j.id = t.job_id
           WHERE t.session_id = (${s})::uuid
    UNION SELECT j.id FROM public.sessions ms JOIN public.research_jobs j ON j.id::text = ms.metadata ->> 'job_id'
           WHERE ms.id = (${s})::uuid)`;
export const JOBS_OF_SYNTHESIS = (y: string) => `(
    SELECT j.id FROM public.research_jobs j WHERE j.result -> 'curator' -> 'persist' ->> 'synthesis_id' = (${y})::text
    UNION SELECT j.id FROM public.research_job_events e JOIN public.research_jobs j ON j.id = e.job_id
           WHERE e.type = 'filed' AND e.payload ->> 'synthesis_id' = (${y})::text
    UNION SELECT sj.id FROM public.session_sources rs CROSS JOIN LATERAL ${JOBS_OF_SESSION("rs.session_id")} sj(id)
           WHERE rs.source_id = (${y})::uuid)`;

// run job `j` is another user's by the codebase's whole rule: FOREIGN_JOB, or slot 780's run_owned_by(root run, sub) = 'other'
// (a Start-dialog run has no research_prompts row; its user-start / personal-inlet hand-back is the owner).
export const FOREIGN_RUN = (j: string, sub: string, key: string, adminSees = false) =>
  `(${FOREIGN_JOB(j, sub, key, adminSees)} OR public.run_owned_by(${ROOT(j)}, ${sub}) = 'other')`;

// ONE rule per job, then one per set (rwr-cleanup-counts-scoped review 1, F1/F2/F6): a job is SEEN by the caller unless it is
// foreign (FOREIGN_RUN) - the caller's own, a shared run (service / digest), a derived run nobody owns. An unknowable answer
// (NULL) reads as foreign (fail closed). A session or report is HIDDEN from the caller when it is tied to at least one job and
// NO tied job is seen by the caller: it is another user's private work and nothing else. The decision is made on each job
// alone, so another user's job tied to the same report (the same prompt, the curator's ON CONFLICT (research_key) supersede)
// never changes what the caller sees, and a session tied to no job at all (a legacy manual session, the research_jobs.session_id
// column nothing writes) is shared, as before this item - except a RUN's own session (RUN_SESSION, below). The doors that SHOW a
// session and the counts a user is told use this one rule.
// rw-own-runs-complete: how a caller looks at runs - an admin who reads the ownerless ones, and whether they act as someone else.
export interface Eyes {
  adminSees: boolean;
  acting: boolean;
}
export const eyesOf = (who: { sub: string; actor?: string; admin?: boolean; impersonating?: unknown }): Eyes => ({ adminSees: adminSeesOwnerless(who), acting: actsForAnother(who) });
export const JOB_SEEN = (j: string, sub: string, key: string, eyes: Eyes) => {
  const seen = `NOT coalesce(${FOREIGN_RUN(j, sub, key, eyes.adminSees)}, true)`;
  return eyes.acting ? `(${seen} AND NOT ${PRIVATE_REPORT_RUN(j)})` : seen;
};

// job `j` is, to this caller, a run that does not exist: another person's private run, and - while the caller acts as someone -
// any run whose report is private. What such a run wrote on a shared thing is not shown, counted or summed to them.
export const HIDDEN_RUN = (j: string, sub: string, key: string, acting: boolean) =>
  `(${PRIVATE_RUN_OF_OTHER(j, sub, key)}${acting ? ` OR ${PRIVATE_REPORT_RUN(j)}` : ""})`;
// no run at `jobCol`, or one that is not hidden (the column of a stored row that names its run)
export const NOT_OF_HIDDEN_RUN = (jobCol: string, sub: string, key: string, acting: boolean) =>
  `NOT EXISTS (SELECT 1 FROM public.research_jobs hr_j WHERE hr_j.id = ${jobCol} AND ${HIDDEN_RUN("hr_j", sub, key, acting)})`;
// `set` (a JOBS_OF_* fragment) is tied to a job and no job in it is seen by the caller
export const SET_ONLY_FOREIGN_RUNS = (set: string, sub: string, key: string, eyes: Eyes) =>
  `(EXISTS (SELECT 1 FROM ${set} fs(id) JOIN public.research_jobs fj ON fj.id = fs.id)
    AND NOT EXISTS (SELECT 1 FROM ${set} ms(id) JOIN public.research_jobs mj ON mj.id = ms.id WHERE ${JOB_SEEN("mj", sub, key, eyes)}))`;
// rw-own-runs-complete: the research service's session of a run (kb.ts createStagingSession, row `a`). The run writes its pages
// and tombstone attempts into it long before anything ties the two (the admission trail is written at the end, never for a
// cancelled run), so it is shown only to a caller who sees a run tied to it: tied to nothing = not shown.
export const RUN_SESSION = (a: string) => `coalesce(${a}.metadata ->> 'source' = 'research-service', false)`;
export const FOREIGN_SESSION = (s: string, sub: string, key: string, eyes: Eyes) =>
  `(${SET_ONLY_FOREIGN_RUNS(JOBS_OF_SESSION(s), sub, key, eyes)}
    OR (EXISTS (SELECT 1 FROM public.sessions rs WHERE rs.id = (${s})::uuid AND ${RUN_SESSION("rs")})
      AND NOT EXISTS (SELECT 1 FROM ${JOBS_OF_SESSION(s)} ms(id) JOIN public.research_jobs mj ON mj.id = ms.id WHERE ${JOB_SEEN("mj", sub, key, eyes)})))`;
export const FOREIGN_SYNTHESIS = (y: string, sub: string, key: string, eyes: Eyes) => SET_ONLY_FOREIGN_RUNS(JOBS_OF_SYNTHESIS(y), sub, key, eyes);

// The same rule for a whole LISTING, once per request (review 1, F3): the per-row JOBS_OF_* lookups above read TOASTed result
// JSON, event payloads and an unindexed admission-trail column for every row. These CTEs read each of the three links once, find
// the jobs the caller sees once, and leave two small sets: the sessions and the reports (syntheses) HIDDEN from the caller.
// A row is excluded with `d.ref::text IN (SELECT id FROM hidden_sessions)` (a hashed uncorrelated subplan). Same rule as
// FOREIGN_SESSION / FOREIGN_SYNTHESIS: tied to a job and no tied job is seen; a tie to a missing job is no tie.
export const HIDDEN_RUN_SETS_CTE = (sub: string, key: string, eyes: Eyes) => `
  tie_s(job_id, id) AS (
    SELECT j.id, j.result -> 'curator' -> 'persist' ->> 'session_id' FROM public.research_jobs j WHERE j.result -> 'curator' -> 'persist' ->> 'session_id' IS NOT NULL
    UNION SELECT e.job_id, e.payload ->> 'session_id' FROM public.research_job_events e JOIN public.research_jobs j ON j.id = e.job_id
           WHERE e.type = 'filed' AND e.payload ->> 'session_id' IS NOT NULL
    UNION SELECT t.job_id, t.session_id::text FROM public.research_admission_trail t JOIN public.research_jobs j ON j.id = t.job_id
           WHERE t.session_id IS NOT NULL
    UNION SELECT j.id, ms.id::text FROM public.sessions ms JOIN public.research_jobs j ON j.id::text = ms.metadata ->> 'job_id'),
  tie_y(job_id, id) AS (
    SELECT j.id, j.result -> 'curator' -> 'persist' ->> 'synthesis_id' FROM public.research_jobs j WHERE j.result -> 'curator' -> 'persist' ->> 'synthesis_id' IS NOT NULL
    UNION SELECT e.job_id, e.payload ->> 'synthesis_id' FROM public.research_job_events e JOIN public.research_jobs j ON j.id = e.job_id
           WHERE e.type = 'filed' AND e.payload ->> 'synthesis_id' IS NOT NULL
    UNION SELECT ts.job_id, rs.source_id::text FROM public.session_sources rs JOIN tie_s ts ON ts.id = rs.session_id::text),
  seen_job(job_id) AS (
    SELECT mj.id FROM public.research_jobs mj
     WHERE mj.id IN (SELECT job_id FROM tie_s UNION SELECT job_id FROM tie_y) AND ${JOB_SEEN("mj", sub, key, eyes)}),
  hidden_sessions(id) AS (
    (SELECT s.id::text FROM public.sessions s WHERE ${RUN_SESSION("s")} UNION SELECT id FROM tie_s)
    EXCEPT SELECT t.id FROM tie_s t JOIN seen_job m ON m.job_id = t.job_id),
  hidden_reports(id) AS (
    SELECT t.id FROM tie_y t LEFT JOIN seen_job m ON m.job_id = t.job_id GROUP BY t.id HAVING count(m.job_id) = 0)`;

// rw-cleanup-doors-scope: a LEAD source `x` (a sources row whose metadata found_via names the source being read) is another
// user's private work by the same one rule, on the job that FOUND it - the job(s) whose admission trail names `x` as the admitted
// source. A lead tied to a job and to no job the caller sees is hidden; a lead tied to no job (a manual import, a legacy row) is
// shared. `x` is a SQL expression for the lead's source id (text or uuid).
export const FOREIGN_LEAD = (x: string, sub: string, key: string, eyes: Eyes) =>
  `(EXISTS (SELECT 1 FROM public.research_admission_trail la JOIN public.research_jobs lj ON lj.id = la.job_id WHERE la.source_id::text = (${x})::text)
    AND NOT EXISTS (SELECT 1 FROM public.research_admission_trail lb JOIN public.research_jobs mj ON mj.id = lb.job_id
                     WHERE lb.source_id::text = (${x})::text AND ${JOB_SEEN("mj", sub, key, eyes)}))`;

// TRAIL EVENTS (rw-own-runs-complete). A stored trail event points at the run that wrote it from inside its JSON detail (job_id, a
// session id, an admission-trail id). The pointers are found by VALUE, under any key, so a key a later writer adds is covered
// without a change here. Appended after HIDDEN_RUN_SETS_CTE (it reads tie_s); `of` limits the events read (on alias ev_te).
//   hidden_ptrs    the pointers in those events that name only runs hidden from the caller
//   hidden_events  the events that name such a pointer and are not a visible run's own (its job_id): that run wrote them
const UUID_IN_TEXT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const HIDDEN_EVENTS_CTE = (sub: string, key: string, acting: boolean, of = "true") => `
  ev_ptr(ev, p) AS (
    SELECT ev_te.id, lower(m[1]) FROM public.source_trail_events ev_te
      CROSS JOIN LATERAL regexp_matches(ev_te.detail::text, '(${UUID_IN_TEXT})', 'gi') m
     WHERE ${of}),
  ev_named(p) AS (SELECT DISTINCT p FROM ev_ptr),
  ptr_job(p, job_id) AS (
    SELECT n.p, j.id FROM ev_named n JOIN public.research_jobs j ON j.id = n.p::uuid
    UNION SELECT n.p, t.job_id FROM ev_named n JOIN public.research_admission_trail t ON t.id = n.p::uuid
    UNION SELECT n.p, ts.job_id FROM ev_named n JOIN tie_s ts ON ts.id = n.p),
  hidden_ptrs(p) AS (
    SELECT pj.p FROM ptr_job pj JOIN public.research_jobs ptr_j ON ptr_j.id = pj.job_id
     GROUP BY pj.p HAVING bool_and(coalesce(${HIDDEN_RUN("ptr_j", sub, key, acting)}, true))
    UNION SELECT n.p FROM ev_named n JOIN public.sessions us ON us.id = n.p::uuid
     WHERE ${RUN_SESSION("us")} AND NOT EXISTS (SELECT 1 FROM tie_s ut WHERE ut.id = n.p)),
  hidden_events(id) AS (
    SELECT DISTINCT e.ev::text FROM ev_ptr e JOIN hidden_ptrs h ON h.p = e.p JOIN public.source_trail_events own_e ON own_e.id = e.ev
     -- what a person's cleanup step writes is not the run's arriving: the event stays, its pointer is masked by the reader
     WHERE own_e.kind NOT IN ('erased', 'lifted', 'readmitted', 'restored', 'severed', 'suppressed', 'unlinked')
       AND NOT EXISTS (SELECT 1 FROM public.research_jobs oj WHERE oj.id::text = own_e.detail ->> 'job_id'
                        AND oj.id::text NOT IN (SELECT p FROM hidden_ptrs)))`;

// Of the run pointers written anywhere in `values` (ids inside JSON, a topic, a ref), the ones that name only runs hidden from the
// caller: run ids, admission-trail ids and session ids. For a read that answers stored JSON and cannot join them in its own SQL.
export async function hiddenRunPointers(
  db: Db,
  who: { sub: string; key: string; actor?: string; impersonating?: unknown },
  values: unknown[],
): Promise<Set<string>> {
  const found = JSON.stringify(values).toLowerCase().match(new RegExp(UUID_IN_TEXT, "g"));
  if (!found) return new Set();
  const acting = actsForAnother(who);
  const rows = await db.query<{ p: string }>(
    `/*limit:scan*/ WITH named(p) AS (SELECT DISTINCT unnest($3::text[])),
       ptr_job(p, job_id) AS (
         SELECT n.p, j.id FROM named n JOIN public.research_jobs j ON j.id = n.p::uuid
         UNION SELECT n.p, t.job_id FROM named n JOIN public.research_admission_trail t ON t.id = n.p::uuid
         UNION SELECT n.p, t.job_id FROM named n JOIN public.research_admission_trail t ON t.session_id = n.p::uuid
         UNION SELECT n.p, j.id FROM named n JOIN public.research_jobs j ON j.result -> 'curator' -> 'persist' ->> 'session_id' = n.p
         UNION SELECT n.p, e.job_id FROM named n JOIN public.research_job_events e ON e.type = 'filed' AND e.payload ->> 'session_id' = n.p
         UNION SELECT n.p, j.id FROM named n JOIN public.sessions ms ON ms.id = n.p::uuid
                                    JOIN public.research_jobs j ON j.id::text = ms.metadata ->> 'job_id')
     SELECT pj.p FROM ptr_job pj JOIN public.research_jobs ptr_j ON ptr_j.id = pj.job_id
      GROUP BY pj.p HAVING bool_and(coalesce(${HIDDEN_RUN("ptr_j", "$1", "$2", acting)}, true))
     UNION SELECT n.p FROM named n JOIN public.sessions us ON us.id = n.p::uuid
      WHERE ${RUN_SESSION("us")} AND NOT EXISTS (SELECT 1 FROM ptr_job pt WHERE pt.p = n.p)`,
    [who.sub, who.key, [...new Set(found)]],
  );
  return new Set(rows.map((r) => r.p));
}

// `v` with every string that holds one of `hidden` answered null, at any depth
export function withoutPointers(v: unknown, hidden: Set<string>): unknown {
  if (!hidden.size) return v;
  if (typeof v === "string") return [...hidden].some((h) => v.toLowerCase().includes(h)) ? null : v;
  if (Array.isArray(v)) return v.map((x) => withoutPointers(x, hidden));
  if (v && typeof v === "object" && !(v instanceof Date)) {
    // a hidden id used as a KEY takes its entry with it
    return Object.fromEntries(Object.entries(v)
      .filter(([k]) => ![...hidden].some((h) => k.toLowerCase().includes(h)))
      .map(([k, x]) => [k, withoutPointers(x, hidden)]));
  }
  return v;
}

// Of these session ids (text), the ones HIDDEN from the caller (HIDDEN_RUN_SETS_CTE's rule, read once). For a read that carries a
// session id out as a field - a tombstone's attempts, a trail event's detail - and so cannot join the CTE in its own SQL.
export async function hiddenSessionIds(db: Db, who: { sub: string; key: string; actor?: string; admin?: boolean; impersonating?: unknown }, ids: string[]): Promise<Set<string>> {
  const want = [...new Set(ids.filter((i) => typeof i === "string" && i !== ""))];
  if (!want.length) return new Set();
  const rows = await db.query<{ id: string }>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$1", "$2", eyesOf(who))} SELECT id FROM hidden_sessions WHERE id = ANY($3::text[])`,
    [who.sub, who.key, want],
  );
  return new Set(rows.map((r) => r.id));
}

// The same rule in code, for a path a route is handed (holders, diff-check, export, note-history).
// Every path must be the viewer's own directory, or a pre-P2b documents/<file> (also its .trash /
// .archive form) whose listing row the viewer owns. A path outside documents/ is not per-user.
// rw-identity-harden round 2 (tester F-T1): `documents/` in ANY letter case - on a case-insensitive
// vault mount (a Windows or macOS bind) `Documents/<other>/x.md` opens the same file, so it is judged as
// a documents path; another user's key in any case is not the caller's own (only the exact key is).
// The characters documentPathsIn stops a path at (its `[^\s"'?&#,)]` class), one place for the legacy-prefix check: a character
// either cuts a scanned path or it does not, in the scanner and in that check alike (tested over every code point).
export const CUT_AFTER = /^[\s"'?&#,)]/;
// the runs between the characters that end a `..` token (no `)`: the `..` scan has never cut at one)
const CUT_RUN = /[\s"'?&#,]+/;
const isDocumentsPath = (p: string) => p.slice(0, DOCUMENTS_ROOT.length + 1).toLowerCase() === `${DOCUMENTS_ROOT}/`;

export async function ownsDocumentPaths(db: Db, paths: string[], who: Viewer): Promise<boolean> {
  const legacy: string[] = [];
  const bare: string[] = []; // exactly documents/<own key>: the caller's directory - or the cut of someone's file name (review B1)
  for (const raw of paths) {
    if (!isDocumentsPath(raw)) continue;
    // review 2 / B2: the listing rows (and so every comparison below) are lower-case `documents/`; a path that reached here through
    // `Documents/` or `DOCUMENTS/` (case-insensitive mount) is judged as the same path with the root lower-cased, the rest byte-exact
    const p = `${DOCUMENTS_ROOT}/${raw.slice(DOCUMENTS_ROOT.length + 1)}`;
    const parts = p.split("/");
    const seg = parts[1] ?? "";
    if (seg === who.key) {
      // the own-key skip is for documents/<key>/... only: the key with nothing after it can be the scanner's cut of
      // `documents/<key> notes.md` (a legacy root file of someone else), so it is a prefix like any other
      if (parts.length <= 2) bare.push(p);
      continue;
    }
    if (seg.endsWith(".md") || seg.startsWith(".")) legacy.push(p);
    else return false;
  }
  if (!legacy.length && !bare.length) return true;
  const live = legacy.map((p) => p.replace(/^documents\/\.(?:trash|archive)\//i, "documents/"));
  if (legacy.length) {
    const rows = await db.query<{ path: string }>(
      `SELECT path FROM public.user_document_listings WHERE owner_sub = $2 AND (path = ANY($1) OR path = ANY($3))`,
      [legacy, who.sub, live],
    );
    const mine = new Set(rows.map((r) => r.path));
    if (!legacy.every((p, i) => mine.has(p) || mine.has(live[i]))) return false;
  }
  // rw-doc-path-spaces: a path the scanner cut short (a space or " ' ? & # , ) in a file name) reaches here as its own
  // prefix. If that prefix is the caller's file but it is also the start, at one of those characters, of ANOTHER
  // user's path, the full path the route will read may be theirs: refuse, exactly as for a missing document.
  // The database only finds the other owners' paths that START with the prefix (starts_with is exact bytes); WHETHER the next
  // character is one the scanner stops at is decided HERE, by the scanner's own class (CUT_AFTER), because Postgres's \s
  // and JavaScript's \s are different sets (U+00A0, U+FEFF, U+202F, U+2007 ... are whitespace only to JavaScript).
  const prefixes = [...new Set([...legacy, ...live, ...bare])];
  const others = await db.query<{ path: string }>(
    `SELECT path FROM public.user_document_listings WHERE owner_sub <> $2
       AND EXISTS (SELECT 1 FROM unnest($1::text[]) AS pre WHERE starts_with(path, pre) AND length(path) > length(pre))`,
    [prefixes, who.sub],
  );
  return !others.some((o) => prefixes.some((pre) => o.path.startsWith(pre) && CUT_AFTER.test(o.path.slice(pre.length))));
}

// a path with no empty, `.` or `..` segment (and no backslash) is its own normal form: most are, and a body that names
// hundreds of thousands of them (rw-body-size-stall, D3) then costs a regex test each, not a split and a join
const NEEDS_NORMALIZING = /(^|\/)\.{0,2}(\/|$)|\\/;
function normalize(p: string): string {
  if (!NEEDS_NORMALIZING.test(p)) return p;
  const out: string[] = [];
  for (const seg of p.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

// A field known to hold EXACTLY ONE document path (flag from.ref): the whole string is the path - never scanned,
// so a space or & , ' ( ) # ? in a folder name cannot cut it short (rw-doc-path-spaces). Returns the path, or null
// when it is not a plain documents/<...> path: no `..`/`.` segment, no empty segment (`//`, trailing `/`), no
// control character, nothing at or above the documents/ root. It resolves nothing: a path that would need
// resolving is refused, not rewritten, so the string judged is the string stored and read back.
export function singleDocumentPath(ref: string): string | null {
  // deno-lint-ignore no-control-regex
  if (typeof ref !== "string" || /[\x00-\x1f\x7f]/.test(ref)) return null;
  const p = ref.replace(/\\/g, "/");
  if (!p.startsWith(`${DOCUMENTS_ROOT}/`) || p.length <= DOCUMENTS_ROOT.length + 1) return null;
  // no `.`, `..` or empty segment, nor one that decodes to dots (%2e, %252e ...): the same refusal as safeRelPath
  if (p.split("/").some((seg) => seg === "" || seg === "." || seg === ".." || ENCODED_DOTS.test(seg))) return null;
  return p;
}

// Every documents/... path named inside a string (after `..` resolution: notes/../documents/x is one).
export function documentPathsIn(s: string): string[] {
  const found: string[] = [];
  const t = s.replace(/\\/g, "/");
  // (rw-body-size-stall: this was `(^|[\/\s"'=:(,])((?:\.{1,2}\/)*documents\/...)`. The `(?:\.{1,2}\/)*` run is read again from every
  // `/` of a long `../../..` string, which is again the square of the length. Each of its units ends in `/`, itself a start
  // character, so a `documents/` after such a run is found by the plain start just before it: the same path once
  // normalize() has dropped the leading `./` and `../` units, with the same end.)
  const re = /(^|[\/\s"'=:(,])(documents\/[^\s"'?&#,)]*)/gi;
  for (const m of t.matchAll(re)) found.push(m[2]);
  // a path that only becomes documents/ once its `..` segments are resolved
  // (rw-body-size-stall: the scan was `/[^\s"'?&#,]*\.\.[^\s"'?&#,]*/g`, which retries from every character of a long
  // token with no `..` and so grew with the square of the length - 40 KB took 4.6 s, 160 KB over 30 s. A match of that
  // pattern is exactly one whole run of non-cut characters that contains `..`, so the runs are split once, in one pass.)
  for (const tok of t.split(CUT_RUN)) {
    if (!tok.includes("..")) continue;
    const n = normalize(tok);
    if (isDocumentsPath(n)) found.push(n);
  }
  return [...new Set(found.map(normalize).filter((p) => isDocumentsPath(p) && p.length > "documents/".length))];
}


// May this person be given the image FILE at this vault path (rw-export-no-fetch: the export embeds the images a
// note names, and checking the note alone gave out anybody's)? An allow-list: the places where they could
// read a note - their own documents directory and the shared notes/ - and the images of a source that exists and is
// not hidden from them. Every other place is no.
const SOURCE_IMAGE = /^assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/./;
export async function mayReadImage(db: Db, rel: string, who: Identity): Promise<boolean> {
  if (rel.startsWith(`${DOCUMENTS_ROOT}/${who.key}/`)) return await ownsDocumentPaths(db, [rel], who);
  if (rel.startsWith("notes/")) return true;
  const id = SOURCE_IMAGE.exec(rel)?.[1];
  if (!id || !(await db.query(`SELECT 1 FROM public.sources WHERE id = $1::uuid`, [id])).length) return false;
  return seesHiddenSources(who) || !(await hiddenSourceIds(db, [id])).has(id);
}

// A route's own check on the vault path it is handed in ?path= (export, note-history): another user's
// document is 404, as if it did not exist - the same answer the request gate gives, kept in the route
// so the route stays closed without the gate (defence in depth, round 3).
export function ownedPathParam(db: Db, whoOf: (c: Context) => Promise<Viewer>) {
  return async (c: Context, next: Next) => {
    const p = c.req.query("path") ?? "";
    // rw-hidden-source-reads (review 1, blocker): the leaf page of a hidden or erased source is a missing note to anyone who
    // is not an admin - its file and its git history carry the title, link and text
    const leaf = p ? sourceLeafId(p) : null;
    if (leaf && !seesHiddenSources(seamIdentity(c)) && (await hiddenSourceIds(db, [leaf])).has(leaf)) {
      return c.json({ error: "note not found" }, 404);
    }
    if (p && !(await ownsDocumentPaths(db, documentPathsIn(p), await whoOf(c)))) {
      return c.json({ error: "no such document" }, 404);
    }
    await next();
  };
}
