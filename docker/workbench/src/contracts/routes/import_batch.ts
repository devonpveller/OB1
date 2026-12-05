// Import batches (rwr-import-batch-api, slot 794): POST /workbench/intake/batch (many links), POST /workbench/intake/batch/files (many
// files), GET /workbench/intake/batches and /batches/{id}. The paths sit beside the intake's (the intake router has no batch route, so
// these are answered from here). User-only (middleware/identity.ts USER_ONLY: a service key has no batches); no MCP tool. A batch that
// is not the caller's answers exactly as a missing one: 404 "no such batch". Nothing here fetches: the jobs it makes are run by
// src/batch/runner.ts, which reaches a link through the search gate alone.
import { createRoute, z } from "../deps.ts";
import { ErrorBody, pathParam } from "../schemas/common.ts";
import { ImportBatch, ImportBatchLinks, ImportBatchList, IBX } from "../schemas/import_batch.ts";
import { type ContractApp, type ContractDeps, body, errors, fail, json, op, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { BatchRefused } from "../../batch/service.ts";
import { formOf } from "../../util/multipart.ts";
import type { Context } from "hono";

const P = "/workbench/intake";
const errorContent = (description: string) => ({ content: { "application/json": { schema: ErrorBody } }, description });
const batchErrors = {
  ...errors,
  413: errorContent("a file over the intake's file limit, or the body over its cap"),
  503: errorContent("batches are not configured on this workbench"),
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
    summary: "paste many links at once: they land in your Library only, and you choose who sees them",
    description: "Each non-blank line is checked on its own: a line that is not a link is left out with its reason; a repeat in the paste, or a " +
      "page already imported (shared, in your Library, or in one of your ideas), is skipped with the existing copy linked; every other line " +
      "becomes one import job. who_sees is required: only_me keeps the item in your Library alone; everyone admits it only when it passes " +
      "the same admission gate a research source passes (an item that gate refuses is refused, with the reason on its job). Every link is " +
      "fetched through the search gate and no other way. At most 100 links. 202: the jobs run after the answer; read the batch to follow them.",
    request: { body: body(ImportBatchLinks, IBX.links) },
    responses: { 202: json(ImportBatch, IBX.batch, "the batch and its items"), ...batchErrors },
  }), async (c) => {
    try {
      const b = c.req.valid("json");
      return send(c, ImportBatch, await svc().startLinks(await whoOf(c), b.who_sees, b.text), 202);
    } catch (e) {
      return refused(c, e);
    }
  });

  // many files: a multipart body (who_sees, and every file as a part named `files`). It is documented here and served by a plain route:
  // the body is read ONCE and parsed in a worker (util/multipart.ts formOf: the owner scope has consumed it already), so no validator may
  // read it a second time.
  const filesRoute = {
    method: "post" as const, path: `${P}/batch/files`, operationId: "startImportBatchFiles", tags: ["import-batches"],
    summary: "drop many files at once: each is type-checked on its own, they land in your Library only, and you choose who sees them",
    description: "multipart/form-data: the field who_sees (only_me | everyone, required) and one part named files for each file. A file the intake " +
      "does not take (it takes a PDF or a saved web page) is refused with its reason and does not fail the rest. At most 20 files, 25 MiB each, " +
      "32 MiB in all. The rules of who_sees are the links route's. 202: the jobs run after the answer.",
    request: {
      body: {
        content: {
          "multipart/form-data": {
            schema: z.object({
              who_sees: z.string().openapi({ example: "only_me" }),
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
      return send(c, ImportBatch, await s.startFiles(await whoOf(c), form.fields["who_sees"], files), 202);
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
}
