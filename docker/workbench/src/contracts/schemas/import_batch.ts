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
  refinery_id: z.string().optional().openapi({ example: FX.idea, description: "optional: an idea of yours the items land in. With neither this nor path they land in the library." }),
  path: z.string().optional().openapi({ description: "optional: a document of yours the items land in (not together with refinery_id)" }),
  skip_known: z.boolean().optional().openapi({
    example: true,
    description: "optional, true when it is left out: a page that is there already (with a document or an idea: that is a source there already) is " +
      "skipped. false imports it again; for everyone a page in the shared library is still skipped, since that keeps one copy of an address",
  }),
}).openapi("ImportBatchLinks");

export const ImportBatchCheck = z.object({
  lines: z.array(z.object({
    position: z.number().int().openapi({ example: 1, description: "the line's number, from 1 (blank lines are not counted)" }),
    outcome: z.string().openapi({ example: "skipped", description: "job (it would be imported) | skipped | left_out" }),
    reason: z.string().nullable().openapi({ example: "already in the shared library", description: "why it would not be imported (a fixed text); null when it would" }),
    repeats: z.number().int().nullable().openapi({ example: null, description: "the earlier line of the paste that it repeats" }),
    known: z.string().nullable().openapi({ example: "shared", description: "the copy that is there already: shared (the shared library) | own (your Library) | held (in one of your ideas); null when there is none that you can see. A copy only another person can see is never told" }),
  })).openapi({ description: "every line that is not blank, in order" }),
}).openapi("ImportBatchCheck");

const Existing = z.object({
  kind: z.string().openapi({ example: "shared", description: "shared (a page in the shared library) | own (your Library) | held (in one of your ideas) | batch_item (an earlier line of this paste)" }),
  id: z.string().openapi({ example: FX.sourceActive }),
}).openapi("ImportBatchExisting");

const ItemJob = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000b1", "the import job (kind add in /workbench/intake/jobs)"),
  status: z.string().openapi({ example: "queued", description: "the job's state; a failed one says why in error" }),
  error: z.string().nullable().openapi({ description: "why it failed or was refused (a fixed text, or the search gate's or the admission gate's own reason)" }),
}).openapi("ImportBatchItemJob");

const Factor = z.object({
  term: z.string().openapi({ example: "readable", description: "the factor: readable | structure | identifiers | references | type | reason" }),
  label: z.string().openapi({ example: "how much readable text it holds", description: "a fixed sentence for the factor, never the file's own text" }),
  value: z.number().openapi({ example: 0.9, description: "0 to 1: how far the file goes on this factor" }),
  weight: z.number().openapi({ example: 0.3, description: "how much the factor counts in the score (the registry's weight)" }),
}).openapi("ImportBatchFactor");

// rw-import-file-score: what the uploader is told about an Everyone item, and only the uploader
const Decision = z.object({
  outcome: z.string().openapi({ example: "kept_private", description: "shared (landed in the shared library) | kept_private (kept for you as Only me)" }),
  reason_code: z.string().openapi({ example: "kept_private", description: "cleared | kept_private | kept_checks | override (a file shared because you agreed to an administrator's request) - a fixed set" }),
  reason: z.string().openapi({ example: "kept as Only me: it did not clear the bar for Everyone", description: "the fixed sentence for the code" }),
  score: z.number().nullable().openapi({ example: 0.31, description: "the content score, 0 to 1" }),
  floor: z.number().nullable().openapi({ example: 0.6, description: "the floor the score is held to for Everyone (never below a link's)" }),
  version: z.string().nullable().openapi({ example: "file-score v7.1", description: "the score model's version" }),
  factors: z.array(Factor).openapi({ description: "what the score is made of; empty for a link, which is scored by its address" }),
  rescored: z.number().int().openapi({ example: 0, description: "how many times you asked for a re-judgement (at most 3)" }),
  can_rescore: z.boolean().openapi({ description: "a file kept as Only me may be re-judged with your reason" }),
}).openapi("ImportBatchDecision");

// rw-import-admin-override: an administrator's request to share this file with Everyone, as the UPLOADER reads it (and only while it waits for
// an answer). It names no administrator. It carries what would be shared, whole: the title, the file name and the text that would become findable.
const OverrideRequest = z.object({
  state: z.string().openapi({ example: "pending", description: "pending (the only state shown: once answered it is gone from the item)" }),
  sentence: z.string().openapi({ example: "An administrator asks to share this file with Everyone. It stays Only me unless you agree.", description: "the fixed sentence; it never names the administrator" }),
  title: z.string().openapi({ example: "manual", description: "the title that would be shared" }),
  file_name: z.string().openapi({ example: "manual.pdf", description: "the file name that would be shared" }),
  text: z.string().openapi({ example: "Operating the machine: step one.", description: "the whole text that would become findable by everyone if you accept" }),
}).openapi("ImportBatchOverrideRequest");

export const ImportBatchItem = z.object({
  position: z.number().int().openapi({ example: 1, description: "the line (or file) number, from 1, blank lines not counted" }),
  input: z.string().openapi({ example: "https://example.org/a", description: "the line as pasted, or the file's name (the owner's alone)" }),
  outcome: z.string().openapi({ example: "job", description: "job (one import job made) | left_out (not a link, or a file the intake does not take) | skipped (a repeat or already imported)" }),
  reason: z.string().nullable().openapi({ description: "why it was left out or skipped" }),
  job: ItemJob.nullable(),
  existing: Existing.nullable().openapi({ description: "for a skipped item, the copy that already exists" }),
  landed: z.object({
    kind: z.string().openapi({ example: "own_private", description: "shared (the shared library) | own_private (your Library only) | held (yours alone, in the document or idea it was added to)" }),
    id: z.string().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000c1" }),
  }).nullable().openapi({ description: "where a finished job landed" }),
  decision: Decision.nullable().openapi({ description: "for an item added to Everyone, how its score decided who sees it; null for Only me and for an item with no score" }),
  override_request: OverrideRequest.nullable().openapi({ description: "an administrator's request to share this file with Everyone, while it waits for your answer (accept or decline); null otherwise. Yours alone." }),
}).openapi("ImportBatchItem");

export const ImportBatchRescore = z.object({
  reason: z.string().min(1).max(1000).openapi({
    example: "This is the manufacturer's operations manual for the machine: a primary source, not claims about it.",
    description: "why this file deserves a higher score. The scorer re-judges it against the file's own content: the reason alone raises nothing.",
  }),
}).openapi("ImportBatchRescore");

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
    { position: 1, input: "https://example.org/a", outcome: "job", reason: null, job: { id: "5e1d0c00-0000-4000-8000-0000000000b1", status: "queued", error: null }, existing: null, landed: null, decision: null, override_request: null },
    { position: 2, input: "not a link", outcome: "left_out", reason: "not a web link: a link starts with http:// or https://", job: null, existing: null, landed: null, decision: null, override_request: null },
    { position: 3, input: "https://example.org/b", outcome: "job", reason: null, job: { id: "5e1d0c00-0000-4000-8000-0000000000b2", status: "queued", error: null }, existing: null, landed: null, decision: null, override_request: null },
  ],
};
const rescored = {
  position: 1, input: "manual.pdf", outcome: "job", reason: null, job: { id: "5e1d0c00-0000-4000-8000-0000000000b1", status: "done", error: null }, existing: null,
  landed: { kind: "own_private", id: "5e1d0c00-0000-4000-8000-0000000000c1" },
  decision: {
    outcome: "kept_private", reason_code: "kept_private", reason: "kept as Only me: it did not clear the bar for Everyone", score: 0.31, floor: 0.6,
    version: "file-score v7.1", factors: [{ term: "readable", label: "how much readable text it holds", value: 0.9, weight: 0.3 }], rescored: 1, can_rescore: true,
  },
  override_request: null,
};
// the same item with an administrator's request waiting, and after the uploader accepted it (the score and floor are the scoring's, unchanged)
const asked = {
  ...rescored,
  override_request: {
    state: "pending", sentence: "An administrator asks to share this file with Everyone. It stays Only me unless you agree.", title: "manual", file_name: "manual.pdf",
    text: "Operating the machine: step one.",
  },
};
const accepted = {
  ...rescored, landed: { kind: "shared", id: "5e1d0c00-0000-4000-8000-0000000000c2" },
  decision: { ...rescored.decision, outcome: "shared", reason_code: "override", reason: "shared with Everyone: you agreed to a request to share it", can_rescore: false },
};
export const IBX = {
  idea: FX.idea,
  rescore: { reason: "This is the manufacturer's operations manual for the machine: a primary source, not claims about it." },
  rescored,
  asked,
  accepted,
  links: { text: "https://example.org/a\nnot a link\nhttps://example.org/b", who_sees: "only_me" },
  check: {
    lines: [
      { position: 1, outcome: "skipped", reason: "already in the shared library", repeats: null, known: "shared" },
      { position: 2, outcome: "left_out", reason: "not a web link: a link starts with http:// or https://", repeats: null, known: null },
      { position: 3, outcome: "job", reason: null, repeats: null, known: null },
    ],
  },
  batch,
  list: { batches: [{ id: batch.id, kind: batch.kind, who_sees: batch.who_sees, created_at: at, totals }] },
};
