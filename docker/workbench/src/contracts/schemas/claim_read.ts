// rw-claim-read: the answer of GET contract/claims/{id} - every field of a claim as the claims list gives it (schemas/knowledge.ts
// Claim), and what a claim's own page needs beside them. The fields that the owner's private claim has no value for are nullable.
import { z } from "../deps.ts";
import { REGISTRY, registryValue } from "../registry.ts";
import { recordState, uuid } from "./common.ts";
import { FX } from "./fixtures.ts";
import { Claim } from "./knowledge.ts";

export const ClaimQuote = z.object({
  text: z.string().openapi({ description: "a passage of at most 400 characters cut out of the source's stored text" }),
  exact: z.boolean().openapi({ description: "true only when the passage holds the claim word for word" }),
  passage: z.number().int().openapi({ description: "the chunk the passage is in: the one the source reader puts the claim in" }),
}).openapi("ClaimQuote");

export const ClaimReadSource = z.object({
  edge_id: z.number().int().nullable().openapi({ description: "null for a private source of the owner's private claim" }),
  source_id: uuid(),
  edge_type: registryValue(REGISTRY.claimEdgeTypes, "states").nullable().openapi({
    description: "the source's relation to the claim; null for a private source (the owner-only read records none)",
  }),
  lifecycle: registryValue(REGISTRY.sourceStates, "active").nullable(),
  title: z.string(),
  url: z.string().nullable(),
  content_type: z.string().nullable().openapi({
    example: "web_article",
    description: "the source's kind (sources.content_type; email or podcast for a private source); null for a source whose title is withheld",
  }),
  quote: ClaimQuote.nullable().openapi({ description: "null when the claim's words were not found, and for a hidden or private source" }),
}).openapi("ClaimReadSource");

export const RelatedClaim = z.object({
  id: uuid(FX.claim),
  relation: registryValue(REGISTRY.claimEdgeTypes, "contradicts").nullable().openapi({
    description: "this claim's edge to the other one: contradicts = the other claim contradicts it, any other = it rests on the other; " +
      "null for the parents of a private claim",
  }),
  text: z.string(),
  status: z.string().nullable().openapi({ example: "active", description: "the other claim's lifecycle: active | retracted | superseded" }),
}).openapi("RelatedClaim");

export const ClaimTopic = z.object({
  id: z.string().openapi({ example: "content/notebooks/contracts/contracts", description: "the page slug" }),
  title: z.string(),
}).openapi("ClaimTopic");

export const ClaimRead = z.object({
  ...Claim.shape,
  // the owner's private claim is read through the owner-only function, which gives no edges, thread, counts or derived state. What it
  // cannot supply is null ("not known"), never 0, an empty list or false.
  confidence: z.number().nullable().openapi({
    description: "null for the owner's private claim when the stored value is 0: not known; else it can reflect sources the caller cannot see",
  }),
  contradicted: z.boolean().nullable().openapi({
    description: "null for the owner's private claim unless it is stored as true: not known; else it can reflect sources the caller cannot see",
  }),
  verdict: z.string().nullable().openapi({
    example: "supports",
    description: "as in the claims list, and like it, it can reflect sources the caller cannot see; null = not judged, or not known " +
      "for the owner's private claim",
  }),
  grounded: z.boolean().nullable().openapi({ description: "null for the owner's private claim: not known" }),
  state: recordState("current").nullable().openapi({ description: "null for the owner's private claim: not known" }),
  state_detail: z.record(z.string(), z.unknown()).nullable().openapi({ description: "null for the owner's private claim: not known" }),
  thread_id: uuid(FX.thread).nullable().openapi({ description: "null when there is none, and for the owner's private claim: not known" }),
  synthesis_id: uuid(FX.synthesis).nullable().openapi({ description: "null when there is none, and for the owner's private claim: not known" }),
  edges_by_type: z.record(z.string(), z.number().int()).nullable().openapi({ description: "null for the owner's private claim: not known" }),
  corroborations: z.number().int().nullable().openapi({ description: "null for the owner's private claim: not known" }),
  contradicted_by_newer: z.boolean().nullable().openapi({ description: "null for the owner's private claim: not known" }),
  sources: z.array(ClaimReadSource).nullable().openapi({
    description: "at most 50, in the claims list's order; for the owner's private claim only the private sources the owner-only read " +
      "returns (there may be more), and null when it returns none",
  }),
  sources_total: z.number().int().nullable().openapi({
    description: "how many source edges the caller may see (for a shared claim that also has the caller's private link, that link " +
      "is not counted); null for the owner's private claim: not known",
  }),
  private: z.boolean().openapi({ description: "true: a claim of the caller's own private material - never for a title, a log or shared storage" }),
  related: z.array(RelatedClaim).nullable().openapi({
    description: "the claims it rests on or that contradict it, contradicting first, at most 50; for the owner's private claim only the " +
      "private parents the owner-only read returns (there may be more), and null when it returns none",
  }),
  related_total: z.number().int().nullable().openapi({
    description: "how many of them the caller may see; null for the owner's private claim: not known",
  }),
  topics: z.array(ClaimTopic).nullable().openapi({
    description: "the topic page of the claim's thread, when that page exists; null for the owner's private claim: not known",
  }),
}).openapi("ClaimRead");

// what the contract fixture's first claim answers (contract-test/fixtures.sql), as Dredd reads it: its second source is suppressed, so it is
// state only; no passage is stored for the fixture sources (quote null), it has no related claim and no topic page
export const CLAIM_READ_EXAMPLE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1", text: "Fixture claim: contracts own record states.", epistemic_tag: "sourced",
  status: "active", confidence: 0.765, contradicted: false, grounded: true, state: "current",
  state_detail: { suppressed_edges: 1, note: "suppressed sources lend no credit (D5 stage 1)" },
  thread_id: "0a000000-0000-4000-8000-0000000000a1", synthesis_id: "77777777-7777-4777-8777-777777777777",
  edges_by_type: { states: 1, corroborates: 1 },
  sources: [{
    edge_id: 1, source_id: "11111111-1111-4111-8111-111111111111", edge_type: "states", lifecycle: "active",
    title: "Active fixture source", url: "https://example.org/active", content_type: "web_article", quote: null,
  }, {
    edge_id: 2, source_id: "22222222-2222-4222-8222-222222222222", edge_type: "corroborates", lifecycle: "suppressed",
    title: "", url: null, content_type: null, quote: null,
  }],
  verdict: null, corroborations: 0, contradicted_by_newer: false, community_only: false, community_consensus: false,
  sources_total: 2, private: false, related: [], related_total: 0, topics: [],
};
