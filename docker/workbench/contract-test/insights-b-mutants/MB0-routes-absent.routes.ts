// Library > Insights (rwr-ins-api-a): owner-scoped reads over the caller's own attention rows and the library.
// The caller is the identity seam's subject; no path or body carries a user or another person's id, so a refusal for someone
// else's row cannot differ from a missing one. No operation is an MCP tool; the USER_ONLY rule keeps a service key out.
// No model is called and no text the caller did not already own is returned. Paused or off: the state, and no ranked rows.
import { createRoute, z } from "../deps.ts";
import * as ins from "../repo/insights.ts";
import { INX, AttentionDays, Drifting, Heatmap, Interests, LibraryNumbers, TrackedState } from "../schemas/insights.ts";
import { limit, queryParam } from "../schemas/common.ts";
import { parseLimit } from "../logic/scope.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";
import { identityOf } from "../../middleware/identity.ts";

const T = ["attention (Q7)"];
const P = `${PREFIX}/attention/insights`;
const range = {
  from: queryParam("from", "2026-12-03", "first day of the range, YYYY-MM-DD (UTC), with `to`; both absent = everything held"),
  to: queryParam("to", "2026-12-09", "last day of the range, inclusive"),
};

export function registerInsights(app: ContractApp, deps: ContractDeps) {
  op(app, createRoute({
    method: "get", path: `${P}/interests`, operationId: "insightsInterests", tags: T,
    summary: "the caller's interests, ranked by what they did in a date range, with each one's in-range points and trend",
    description: "Weighted points over the caller's own events. A range re-ranks the list; the trend compares the range with the equal span before it. Paused or off: the state and an empty list.",
    request: { query: z.object({ ...range, limit: limit(20, ins.MAX_INTERESTS) }) },
    responses: { 200: json(Interests, INX.interests, "the caller's own ranked interests"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, Interests, await ins.interests(deps.db, await identityOf(c), { from: q.from, to: q.to, limit: parseLimit(q.limit, 20, ins.MAX_INTERESTS) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/heatmap`, operationId: "insightsHeatmap", tags: T,
    summary: "attention by week per topic: the same topics, names and order as the interests list",
    request: { query: z.object({ ...range, limit: limit(20, ins.MAX_INTERESTS), weeks: queryParam("weeks", "8", `1-${ins.MAX_WEEKS}, default 8`) }) },
    responses: { 200: json(Heatmap, INX.heatmap, "one row per interest, one cell per week"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, Heatmap, await ins.heatmap(deps.db, await identityOf(c), {
        from: q.from, to: q.to, limit: parseLimit(q.limit, 20, ins.MAX_INTERESTS), weeks: parseLimit(q.weeks, 8, ins.MAX_WEEKS),
      }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/tracked`, operationId: "insightsTracked", tags: T,
    summary: "what is tracked and what is not: the caller's switch, how much is held, and their don't-track topics",
    description: "The words about what is counted and what is never kept are the attention notice (GET /attention).",
    responses: { 200: json(TrackedState, INX.tracked, "the caller's own tracking state"), ...errors },
  }), async (c) => {
    try {
      return send(c, TrackedState, await ins.tracked(deps.db, await identityOf(c)));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/drifting`, operationId: "insightsDrifting", tags: T,
    summary: "the caller's topics whose attention is falling, with where they left off",
    description: "Compares the range with the equal span before it. `place` is an id the caller may open (their own idea, document or run, or an active shared source); otherwise null.",
    request: { query: z.object({ ...range, limit: limit(10, 20) }) },
    responses: { 200: json(Drifting, INX.drifting, "topics drifting away, biggest fall first"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, Drifting, await ins.drifting(deps.db, await identityOf(c), { from: q.from, to: q.to, limit: parseLimit(q.limit, 10, 20) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/days`, operationId: "insightsDays", tags: T,
    summary: "the caller's attention per day (points and events), for the timeline strip",
    request: { query: z.object(range) },
    responses: { 200: json(AttentionDays, INX.days, "one entry per day with attention; days with none are absent"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, AttentionDays, await ins.days(deps.db, await identityOf(c), { from: q.from, to: q.to }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/library`, operationId: "insightsLibrary", tags: T,
    summary: "the library in numbers: the caller's own counts and the shared totals",
    description: "Not derived from attention, so it answers whatever the switch says.",
    responses: { 200: json(LibraryNumbers, INX.library, "counts only"), ...errors },
  }), async (c) => {
    try {
      return send(c, LibraryNumbers, await ins.libraryNumbers(deps.db, await identityOf(c)));
    } catch (e) {
      return fail(c, e);
    }
  });
}
