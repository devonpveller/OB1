// What an import turned into and what it connected to (rwr-import-joinup): per job and per batch. Every figure is a count of the rows the
// pipeline wrote, taken at the moment of the read (nothing is cached or stored); a figure null means the pipeline writes no such row for that kind
// of item (an item kept as Only me is kept as text: no passages, claims, topics or names). The person's own, and nobody else's.
import { z } from "../deps.ts";
import { Iso, uuid } from "./common.ts";

const count = (example: number | null, description: string) =>
  z.number().int().nullable().openapi({ example, description });

// the quality bar result, as the batch item's decision (rw-import-file-score): the uploader's alone, fixed sentences and the registry's numbers
const Factor = z.object({
  term: z.string().openapi({ example: "readable" }),
  label: z.string().openapi({ example: "how much readable text it holds", description: "a fixed sentence for the factor, never the file's own text" }),
  value: z.number().openapi({ example: 0.9 }),
  weight: z.number().openapi({ example: 0.3 }),
}).openapi("ImportOutcomeFactor");
const Quality = z.object({
  outcome: z.string().openapi({ example: "kept_private", description: "shared | kept_private" }),
  reason_code: z.string().openapi({ example: "kept_private", description: "cleared | kept_private | kept_checks | override - a fixed set" }),
  reason: z.string().openapi({ example: "kept as Only me: it did not clear the bar for Everyone", description: "the fixed sentence for the code" }),
  score: z.number().nullable().openapi({ example: 0.31 }),
  floor: z.number().nullable().openapi({ example: 0.6 }),
  version: z.string().nullable().openapi({ example: "file-score v7.1" }),
  factors: z.array(Factor),
  rescored: z.number().int().openapi({ example: 0 }),
  can_rescore: z.boolean(),
}).openapi("ImportOutcomeQuality");

const Gap = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000d1", "the gap's id"),
  text: z.string().openapi({ example: "how the pump seal is replaced", description: "the gap as the person wrote it (their own document's)" }),
  state: z.string().openapi({ example: "open", description: "open | researching" }),
}).openapi("ImportOutcomeGap");

const ConnectedSource = z.object({
  kind: z.string().openapi({ example: "shared", description: "shared (a page in the shared library) | own_private (your Library only) | held (in one of your ideas)" }),
  id: z.string().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000c1" }),
  title: z.string().openapi({ example: "Pump maintenance guide" }),
}).openapi("ImportOutcomeSource");

const Connections = z.object({
  gaps: z.array(Gap).openapi({ description: "gaps in the target document (yours) that this item's text speaks to: every significant word of the gap is in it" }),
  sources: z.array(ConnectedSource).openapi({
    description: "what it connected to: an item kept as Only me (or held in an idea) connects only to your own private items and held sources; a shared item connects only to active shared sources, never to anyone's private item",
  }),
  topics: z.array(z.object({ name: z.string().openapi({ example: "Cooling and thermals" }), links: z.number().int().openapi({ example: 4 }) })).openapi({
    description: "for a shared page: its topics that other active shared pages have too, with how many of those pages; the most joined first, at most 8. Empty for a private item (no topic is read from it)",
  }),
}).openapi("ImportOutcomeConnections");

const jobShape = z.object({
  job_id: uuid("5e1d0c00-0000-4000-8000-0000000000b1", "the import job"),
  status: z.string().openapi({ example: "done", description: "the job's state" }),
  batch: z.object({ id: z.string().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000a1" }), position: z.number().int().openapi({ example: 1 }) })
    .nullable().openapi({ description: "the batch and line it came from; null for an add that was not a batch" }),
  who_sees: z.string().nullable().openapi({ example: "everyone", description: "only_me | everyone for a batch item; null otherwise" }),
  landed: z.object({
    kind: z.string().openapi({ example: "shared", description: "shared | own_private | held | withdrawn (the shared page was since withdrawn: no figure is shown) | none (nothing landed yet or it failed)" }),
    id: z.string().nullable().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000c1" }),
    title: z.string().nullable().openapi({ example: "Pump maintenance guide" }),
  }).openapi({ description: "what the job turned into" }),
  reading: z.string().nullable().openapi({ example: "complete", description: "for a shared page, the state of the topic and name reading (pending | processing | complete | failed ...); null otherwise" }),
  passages: count(12, "passages it was cut into (counted from the stored passages)"),
  claims: count(3, "claims pulled out of it (active claims it states that you may see)"),
  topics: count(4, "topics found in it"),
  names: count(6, "names found in it (people, tools, projects, organisations)"),
  matched: count(2, "of those, how many were already linked to another shared page you had"),
  links: count(5, "the pages it was found to go with: other active shared pages for a shared one (at least two topics or names in common), your own private items for one that is yours"),
  duplicates: z.number().int().openapi({ example: 0, description: "other copies of this address or text you can see (your own items, your held sources, the shared library)" }),
  quality: Quality.nullable().openapi({ description: "the quality bar result for an item added to Everyone; null where no bar applied" }),
  connections: Connections,
});
export const ImportJobOutcome = jobShape.openapi("ImportJobOutcome");
// the same shape for a batch's line, registered apart: a registered schema used both plain and nullable is emitted as allOf, which the contract forbids
const BatchLineOutcome = jobShape.openapi("ImportBatchLineOutcome");

const Totals = z.object({
  lines: z.number().int().openapi({ example: 3 }),
  shared: z.number().int().openapi({ example: 1, description: "items that landed in the shared library" }),
  kept_private: z.number().int().openapi({ example: 1, description: "items kept for you as Only me" }),
  skipped: z.number().int().openapi({ example: 1 }),
  left_out: z.number().int().openapi({ example: 0 }),
  passages: count(12, "the items' passages added up; null when no item has any"),
  claims: count(3, "the items' claims added up"),
  topics: count(4, "the items' topics added up"),
  names: count(6, "the items' names added up"),
  matched: count(2, "the items' matches added up"),
  links: count(5, "the items' links added up"),
  duplicates: z.number().int().openapi({ example: 1, description: "items skipped as already imported, plus the other copies of each item that landed" }),
}).openapi("ImportOutcomeTotals");

export const ImportBatchOutcome = z.object({
  id: uuid("5e1d0c00-0000-4000-8000-0000000000a1", "batch id"),
  kind: z.string().openapi({ example: "links" }),
  who_sees: z.string().openapi({ example: "only_me" }),
  created_at: Iso,
  totals: Totals,
  items: z.array(z.object({
    position: z.number().int().openapi({ example: 1 }),
    input: z.string().openapi({ example: "https://example.org/a" }),
    outcome: z.string().openapi({ example: "job", description: "job | left_out | skipped" }),
    reason: z.string().nullable(),
    existing: z.object({ kind: z.string().openapi({ example: "shared" }), id: z.string().openapi({ example: "5e1d0c00-0000-4000-8000-0000000000c1" }) }).nullable(),
    result: BatchLineOutcome.nullable(), // what the job turned into; null for a left-out or skipped line (no .openapi() here: a described registered schema is emitted as allOf)
  })).openapi({ description: "every line, in order" }),
}).openapi("ImportBatchOutcome");

const job = {
  job_id: "5e1d0c00-0000-4000-8000-0000000000b1", status: "done", batch: { id: "5e1d0c00-0000-4000-8000-0000000000a1", position: 1 }, who_sees: "only_me",
  landed: { kind: "own_private", id: "5e1d0c00-0000-4000-8000-0000000000c1", title: "Pump maintenance guide" }, reading: null,
  passages: null, claims: null, topics: null, names: null, matched: null, links: 1, duplicates: 0, quality: null,
  connections: { gaps: [], sources: [{ kind: "own_private", id: "5e1d0c00-0000-4000-8000-0000000000c2", title: "My pump notes" }], topics: [] },
};
export const IOX = {
  job,
  batch: {
    id: "5e1d0c00-0000-4000-8000-0000000000a1", kind: "links", who_sees: "only_me", created_at: "2026-01-01T00:00:00.000Z",
    totals: { lines: 2, shared: 0, kept_private: 1, skipped: 0, left_out: 1, passages: null, claims: null, topics: null, names: null, matched: null, links: 1, duplicates: 0 },
    items: [
      { position: 1, input: "https://example.org/a", outcome: "job", reason: null, existing: null, result: job },
      { position: 2, input: "not a link", outcome: "left_out", reason: "not a web link: a link starts with http:// or https://", existing: null, result: null },
    ],
  },
};
