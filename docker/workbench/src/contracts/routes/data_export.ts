// Data export (research-workbench redesign, rwr-data-export): ask for, list, read and download the caller's own exports.
// Every call acts as the identity seam's subject (identityOf); the bodies have no user field. A person reads only their own;
// another person's export by id, and its file, is not found, exactly as a missing one is (the same 404 body), an admin who is
// not the owner included: the zip is the owner's alone. No operation is an MCP tool: an export is one person's own data.
import { createRoute, z } from "../deps.ts";
import { DataExportCreate, DataExportJob, DataExportList, DXX } from "../schemas/data_export.ts";
import { ErrorBody, limit, pathParam } from "../schemas/common.ts";
import { parseLimit as lim } from "../logic/scope.ts";
import { body, type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { createJob, fileOf, getJob, listJobs } from "../../data_export/jobs.ts";

const T = ["data export (everything that is mine, as a zip)"];
const P = `${PREFIX}/data-exports`;
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_SUCH_EXPORT = { error: "no such export" };
// An export holds a person's private text, so only the person themselves reads or makes one: an admin acting as them (impersonating)
// or a caller acting on their behalf gets what anyone who is not the owner gets (decision D2: act-as never reads private material).
const ownSelf = (who: { sub: string; actor: string; impersonating?: unknown }) => who.actor === who.sub && !who.impersonating;

const zipBody = (description: string) => ({
  content: { "application/zip": { schema: z.string().openapi({ format: "binary" }), example: "PK" } },
  description,
});

export function registerDataExport(app: ContractApp, deps: ContractDeps) {
  const ex = () => ({ db: deps.db, registry: deps.registry, exportDocuments: deps.exportDocuments, log: deps.log });

  op(app, createRoute({
    method: "get", path: P, operationId: "dataExportList", tags: T,
    summary: "the caller's own exports, newest first, with how long each file stays",
    description: "`total` is the caller's own, never a shared count. A file is deleted when it expires; the line stays, as expired.",
    request: { query: z.object({ limit: limit(50, 200) }) },
    responses: { 200: json(DataExportList, DXX.list, "the caller's exports"), ...errors },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      if (!ownSelf(who)) return send(c, DataExportList, { exports: [], total: 0 });
      return send(c, DataExportList, await listJobs(deps.db, who, lim(c.req.valid("query").limit, 50, 200)));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: P, operationId: "dataExportCreate", tags: T,
    summary: "ask for an export of the caller's own data; it is made in the background and a notification says when it is ready",
    description: "scope and format are keys of registries; anything else is refused (422). One export at a time per person (409 while one is " +
      "being made). Only the person themselves can ask: an admin acting as them is refused (403). The export holds the caller's own data and the shared knowledge they are entitled to, never another person's.",
    request: { body: body(DataExportCreate, DXX.create) },
    responses: {
      202: json(DataExportJob, DXX.queued, "the export, queued for the caller"),
      403: { content: { "application/json": { schema: ErrorBody } }, description: "an admin acting as a person, or a caller on their behalf: an export is made by the person it is for" },
      ...errors,
    },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      if (!ownSelf(who)) return c.json({ error: "an export is made by the person it is for" }, 403);
      return send(c, DataExportJob, await createJob(ex(), who, c.req.valid("json")), 202);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/{id}`, operationId: "dataExportGet", tags: T,
    summary: "one of the caller's own exports; another person's is not found",
    request: { params: z.object({ id: pathParam("id", DXX.job.id, "export id") }) },
    responses: { 200: json(DataExportJob, DXX.job, "the export"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      const r = UUIDISH.test(id) && ownSelf(who) ? await getJob(deps.db, who, id) : null;
      return r ? send(c, DataExportJob, r) : c.json(NO_SUCH_EXPORT, 404);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/{id}/file`, operationId: "dataExportFile", tags: T,
    summary: "the zip of one of the caller's own ready exports",
    description: "Only the owner can download it. Another person's export (an admin who is not the owner included), an id that is nothing, " +
      "an export that is not ready and one that has expired are the same 404, with no file bytes. Cache-Control is always `private, no-store`.",
    request: { params: z.object({ id: pathParam("id", DXX.job.id, "export id") }) },
    responses: { 200: zipBody("the zip"), 404: errors[404], 500: errors[500] },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const who = await identityOf(c);
      const f = UUIDISH.test(id) && ownSelf(who) ? await fileOf(deps.db, who, id) : null;
      if (!f) return c.json(NO_SUCH_EXPORT, 404);
      return new Response(f.bytes, {
        status: 200,
        headers: {
          "content-type": "application/zip", "content-length": String(f.bytes.length), "cache-control": "private, no-store",
          "x-content-type-options": "nosniff", "content-disposition": `attachment; filename="my-data-${id.slice(0, 8)}.zip"`,
        },
      });
    } catch (e) {
      return fail(c, e);
    }
  });
}
