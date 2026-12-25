// /workbench/sources sub-router (P4). Update-with-history, staged retract /
// restore, per-notebook unlink, and operator-confirmed purge. Retract +
// (P6) grounding write a Changes-log entry (G11). The purge is the contract's D5 suppress
// (rw-p0b-purge-door): reason type required, trail event, claims re-scored, restorable.
import { Hono } from "hono";
import type { Context, Next } from "hono";
import * as repo from "../repositories/sources.ts";
import { config } from "../config.ts";
import { formOf } from "../util/multipart.ts";
import { publicError } from "../util/public-error.ts";
import { changeAuthor } from "../identity/author.ts";
import { logChange } from "../util/changeslog.ts";
import { gateErrorBody, isGateError } from "../fetch-gate/client.ts";
import { pool } from "../db/pool.ts";
import { poolDb } from "../contracts/db.ts";
import { RegistryReader } from "../contracts/registry.ts";
import * as lifecycle from "../contracts/repo/lifecycle.ts";
import { ACTION_REF, recordAction, signedIn } from "../contracts/repo/actions.ts";
import { maySourceAct } from "../contracts/repo/source_authority.ts";
import { seamIdentity } from "../middleware/identity.ts";
import { privateEligible, privateViewConfig } from "../identity/private_view.ts";
import { getSource as getContractSource, sourceStateDetail } from "../contracts/repo/sources.ts";
import { isHiddenLifecycle, reducedStateDetail, seesHiddenSources } from "../contracts/logic/hidden.ts";
import { topicsWrite } from "../contracts/logic/topics_cache.ts";
import { isOutcomeUnknown, OUTCOME_UNKNOWN_TEXT } from "../db/outcome.ts";

// The contract's lifecycle over this router's pool (the same pool src/contracts/wiring.ts uses).
const contractDb = poolDb(pool);
const registry = new RegistryReader(contractDb);
// The purge door's registry reader (exported so a test can drop its 30 s cache after a registry write).
export const purgeRegistry = registry;

export const sources = new Hono();

// Change author (P4.7) = the seam's signed-in user or edge identity, else "operator"
// (src/identity/author.ts). It was the Authelia-forwarded user behind the retired portal Caddy;
// edge-b5-portal-retire: a client-sent Remote-User / X-Forwarded-* never names it.
function authorOf(c: Context): string {
  return changeAuthor(c, "operator");
}

// rw-p8a2-cleanup2 (review M2 / N2): for a SIGNED-IN caller the actor written into a shared D5 row is a fresh action
// ref, recorded privately in the same transaction (repositories/sources.ts recordPrivate); a body `by` is never the
// actor. The single-user default and a service keep `fallback`.
function signedInActor(c: Context, kind: string, detail: Record<string, unknown>, fallback: string) {
  const who = seamIdentity(c);
  if (!who || !signedIn(who)) return { by: fallback, action: null as repo.PrivateAction | null, ref: null as string | null };
  const id = crypto.randomUUID();
  return { by: ACTION_REF(id), ref: ACTION_REF(id), action: { id, owner_sub: who.sub, actor_sub: who.actor, kind, detail } as repo.PrivateAction };
}

// Reject a non-UUID :id with a clean 400 up front, instead of letting Postgres
// 500 on "invalid input syntax for type uuid" (e.g. an entity id typed into a
// source field). Guards every /:id and /:id/* route.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function requireUuid(c: Context, next: Next) {
  if (!UUID_RE.test(c.req.param("id") ?? "")) {
    return c.json({ error: "not a valid source id (expected a UUID)" }, 400);
  }
  await next();
}
sources.use("/:id", requireUuid);
sources.use("/:id/*", requireUuid);

// rw-hidden-source-reads (operator 2026-11-30): a hidden (suppressed or cut loose) source is its state and reason to anyone who
// is not an admin (contracts/logic/hidden.ts): no title, text, excerpt, revision or notebook list, whichever route asks. The same
// reduced answer for every non-admin (the person who uploaded it included), and the same state and reason the contract's
// references route gives. A write that would hand the source's row back (edit, commit, revert, discard, replace, re-fetch) is
// refused for them the same way. Restore (un-hiding) is unchanged, as is the owner's private-source branch below.
const GUARDED = (method: string, path: string): boolean => {
  const tail = path.replace(/^.*\/sources\/[^/]+/, "");
  if (method === "GET") return tail === "" || tail === "/revisions" || tail === "/notebooks";
  if (method === "PATCH") return tail === "";
  // restore (un-hiding a suppressed or cut-loose source) is an admin's: refused 403 for anyone else (a staged retract on an ACTIVE
  // source is not hidden, so the guard passes it on)
  return method === "POST" && /^\/(commit|revert\/[^/]+|discard|replace-from-upload|refetch|restore)$/.test(tail);
};
async function hiddenGuard(c: Context, next: Next) {
  if (!GUARDED(c.req.method, c.req.path) || seesHiddenSources(seamIdentity(c))) return await next();
  const s = await getContractSource(contractDb, c.req.param("id") ?? "", null);
  if (!s || !isHiddenLifecycle(s.lifecycle)) return await next();
  c.header("cache-control", "no-store, private");
  const restore = c.req.method === "POST" && c.req.path.endsWith("/restore");
  // D3 (operator 2026-12-02): whoever hid a SHARED source has no more authority over it than anyone else - restore is an admin's, or the
  // owner's for a source a user owns, or (D4, sign-in off) the single-user default's (contracts/repo/source_authority.ts)
  const who = seamIdentity(c);
  if (restore && who && (await maySourceAct(contractDb, who, c.req.param("id") ?? "", "restore"))) return await next();
  return c.json({
    ...(restore ? { error: "only an admin may restore a hidden source" } : {}),
    source: null, gravity: null, state: s.lifecycle, lifecycle: s.lifecycle,
    state_detail: reducedStateDetail(sourceStateDetail(s, null), s.lifecycle),
  }, c.req.method === "GET" ? 200 : restore ? 403 : 409);
}
sources.use("/:id", hiddenGuard);
sources.use("/:id/*", hiddenGuard);

// GET /workbench/sources?q=… — search existing sources (the modal's "link
// existing" mode). No :id, so the UUID guard doesn't apply.
sources.get("/", async (c) => {
  return c.json({ sources: await repo.searchSources(c.req.query("q") || "") });
});

// POST /workbench/sources/:id/link-entity { entity_id } — ground an entity with
// an EXISTING source (#3). POST …/link-notebook { thread_id } — add to a notebook.
sources.post("/:id/link-entity", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const eid = Number(body?.entity_id);
  if (!Number.isInteger(eid)) return c.json({ error: "entity_id (integer) required" }, 400);
  const link = await repo.linkEntity(c.req.param("id"), eid);
  await logChange({ action: "grounding (linked existing source)", detail: `source ${c.req.param("id")}`, affected: `entity #${eid}` });
  return c.json({ link });
});
sources.post("/:id/link-notebook", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const threadId = (body?.thread_id ?? "").toString();
  if (!threadId) return c.json({ error: "thread_id required" }, 400);
  return c.json({ link: await repo.linkNotebook(threadId, c.req.param("id")) });
});

// GET /workbench/sources/:id/notebooks — notebooks this source belongs to
// (SourceLinker: membership from the source side).
sources.get("/:id/notebooks", async (c) => {
  return c.json({ notebooks: await repo.listSourceNotebooks(c.req.param("id")) });
});

// DELETE /workbench/sources/:id/notebooks/:threadId — unlink from one notebook
// (soft → hidden; the source stays elsewhere + in generation).
sources.delete("/:id/notebooks/:threadId", async (c) => {
  const row = await repo.unlinkFromNotebook(c.req.param("threadId"), c.req.param("id"));
  return c.json({ link: row });
});

// GET /workbench/sources/:id — read view (+ live staged-retract marker fields).
sources.get("/:id", async (c) => {
  const src = await repo.getSource(c.req.param("id"));
  if (!src) {
    // rw-inlet-owner: the owner's own moved (private) source; anyone else gets the same 404 as for no source at all
    // rw-owner-private-view (D2): an admin impersonating the owner gets the same 404 as anyone
    const who = seamIdentity(c);
    const mine = who?.impersonating ? null : await repo.getPrivateSource(c.req.param("id"), who?.sub ?? "");
    if (mine) {
      // the owner's private body: never kept by a shared cache or the browser (as every /private/* answer)
      c.header("cache-control", "no-store, private");
      return c.json({ source: mine, gravity: null });
    }
    return c.json({ error: "not found" }, 404);
  }
  return c.json({ source: src, gravity: await repo.gravity(src.id) });
});

// GET /workbench/sources/:id/revisions — version history.
sources.get("/:id/revisions", async (c) => {
  return c.json({ revisions: await repo.listRevisions(c.req.param("id")) });
});

// POST /workbench/sources/:id/commit — deliberate "commit now" (head → revision).
sources.post("/:id/commit", async (c) => {
  return c.json(await repo.commitOne(c.req.param("id"), authorOf(c)));
});

// POST /workbench/sources/:id/revert/:rev — commit current, restore revision :rev.
sources.post("/:id/revert/:rev", async (c) => {
  const res = await repo.revertToRevision(c.req.param("id"), Number(c.req.param("rev")), authorOf(c));
  if (!res) return c.json({ error: "revision not found" }, 404);
  return c.json(res);
});

// POST /workbench/sources/:id/discard — drop uncommitted edits (reset to latest).
sources.post("/:id/discard", async (c) => {
  const res = await repo.discardToLatest(c.req.param("id"), authorOf(c));
  if (!res) return c.json({ error: "nothing to discard (no committed revision)" }, 400);
  return c.json(res);
});

// PATCH /workbench/sources/:id { content?, title? } — UPDATE (records a
// revision). No "replace" affordance exists; "a better source" = add a new one.
sources.patch("/:id", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const res = await repo.updateSource(
    c.req.param("id"),
    body?.content ?? null,
    body?.title ?? null,
    authorOf(c),
  );
  if (!res) return c.json({ error: "not found" }, 404);
  return c.json(res);
});

// POST /workbench/sources/:id/replace-from-upload (multipart file) — re-upload a
// new version (P4.7 "upload-to-merge"): extract the document's text and set it as
// the working head (diffed vs the prior in the revision history). Preserves the
// source's legitimacy — the text comes from a real file, not free hand-editing.
// NOTE: needs the raised Caddy body cap (added to the @import matcher in prod).
sources.post("/:id/replace-from-upload", async (c) => {
  const file = (await formOf(c.req.raw)).file; // parsed once, in a worker (util/multipart.ts)
  if (!file) return c.json({ error: "a file is required" }, 400);
  const bytes = file.bytes;
  try {
    const fd = new FormData();
    fd.append("file", new Blob([bytes]), file.name);
    const er = await fetch(`${config.extractUrl}/extract`, { method: "POST", body: fd });
    if (!er.ok) {
      // the extractor's own answer is logged, never echoed (rw-identity-harden round 2, D1)
      console.error(`[sources] extract failed (${er.status}):`, (await er.text()).slice(0, 200));
      return c.json({ error: `extract failed (${er.status})` }, 422);
    }
    const ex = await er.json();
    const res = await repo.updateSource(c.req.param("id"), ex.markdown ?? "", null, authorOf(c));
    if (!res) return c.json({ error: "not found" }, 404);
    return c.json({ source: res.source, extracted_title: ex.title ?? null, from: file.name });
  } catch (e) {
    // rw-db-query-timeout (review 1): a revision write that was not answered may have been saved
    if (isOutcomeUnknown(e)) return c.json({ error: OUTCOME_UNKNOWN_TEXT }, 503);
    return c.json({ error: publicError(e, "the upload could not be extracted or saved", "sources") }, 500);
  }
});

// POST /workbench/sources/:id/refetch — URL re-fetch → new revision, through the search gate only.
// A gate failure answers its own status (503 not configured / unavailable; 422 refused / withheld,
// 502 error, with the gate's reason unchanged) and nothing is written.
sources.post("/:id/refetch", async (c) => {
  try {
    const res = await repo.refetch(c.req.param("id"));
    if (!res) return c.json({ error: "not found" }, 404);
    return c.json(res);
  } catch (e) {
    if (isGateError(e)) return c.json(gateErrorBody(e), e.httpStatus as 422 | 502 | 503);
    return c.json({ error: publicError(e, "the source could not be re-fetched", "sources") }, 400);
  }
});

// POST /workbench/sources/:id/retract { scope: 'notebook'|'global', thread_id? }
// notebook → soft unlink; global (default) → STAGED retract (reversible).
sources.post("/:id/retract", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const scope = body?.scope ?? "global";
  if (scope === "notebook") {
    const threadId = (body?.thread_id ?? "").toString();
    if (!threadId) return c.json({ error: "thread_id required for notebook scope" }, 400);
    const row = await repo.unlinkFromNotebook(threadId, id);
    return c.json({ scope, link: row });
  }
  let src;
  try {
    // a signed-in caller's body `by` is ignored (review N2); the single-user default / a service keep it
    const actor = signedInActor(c, "retract", { door: "POST /workbench/sources/:id/retract" }, typeof body?.by === "string" && body.by.trim() ? body.by.trim() : "operator");
    src = await repo.retractStaged(id, actor.by, actor.action);
  } catch (e) {
    // D5 (rw-p0-contract attempt 2): never un-commit a suppression
    if (e instanceof repo.LifecycleConflict) return c.json({ error: e.message, lifecycle: e.lifecycle }, 409);
    throw e;
  }
  if (!src) return c.json({ error: "not found" }, 404);
  const g = await repo.gravity(id);
  await logChange({
    action: "retract (staged)",
    detail: `source ${id} "${src.title || src.url || id}"`,
    affected: `${g.notebooks} notebook(s), ${g.pages} page(s)`,
  });
  return c.json({ scope: "global", staged: true, source: src, gravity: g });
});

// POST /workbench/sources/:id/restore — clear a (staged or committed) retract. Restoring a
// suppressed / unlinked source is a recorded D5 transition (a 'restored' trail event; the
// response carries `transition`); restoring an active one is unchanged (`transition: null`).
sources.post("/:id/restore", async (c) => {
  const actor = signedInActor(c, "restore", { door: "POST /workbench/sources/:id/restore" }, "operator");
  // rw-discover-topics-speed: the shared topics list is cleared once this write has settled, committed or failed (rw-topics-pool-bound)
  const res = await topicsWrite(repo.restore(c.req.param("id"), actor.by, actor.action));
  if (!res) return c.json({ error: "not found" }, 404);
  await logChange({
    action: "restore",
    detail: `source ${res.source.id}` + (res.transition ? ` (${res.transition.from} -> ${res.transition.to})` : ""),
  });
  return c.json({ source: res.source, transition: res.transition });
});

// DELETE /workbench/sources/:id { confirm: true, reason_type, note? } — purge = the D5 SUPPRESS
// (rw-p0b-purge-door, tester finding T2-1). The reason type is a key of the erasure_reasons
// registry (the reason the source is on its way out; erase later names its own). The contract's
// lifecycle.suppress does the move: active -> suppressed, one 'suppressed' trail event (from, to,
// actor, reason, this door), the claims the source grounds re-scored. It stays reversible
// through POST /:id/restore until a gated erase (POST /workbench/contract/sources/:id/erase,
// refused unless unlinked). A source that is not active is refused (409), nothing written.
const ERASURE_REASONS = "erasure_reasons";
sources.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  if (body?.confirm !== true) {
    return c.json({ error: "purge requires { confirm: true }" }, 400);
  }
  const reasonType = typeof body?.reason_type === "string" ? body.reason_type.trim() : "";
  if (!reasonType) {
    return c.json({
      error: `purge requires a reason_type: a key of the ${ERASURE_REASONS} registry (GET /workbench/contract/registries/${ERASURE_REASONS})`,
      missing: "reason_type",
    }, 400);
  }
  if (!(await registry.has(ERASURE_REASONS, reasonType))) {
    const retired = await registry.retiredAt(ERASURE_REASONS, reasonType);
    return c.json({
      error: retired
        ? `purge requires an active reason_type; '${reasonType}' is retired in ${ERASURE_REASONS} (since ${retired})`
        : `purge requires a reason_type registered in ${ERASURE_REASONS}; '${reasonType}' is not`,
      missing: "reason_type",
    }, 400);
  }
  const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim() : null;
  // The trail actor is the AUTHENTICATED user (rw-p0b-purge-door attempt 2, tester finding F3: a
  // body 'by' named the actor ahead of Remote-User, so any caller could name anyone). A body 'by' is
  // never the actor, and since rw-p8a2-cleanup2 it is not recorded at all.
  // rw-p8a2-cleanup round 3b: a SIGNED-IN author is named in the shared rows (the trail actor, retracted_by,
  // suppressed_by) only by a private action ref (contracts/repo/actions.ts) - never by its subject or name; the
  // single-user default and a service keep authorOf's fallback ("operator"). rw-p8a2-cleanup2 (review N2): a body
  // `by` is no longer copied anywhere (it was kept as a "claimed_by" note in the shared trail).
  const who = seamIdentity(c);
  const aid = crypto.randomUUID();
  const by = who && signedIn(who) ? ACTION_REF(aid) : authorOf(c);
  let res;
  try {
    // rw-discover-topics-speed: the shared topics list is cleared once this write has settled, committed or failed (rw-topics-pool-bound)
    res = await topicsWrite(contractDb.tx(async (t) => {
      const r = await lifecycle.suppress(t, id, reasonType, by, {
        door: "DELETE /workbench/sources/:id", reason_type: reasonType, note,
      // rw-cleanup-doors-scope: the answer's blocking and lifecycle are the caller's (no identity = nobody's: fail closed)
      }, { reg: registry, who: who ?? { sub: "", key: "" }, claimOwner: privateEligible(who, privateViewConfig()) ? who!.sub : null });
      if (who && signedIn(who)) await recordAction(t, who, aid, "suppress", { source_id: id, detail: { door: "DELETE /workbench/sources/:id", reason_type: reasonType } });
      return r;
    }));
  } catch (e) {
    if (e instanceof lifecycle.NotFound) return c.json({ error: "not found" }, 404);
    if (e instanceof lifecycle.Conflict) {
      return c.json({ error: `purge refused: ${e.message} (D5)`, lifecycle: e.detail.lifecycle ?? null }, 409);
    }
    throw e;
  }
  await logChange({
    action: `purge (suppressed, reason ${reasonType}; reversible by restore until erased)`,
    detail: `source ${id}`,
  });
  return c.json({
    purged: true,
    lifecycle: res.lifecycle,
    transition: { from: "active", to: res.lifecycle },
    reason_type: reasonType,
    rescored_claims: res.rescored_claims,
    blocking: res.blocking,
  });
});

// Separate router (no :id UUID guard) — the wiki-service POSTs this at compile
// start to commit every dirty working head as ONE revision (P4.7). Mounted at
// /workbench/source-commit in main.ts.
export const sourceCommit = new Hono();
sourceCommit.post("/", async (c) => {
  const res = await repo.commitPending();
  if (res.committed > 0) {
    await logChange({ action: "source revisions committed", detail: `${res.committed} source(s) at compile` });
  }
  return c.json(res);
});
