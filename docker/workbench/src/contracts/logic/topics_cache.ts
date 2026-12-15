// rw-discover-topics-speed: the ONE shared list behind GET contract/library/topics.
//
// What it holds: the first TOPICS_CAP (300, the route's cap) topics of repo/library.ts topics() and their exact total - shared
// knowledge only. topics() reads wiki_pages, public.sources and public.source_tombstones and nothing per user (a private claim,
// a held source, a private inlet source and a private idea report are not rows it reads; the wiki guards keep a page that shows
// one out of wiki_pages), and no caller identity reaches it. So there is ONE list for every caller: it is never keyed by caller,
// and a request's `limit` only slices the list (the order, sources DESC then slug, is total, so the first N of 300 are exactly
// what LIMIT N returns).
//
// How old it may be (the stated bound, maxAgeMs; the workbench passes WORKBENCH_TOPICS_MAX_AGE_MS, default 60 000 ms):
//  - age < maxAgeMs/2: served as it is;
//  - maxAgeMs/2 <= age < maxAgeMs: served as it is, and ONE refresh starts in the background (a reader never waits for it, so a
//    refresh never blocks a read and never leaves the route with an empty list);
//  - age >= maxAgeMs, or no list yet: the read waits for a refresh (a cold read: one statement, bounded by its 8 s timeout).
//  A list is never served at or past maxAgeMs. Its age is counted from the moment its refresh STARTED, so the whole statement
//  time counts against the bound. A failed refresh keeps the old list only while it is younger than maxAgeMs; after that the
//  read's own refresh fails the read as today (the route's error answer), it never serves an older list.
// Load: at most one refresh is in flight at any time (single flight): many opens at once, and every open within maxAgeMs/2 of
// a refresh, share it, so the DB does one refresh per maxAgeMs/2 at most however often Discover is opened.
import type { TopicsAnswer } from "../repo/library.ts";

export class TopicsCache {
  private list: { at: number; value: TopicsAnswer } | null = null;
  private inflight: Promise<TopicsAnswer> | null = null;
  refreshes = 0; // how many refreshes were started (tests and the load check read it)

  constructor(
    private readonly load: () => Promise<TopicsAnswer>,
    readonly maxAgeMs: number,
    private readonly now: () => number = () => Date.now(),
    private readonly log: (msg: string) => void = () => {},
  ) {
    if (!(maxAgeMs > 0)) throw new Error("TopicsCache: maxAgeMs must be positive");
  }

  private refresh(): Promise<TopicsAnswer> {
    if (!this.inflight) {
      this.refreshes++;
      const started = this.now();
      this.inflight = this.load()
        .then((value) => {
          this.list = { at: started, value };
          return value;
        })
        .finally(() => {
          this.inflight = null;
        });
    }
    return this.inflight;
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

// the bound the workbench runs with: WORKBENCH_TOPICS_MAX_AGE_MS, a whole number of ms from 1 000 to 600 000; anything else = 60 000
export const TOPICS_MAX_AGE_DEFAULT_MS = 60_000;
export function topicsMaxAgeFromEnv(raw: string | undefined): number {
  const n = Number(raw);
  return raw !== undefined && /^\d+$/.test(raw.trim()) && n >= 1000 && n <= 600_000 ? n : TOPICS_MAX_AGE_DEFAULT_MS;
}
