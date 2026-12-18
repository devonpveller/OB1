// Where each tab's per-day counts come from (rwr-lib-timeline). The strip draws a FEED and knows nothing else, so a tab is wired by
// handing it one:
//   Saved     the person's own reading list and favourites: one count per day of `created_at` (the tab reports its entries).
//   Insights  GET /workbench/contract/attention/insights/days?from=&to= (rwr-ins-api-a): the caller's own attention per UTC day. A day
//             with none is absent from the answer. The route answers state/learning: when attention is off or paused it has no days.
//   Discover  GET /workbench/contract/library/joined-days?from=&to= (rwr-lib-discover-fid): the shared library's active sources and claims
//             that joined per UTC day (created_at). Shared knowledge: the same for every person.
//   For my document  no per-item join date is read yet: the feed says "none" and the strip says so.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { failureText, UnreadableAnswer } from "./failure-text";
import { stateEpoch } from "./state";
import { dayOfInstant, dayToIso, isoToDay, type Day } from "./timeline";
import type { Failure } from "./timeline-span";

export type Noun = { one: string; many: string };
export type FeedView = {
  state: "loading" | "ready" | "failed" | "none" | "off";
  perDay: ReadonlyMap<Day, number>;
  total: number; // everything the tab holds (what the filter can hide from)
  noun: Noun;
  failure?: Failure;
  retry?: () => void;
  note?: string;
};
const EMPTY: ReadonlyMap<Day, number> = new Map();

export const ITEMS: Noun = { one: "item", many: "items" };
export const POINTS: Noun = { one: "attention point", many: "attention points" };

export const noFeed = (note: string): FeedView => ({ state: "none", perDay: EMPTY, total: 0, noun: ITEMS, note });
export const loadingFeed = (noun: Noun = ITEMS): FeedView => ({ state: "loading", perDay: EMPTY, total: 0, noun });

// one count per day from instants (a saved row's created_at); an instant that does not parse counts for no day but is still in the total
export function feedOfInstants(instants: readonly string[], noun: Noun = ITEMS): FeedView {
  const m = new Map<Day, number>();
  for (const s of instants) {
    const d = dayOfInstant(s);
    if (d !== null) m.set(d, (m.get(d) ?? 0) + 1);
  }
  return { state: "ready", perDay: m, total: instants.length, noun };
}

const MAX_DAYS = 400; // the route's own limit
type Days = { state?: unknown; learning?: unknown; days?: unknown };

export function useInsightsFeed(first: Day, last: Day, enabled: boolean, nonce = 0): FeedView {
  const [view, setView] = useState<FeedView>(loadingFeed(POINTS));
  const [tries, setTries] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const from = Math.max(first, last - (MAX_DAYS - 1));
    setView((v) => (v.state === "ready" ? v : loadingFeed(POINTS)));
    api<Days>("GET", `/workbench/contract/attention/insights/days?from=${dayToIso(from)}&to=${dayToIso(last)}`).then(
      ({ data }) => {
        if (!live || !alive.current) return;
        if (!data || !Array.isArray(data.days)) throw new UnreadableAnswer("no days");
        if (data.learning === false || data.state === "off") { setView({ state: "off", perDay: EMPTY, total: 0, noun: POINTS }); return; }
        const m = new Map<Day, number>();
        let total = 0;
        for (const r of data.days as { day?: unknown; points?: unknown }[]) {
          const d = typeof r?.day === "string" ? isoToDay(r.day) : null;
          const p = typeof r?.points === "number" && Number.isFinite(r.points) ? r.points : 0;
          if (d !== null) { m.set(d, (m.get(d) ?? 0) + p); total += p; }
        }
        setView({ state: "ready", perDay: m, total: Math.round(total), noun: POINTS });
      },
    ).catch((e: unknown) => {
      if (!live || !alive.current) return;
      const detail = e instanceof ApiError ? `Reading GET /workbench/contract/attention/insights/days: HTTP ${e.status}` : `Reading GET /workbench/contract/attention/insights/days: ${failureText(e).message}`;
      setView({ state: "failed", perDay: EMPTY, total: 0, noun: POINTS, failure: { what: e instanceof ApiError ? "the server answered with a problem" : "the answer was not what was expected", detail }, retry });
    });
    return () => { live = false; };
  }, [first, last, enabled, tries, retry, nonce]); // nonce: the Insights tab changed the switch or a don't-track topic (rwr-ins-ui-a)
  return view;
}

// Discover: how many items joined the shared library each day (sources and claims together; the strip's unit is "item")
export function useJoinedFeed(first: Day, last: Day, enabled: boolean): FeedView {
  const [view, setView] = useState<FeedView>(loadingFeed(ITEMS));
  const [tries, setTries] = useState(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const epoch = stateEpoch();
    const from = Math.max(first, last - (MAX_DAYS - 1));
    setView((v) => (v.state === "ready" ? v : loadingFeed(ITEMS)));
    api<{ days?: unknown }>("GET", `/workbench/contract/library/joined-days?from=${dayToIso(from)}&to=${dayToIso(last)}`).then(
      ({ data }) => {
        if (!live || !alive.current || epoch !== stateEpoch()) return;
        if (!data || !Array.isArray(data.days)) throw new Error("unexpected answer");
        const m = new Map<Day, number>();
        let total = 0;
        for (const r of data.days as { day?: unknown; sources?: unknown; claims?: unknown }[]) {
          const d = typeof r?.day === "string" ? isoToDay(r.day) : null;
          const n = (typeof r?.sources === "number" && Number.isFinite(r.sources) ? r.sources : 0) + (typeof r?.claims === "number" && Number.isFinite(r.claims) ? r.claims : 0);
          if (d !== null) { m.set(d, (m.get(d) ?? 0) + n); total += n; }
        }
        setView({ state: "ready", perDay: m, total, noun: ITEMS });
      },
    ).catch((e: unknown) => {
      if (!live || !alive.current || epoch !== stateEpoch()) return;
      const detail = e instanceof ApiError ? `Reading GET /workbench/contract/library/joined-days: HTTP ${e.status}` : "Reading GET /workbench/contract/library/joined-days: no usable answer";
      setView({ state: "failed", perDay: EMPTY, total: 0, noun: ITEMS, failure: { what: e instanceof ApiError ? "the server answered with a problem" : "the answer was not what was expected", detail }, retry });
    });
    return () => { live = false; };
  }, [first, last, enabled, tries, retry]);
  return view;
}
