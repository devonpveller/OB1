// The shared search hook and its request (rwr-picker). The Ctrl+K overlay (rwr-search) calls these same exports,
// so the picker and the overlay ask the same route the same way and get the same results.
// Through lib/api.ts only (same-origin /workbench/*). NOTHING is cached here or anywhere: no module-level
// store, no browser storage - a private result lives only in the state of the component showing it.
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { failureText, UnreadableAnswer } from "../../lib/failure-text";
import { itemFromHit, type PickerItem, type PickerScope, type SearchHit } from "./model";

export const MIN_QUERY = 2; // the route's own minimum (q min 2)
export const SEARCH_LIMIT = 50; // the route's own ceiling (per kind)
export const SEARCH_URL = "/workbench/contract/search";

// `limit` (optional) asks for fewer than the route's ceiling, e.g. Home's ask box shows ten; it is clamped to 1..SEARCH_LIMIT.
export type SearchSpec = { q: string; scope: PickerScope; limit?: number };
export type MineSearch = (q: string, signal: AbortSignal) => Promise<PickerItem[]>;

// One request, ALL kinds: kind (and every other) filter is applied to this answer by model.ts, so the filtered
// list is always a subset of what Ctrl+K gets for the same query and scope, and counts are live without extra calls.
export function searchUrl(spec: SearchSpec): string {
  const limit = spec.limit === undefined || !Number.isFinite(spec.limit) ? SEARCH_LIMIT : Math.min(Math.max(1, Math.floor(spec.limit)), SEARCH_LIMIT);
  const p = new URLSearchParams({ q: spec.q.trim(), limit: String(limit) });
  if (spec.scope.kind === "document" && spec.scope.refineryId) p.set("refinery_id", spec.scope.refineryId);
  return `${SEARCH_URL}?${p.toString()}`;
}

export async function searchLibrary(spec: SearchSpec): Promise<PickerItem[]> {
  const r = await api<{ results?: unknown }>("GET", searchUrl(spec));
  // A 200 that is not the expected JSON (an expired sign-in page, a proxy page, a wrong shape: api() turns unparsable
  // text into {text}) is a FAILED search, never an empty one - the same rule as Home's listOf (rwr-picker-r2 F1).
  const results = r.data && typeof r.data === "object" ? (r.data as { results?: unknown }).results : undefined;
  if (!Array.isArray(results)) throw new UnreadableAnswer("no results");
  return (results as SearchHit[]).map(itemFromHit);
}

// Results held in MEMORY for a query and scope by the caller (the overlay: kept-query's per-person cache, dropped with the person): the hook shows
// them at once and asks again (stale-while-revalidate). Never written anywhere.
export type SearchCache = { get(key: string): PickerItem[] | undefined; set(key: string, items: PickerItem[]): void };

export type SearchState = { items: PickerItem[]; loading: boolean; error: string | null; query: string; mineUnavailable: boolean; ownUnavailable: boolean };

export function useLibrarySearch(q: string, scope: PickerScope, opts: { mineSearch?: MineSearch; ownSearch?: MineSearch; debounceMs?: number; limit?: number; cache?: SearchCache } = {}): SearchState {
  // `mineSearch` is asked ONLY in the "library and my thoughts" scope (the own thoughts); `ownSearch` is asked in EVERY scope (the
  // person's own documents, rwr-search): its rows are marked private only if the search itself says so, and a failure of it
  // costs only its own rows (said by ownUnavailable), never the library's.
  const { mineSearch, ownSearch, debounceMs = 250, limit, cache } = opts;
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const [state, setState] = useState<SearchState>({ items: [], loading: false, error: null, query: "", mineUnavailable: false, ownUnavailable: false });
  const seq = useRef(0);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  // scope identity is by key: an inline `{kind:"library"}` literal must not restart the search every render
  const scopeKey = scope.kind === "document" ? `document:${scope.refineryId ?? ""}` : scope.kind;
  useEffect(() => {
    const query = q.trim();
    const my = ++seq.current;
    if (query.length < MIN_QUERY) {
      setState({ items: [], loading: false, error: null, query, mineUnavailable: false, ownUnavailable: false });
      return;
    }
    const ctl = new AbortController();
    const ck = `${scopeKey}${query.toLowerCase()}`;
    const held = cacheRef.current?.get(ck);
    setState((s) => (held ? { items: held, loading: true, error: null, query, mineUnavailable: false, ownUnavailable: false } : { ...s, loading: true, error: null }));
    const t = setTimeout(async () => {
      try {
        const sc = scopeRef.current;
        const wantMine = sc.kind === "library+mine";
        const [lib, mine, own] = await Promise.all([
          searchLibrary({ q: query, scope: sc, limit }),
          wantMine && mineSearch ? mineSearch(query, ctl.signal).catch(() => null) : Promise.resolve([] as PickerItem[]),
          ownSearch ? ownSearch(query, ctl.signal).catch(() => null) : Promise.resolve([] as PickerItem[]),
        ]);
        if (my !== seq.current) return;
        // an item the own-thoughts search returns is private by definition; the library's own keep their flag
        const mineMarked = (mine ?? []).map((i) => ({ ...i, private: true }));
        const items = [...lib, ...(own ?? []), ...mineMarked];
        cacheRef.current?.set(ck, items);
        setState({ items, loading: false, error: null, query, mineUnavailable: wantMine && (!mineSearch || mine === null), ownUnavailable: own === null });
      } catch (e) {
        if (my !== seq.current) return;
        setState({ items: [], loading: false, error: failureText(e).message, query, mineUnavailable: false, ownUnavailable: false });
      }
    }, debounceMs);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q, scopeKey, mineSearch, ownSearch, debounceMs, limit]);
  return state;
}
