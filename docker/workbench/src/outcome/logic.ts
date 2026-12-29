// What an import turned into and what it connected to (rwr-import-joinup): the pure rules. No database, no clock.
//
// A connection is worked out at READ time from rows, never stored (so there is no cache to go stale: anchor acceptance 3). The words
// here decide only whether two texts "speak to" each other; every number a person reads is a row count taken in SQL (repo.ts).

// the least words a gap or a text must carry to be matched at all, and how much two private texts must share (proposals, easy to move)
export const MIN_GAP_TERMS = 2;
export const MIN_SHARED_TERMS = 6;
export const MIN_SHARED_SHARE = 0.15; // of the smaller text's words
export const MAX_PRIVATE_CANDIDATES = 200;
export const MAX_TEXT_CHARS = 20_000;
export const MAX_GAPS_SHOWN = 20;
export const MAX_SOURCES_SHOWN = 10;
export const MAX_TOPICS_SHOWN = 8;
export const MIN_SHARED_ENTITIES = 2;

const STOP = new Set([
  "about", "above", "after", "again", "also", "because", "been", "before", "being", "between", "both", "could", "does", "doing", "down",
  "during", "each", "from", "further", "have", "having", "here", "into", "itself", "just", "more", "most", "once", "only", "other", "over",
  "same", "should", "some", "such", "than", "that", "their", "them", "then", "there", "these", "they", "this", "those", "through", "under",
  "until", "very", "were", "what", "when", "where", "which", "while", "will", "with", "would", "your", "yours",
]);

/** the distinct significant words of a text: lower case, letters and digits, four or more characters, no stop word */
export function terms(text: string, max = MAX_TEXT_CHARS): Set<string> {
  const out = new Set<string>();
  for (const w of text.slice(0, max).toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 4 && !STOP.has(w)) out.add(w);
  }
  return out;
}

/** a gap is closed by a text when the text carries EVERY significant word of the gap (and the gap has at least MIN_GAP_TERMS) */
export function gapSpokenTo(gapText: string, textTerms: Set<string>): boolean {
  const g = terms(gapText, 2000);
  if (g.size < MIN_GAP_TERMS) return false;
  for (const t of g) if (!textTerms.has(t)) return false;
  return true;
}

/** two private texts connect when they share at least MIN_SHARED_TERMS words and MIN_SHARED_SHARE of the smaller one's words */
export function textsConnect(a: Set<string>, b: Set<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return false;
  let n = 0;
  for (const t of small) if (big.has(t)) n++;
  return n >= MIN_SHARED_TERMS && n / small.size >= MIN_SHARED_SHARE;
}

/** an entity type counts as a topic when it is one of these; every other type is a name (a person, a tool, a project, an organisation ...) */
export const TOPIC_TYPES: ReadonlySet<string> = new Set(["topic", "concept", "theme"]);
export const isTopicType = (t: string): boolean => TOPIC_TYPES.has(t.toLowerCase());

export interface EntityRow {
  entity_type: string;
  n: number;
  matched: number;
}
export interface EntityCounts {
  topics: number;
  names: number;
  matched: number;
}
export function entityCounts(rows: EntityRow[]): EntityCounts {
  const c: EntityCounts = { topics: 0, names: 0, matched: 0 };
  for (const r of rows) {
    if (isTopicType(r.entity_type)) c.topics += Number(r.n);
    else c.names += Number(r.n);
    c.matched += Number(r.matched);
  }
  return c;
}

export interface Counted {
  passages: number | null;
  claims: number | null;
  topics: number | null;
  names: number | null;
  matched: number | null;
  links: number | null; // the pages (or own items) it was found to go with
  duplicates: number;
}
const add = (a: number | null, b: number | null): number | null => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
/** a batch's totals: the SUM of its items' own row counts (an item with no such rows adds nothing; a figure no item has stays null) */
export function sumCounts(items: Counted[]): Counted {
  let t: Counted = { passages: null, claims: null, topics: null, names: null, matched: null, links: null, duplicates: 0 };
  for (const i of items) {
    t = {
      passages: add(t.passages, i.passages), claims: add(t.claims, i.claims), topics: add(t.topics, i.topics), names: add(t.names, i.names),
      matched: add(t.matched, i.matched), links: add(t.links, i.links), duplicates: t.duplicates + i.duplicates,
    };
  }
  return t;
}
