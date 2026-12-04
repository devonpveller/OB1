// Data export (research-workbench redesign, rwr-data-export): a person asks for everything that is theirs as a zip. Per user:
// whose export it is comes from the identity seam, no request body has a user field and an unknown field is refused (strict
// schemas). Which data (scope) and what it is made of (format) are the data_export_scopes / data_export_formats registries,
// never a closed list here. A job holds NO content: the zip is served by its own route, to its owner alone.
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { Iso, uuid } from "./common.ts";

const ID = "5b0e0000-0000-4000-8000-000000000001";

export const DataExportJob = z.object({
  id: uuid(ID, "export id"),
  scope: registryValue(REGISTRY.dataExportScopes, "all"),
  format: registryValue(REGISTRY.dataExportFormats, "markdown_json"),
  state: z.string().openapi({ example: "ready", description: "queued | running | ready | failed | expired; only a ready export has a file" }),
  created_at: Iso,
  ready_at: Iso.nullable(),
  expires_at: Iso.nullable().openapi({ description: "when the file is deleted; null until it is ready" }),
  size_bytes: z.number().nullable(),
  entries: z.number().int().nullable().openapi({ description: "how many files the zip holds" }),
  problem: z.string().nullable().openapi({ description: "why a failed export failed, in the workbench's own words; null otherwise" }),
}).openapi("DataExportJob");

export const DataExportList = z.object({
  exports: z.array(DataExportJob),
  total: z.number().int().openapi({ description: "the caller's own exports, not only this page" }),
}).openapi("DataExportList");

export const DataExportCreate = z.object({
  scope: registryValue(REGISTRY.dataExportScopes, "all"),
  format: registryValue(REGISTRY.dataExportFormats, "markdown_json"),
}).strict().openapi("DataExportCreate");

const T = "2026-12-04T12:00:00.000Z";
export const DXX = {
  job: { id: ID, scope: "all", format: "markdown_json", state: "ready", created_at: T, ready_at: T, expires_at: "2026-12-11T12:00:00.000Z", size_bytes: 2048, entries: 14, problem: null },
  queued: { id: ID, scope: "all", format: "markdown_json", state: "queued", created_at: T, ready_at: null, expires_at: null, size_bytes: null, entries: null, problem: null },
  list: { exports: [] as unknown[], total: 1 },
  create: { scope: "all", format: "markdown_json" },
};
DXX.list.exports.push(DXX.job);
