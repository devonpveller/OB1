// D5: dependence, suppress, sever, erase, tombstones and the admission gate.
import { createRoute, z } from "../deps.ts";
import * as lc from "../repo/lifecycle.ts";
import * as src from "../repo/sources.ts";
import {
  AdmissionDecision, AdmissionRequest, Dependence, EraseRequest, EraseResult, LiftRequest, SeverRequest, SeverResult,
  SuppressRequest, SuppressResult, Tombstone,
} from "../schemas/sources.ts";
import { metadataFilter, pathParam } from "../schemas/common.ts";
import { parseMetadataFilter } from "../logic/scope.ts";
import { FX } from "../schemas/fixtures.ts";
import { EX } from "../schemas/examples.ts";
import { body, type ContractApp, type ContractDeps, errors, op, fail, json, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { claimOwnerOf } from "./claim_owner.ts";
import { mayLiftTombstone } from "../logic/lift.ts";
import { reduceTombstone, seesHiddenSources } from "../logic/hidden.ts";
import { ACTION_REF, recordAction, signedIn } from "../repo/actions.ts";
import { maySourceAct } from "../repo/source_authority.ts";
import { afterTopicsChange, topicsChanged } from "../logic/topics_cache.ts";

const T = ["source lifecycle (D5)"];
const idParam = (example: string) => z.object({ id: pathParam("id", example, "source id") });

// rw-hidden-source-reads: a tombstone handed back to a non-admin (an erase, a lift) names no title or link
function hideTomb<R extends { tombstone: { title?: unknown; url?: unknown } }>(who: unknown, r: R): R {
  return seesHiddenSources(who) ? r : { ...r, tombstone: reduceTombstone(r.tombstone) };
}

export function registerLifecycle(app: ContractApp, deps: ContractDeps) {
  const claimOwner = claimOwnerOf(deps);
  op(app, createRoute({
    method: "get", path: `${PREFIX}/sources/{id}/dependence`, operationId: "dependence", tags: T,
    summary: "dependence(id) - every connection of a source, counted and listed", "x-mcp-tool": "contract_dependence",
    description: "Under metadata_filter (the cloud door forces {\"share\":\"cloud\"}) a source outside the filter " +
      "is not found, and only in-scope connections are listed: the source's own chunks and trail events, claims " +
      "and citing or lead sources whose metadata contains the filter; pages, entities, sessions and user documents " +
      "carry no metadata and are left out, and erase_allowed is false (rw-p0-contract2).",
    request: { params: idParam(FX.sourceSuppressed), query: z.object({ metadata_filter: metadataFilter }) },
    responses: { 200: json(Dependence, EX.dependence, "connections by kind; blocking ones gate erasure"), ...errors },
  }), async (c) => {
    try {
      const f = parseMetadataFilter(c.req.valid("query").metadata_filter);
      const d = await lc.dependence(deps.db, deps.registry, c.req.valid("param").id, f, await identityOf(c), claimOwner(c));
      if (d.lifecycle === null) {
        return c.json({ error: f ? "not found in scope" : "no source or held source with this id" }, 404);
      }
      return send(c, Dependence, d);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${PREFIX}/sources/{id}/suppress`, operationId: "suppress", tags: T,
    summary: "stage 1: suppress - excluded from every consumer, viewable with its reason",
    request: { params: idParam(FX.sourceToSuppress), body: body(SuppressRequest, EX.suppressRequest) },
    responses: { 200: json(SuppressResult, EX.suppress, "suppressed"), ...errors },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      if (!(await maySourceAct(deps.db, who, id, "hide"))) throw new lc.NotFound("source not found"); // D3: a source another user owns
      // rw-p8a2-cleanup round 3b: a signed-in caller is named in the shared rows (retracted_by, the context's
      // suppressed_by, the trail actor) only by a private action ref - never its subject, never a body `by`
      // (not signed in - the single-user default or a service: authorOf's answer would be null; a body `by` is kept)
      const view = { reg: deps.registry, who, claimOwner: claimOwner(c) };
      // rw-discover-topics-speed: the shared topics list is cleared once this write has returned (committed)
      if (!signedIn(who)) return send(c, SuppressResult, afterTopicsChange(await lc.suppress(deps.db, id, b.reason, b.by ?? null, {}, view)));
      return send(c, SuppressResult, afterTopicsChange(await deps.db.tx(async (t) => {
        const aid = crypto.randomUUID();
        const r = await lc.suppress(t, id, b.reason, ACTION_REF(aid), {}, view);
        await recordAction(t, who, aid, "suppress", { source_id: id, detail: { door: "contract" } });
        return r;
      })));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${PREFIX}/sources/{id}/sever`, operationId: "sever", tags: T,
    summary: "stage 2: sever(id, connection) - remove one connection (or all severable), re-score, mark pages pending-compile",
    request: { params: idParam(FX.sourceToSever), body: body(SeverRequest, EX.severRequest) },
    responses: { 200: json(SeverResult, EX.sever, "severed"), ...errors },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      if (!b.all && !(b.kind && b.ref)) return c.json({ error: "give {kind, ref} or {all: true}" }, 400);
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      if (!(await maySourceAct(deps.db, who, id, "sever"))) throw new lc.NotFound("source not found"); // D3
      // round 3b: the trail actor of a signed-in caller's severance is a private action ref
      // rw-discover-topics-speed: the shared topics list is cleared once this write has returned (committed)
      if (!signedIn(who)) return send(c, SeverResult, afterTopicsChange(await lc.sever(deps.db, deps.registry, id, { ...b, by: b.by ?? undefined }, { who, claimOwner: claimOwner(c) })));
      return send(c, SeverResult, afterTopicsChange(await deps.db.tx(async (t) => {
        const aid = crypto.randomUUID();
        const r = await lc.sever(t, deps.registry, id, { ...b, by: ACTION_REF(aid) }, { who, claimOwner: claimOwner(c) });
        await recordAction(t, who, aid, "sever", { source_id: id, detail: { door: "contract", all: !!b.all, severed: r.severed.length } });
        return r;
      })));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${PREFIX}/sources/{id}/erase`, operationId: "erase", tags: T,
    summary: "stage 4: erase - refused unless unlinked with zero dependence; leaves a named tombstone",
    request: { params: idParam(FX.sourceUnlinked), body: body(EraseRequest, EX.eraseRequest) },
    responses: {
      200: json(EraseResult, EX.erase, "erased; the tombstone"),
      403: json(z.object({ error: z.string() }), { error: "only a service or an admin may record an eraser other than a user" }, "an automation / fixture eraser from a caller that is neither a service nor an admin"),
      ...errors,
    },
  }), async (c) => {
    try {
      // a user's erasure records its eraser for the lift rule - round 3b: as a private action ref (the
      // cleanup_actions row maps it to the identity seam's subject), never the subject and never the body's user
      const b = c.req.valid("json");
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      if (!(await maySourceAct(deps.db, who, id, "erase"))) throw new lc.NotFound("source not found"); // D3
      if (b.eraser.kind !== "user") {
        // rw-p8a2-cleanup2 (review M1): an eraser other than a user (an automation with its run id, a fixture) is a
        // service's or an admin's to declare - from anyone else it would be an erasure with no private record that
        // only an admin may lift and that readmits itself (D5 item 7)
        if (who.kind !== "service" && !who.admin) throw new lc.Forbidden("only a service or an admin may record an eraser other than a user");
        return send(c, EraseResult, hideTomb(who, afterTopicsChange(await lc.erase(deps.db, deps.registry, id, b, { who, claimOwner: claimOwner(c) })))); // rw-discover-topics-speed: the shared topics list is cleared once this write has returned (committed)
      }
      // rw-discover-topics-speed: the shared topics list is cleared once this write has returned (committed)
      return send(c, EraseResult, hideTomb(who, afterTopicsChange(await deps.db.tx(async (t) => {
        const aid = crypto.randomUUID();
        const r = await lc.erase(t, deps.registry, id, { ...b, eraser: { kind: "user", user: ACTION_REF(aid) } }, { who, claimOwner: claimOwner(c) });
        await recordAction(t, who, aid, "erase", { reason_type: b.reason_type, source_id: id, tombstone_id: r.tombstone.id, detail: { door: "contract" } });
        return r;
      }))));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/tombstones/{id}`, operationId: "tombstone", tags: T,
    summary: "a tombstone with every reopen attempt", "x-mcp-tool": "contract_tombstone",
    description: "Under metadata_filter only a tombstone whose erased source's metadata (snapshotted at erase " +
      "time) contains the filter resolves; any other is not found (rw-p0-contract2).",
    request: {
      params: z.object({ id: pathParam("id", FX.tombstoneAutomation, "tombstone id") }),
      query: z.object({ metadata_filter: metadataFilter }),
    },
    responses: { 200: json(Tombstone, EX.tombstone, "the tombstone"), ...errors },
  }), async (c) => {
    try {
      const f = parseMetadataFilter(c.req.valid("query").metadata_filter);
      const who = await identityOf(c);
      // rw-cleanup-doors-scope: the attempts another person's research run made are not the caller's to read (dropped inside the read, before any filter redaction)
      const t = await src.tombstoneById(deps.db, c.req.valid("param").id, f, who);
      if (!t) return c.json({ error: f ? "not found in scope" : "no tombstone with this id" }, 404);
      // round 3: whether THIS caller may lift it (the one rule, logic/lift.ts)
      // round 3b: answered for the viewer from the eraser ref's private record
      const facts = await lc.liftFacts(deps.db, t, who);
      // rw-hidden-source-reads: a non-admin reads an erased source's tombstone without its title and link
      const out = seesHiddenSources(who) ? src.tombstoneOut(t) : reduceTombstone(src.tombstoneOut(t));
      return send(c, Tombstone, { ...out, may_lift: mayLiftTombstone(facts, who), erased_by_you: t.eraser_kind === "user" && facts.erased_by_caller });
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${PREFIX}/tombstones/{id}/lift`, operationId: "liftTombstone", tags: T,
    summary: "lift a tombstone: its URL may be intaken again - only the user who erased it, or an admin",
    description: "Operator decision 2026-11-02 (rw-p8a1-core round 3): the caller must be the user who erased it (the " +
      "identity seam's subject the erase recorded) or an admin; anyone else gets 403. The actor recorded as lifted_by is " +
      "the identity seam's; the request's `by` is ignored. The rule: mayLiftTombstone (logic/lift.ts), via liftTombstoneAs.",
    request: { params: z.object({ id: pathParam("id", FX.tombstoneToLift, "tombstone id") }), body: body(LiftRequest, EX.liftRequest) },
    responses: {
      200: json(Tombstone, EX.lifted, "the lifted tombstone"),
      403: json(z.object({ error: z.string() }), { error: "only the user who erased this tombstone, or an admin, may lift it" }, "not the eraser, not an admin"),
      ...errors,
    },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      const who = await identityOf(c);
      const tid = c.req.valid("param").id;
      // round 3b: the lifter (lifted_by, the trail actor) is a private action ref; its row is recorded only when this
      // call is what lifted it (a repeat lift stays 200 here and records nothing)
      const lifted = await deps.db.tx(async (t) => {
        const aid = crypto.randomUUID();
        const tb = await lc.liftTombstoneAs(t, tid, who, ACTION_REF(aid), b.note ?? null);
        if (tb.lifted_by === ACTION_REF(aid)) await recordAction(t, who, aid, "lift", { tombstone_id: tid, detail: { door: "contract" } });
        return tb;
      });
      topicsChanged(); // rw-discover-topics-speed: the shared topics list is cleared once this write has returned (committed)
      return send(c, Tombstone, seesHiddenSources(who) ? lifted : reduceTombstone(lifted));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${PREFIX}/admission`, operationId: "admission", tags: T,
    summary: "the admission gate: a door asks before it intakes, watches, follows or uses a URL",
    description: "A tombstoned URL is refused unless lifted; otherwise its reason type is the reopen path and its " +
      "eraser the gate (D5 items 6-7). Every attempt is recorded on the tombstone. Independently of this call, a " +
      "BEFORE INSERT trigger on sources refuses a tombstoned URL at every door (SQLSTATE OBT01).",
    request: { body: body(AdmissionRequest, EX.admissionRequest) },
    responses: { 200: json(AdmissionDecision, EX.admission, "the decision"), ...errors },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      const d = await lc.admission(deps.db, deps.registry, deps.scorer, c.req.valid("json"), who); // T7: the identity scopes the attempts
      // rw-hidden-source-reads: the erased source's title and link are an admin's to read (applied after T7's scoped answer)
      return send(c, AdmissionDecision, d.tombstone && !seesHiddenSources(who) ? { ...d, tombstone: reduceTombstone(d.tombstone) } : d);
    } catch (e) {
      return fail(c, e);
    }
  });
}
