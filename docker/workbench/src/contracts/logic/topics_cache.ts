// rw-discover-topics-speed: the ONE shared list behind GET contract/library/topics.
//
// What it holds: the first TOPICS_CAP (300, the route's cap) topics of repo/library.ts topics() and their exact total - shared
// knowledge only. topics() reads wiki_pages, public.sources and public.source_tombstones and nothing per user (a private claim,
// a held source, a private inlet source and a private idea report are not rows it reads; the wiki guards keep a page that shows
// one out of wiki_pages), and no caller identity reaches it. So there is ONE list for every caller: it is never keyed by caller,
// and a request's `limit` only slices the list (the order, sources DESC then slug, is total, so the first N of 300 are exactly
// what LIMIT N returns).
//
// How old it may be (the stated bound, maxAgeMs; the workbench passes WORKBENCH_TOPICS_MAX_AGE_MS, default 300 000 ms = 5 minutes):
//  - age < maxAgeMs/2: served as it is;
//  - maxAgeMs/2 <= age < maxAgeMs: served as it is, and ONE refresh starts in the background (a reader never waits for it, so a
//    refresh never blocks a read and never leaves the route with an empty list);
//  - age >= maxAgeMs, or no list yet: the read waits for a refresh (a cold read: one statement, bounded by its 8 s timeout).
//  A list is never served at or past maxAgeMs. Its age is counted from the moment its refresh STARTED, so the whole statement
//  time counts against the bound. A failed refresh keeps the old list only while it is younger than maxAgeMs; after that the
//  read's own refresh fails the read as today (the route's error answer), it never serves an older list.
// Load: at most one refresh is in flight at any time (single flight): many opens at once, and every open within maxAgeMs/2 of
// a refresh, share it, so the DB does one refresh per maxAgeMs/2 at most however often Discover is opened.
// Clock: ages are read from a MONOTONIC clock (performance.now()), so a wall-clock step (NTP, a VM resume) can neither keep a list
// past its bound nor expire it early (tester attempt 1, F1).
// A refresh has its own time limit (refreshTimeoutMs, default 10 s: above the statement's 8 s timeout, so it only fires when the
// statement never got to run, e.g. a pool connect that hangs). Past it the waiting reads fail as a failed refresh does, the single flight
// is cleared so the next read starts a new one, and a late answer of the abandoned refresh is dropped (tester attempt 1, F2).
// One pending load at most, ever (rw-discover-follow-r2): a refresh whose load never answered is abandoned at the time limit, but
// the load itself is still pending (a hung pool connect holds its slot). Until that load settles (answers, fails, or the connect
// gives up) NO new load starts - not from a read, not from a background tick, not from a change: a refresh attempt fails at once
// with the "still pending" error, and the reads fail with it (the old list is still never served past the bound). So a database
// that hangs gets ONE pending connect however long it hangs. When the abandoned load settles (its answer is dropped) the next read
// or tick starts a new refresh as usual. There is deliberately no timed escape: any escape would start a second pending load.
// The load is not left to hang (rw-topics-pool-bound): it is handed an AbortSignal that fires when its refresh is abandoned. The production
// load reads through a Db built on that signal (contracts/db.ts poolDb), which CLOSES the connection in use and rejects, so the load
// settles, `hung` clears, and the next read starts one new load on a fresh connection. A connect the pool has not handed over yet is NOT given up
// on the signal (fix round 1, tester Case 5): that load stays pending until the connect settles, so `hung` stays set and ONE connect is pending at the
// database however long it hangs. A load that ignores the signal behaves as above.
// Cleared on hide / erase (operator decision 2026-12-16, after tester attempt 2): every workbench path that hides, cuts loose, erases,
// restores or lifts a source, or deletes a wiki page, clears through topicsWrite() once its write has SETTLED - on success and on an error alike,
// since a COMMIT that landed while the client saw an error has hidden the source (rw-topics-pool-bound; the call sites are listed in the findings). That empties every list at once (the next read waits for a fresh one, or joins the refresh a kept-warm list starts) and
// moves the data generation on, so a refresh that was already running - it may have read the pre-change rows - can never put its answer
// back (the same late-answer rule as F2), and a read that arrives after the change waits for a refresh that STARTED after it. The
// maxAgeMs bound stays the backstop for changes made outside the workbench (the wiki service, a migration, an operator's SQL).
import type { TopicsAnswer } from "../repo/library.ts";

// every list in this process, so a write path can clear them without holding a reference to the route (weakly held: a test app that
// is dropped takes its list with it)
const live = new Set<WeakRef<TopicsCache>>();
export function topicsChanged(): void {
  for (const r of live) {
    const c = r.deref();
    if (c) c.invalidate(); else live.delete(r);
  }
}
// for a write path: `return send(c, X, await topicsWrite(write(...)))` - clears the lists once the write has SETTLED, whichever way
// (rw-topics-pool-bound): a COMMIT that reached the server while the client saw an error (the reply was lost) has hidden the source
// just the same, and a retry would be refused (409) without ever reaching a clear. A clear is cheap and idempotent, so a write that
// failed before its commit clears too. A request refused before it reaches the write does not call this.
export async function topicsWrite<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } finally {
    topicsChanged();
  }
}

export const TOPICS_REFRESH_TIMEOUT_MS = 10_000;

export class TopicsCache {
  private list: { at: number; value: TopicsAnswer } | null = null;
  private inflight: { gen: number; p: Promise<TopicsAnswer> } | null = null;
  // the data generation: moved on by invalidate() (a hide / erase) and by an abandoned (timed-out) refresh; a refresh may set the
  // list only while the generation it started in is still the current one
  private generation = 0;
  // true while an abandoned load (its refresh timed out) has not settled yet: at most one load is ever pending
  private hung = false;
  refreshes = 0; // how many refreshes were started (tests and the load check read it)

  constructor(
    private readonly load: (signal: AbortSignal) => Promise<TopicsAnswer>,
    readonly maxAgeMs: number,
    private readonly now: () => number = () => performance.now(),
    private readonly log: (msg: string) => void = () => {},
    private readonly refreshTimeoutMs: number = TOPICS_REFRESH_TIMEOUT_MS,
  ) {
    if (!(maxAgeMs > 0)) throw new Error("TopicsCache: maxAgeMs must be positive");
    if (!(refreshTimeoutMs > 0)) throw new Error("TopicsCache: refreshTimeoutMs must be positive");
    live.add(new WeakRef(this));
  }

  // a hide / erase committed: no list is served from now on until a refresh that started after this moment has answered
  invalidate(): void {
    this.generation++;
    this.list = null;
    if (this.timer !== undefined) this.refresh().catch((e) => this.log(`[topics] refresh after a change failed: ${(e as Error).message}`));
  }

  private refresh(): Promise<TopicsAnswer> {
    const cur = this.inflight;
    if (cur && cur.gen === this.generation) return cur.p;
    // a refresh that started before an invalidation is still running: its answer is dropped; wait it out and read afresh (never two
    // statements at once - the readers that arrive meanwhile all chain onto the same next refresh)
    if (cur) return cur.p.then(() => this.refresh(), () => this.refresh());
    if (this.hung) {
      return Promise.reject(new Error(`topics refresh not started: an earlier read of the database was abandoned after ${this.refreshTimeoutMs} ms and is still pending`));
    }
    this.refreshes++;
    const gen = this.generation;
    const started = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const abandon = new AbortController();
    const answer = new Promise<TopicsAnswer>((resolve, reject) => {
      timer = setTimeout(() => {
        if (gen === this.generation) this.generation++; // abandon it: a late answer is dropped
        if (!settled) this.hung = true; // its load is still pending: no new load until it settles
        reject(new Error(`topics refresh took over ${this.refreshTimeoutMs} ms`));
        // rw-topics-pool-bound: tell the load it was abandoned, so a Db built on the signal (db.ts poolDb) drops its connection and the
        // load rejects: `hung` clears (below) and the next read starts ONE new load. A load that ignores the signal stays pending.
        abandon.abort();
      }, this.refreshTimeoutMs);
      this.load(abandon.signal).then((value) => {
        settled = true;
        this.hung = false; // only one load is ever pending, so whichever settles is the one that held the slot
        if (gen === this.generation) this.list = { at: started, value }; // an abandoned or pre-change refresh never sets the list
        resolve(value); // no-op once the time limit rejected
      }, (e) => {
        settled = true;
        this.hung = false; // only one load is ever pending, so whichever settles is the one that held the slot
        reject(e);
      });
    });
    const flight: Promise<TopicsAnswer> = answer.finally(() => {
      clearTimeout(timer);
      if (this.inflight?.p === flight) this.inflight = null;
    });
    this.inflight = { gen, p: flight };
    return flight;
  }

  // Keep the list warm (fix round 1, tester attempt 1: a read that runs the statement on a cold database took 3.6-4.1 s): refresh now and
  // then every maxAgeMs/2, whether or not anyone reads, so a reader is answered from a list and never waits for the statement - except a
  // read in the few seconds after the workbench starts, which joins that first refresh (single flight) instead of starting its own. A
  // database restart under a running workbench only makes the next background refresh slower; readers keep the current list. The DB does
  // one refresh per maxAgeMs/2, the same as the busiest reading pattern already costs. The timer never keeps the process alive.
  private timer: ReturnType<typeof setInterval> | undefined;
  start(): this {
    if (this.timer !== undefined) return this;
    const tick = () => { this.refresh().catch((e) => this.log(`[topics] background refresh failed: ${(e as Error).message}`)); };
    tick();
    this.timer = setInterval(tick, Math.max(1, Math.floor(this.maxAgeMs / 2)));
    try { Deno.unrefTimer(this.timer as unknown as number); } catch { /* not Deno: nothing to unref */ }
    return this;
  }
  // Production never calls stop(): the workbench's list lives as long as the process, and the interval is unref'd (above), so it never
  // keeps the process alive at shutdown. stop() is for tests and any embedder that drops the app.
  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  async get(limit: number): Promise<TopicsAnswer> {
    const l = this.list;
    const age = l ? this.now() - l.at : Infinity;
    if (l && age < this.maxAgeMs) {
      if (age >= this.maxAgeMs / 2) {
        this.refresh().catch((e) => this.log(`[topics] background refresh failed: ${(e as Error).message}`));
      }
      return slice(l.value, limit);
    }
    return slice(await this.refresh(), limit);
  }
}

const slice = (v: TopicsAnswer, limit: number): TopicsAnswer => ({ total: v.total, topics: v.topics.slice(0, limit).map((x) => ({ ...x })) });

// the bound the workbench runs with: WORKBENCH_TOPICS_MAX_AGE_MS, a whole number of ms from 1 000 to 3 600 000; anything else = 300 000 (5 min)
export const TOPICS_MAX_AGE_DEFAULT_MS = 300_000;
export function topicsMaxAgeFromEnv(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && /^\d+$/.test(raw.trim()) && n >= 1000 && n <= 3_600_000 ? n : TOPICS_MAX_AGE_DEFAULT_MS;
}
