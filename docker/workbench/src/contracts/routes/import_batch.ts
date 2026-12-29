// Import batches (rwr-import-batch-api, slot 794): POST /workbench/intake/batch (many links), POST /workbench/intake/batch/files (many
// files), GET /workbench/intake/batches and /batches/{id}. The paths sit beside the intake's (the intake router has no batch route, so
// these are answered from here). User-only (middleware/identity.ts USER_ONLY: a service key has no batches); no MCP tool. A batch that
// is not the caller's answers exactly as a missing one: 404 "no such batch". Nothing here fetches: the jobs it makes are run by
// src/batch/runner.ts, which reaches a link through the search gate alone.
import { createRoute, z } from "../deps.ts";
import { ErrorBody, pathParam } from "../schemas/common.ts";
import { ImportBatch, ImportBatchCheck, ImportBatchItem, ImportBatchLinks, ImportBatchList, ImportBatchRescore, IBX } from "../schemas/import_batch.ts";
import { type ContractApp, type ContractDeps, body, errors, fail, json, op, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { BatchRefused } from "../../batch/service.ts";
import { formOf } from "../../util/multipart.ts";
import type { Context } from "hono";

const P = "/workbench/intake";
const errorContent = (description: string) => ({ content: { "application/json": { schema: ErrorBody } }, description });
const batchErrors = {
  ...errors,
  403: errorContent("an administrator acting as the uploader (a request is answered by the person who added the file)"),
  409: errorContent("nothing to do on this item: it cannot be re-judged (not a file kept as Only me, already promoted, or no re-judgements left), or no request waits for an answer, or it cannot be shared (always the same words)"),
  413: errorContent("a file over the intake's file limit, or the body over its cap"),
  422: errorContent("the request could not be processed (a flagged reason or file is answered 200, kept after checks)"),
  503: errorContent("batches are not configured on this workbench"),
};
const itemParam = {
  params: z.object({
    id: pathParam("id", IBX.batch.id, "batch id"),
    position: z.coerce.number().int().min(1).openapi({ param: { name: "position", in: "path", example: 1 }, example: 1, description: "the item's number in the batch, from 1" }),
  }),
};
const idParam = { params: z.object({ id: pathParam("id", IBX.batch.id, "batch id") }) };

function refused(c: Context, e: unknown) {
  if (e instanceof BatchRefused) return c.json({ error: e.message }, e.status);
  return fail(c, e);
}
const whoOf = async (c: Context) => {
  const who = await identityOf(c);
  return { sub: who.sub, actor: who.actor, name: who.name };
};

export function registerImportBatch(app: ContractApp, deps: ContractDeps) {
  const svc = () => {
    if (!deps.importBatch) throw new BatchRefused(503, "batches are not configured on this workbench");
    return deps.importBatch;
  };

  op(app, createRoute({
    method: "post", path: `${P}/batch`, operationId: "startImportBatch", tags: ["import-batches"],
    summary: "paste many links at once: you choose who sees them, and whether they land in the library, a document or an idea of yours",
    description: "Each non-blank line is checked on its own: a line that is not a link is left out with its reason; a repeat in the paste, or a " +
      "page already imported (shared, in your Library, or in one of your ideas), is skipped with the existing copy linked; every other line " +
      "becomes one import job. who_sees is required: only_me keeps the item in your Library alone; everyone admits it only when it passes " +
      "the same admission gate a research source passes (an item that gate refuses is refused, with the reason on its job). Every link is " +
      "fetched through the search gate, except those kept for you alone in a document or an idea, which are fetched as a single add is. " +
      "refinery_id or path (one of them, optional) names an idea or a document of yours: the item is a source there too, whoever sees it; an " +
      "item for everyone that does not pass is then kept there for you alone, and only a page that is already a source there is skipped. " +
      "At most 100 links. 202: the jobs run after the answer; read the batch to follow them.",
    request: { body: body(ImportBatchLinks, IBX.links) },
    responses: { 202: json(ImportBatch, IBX.batch, "the batch and its items"), ...batchErrors },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      return send(c, ImportBatch, await svc().startLinks(await whoOf(c), b.who_sees, b.text, b, b.skip_known), 202);
    } catch (e) {
      return refused(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${P}/batch/check`, operationId: "checkImportBatchLinks", tags: ["import-batches"],
    summary: "look at a paste before it is imported: what would become of each line, and which pages are there already",
    description: "The same body as the import and the same rules. Nothing is fetched, written or remembered. It answers from the shared library and " +
      "from your own items; a page that only another person keeps is answered like one that nobody has.",
    request: { body: body(ImportBatchLinks, IBX.links) },
    responses: { 200: json(ImportBatchCheck, IBX.check, "each line"), ...batchErrors },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      return send(c, ImportBatchCheck, await svc().checkLinks(await whoOf(c), b.who_sees, b.text, b, b.skip_known));
    } catch (e) {
      return refused(c, e);
    }
  });

  // many files: a multipart body (who_sees, and every file as a part named `files`). It is documented here and served by a plain route:
  // the body is read ONCE and parsed in a worker (util/multipart.ts formOf: the owner scope has consumed it already), so no validator may
  // read it a second time.
  const filesRoute = {
    method: "post" as const, path: `${P}/batch/files`, operationId: "startImportBatchFiles", tags: ["import-batches"],
    summary: "drop many files at once: each is type-checked on its own, and you choose who sees them and where they land",
    description: "multipart/form-data: the field who_sees (only_me | everyone, required) and one part named files for each file. A file the intake " +
      "does not take (it takes a PDF or a saved web page) is refused with its reason and does not fail the rest. At most 20 files, 25 MiB each, " +
      "32 MiB in all. The rules of who_sees, refinery_id and path are the links route's. 202: the jobs run after the answer.",
    request: {
      body: {
        content: {
          "multipart/form-data": {
            schema: z.object({
              who_sees: z.string().openapi({ example: "only_me" }),
              refinery_id: z.string().optional().openapi({ example: IBX.idea, description: "an idea of yours the files land in (or path, or neither)" }),
              path: z.string().optional().openapi({ description: "a document of yours the files land in" }),
              files: z.array(z.string().openapi({ format: "binary" })),
            }),
          },
        },
        required: true,
      },
    },
    responses: { 202: json(ImportBatch, { ...IBX.batch, kind: "files" }, "the batch and its items"), ...batchErrors },
  };
  app.openAPIRegistry.registerPath(filesRoute);
  app.post(filesRoute.path, async (c) => {
    try {
      const s = svc();
      const form = await formOf(c.req.raw);
      const files = form.files.map((f) => ({ name: f.name, bytes: f.bytes as Uint8Array }));
      return send(c, ImportBatch, await s.startFiles(await whoOf(c), form.fields["who_sees"], files, { refinery_id: form.fields["refinery_id"], path: form.fields["path"] }), 202);
    } catch (e) {
      return refused(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/batches`, operationId: "listImportBatches", tags: ["import-batches"],
    summary: "the caller's own batches, newest first, each with its totals",
    description: "Never another person's: not listed, not counted.",
    responses: { 200: json(ImportBatchList, IBX.list, "the caller's batches"), ...batchErrors },
  }), async (c) => {
    try {
      return send(c, ImportBatchList, await svc().list(await whoOf(c)));
    } catch (e) {
      return refused(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/batches/{id}`, operationId: "importBatch", tags: ["import-batches"],
    summary: "one batch: every item with its job, where it landed, and the totals",
    description: "The owner's alone. Another person's batch answers exactly as a missing one.",
    request: idParam,
    responses: { 200: json(ImportBatch, IBX.batch, "the batch"), ...batchErrors },
  }), async (c) => {
    try {
      return send(c, ImportBatch, await svc().get(await whoOf(c), c.req.valid("param").id));
    } catch (e) {
      return refused(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${P}/batches/{id}/items/{position}/rescore`, operationId: "rescoreImportBatchItem", tags: ["import-batches"],
    summary: "say why a file kept as Only me deserves more: the scorer re-judges it with your reason in hand",
    description: "Only for a file you added to Everyone that scored under the floor and was kept as Only me. The scorer re-judges the file against its own " +
      "content with your reason in hand (for example: it is the manufacturer's operations manual, a primary source and not claims). Your reason " +
      "alone raises nothing, and who you are raises nothing: only what the file's text bears out moves the score. At or above the floor, with a " +
      "clean screen and no other person's text matching, the file is moved to the shared library; otherwise it stays yours with the new score and " +
      "its factors. At most 3 re-judgements for an item. The owner's alone: another person's batch or item answers exactly as a missing one.",
    request: { ...itemParam, body: body(ImportBatchRescore, IBX.rescore) },
    responses: { 200: json(ImportBatchItem, IBX.rescored, "the item with its new decision"), ...batchErrors },
  }), async (c) => {
    try {
      const p = c.req.valid("param");
      return send(c, ImportBatchItem, await svc().rescore(await whoOf(c), p.id, p.position, c.req.valid("json").reason));
    } catch (e) {
      return refused(c, e);
    }
  });

  // rw-import-admin-override (slot 806): the uploader's answer to an administrator's request to share a kept-private file. The request itself is
  // made at POST /workbench/auth/import-override (admins only, audited, not part of this contract: it is an identity door). The pending request,
  // with what would be shared, is on the item (override_request) for the uploader alone.
  for (const answer of ["accept", "decline"] as const) {
    op(app, createRoute({
      method: "post", path: `${P}/batches/{id}/items/{position}/override/${answer}`, operationId: `${answer}ImportBatchOverride`, tags: ["import-batches"],
      summary: answer === "accept"
        ? "accept an administrator's request: the file is shared with Everyone (this one item, nothing else)"
        : "decline an administrator's request: the file stays Only me",
      description: answer === "accept"
        ? "Only the person who added the file can answer, and only while a request waits on the item (override_request). The safety screen and the " +
          "cross-owner match are checked again now; a file that fails either, or that cannot be shared for any other reason, is refused with one answer (409, the " +
          "same words), so nothing tells why. The score and the floor are not consulted and not changed. The item lands in the shared library with " +
          "reason code override. An administrator acting as you cannot accept (403). Another person's batch answers exactly as a missing one (404)."
        : "Only the person who added the file can answer, and only while a request waits. The file stays Only me, nothing else changes, and the " +
          "answer is recorded. An administrator may ask once more after a decline (at most 2 requests for an item). Another person's batch answers " +
          "exactly as a missing one (404).",
      request: itemParam,
      responses: { 200: json(ImportBatchItem, answer === "accept" ? IBX.accepted : IBX.rescored, answer === "accept" ? "the item, now shared" : "the item, still Only me"), ...batchErrors },
    }), async (c) => {
      try {
        const p = c.req.valid("param");
        return send(c, ImportBatchItem, await svc().answerOverride(await whoOf(c), p.id, p.position, answer));
      } catch (e) {
        return refused(c, e);
      }
    });
  }
}
