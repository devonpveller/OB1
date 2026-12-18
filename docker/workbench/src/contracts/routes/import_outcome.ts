// What an import turned into and what it connected to (rwr-import-joinup): GET /workbench/intake/outcomes/jobs/{id} and
// /outcomes/batches/{id}. The person's own, read by the person themselves: another person's job or batch, a job or batch that does not
// exist, and ANY read by an administrator acting as the person, a service or a header-less caller, answer the same one 404 ("no such import").
// User-only (middleware/identity.ts USER_ONLY: a service key has none); no MCP tool. Read-only: it changes nothing and caches nothing.
import { createRoute, z } from "../deps.ts";
import { ErrorBody, pathParam } from "../schemas/common.ts";
import { IOX, ImportBatchOutcome, ImportJobOutcome } from "../schemas/import_outcome.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, send } from "./http.ts";
import { type Identity, identityOf } from "../../middleware/identity.ts";
import { batchOutcome, jobOutcome, NO_SUCH_IMPORT } from "../../outcome/repo.ts";
import type { Context } from "hono";

const P = "/workbench/intake/outcomes";
const errorContent = (description: string) => ({ content: { "application/json": { schema: ErrorBody } }, description });

/** only the person themselves reads their import's outcome: not an administrator acting as them, not another caller on their behalf */
export const readsOwn = (who: Pick<Identity, "sub" | "actor" | "impersonating" | "kind">): boolean =>
  !!who.sub && who.actor === who.sub && !who.impersonating && who.kind !== "service" && who.kind !== "anonymous" && who.kind !== "on-behalf";

const outcomeErrors = {
  ...errors,
  404: errorContent("no such import: it does not exist, or it is not yours, or you are an administrator acting as someone (always the same words)"),
};

export function registerImportOutcome(app: ContractApp, deps: ContractDeps) {
  const gone = (c: Context) => c.json({ error: NO_SUCH_IMPORT }, 404);

  op(app, createRoute({
    method: "get", path: `${P}/jobs/{id}`, operationId: "importJobOutcome", tags: ["import-batches"],
    summary: "what one import turned into and what it connected to, counted from the rows it wrote",
    description: "Passages, claims, topics, names, matches to what you already had, other copies, the quality bar result and what it connected to " +
      "(gaps it speaks to in the target document; for an item kept as Only me, only your own private items). Every number is counted from rows at " +
      "the moment of the read. The person's own: another person's job, a missing one and an administrator acting as you all answer 404.",
    request: { params: z.object({ id: pathParam("id", IOX.job.job_id, "import job id") }) },
    responses: { 200: json(ImportJobOutcome, IOX.job, "the job's outcome"), ...outcomeErrors },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      if (!readsOwn(who)) return gone(c);
      const r = await jobOutcome(deps.db, who.sub, c.req.valid("param").id);
      return r ? send(c, ImportJobOutcome, r) : gone(c);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/batches/{id}`, operationId: "importBatchOutcome", tags: ["import-batches"],
    summary: "what a whole batch turned into: every line's outcome and the totals",
    description: "The totals are the items' own counts added up, never a stored figure. The person's own: another person's batch, a missing one and " +
      "an administrator acting as you all answer 404.",
    request: { params: z.object({ id: pathParam("id", IOX.batch.id, "batch id") }) },
    responses: { 200: json(ImportBatchOutcome, IOX.batch, "the batch's outcome"), ...outcomeErrors },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      if (!readsOwn(who)) return gone(c);
      const r = await batchOutcome(deps.db, who.sub, c.req.valid("param").id);
      return r ? send(c, ImportBatchOutcome, r) : gone(c);
    } catch (e) {
      return fail(c, e);
    }
  });
}
