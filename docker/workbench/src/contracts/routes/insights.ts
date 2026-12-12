// Library > Insights (rwr-ins-api-a): owner-scoped reads over the caller's own attention rows and the library.
// The caller is the identity seam's subject; no path or body carries a user or another person's id, so a refusal for someone
// else's row cannot differ from a missing one. No operation is an MCP tool; the USER_ONLY rule keeps a service key out.
// No model is called and no text the caller did not already own is returned. Paused or off: the state, and no ranked rows.
import { createRoute, z } from "../deps.ts";
import * as ins from "../repo/insights.ts";
import * as insb from "../repo/insights_b.ts";
import { INX, AdjacentTopics, AttentionDays, Drifting, Heatmap, InletsVsInterests, Interests, LibraryNumbers, Shifted, TrackedState, Warming } from "../schemas/insights.ts";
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

  // rwr-ins-api-b: four more reads, the same rules (the caller's own seam subject; no id in the path; no model; no text)
  op(app, createRoute({
    method: "get", path: `${P}/warming`, operationId: "insightsWarming", tags: T,
    summary: "edges warming up: pairs of the caller's interests that new sources connect, at least one in their top interests",
    description: "Counts only rows the caller may see (a private claim, a held or hidden source of anyone's never raises one). 'opened_by_you' and 'saved_by_you' are the caller's own. Paused or off: the state and no pairs.",
    request: { query: z.object({ days: queryParam("days", "7", "1-28, default 7"), limit: limit(5, insb.MAX_ROWS) }) },
    responses: { 200: json(Warming, INX.warming, "pairs, most connecting sources first"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, Warming, await insb.warming(deps.db, await identityOf(c), { days: insb.parseSpan(q.days, "days", insb.WARM), limit: parseLimit(q.limit, 5, insb.MAX_ROWS) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/shifted`, operationId: "insightsShifted", tags: T,
    summary: "what shifted in the caller's interests: contradicted claims, newer versions, removed sources, the caller's own flags and proposals",
    description: "From what exists today. The stored currency states are not built yet: shift_states says so. Paused or off: the state and no topics.",
    request: { query: z.object({ days: queryParam("days", "30", "1-90, default 30"), limit: limit(5, insb.MAX_ROWS) }) },
    responses: { 200: json(Shifted, INX.shifted, "topics that shifted, in interest order"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, Shifted, await insb.shifted(deps.db, await identityOf(c), { days: insb.parseSpan(q.days, "days", insb.SHIFT), limit: parseLimit(q.limit, 5, insb.MAX_ROWS) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/inlets`, operationId: "insightsInlets", tags: T,
    summary: "the caller's inlets against what they actually open, and which top interests no inlet feeds",
    description: "Only with attention tracking on: paused or off answers the state alone, with no inlet reading and no per-topic data (the gate is here, on the server). 'N of M' is the caller's own items and own events.",
    request: { query: z.object({ weeks: queryParam("weeks", "8", "1-12, default 8") }) },
    responses: { 200: json(InletsVsInterests, INX.inlets, "one reading per connected inlet, and the top interests with what feeds them"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, InletsVsInterests, await insb.inletsVsInterests(deps.db, await identityOf(c), { weeks: insb.parseSpan(q.weeks, "weeks", insb.INLET_WEEKS) }));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${P}/adjacent`, operationId: "insightsAdjacent", tags: T,
    summary: "next to your interests: library sources beside the caller's top interests that they have not touched",
    description: "Shared active sources only. Judged against the caller's own events, documents and saved items; the order never depends on anyone's events. Paused or off: the state and no suggestions.",
    request: { query: z.object({ limit: limit(5, insb.MAX_ROWS) }) },
    responses: { 200: json(AdjacentTopics, INX.adjacent, "sources next to the interests, most connected first"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, AdjacentTopics, await insb.adjacent(deps.db, await identityOf(c), { limit: parseLimit(q.limit, 5, insb.MAX_ROWS) }));
    } catch (e) {
      return fail(c, e);
    }
  });
}
