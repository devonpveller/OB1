// /workbench/documents/changes - proposed changes to a user document (rwr-doc-changes-api). Mounted beside documentsVersionsRouter at the
// same prefix (src/app.ts, before the documents router); the logic is src/documents/changes.ts. WHO the user is comes from the identity
// seam alone; every route acts for that identity on that user's changes. Workbench routes, not contract routes (a user document is never
// a contract page, as the versions routes): no operation is added to the retrieval contract's OpenAPI document. Never an MCP tool.
//
//   POST /changes                {path, title, proposed_text, origin_kind, origin_ref?, origin_class?}   a change from a full proposed text
//   GET  /changes?path=&state=&limit=      the caller's changes (state open | merged | discarded | all; default open) with counts
//   GET  /changes/:id                      one change with its parts, each part's fit, overlaps, and what merging would need
//   POST /changes/:id/decide     {part_id, decision?, comment?}  or  {all: accepted | rejected}         per part, or every undecided part
//   POST /changes/:id/merge                the accepted parts into the CURRENT text as a new version (refused with the reason if any part cannot be placed)
//   POST /changes/:id/discard              close it, kept readable (state discarded)
// A refusal for another user's change is the same 404 bytes as for a missing one.
import { Hono } from "hono";
import type { Context } from "hono";
import { type Identity, identityOf } from "../middleware/identity.ts";
import { DocError, type DocDeps } from "../documents/repo.ts";
import type { RefineryDeps } from "../documents/refinery.ts";
import { createChange, decideParts, discardChange, LIMIT_MAX, listChanges, mergeChange, readChange } from "../documents/changes.ts";
import { versionNumber } from "../documents/versions.ts";
import { jsonOnly } from "./documents_lifecycle.ts";
import { isValidatorMessage } from "../util/public-error.ts";

async function body(c: Context): Promise<Record<string, unknown>> {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === "object" && !Array.isArray(b) ? b as Record<string, unknown> : {};
}
const str = (v: unknown) => (v == null ? "" : String(v));

// Never echoes the caller's input (a path, a title, a text, an id): a refusal says what is wrong with the request's shape or that the
// thing is not there, in the same words for another user's row and for a missing one.
function fail(c: Context, e: unknown) {
  if (e instanceof DocError) return c.json({ error: e.message, ...e.detail }, e.status);
  const msg = String((e as Error)?.message ?? e);
  if (isValidatorMessage(e)) return c.json({ error: msg }, 400);
  console.error("[documents] changes error:", msg.slice(0, 120));
  return c.json({ error: "internal" }, 500);
}

const wrap = (fn: (c: Context, who: Identity) => Promise<Response>) => async (c: Context) => {
  try {
    return await fn(c, await identityOf(c));
  } catch (e) {
    return fail(c, e);
  }
};

export function documentsChangesRouter(rdeps: RefineryDeps) {
  const deps: DocDeps = { db: rdeps.db, reg: rdeps.reg };
  const r = new Hono();

  r.post("/changes", jsonOnly, wrap(async (c, who) => {
    const b = await body(c);
    return c.json(
      await createChange(deps, {
        path: b.path, title: b.title, proposed_text: b.proposed_text, origin_kind: b.origin_kind, origin_ref: b.origin_ref, origin_class: b.origin_class,
      }, who),
      201,
    );
  }));

  r.get("/changes", wrap(async (c, who) => {
    const limitQ = c.req.query("limit");
    const limit = limitQ == null ? undefined : versionNumber(limitQ, "limit");
    if (limit != null && limit > LIMIT_MAX) throw new DocError(`limit is at most ${LIMIT_MAX}`, 400);
    const path = c.req.query("path");
    return c.json(await listChanges(deps, who, { path: path ? str(path) : undefined, state: c.req.query("state") ?? undefined, limit }));
  }));

  r.get("/changes/:id", wrap(async (c, who) => c.json(await readChange(deps, who, str(c.req.param("id"))))));

  r.post("/changes/:id/decide", jsonOnly, wrap(async (c, who) => {
    const b = await body(c);
    return c.json(await decideParts(deps, who, str(c.req.param("id")), { part_id: b.part_id, decision: b.decision, comment: b.comment, all: b.all }));
  }));

  r.post("/changes/:id/merge", wrap(async (c, who) => c.json(await mergeChange(deps, who, str(c.req.param("id"))))));

  r.post("/changes/:id/discard", wrap(async (c, who) => c.json(await discardChange(deps, who, str(c.req.param("id"))))));

  return r;
}
