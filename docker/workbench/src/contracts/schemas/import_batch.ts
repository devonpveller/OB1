// Import batches (rwr-import-batch-api, slot 794): many links or many files added at once, landing in the person's Library only,
// with an explicit "who sees it". Every batch is the identity seam's subject's; no request has a user field. Kinds and outcomes
// are open strings, never closed lists (the contract's registry rule).
import { z } from "../deps.ts";
import { Iso, uuid } from "./common.ts";
import { FX } from "./fixtures.ts";

export const ImportBatchLinks = z.object({
  text: z.string().min(1).max(500_000).openapi({
    example: "https://example.org/a\nnot a link\nhttps://example.org/b",
    description: "the pasted block: one link to a line (http or https). A blank line is nothing; a line that is not a link is left out with its reason; " +
      "a repeat in the paste, or a page already imported, is skipped with the existing copy linked. At most 100 links.",
  }),
  who_sees: z.string().openapi({
    example: "only_me",
    description: "who sees what lands, asked every time and never defaulted: only_me (held private, in your Library alone) or everyone " +
      "(admitted only if it passes the same admission gate a research source passes; an item that gate refuses is refused here)",
  }),
}).openapi("ImportBatchLinks");

const Existing = z.object({
  kind: z.string().openapi({ example: "shared", description: "shared (a page in the shared library) | own (your Library) | held (in one of your ideas) | batch_item (an earlier line of this paste)" }),
  id: z.string().openapi({ example: FX.sourceActive }),
}).openapi("ImportBatchExisting");

const ItemJob = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000b1", "the import job (kind add in /workbench/intake/jobs)"),
  status: z.string().openapi({ example: "queued", description: "the job's state; a failed one says why in error" }),
  error: z.string().nullable().openapi({ description: "why it failed or was refused (a fixed text, or the search gate's or the admission gate's own reason)" }),
}).openapi("ImportBatchItemJob");

export const ImportBatchItem = z.object({
  position: z.number().int().openapi({ example: 1, description: "the line (or file) number, from 1, blank lines not counted" }),
  input: z.string().openapi({ example: "https://example.org/a", description: "the line as pasted, or the file's name (the owner's alone)" }),
  outcome: z.string().openapi({ example: "job", description: "job (one import job made) | left_out (not a link, or a file the intake does not take) | skipped (a repeat or already imported)" }),
  reason: z.string().nullable().openapi({ description: "why it was left out or skipped" }),
  job: ItemJob.nullable(),
  existing: Existing.nullable().openapi({ description: "for a skipped item, the copy that already exists" }),
  landed: z.object({
    kind: z.string().openapi({ example: "own_private", description: "shared (the shared library) | own_private (your Library only)" }),
    id: z.string().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000c1" }),
  }).nullable().openapi({ description: "where a finished job landed" }),
}).openapi("ImportBatchItem");

export const ImportBatchTotals = z.object({
  lines: z.number().int().openapi({ example: 7, description: "non-blank lines (or files) in the batch" }),
  jobs: z.number().int().openapi({ example: 5, description: "import jobs made" }),
  left_out: z.number().int().openapi({ example: 1 }),
  skipped: z.number().int().openapi({ example: 1 }),
  queued: z.number().int(),
  running: z.number().int(),
  landed: z.number().int(),
  failed: z.number().int().openapi({ description: "failed or refused (the item's job says why)" }),
  cancelled: z.number().int(),
}).openapi("ImportBatchTotals");

export const ImportBatchSummary = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000a1", "batch id"),
  kind: z.string().openapi({ example: "links", description: "links | files" }),
  who_sees: z.string().openapi({ example: "only_me", description: "only_me | everyone" }),
  created_at: Iso,
  totals: ImportBatchTotals,
}).openapi("ImportBatchSummary");

// written out, not extended from the summary: an extended registered schema is emitted as allOf, which the contract forbids
export const ImportBatch = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000a1", "batch id"),
  kind: z.string().openapi({ example: "links", description: "links | files" }),
  who_sees: z.string().openapi({ example: "only_me", description: "only_me | everyone" }),
  created_at: Iso,
  totals: ImportBatchTotals,
  items: z.array(ImportBatchItem).openapi({ description: "every line or file, in order" }),
}).openapi("ImportBatch");

export const ImportBatchList = z.object({
  batches: z.array(ImportBatchSummary).openapi({ description: "the caller's own batches, newest first" }),
}).openapi("ImportBatchList");

const at = FX.at;
const totals = { lines: 3, jobs: 2, left_out: 1, skipped: 0, queued: 2, running: 0, landed: 0, failed: 0, cancelled: 0 };
const batch = {
  id: "5e1d0c00-0000-4000-8000-0000000000a1", kind: "links", who_sees: "only_me", created_at: at, totals,
  items: [
    { position: 1, input: "https://example.org/a", outcome: "job", reason: null, job: { id: "5e1d0c00-0000-4000-8000-0000000000b1", status: "queued", error: null }, existing: null, landed: null },
    { position: 2, input: "not a link", outcome: "left_out", reason: "not a web link: a link starts with http:// or https://", job: null, existing: null, landed: null },
    { position: 3, input: "https://example.org/b", outcome: "job", reason: null, job: { id: "5e1d0c00-0000-4000-8000-0000000000b2", status: "queued", error: null }, existing: null, landed: null },
  ],
};
export const IBX = {
  links: { text: "https://example.org/a\nnot a link\nhttps://example.org/b", who_sees: "only_me" },
  batch,
  list: { batches: [{ id: batch.id, kind: batch.kind, who_sees: batch.who_sees, created_at: at, totals }] },
};
