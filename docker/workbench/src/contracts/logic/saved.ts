// rwr-saved: the pure parts of the Saved reads (no database): what a saved item shows for the state its item is in now, and how
// favourites are grouped by topic.

export interface SavedView {
  state: string;
  reason: string | null;
  title: string | null;
  snippet: string | null;
  url: string | null;
  topics: string[];
  private: boolean;
}

export const UNAVAILABLE: SavedView = { state: "unavailable", reason: null, title: null, snippet: null, url: null, topics: [], private: false };

// An item that is not active shows its state and reason and NONE of its words: a hidden, cut-loose, retracted or erased item
// never shows a (stale) title, a snippet, a link or a topic.
export function hidden(state: string, reason: string | null, isPrivate = false): SavedView {
  return { state, reason, title: null, snippet: null, url: null, topics: [], private: isPrivate };
}

export const cut = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + "…";
};

export const strList = (v: unknown, max = 8): string[] =>
  (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && x.trim() !== "").slice(0, max);

export const CLAIM_REASON: Record<string, string> = {
  retracted: "this claim was retracted",
  superseded: "a newer claim replaced this one",
};

export interface Grouped<T> {
  topic: string | null;
  items: T[];
}

// Favourites grouped by topic: an item appears under each of its topics; an item with none (or none to show) is in the group
// whose topic is null, which comes last. Groups are in alphabetical order, the items in the order given.
export function groupByTopic<T extends { view: { topics: string[] } }>(items: T[]): Grouped<T>[] {
  const by = new Map<string, T[]>();
  const none: T[] = [];
  for (const it of items) {
    const topics = [...new Set(it.view.topics)];
    if (topics.length === 0) none.push(it);
    for (const t of topics) {
      const l = by.get(t);
      if (l) l.push(it);
      else by.set(t, [it]);
    }
  }
  const groups: Grouped<T>[] = [...by.entries()]
    .sort((a, b) => a[0].toLowerCase().localeCompare(b[0].toLowerCase()) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([topic, list]) => ({ topic, items: list }));
  if (none.length) groups.push({ topic: null, items: none });
  return groups;
}
