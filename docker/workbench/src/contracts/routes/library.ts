// The two shared-library reads Home's library cards use (rwr-home round 4). Additive, read-only, shared knowledge only.
import { createRoute, z } from "../deps.ts";
import { FX } from "../schemas/fixtures.ts";
import * as lib from "../repo/library.ts";
import { limit, queryParam } from "../schemas/common.ts";
import { Joined, JoinedDays, LibraryTopics, LX, LXJ, RecentSources, WaitingClaims } from "../schemas/library.ts";
import { BadRequest, parseLimit } from "../logic/scope.ts";
import { TopicsCache } from "../logic/topics_cache.ts";
import { type ContractApp, type ContractDeps, errors, fail, json, op, PREFIX, send } from "./http.ts";

const T = ["library (shared knowledge)"];
const MAX_JOINED_DAYS = 400;
const MAX_JOINED_IDS = 200;
const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 'YYYY-MM-DD' that is a real calendar day -> its UTC day start in ms, else null
const dayOf = (s: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s ? t : null;
};

export function registerLibrary(app: ContractApp, deps: ContractDeps) {
  // rw-discover-topics-speed: the topics answer comes from ONE shared list at most deps.topicsMaxAgeMs old (logic/topics_cache.ts);
  // absent (a test app that builds the contract app itself) = read on every call, as before
  const topicsCache = deps.topicsMaxAgeMs && deps.topicsMaxAgeMs > 0
    ? new TopicsCache((signal) => lib.topics(deps.topicsDb ? deps.topicsDb(signal) : deps.db, lib.TOPICS_CAP), deps.topicsMaxAgeMs, undefined, deps.log)
    : null;
  if (topicsCache && deps.topicsWarm) topicsCache.start(); // the workbench keeps it warm from start (src/app.ts); test apps read on demand
  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/waiting-claims`, operationId: "waitingClaims", tags: T,
    summary: "claims backed by exactly one active source (not contradicted), newest first, with the exact total",
    request: { query: z.object({ limit: limit(5, 50) }) },
    responses: { 200: json(WaitingClaims, LX.waiting, "the claims waiting for a second source (shared knowledge: the same for every user)"), ...errors },
  }), async (c) => {
    try {
      return send(c, WaitingClaims, await lib.waitingClaims(deps.db, parseLimit(c.req.valid("query").limit, 5, 50)));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/recent`, operationId: "libraryRecent", tags: T,
    summary: "the active sources first added within the last N days (titles, newest first) and the totals of new sources and claims",
    request: {
      query: z.object({
        days: queryParam("days", "7", "1-90, default 7"),
        limit: limit(5, 50),
      }),
    },
    responses: { 200: json(RecentSources, LX.recent, "what is new in the library (shared knowledge: the same for every user)"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      return send(c, RecentSources, await lib.recentSources(deps.db, parseLimit(q.days, 7, 90), parseLimit(q.limit, 5, 50)));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/topics`, operationId: "libraryTopics", tags: T,
    summary: "the library's topics (entity and notebook pages with source pages linked), most sources first, with the exact total",
    description: "Shared knowledge: one list for every caller. The answer comes from a shared list that is, by default, at most 5 minutes old " +
      "(the bound is WORKBENCH_TOPICS_MAX_AGE_MS, 300000 ms by default; a deployment may set another). The workbench refreshes the list " +
      "when it starts and then every half bound (by default every 2.5 minutes) in the background; a read of a list half a bound old or " +
      "older (by default 2.5 minutes) also starts a background refresh (that read is still answered from the current list), and a read " +
      "of a list a whole bound old (by default 5 minutes), or with none yet, waits for a fresh read. So a source that is hidden, cut " +
      "loose or erased moves from `sources` to `not_active` within one bound (by default 5 minutes). A hide, cut-loose, erase, restore or " +
      "tombstone lift made through the workbench clears the list at once (the next read gets a list read after it); the bound is the " +
      "backstop for changes made outside the workbench. Each workbench process holds its own list. " +
      "A read that runs past its time limit (10 seconds) is abandoned. If it already holds a database connection, that connection is dropped and the next read starts one new read; " +
      "if the database has not handed it a connection yet, the abandoned read stays pending until it does (a paused or unreachable database holds ONE connection of the pool, not one per read), " +
      "and until then a read that needs a fresh list fails at once with an error (still pending) instead of starting another read; reads served from a list that is still inside its bound are not affected. " +
      "The clear after a write also runs when the write fails, because a commit may have landed before the error.",
    request: { query: z.object({ limit: limit(100, 300) }) },
    responses: { 200: json(LibraryTopics, LX.topics, "the topics the Discover map is made of (shared knowledge: the same for every user)"), ...errors },
  }), async (c) => {
    try {
      const n = parseLimit(c.req.valid("query").limit, 100, 300);
      return send(c, LibraryTopics, topicsCache ? await topicsCache.get(n) : await lib.topics(deps.db, n));
    } catch (e) {
      return fail(c, e);
    }
  });

  // rwr-lib-discover-fid: when things joined (the Library time strip; the Discover map's join dates). Shared knowledge, no identity read.
  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/joined-days`, operationId: "libraryJoinedDays", tags: T,
    summary: "per UTC day, how many active shared sources and claims joined the library (created_at), from..to inclusive, at most 400 days",
    request: { query: z.object({ from: queryParam("from", "2026-01-01", "YYYY-MM-DD"), to: queryParam("to", "2026-12-31", "YYYY-MM-DD") }) },
    responses: { 200: json(JoinedDays, LXJ.days, "per-day counts (shared knowledge: the same for every user; a private claim is left out for everyone)"), ...errors },
  }), async (c) => {
    try {
      const q = c.req.valid("query");
      const a = dayOf(q.from), b = dayOf(q.to);
      if (a === null || b === null) throw new BadRequest("from and to must be days as YYYY-MM-DD");
      if (a > b) throw new BadRequest("from must not be after to");
      if ((b - a) / 86_400_000 >= MAX_JOINED_DAYS) throw new BadRequest(`at most ${MAX_JOINED_DAYS} days`);
      return send(c, JoinedDays, await lib.joinedDays(deps.db, q.from, q.to));
    } catch (e) {
      return fail(c, e);
    }
  });

  op(app, createRoute({
    method: "get", path: `${PREFIX}/library/joined`, operationId: "libraryJoined", tags: T,
    summary: "when each named source or claim joined the library: an active shared one is answered, anything else is simply absent (at most 200 ids)",
    request: { query: z.object({ ids: queryParam("ids", FX.sourceActive, "comma-separated source or claim ids, at most 200") }) },
    responses: { 200: json(Joined, LXJ.joined, "join moments (shared knowledge: the same for every user; a missing, hidden, private or malformed id is absent, never explained)"), ...errors },
  }), async (c) => {
    try {
      const raw: string[] = String(c.req.valid("query").ids ?? "").split(",").map((x: string) => x.trim()).filter(Boolean);
      if (raw.length > MAX_JOINED_IDS) throw new BadRequest(`at most ${MAX_JOINED_IDS} ids`);
      const ids: string[] = [...new Set(raw.filter((x: string) => UUID_RX.test(x)).map((x: string) => x.toLowerCase()))];
      return send(c, Joined, await lib.joinedOf(deps.db, ids));
    } catch (e) {
      return fail(c, e);
    }
  });
}
