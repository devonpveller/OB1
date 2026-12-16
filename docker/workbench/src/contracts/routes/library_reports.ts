// Research reports in the shared library (rwr-lib-reports-api, V9). Three read-only GETs for the Discover map and its side cards:
//   * library/reports           the reports the caller sees, as Discover nodes, newest first, with the exact total
//   * library/reports/linked    for each named source or claim: the reports that cite it / produced it, capped per id, with the total
//   * library/reports/{id}      one report's side card
// Who sees what is repo/library_reports.ts (the codebase's one rule for a shared report, rule D2 for a private report). Another person's
// private report, a report the caller does not see, a missing id and a malformed id are ONE answer: the same 404 body and headers. An id
// list that is empty, too long, has a malformed or a repeated id is ONE 400 sentence that names no id; it is refused before any query,
// so its answer cannot depend on what exists. Every answer is `Cache-Control: private, no-store`. No operation is an MCP tool.
// User-only (middleware/identity.ts USER_ONLY: contract/library/reports): a service key gets the seam's 403.
import { createRoute, z } from "../deps.ts";
import { identityOf } from "../../middleware/identity.ts";
import * as lr from "../repo/library_reports.ts";
import { LinkedReports, LRX, ReportCard, ReportNodes } from "../schemas/library_reports.ts";
import { limit, pathParam, queryParam, UUID_RE } from "../schemas/common.ts";
import { FX } from "../schemas/fixtures.ts";
import { parseLimit } from "../logic/scope.ts";
import { claimOwnerOf } from "./claim_owner.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";

const T = ["library reports (rwr-lib-reports-api)"];
export const REPORTS_NO_STORE = "private, no-store";
const NO_STORE = { "cache-control": REPORTS_NO_STORE };
export const REPORT_NOT_FOUND = { error: "not found" };
export const IDS_REFUSED = `ids must be 1 to ${lr.LINKED_IDS_MAX} distinct source or claim ids, comma-separated`;

/** The id list of library/reports/linked: distinct lower-case uuids, or null (the one 400). Nothing is looked up here. */
export function parseLinkedIds(raw: string | undefined): string[] | null {
  const parts = String(raw ?? "").split(",").map((x) => x.trim()).filter((x) => x !== "");
  if (parts.length === 0 || parts.length > lr.LINKED_IDS_MAX) return null;
  if (!parts.every((x) => UUID_RE.test(x))) return null;
  const ids = parts.map((x) => x.toLowerCase());
  if (new Set(ids).size !== ids.length) return null;
  return ids;
}

export function registerLibraryReports(app: ContractApp, deps: ContractDeps) {
  const ownerOf = claimOwnerOf(deps);
  // deno-lint-ignore no-explicit-any
  const missing = (c: any) => c.json(REPORT_NOT_FOUND, 404, NO_STORE);

  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/reports`, operationId: "libraryReports", tags: T,
    summary: "the research reports the caller sees, as Discover nodes (newest first), with the exact total",
    description: "A shared report (an active research synthesis that is not another person's private work) and the caller's own private reports. " +
      "Another person's private report is never listed, counted or hinted at; an admin acting as someone sees none of that person's private reports. " +
      "Every answer is `Cache-Control: private, no-store`.",
    request: { query: z.object({ limit: limit(lr.REPORTS_DEFAULT, lr.REPORTS_MAX) }) },
    responses: { 200: json(ReportNodes, LRX.nodes, "the caller's report nodes"), ...errors },
  }), async (c) => {
    c.header("cache-control", REPORTS_NO_STORE);
    try {
      const n = parseLimit(c.req.valid("query").limit, lr.REPORTS_DEFAULT, lr.REPORTS_MAX);
      return send(c, ReportNodes, await lr.reportNodes(deps.db, await identityOf(c), ownerOf(c), n));
    } catch (e) {
      return fail(c, e);
    }
  });

  // registered before {id}: "linked" is a path of its own, never a report id
  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/reports/linked`, operationId: "libraryReportsLinked", tags: T,
    summary: "for each named source or claim: the reports that cite it (Cited by reports) or produced it (Produced by reports)",
    description: `At most ${lr.LINKED_IDS_MAX} distinct ids; at most ${lr.REPORTS_PER_ITEM} reports per id with the exact total. An id that is not a ` +
      "source or claim the caller may see is absent, never explained. Only reports the caller sees are joined or counted. One statement whatever " +
      "the number of reports. Every answer is `Cache-Control: private, no-store`.",
    request: { query: z.object({ ids: queryParam("ids", FX.sourceActive, `comma-separated source or claim ids, 1 to ${lr.LINKED_IDS_MAX}, distinct`) }) },
    responses: { 200: json(LinkedReports, LRX.linked, "the reports linked to each id"), ...errors },
  }), async (c) => {
    c.header("cache-control", REPORTS_NO_STORE);
    try {
      const ids = parseLinkedIds(c.req.valid("query").ids);
      if (!ids) return c.json({ error: IDS_REFUSED }, 400, NO_STORE);
      return send(c, LinkedReports, await lr.linkedReports(deps.db, await identityOf(c), ownerOf(c), ids));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/reports/{id}`, operationId: "libraryReport", tags: T,
    summary: "one report's side card: title, date, counts, the run's question and what it started from (the caller's own run only), the ids to open it",
    description: "Another person's private report, a report the caller does not see, a missing id and a malformed id are the same 404 with the " +
      "same body. Every answer is `Cache-Control: private, no-store`.",
    request: { params: z.object({ id: pathParam("id", FX.synthesis, "a report id") }) },
    responses: { 200: json(ReportCard, LRX.card, "the report's side card"), ...errors },
  }), async (c) => {
    c.header("cache-control", REPORTS_NO_STORE);
    try {
      const id = c.req.valid("param").id;
      if (!UUID_RE.test(id)) return missing(c);
      const card = await lr.reportCard(deps.db, await identityOf(c), ownerOf(c), id.toLowerCase());
      if (!card) return missing(c);
      return send(c, ReportCard, card);
    } catch (e) {
      return fail(c, e);
    }
  });
}
