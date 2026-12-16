// Research reports in the shared library (rwr-lib-reports-api, V9): the Discover nodes, the report side card, and "Cited by reports" /
// "Produced by reports". Per caller (repo/library_reports.ts): a private report is its owner's alone, everywhere, counts included.
// The examples are hand-written over contract-test/fixtures.sql (FX.synthesis is the fixture's shared report; it cites
// FX.sourceActive) and the conformance test validates each against its schema. Plain strings, no enums (the contract's rule).
import { z } from "../deps.ts";
import { uuid } from "./common.ts";
import { FX } from "./fixtures.ts";

const Day = z.string().openapi({ example: "2026-10-17", description: "the day the report was researched (YYYY-MM-DD)" });

const nodeFields = {
  id: uuid(FX.synthesis, "the report's id (a shared report: its source id; a private report: the owner's private report id)"),
  kind: z.string().openapi({ example: "report", description: "always 'report' (a Discover node kind; a plain word, not a registry value)" }),
  title: z.string(),
  date: Day,
  sources: z.number().int().openapi({ description: "the active shared sources it cites" }),
  claims: z.number().int().openapi({ description: "the claims it produced that the caller may see" }),
  private: z.boolean().openapi({ description: "true only for the caller's own private report; nobody else is ever sent one" }),
};
export const ReportNode = z.object(nodeFields).openapi("ReportNode");

export const ReportNodes = z.object({
  total: z.number().int().openapi({ description: "every report the caller sees, not only this page (another person's private report is never counted)" }),
  limit: z.number().int(),
  reports: z.array(ReportNode).openapi({ description: "newest first, at most `limit`" }),
}).openapi("ReportNodes");

export const StartedFrom = z.object({
  kind: z.string().openapi({ example: "idea", description: "what the caller's own run was started from: 'idea', or its inlet's kind" }),
  id: z.string(),
}).openapi("ReportStartedFrom");

// one flat object (an extended named schema would be an allOf, which the contract refuses)
export const ReportCard = z.object({
  ...nodeFields,
  question: z.string().nullable().openapi({ description: "the run's question: the caller's own private report's or own run's; null for anyone else's run" }),
  started_from: StartedFrom.nullable().openapi({ description: "only for the caller's own private report or own run; else null" }),
  run_id: uuid(FX.job, "the caller's OWN run behind the report (Open the run); null when the run is not the caller's").nullable(),
}).openapi("ReportCard");

export const ReportRef = z.object({
  id: uuid(FX.synthesis, "a report the caller sees"),
  title: z.string(),
  date: Day,
  private: z.boolean(),
}).openapi("ReportRef");

export const LinkedReportsItem = z.object({
  id: uuid(FX.sourceActive, "the source or claim asked about"),
  kind: z.string().openapi({ example: "source", description: "'source' or 'claim' (a plain word)" }),
  relation: z.string().openapi({ example: "cited_by", description: "'cited_by' for a source, 'produced_by' for a claim" }),
  total: z.number().int().openapi({ description: "every report the caller sees with this link, not only those listed" }),
  reports: z.array(ReportRef).openapi({ description: "newest first, at most `per_item`" }),
}).openapi("LinkedReportsItem");

export const LinkedReports = z.object({
  per_item: z.number().int().openapi({ description: "the most reports listed for one id (the stated cap)" }),
  items: z.array(LinkedReportsItem).openapi({
    description: "one per id that is a source or claim the caller may see; any other id (missing, hidden, malformed is a 400, another person's private " +
      "claim, a report id) is absent and never explained",
  }),
}).openapi("LinkedReports");

const node = { id: FX.synthesis, kind: "report", title: "Fixture research synthesis", date: "2026-10-17", sources: 1, claims: 0, private: false };
export const LRX = {
  nodes: { total: 1, limit: 100, reports: [node] },
  card: { ...node, question: null, started_from: null, run_id: null },
  linked: {
    per_item: 20,
    items: [{ id: FX.sourceActive, kind: "source", relation: "cited_by", total: 1, reports: [{ id: FX.synthesis, title: node.title, date: node.date, private: false }] }],
  },
};
