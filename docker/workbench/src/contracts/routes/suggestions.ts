// Cleanup suggestions (research-workbench redesign, rwr-cleanup-scan): list the caller's own, read one, and "Scan again". Every call acts
// as the identity seam's subject (identityOf); no request has a user field. A suggestion is a PROPOSAL: nothing here changes a source,
// claim or topic (applying one is rwr-cleanup-actions). Another person's suggestion by id is not found, the same 404 as a missing one.
// No operation is an MCP tool: a suggestion is one person's own context.
import { createRoute, z } from "../deps.ts";
import * as sg from "../repo/suggestions.ts";
import { ScanResult, SGX, Suggestion, Suggestions } from "../schemas/suggestions.ts";
import { limit, pathParam, queryParam } from "../schemas/common.ts";
import { parseLimit as lim } from "../logic/scope.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";
import { claimOwnerOf } from "./claim_owner.ts";
import { REGISTRY, requireRegistered } from "../registry.ts";

const T = ["cleanup view (D5)"];
const P = `${PREFIX}/cleanup`;
const UUIDISH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const NO_SUCH_SUGGESTION = { error: "no such suggestion" };

export function registerSuggestions(app: ContractApp, deps: ContractDeps) {
  const claimOwner = claimOwnerOf(deps);
  op(app, createRoute({
    method: "get", path: `${P}/suggestions`, operationId: "cleanupSuggestionList", tags: T,
    summary: "the caller's own open cleanup suggestions (proposals only), newest first, with the caller's own total and per-kind counts",
    description: "A suggestion the caller dismissed (kind 'suggestion' in the dismissals) is left out, and so is one whose subject has since been hidden, erased or removed. `total` and `by_kind` are the caller's own, never a shared count.",
    request: { query: z.object({ limit: limit(100, 500), kind: queryParam("kind", "duplicate_source", "only this kind (a suggestion_kinds key)") }) },
    responses: { 200: json(Suggestions, SGX.suggestions, "the caller's suggestions"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      if (q.kind) await requireRegistered(deps.registry, REGISTRY.suggestionKinds, q.kind);
      return send(c, Suggestions, await sg.listSuggestions(deps.db, await identityOf(c), claimOwner(c), { limit: lim(q.limit, 100, 500), kind: q.kind }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/suggestions/{id}`, operationId: "cleanupSuggestion", tags: T,
    summary: "one of the caller's own open suggestions (not a dismissed one); another person's is not found",
    request: { params: z.object({ id: pathParam("id", SGX.suggestion.id, "suggestion id") }) },
    responses: { 200: json(Suggestion, SGX.suggestion, "the suggestion"), ...errors },
  }), async (c) => {
    try {
      const id = c.req.valid("param").id;
      const r = UUIDISH.test(id) ? await sg.getSuggestion(deps.db, await identityOf(c), claimOwner(c), id) : null;
      return r ? send(c, Suggestion, r) : c.json(NO_SUCH_SUGGESTION, 404);
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "post", path: `${P}/scan`, operationId: "cleanupScan", tags: T,
    summary: "Scan again: run the cleanup scan now for the caller (proposals only; nothing is changed); refused while acting as another person",
    description: "Finds duplicate sources, near-duplicate claims, orphan sources, dead links (checked through the search gateway only), sources below the bar and empty topics, as the caller sees them, " +
      "and records each as a suggestion of the caller's. A second scan does not duplicate an open suggestion. Send no body.",
    responses: { 200: json(ScanResult, SGX.scan, "what the scan did"), ...errors },
  }), async (c) => {
    try {
      const who = await identityOf(c);
      if (!sg.actsAsSelf(who)) throw new sg.ActingAsAnother();
      const owner = claimOwner(c);
      const r = await sg.scanOnce(who.sub, () => sg.runScan(
        { db: deps.db, registry: deps.registry, gateFetch: deps.gateFetch ?? null, privateEmbed: deps.privateEmbed ?? null, scorer: deps.scorer, limits: deps.scanLimits }, who, owner,
      ));
      return r ? send(c, ScanResult, r) : c.json({ error: "a scan is already running for you" }, 409);
    } catch (e) {
      return fail(c, e);
    }
  });
}
