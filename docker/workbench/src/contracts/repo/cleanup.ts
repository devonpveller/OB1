// The cleanup view's reads and writes (research-workbench P8a, rw-p8a2-cleanup; D5 items 5-7).
//
// Shared vs per user (07-MULTI-USER): sources and the tombstones are shared knowledge. Another user's PRIVATE work is not: a
// document that links a source, a reference a document holds, a research session / report of a run another person owns, a claim
// only that person's private report marks, a lead that person's run found. rw-cleanup-doors-scope: every answer here - counts,
// blocking, severable, lifecycle, unlinked_at, erase_allowed, the refusal's detail, process-all's items, the reopen candidates
// and their attempts - is what it would be if no one else's private work existed, and every write (sever, process-all's sever)
// touches only what the caller may see. The WRITE GATES (erase, unlink) stay global: another user's link still stops an erase,
// with one fixed message that names nothing. WHO took a cleanup action is the user's own context: it lives only in
// public.cleanup_actions (owner_sub = the identity seam's subject_sub, actor_sub who acted), and every shared row an action
// writes names the action (cleanup-action:<id>), never a subject. Another user's action by id is not found.
//
// The writes go through the D5 single-source writes in repo/lifecycle.ts (sever, erase, lift), so
// every gate there holds here unchanged: sever needs a suppressed source, erase an unlinked one with
// zero blocking connections, an unregistered reason type is refused.
import type { Db } from "../db.ts";
import { kindDefs } from "../logic/dependence.ts";
import { type CandidateAttempt, candidateOf, eraseOffered, fullCounts, tallyCounts } from "../logic/cleanup.ts";
import { ACTION_COLS, ACTION_REF, type ActionRow, OWNS_REF, recordAction } from "./actions.ts";
import { type RegistryReader, requireRegistered, REGISTRY } from "../registry.ts";
import { Conflict, dependence, erase, FOREIGN_CONNECTION, liftTombstoneAs, NotFound, sever } from "./lifecycle.ts";
import type { Identity } from "../../middleware/identity.ts";
import { eyesOf, HIDDEN_EVENTS_CTE, HIDDEN_RUN_SETS_CTE } from "../../documents/ownership.ts";
import { derivedUnlinked } from "./derived_unlinked.ts";
import { DEPENDENCE_OF_SET, noJit } from "./dependence_set.ts";
import { reduceIfHidden, seesHiddenSources } from "../logic/hidden.ts";
import { historicBarSql, maskHistoricConfidence } from "./sources.ts";

interface ListedRow {
  id: string;
  title: string;
  url: string | null;
  lifecycle: string;
  reason: string | null;
  suppressed_at: string;
  unlinked_at: string | null;
  counts: Record<string, number>;
}

// Every suppressed and unlinked source with its dependence counts (D5 item 5), newest first.
// The sources are shared; the connections of another user's private work are not counted (FOREIGN_CONNECTION, repo/lifecycle.ts:
// one predicate per kind - document_link and reference_record by the document's owner, report_session and report_citation by
// the SESSION RULE, claim_edge by the private-report claim rule, found_via_lead by the job that found the lead). blocking /
// severable / total / erase_allowed follow from those counts, so another user's private rows change nothing in this answer,
// and a suppressed source held ONLY by such rows shows what it shows when they do not exist - unlinked, with an unlinked_at
// (decision O2; the real unlinked_at stays internal). The erase WRITE still refuses on every user's connections (lifecycle.ts),
// so erase_allowed can be true where the write then answers 409 with the fixed message: it never reveals a count.
//
// The session rule (documents/ownership.ts JOB_SEEN, HIDDEN_RUN_SETS_CTE): ONE rule per job - not foreign by FOREIGN_JOB or slot
// 780's run_owned_by - then one per set. A session or report is left out for the caller only when it is tied to a job and NO tied
// job is seen by the caller. The ties are read by the links PRODUCTION writes (the curator's persist result, the 'filed' event,
// the admission trail), once per request, NEVER by research_jobs.session_id (nothing writes it). A session tied to no job, and the
// runs of shared callers (service / digest, a derived run nobody owns), count for everyone. DEPENDS ON SLOT 780.
// rw-hidden-source-reads: `seeHidden` - only an admin reads a hidden source's title and link here; the state, reason and counts stay
export async function listSources(db: Db, reg: RegistryReader, limit: number, who: Identity, claimOwner: string | null = null, seeHidden = false) {
  const defs = kindDefs(await reg.entries("dependence_kinds"));
  const eyes = eyesOf(who);
  // rw-cleanup-sources-speed: the connections of every listed source are read ONCE (dependence_set.ts), not once per row, so the work does
  // not grow with the number of sources set aside; the foreign test and the count per kind then run over that one set. `dep` is MATERIALIZED:
  // inlined it would be evaluated again for every listed row.
  const rows = await noJit(db, (d) => d.query<ListedRow>(
    `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$2", "$3", eyes)},
     ${HIDDEN_EVENTS_CTE("$2", "$3", eyes.acting, "ev_te.source_id IN (SELECT es.id FROM public.sources es WHERE es.retraction_committed_at IS NOT NULL)")},
     page AS (
       SELECT s.id, s.title, s.url,
              public.source_lifecycle_state(s.retraction_committed_at, s.unlinked_at) AS lifecycle,
              s.suppression_reason AS reason, s.retraction_committed_at AS suppressed_at, s.unlinked_at
         FROM public.sources s
        WHERE s.retraction_committed_at IS NOT NULL
        ORDER BY s.retraction_committed_at DESC, s.id
        LIMIT $1),
     dep AS MATERIALIZED (${DEPENDENCE_OF_SET("(SELECT array_agg(p.id) FROM page p)")}),
     kept AS (
       SELECT d.source_id, d.kind, count(*)::int AS n FROM dep d
        WHERE NOT ${FOREIGN_CONNECTION("d", "$2", "$3", "$4", eyes)} GROUP BY d.source_id, d.kind),
     tally AS (SELECT k.source_id, jsonb_object_agg(k.kind, k.n) AS counts FROM kept k GROUP BY k.source_id)
     SELECT p.id, p.title, p.url, p.lifecycle, p.reason, p.suppressed_at, p.unlinked_at, COALESCE(t.counts, '{}'::jsonb) AS counts
       FROM page p LEFT JOIN tally t ON t.source_id = p.id
      ORDER BY p.suppressed_at DESC, p.id`,
    [limit, who.sub, who.key, claimOwner],
  ));
  const total = (await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.sources WHERE retraction_committed_at IS NOT NULL`,
  ))[0].n;
  // R2 (repo/derived_unlinked.ts): the ONE derived state of a source held only by other users' private work, shared with every read door
  const derived = await derivedUnlinked(db, who, claimOwner, rows.filter((r) => r.lifecycle === "suppressed").map((r) => r.id));
  return {
    total,
    sources: rows.map((r) => {
      const d = derived.get(r.id);
      // the null world holds one more (non-blocking) trail event, the unlinked one
      const counts = d ? { ...(r.counts ?? {}), trail_event: ((r.counts ?? {}).trail_event ?? 0) + 1 } : (r.counts ?? {});
      const t = tallyCounts(fullCounts(counts), defs);
      const lifecycle = d ? "unlinked" : r.lifecycle;
      // rw-hidden-source-reads: the cleanup view's own purpose names the reason and the dependence counts; the title and link are an admin's.
      // V6 integration: the reduction runs AFTER T7's derived override, so it keeps the derived lifecycle / unlinked_at / counts
      return reduceIfHidden({ ...r, lifecycle, unlinked_at: d ? d.at : r.unlinked_at, ...t, erase_allowed: eraseOffered(lifecycle, t.blocking) }, true, seeHidden,
        ["id", "lifecycle", "reason", "suppressed_at", "unlinked_at", "counts", "blocking", "severable", "total", "erase_allowed"], { title: "" });
    }),
  };
}

// ── the action log (per user): repo/actions.ts ──────────────────────────────────────────────────
const record = recordAction;

export async function actions(db: Db, who: Identity, limit: number) {
  return {
    actions: await db.query<ActionRow>(
      `SELECT ${ACTION_COLS} FROM public.cleanup_actions WHERE owner_sub = $1 ORDER BY created_at DESC, id LIMIT $2`,
      [who.sub, limit],
    ),
  };
}

// The caller's own action, or null - another user's action is not found (never 403: no existence leak).
export async function action(db: Db, who: Identity, id: string) {
  return (await db.query<ActionRow>(
    `SELECT ${ACTION_COLS} FROM public.cleanup_actions WHERE id = $1 AND owner_sub = $2`,
    [id, who.sub],
  ))[0] ?? null;
}

// ── writes ─────────────────────────────────────────────────────────────────────────────────────
// Round 3 (reviewer RF1): each write and its action record are ONE transaction, so an action that cannot be
// recorded rolls the sever / erase back (both are irreversible). sever() and erase() run their own tx(), which
// nests into this one (db.ts: a nested tx reuses the open transaction).
export async function severFor(db: Db, reg: RegistryReader, who: Identity, sourceId: string, req: { kind?: string; ref?: string; all?: boolean },
  claimOwner: string | null = null) {
  return await db.tx(async (t) => {
    const id = crypto.randomUUID();
    const r = await sever(t, reg, sourceId, { ...req, by: ACTION_REF(id) }, { who, claimOwner });
    const a = await record(t, who, id, "sever", {
      source_id: sourceId, detail: { all: !!req.all, severed: r.severed.length, lifecycle: r.lifecycle, blocking: r.blocking },
    });
    return { action: a, severed: r.severed, rescored_claims: r.rescored_claims, pending_compile: r.pending_compile, lifecycle: r.lifecycle, blocking: r.blocking };
  });
}

// Round 3b: a user's erasure records its action ref as eraser_user - the private row maps it to the caller, and the
// lift rule (logic/lift.ts) looks that row up. No subject reaches the shared tombstone or trail.
export async function eraseFor(db: Db, reg: RegistryReader, who: Identity, sourceId: string, req: { reason_type: string; note?: string },
  claimOwner: string | null = null) {
  await requireRegistered(reg, REGISTRY.erasureReasons, req.reason_type);
  const note = req.note?.trim() ? req.note.trim() : undefined;
  return await db.tx(async (t) => {
    const id = crypto.randomUUID();
    const r = await erase(t, reg, sourceId, { reason_type: req.reason_type, note, eraser: { kind: "user", user: ACTION_REF(id) } }, { who, claimOwner });
    const a = await record(t, who, id, "erase", { reason_type: req.reason_type, source_id: sourceId, tombstone_id: r.tombstone.id });
    return { action: a, tombstone_id: r.tombstone.id, reason_type: r.tombstone.reason_type, note: r.tombstone.note };
  });
}

// The cleanup view's lift (round 3): the operator's rule through rw-p8a1-core's liftTombstoneAs - the eraser or an
// admin, anyone else 403 (the request's `by` is ignored, as on the trail's lift). Round 2 (tester N3): a tombstone
// already lifted is a 409 with no action. One transaction that locks the tombstone row first, so two lifts at once
// give one action and one 409; liftTombstoneAs runs before the 409 so a caller who may not lift gets its 403.
export async function liftFor(db: Db, who: Identity, tombstoneId: string, note: string | undefined) {
  return await db.tx(async (t) => {
    const cur = (await t.query<{ id: string; lifted_at: string | null }>(
      `SELECT id, lifted_at FROM public.source_tombstones WHERE id = $1 FOR UPDATE`, [tombstoneId],
    ))[0];
    if (!cur) throw new NotFound("tombstone not found");
    const id = crypto.randomUUID();
    const tb = await liftTombstoneAs(t, tombstoneId, who, ACTION_REF(id), note?.trim() ? note.trim() : null);
    if (cur.lifted_at) throw new Conflict("the tombstone is already lifted", { lifted_at: cur.lifted_at });
    const a = await record(t, who, id, "lift", { tombstone_id: tombstoneId });
    return { action: a, tombstone_id: tombstoneId, lifted_at: tb.lifted_at };
  });
}

// D5 items 4-5: the process over everything marked. ONE reason type for the batch, no note; each
// source: sever every severable connection (a suppressed one), then erase it if that left it unlinked
// with zero blocking connections. A source the sever tool cannot clear (a user document links it, a
// reference holds it) is left for its owner and reported `blocked`. Each tombstone records the run
// (batch_run_id = cleanup-action:<id>).
export async function processAll(db: Db, reg: RegistryReader, who: Identity, reasonType: string, sourceIds: string[], claimOwner: string | null = null) {
  const scope = { who, claimOwner };
  await requireRegistered(reg, REGISTRY.erasureReasons, reasonType);
  const ids = [...new Set(sourceIds.map((s) => s.toLowerCase()))];
  const id = crypto.randomUUID();
  const run = ACTION_REF(id);
  await record(db, who, id, "process_all", { reason_type: reasonType, detail: { sources: ids.length }, finished: false });
  const items = [];
  for (const sid of ids) {
    const item = { source_id: sid, outcome: "skipped", severed: 0, blocking: 0, tombstone_id: null as string | null, detail: null as string | null };
    try {
      const life = (await db.query<{ lifecycle: string }>(
        `SELECT public.source_lifecycle_state(retraction_committed_at, unlinked_at) AS lifecycle FROM public.sources WHERE id = $1`,
        [sid],
      ))[0]?.lifecycle ?? null;
      if (life !== "suppressed" && life !== "unlinked") {
        item.detail = life ? `the source is ${life}, not suppressed or unlinked` : "no source with this id";
        items.push(item);
        continue;
      }
      let blocking = 0;
      // what THIS caller sees of a suppressed source (a source held only by other users' private work reads unlinked: erase it, the
      // write gate refuses with its fixed message if something else still holds it)
      const shown = life === "suppressed" ? (await dependence(db, reg, sid, null, who, claimOwner)).lifecycle : life;
      if (shown === "suppressed") {
        const s = await sever(db, reg, sid, { all: true, by: run }, scope);
        item.severed = s.severed.length;
        blocking = s.blocking;
        if (s.lifecycle !== "unlinked" || blocking !== 0) {
          item.outcome = "blocked";
          item.blocking = blocking;
          item.detail = `${blocking} connection(s) the sever tool cannot remove`;
          items.push(item);
          continue;
        }
      }
      const e = await erase(db, reg, sid, { reason_type: reasonType, batch_run_id: run, eraser: { kind: "user", user: run } }, scope);
      item.outcome = "erased";
      item.tombstone_id = e.tombstone.id;
    } catch (err) {
      if (err instanceof Conflict) {
        item.outcome = "blocked";
        item.blocking = Number((err.detail as { blocking?: number }).blocking ?? 0);
        item.detail = err.message;
      } else if (err instanceof NotFound) {
        item.detail = err.message;
      } else {
        console.error("[cleanup] process-all item failed:", (err as Error)?.message ?? err);
        item.outcome = "failed";
        item.detail = "internal";
      }
    }
    items.push(item);
  }
  const erased = items.filter((i) => i.outcome === "erased").length;
  const a = (await db.query<ActionRow>(
    `UPDATE public.cleanup_actions SET finished_at = now(), detail = $2::jsonb WHERE id = $1 RETURNING ${ACTION_COLS}`,
    [id, JSON.stringify({ sources: ids.length, erased, blocked: items.filter((i) => i.outcome === "blocked").length })],
  ))[0];
  return { action: a, reason_type: reasonType, items, erased };
}

// ── reopen candidates (D5 items 6-7) ──────────────────────────────────────────────────────────
interface CandRow {
  id: string;
  source_id: string;
  url: string;
  title: string;
  reason_type: string;
  note: string | null;
  eraser_kind: string;
  eraser_user: string | null;
  erased_by_you: boolean;
  erased_at: string;
  lifted_at: string | null;
  readmitted_source_id: string | null;
  confidence: number | null;
  score_version: string | null;
  attempts: CandidateAttempt[];
}

// rw-cleanup-doors-scope: an attempt made from another person's research run (its session is HIDDEN from the caller by the session
// rule, HIDDEN_RUN_SETS_CTE) is not here for the caller - not its path, outcome, session id, note, time or score - and a tombstone
// whose only attempts are such is not a candidate for the caller. A session no job is tied to is hidden too
// (rw-own-runs-complete); an attempt with no session is shared knowledge and stays. The evidence, the kind and the order are computed from the attempts the caller may see.
export async function candidates(db: Db, reg: RegistryReader, who: Identity, limit: number) {
  const seeHidden = seesHiddenSources(who);
  const seen = `NOT EXISTS (SELECT 1 FROM hidden_sessions hs WHERE hs.id = a.session_id)`;
  const sql = `/*limit:scan*/ WITH ${HIDDEN_RUN_SETS_CTE("$1", "$4", eyesOf(who))}
       SELECT t.id, t.source_id, t.url, t.title, t.reason_type, t.note, t.eraser_kind, t.eraser_user,
            (t.eraser_kind = 'user' AND ${OWNS_REF("t.eraser_user", "$1")}) AS erased_by_you,
            t.erased_at, t.lifted_at, t.readmitted_source_id, t.confidence, t.score_version,
            COALESCE((SELECT jsonb_agg(jsonb_build_object(
                        'path', a.path, 'outcome', a.outcome, 'session_id', a.session_id, 'note', a.note,
                        'attempted_at', a.attempted_at, 'reason', a.detail ->> 'reason', 'score', a.detail -> 'score')
                        ORDER BY a.attempted_at, a.id)
                        FROM public.source_tombstone_attempts a
                       WHERE a.tombstone_id = t.id AND a.outcome IN ('candidate', 'note_appended') AND ${seen}), '[]'::jsonb) AS attempts
       FROM public.source_tombstones t
      WHERE t.lifted_at IS NULL AND t.readmitted_source_id IS NULL
        -- a pre-fix bar (sources.ts historicBarSql) is not comparable: its stored attempts quote the old mean and show its yes/no,
        -- so such a tombstone is no candidate for anyone (a lift reopens it); uniform, so absence says nothing about a private claim
        AND NOT ${historicBarSql("t")}
        AND EXISTS (SELECT 1 FROM public.source_tombstone_attempts a
                     WHERE a.tombstone_id = t.id AND a.outcome IN ('candidate', 'note_appended') AND ${seen})
      ORDER BY (SELECT max(a.attempted_at) FROM public.source_tombstone_attempts a WHERE a.tombstone_id = t.id AND ${seen}) DESC, t.id
      LIMIT $2 OFFSET $3`;
  const out = [];
  // Round 3 (reviewer RF2): the candidate rule (registry paths and gates, the stored score) is applied in code, so
  // the read PAGES until it has `limit` candidates or the rows run out - a tombstone that is not a candidate can
  // never push one off the page.
  const page = Math.max(limit, 50);
  for (let offset = 0; out.length < limit; offset += page) {
    const rows = await db.query<CandRow>(sql, [who.sub, page, offset, who.key]);
    for (const r of rows) {
      if (out.length >= limit) break;
      const path = await reg.definitionOf<string>("erasure_reasons", r.reason_type, "reopen_path", "");
      const gate = await reg.definitionOf<string>("erasers", r.eraser_kind, "gate", "");
      const attempts = (r.attempts ?? []).map((a) => ({
        path: a.path, outcome: a.outcome, attempted_at: a.attempted_at, reason: a.reason ?? null,
        score: (a.score && typeof a.score === "object") ? a.score : null,
        session_id: a.session_id, note: a.note,
      }));
      const c = candidateOf({ ...r, attempts }, path, gate);
      if (!c) continue;
      out.push({
        kind: c.kind,
        tombstone: {
          id: r.id, source_id: r.source_id, url: seeHidden ? r.url : null, title: seeHidden ? r.title : null, reason_type: r.reason_type, note: r.note,
          eraser_kind: r.eraser_kind, erased_by_you: r.erased_by_you, erased_at: r.erased_at,
          confidence: !seeHidden || r.confidence === null ? null : maskHistoricConfidence(Number(r.confidence), r.score_version), score_version: r.score_version, // D2: the removal-time figure is an admin's
        },
        evidence: c.evidence,
        dispute_preview: c.dispute_preview,
      });
    }
    if (rows.length < page) break; // the rows ran out
  }
  return { candidates: out };
}
