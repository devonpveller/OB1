// What the Find sources tool reads (rwr-doc-find-tool). Every call goes through lib/api.ts (the one door); nothing names a user and no result is kept
// anywhere (the query is kept by lib/kept-query.ts, the box "find"; results are fetched again). The routes are the workbench's own, all existing:
//   GET documents/references?path=            what the document cites now (a result that is cited is never listed)
//   GET contract/documents/pending-refs?path=  what already waits in To place (left out of the list, and counted)
//   GET contract/documents/coverage?path=      the document's topics (the Topics tool's own read): their names are what the search is aimed at
//   GET documents/candidates?path=&q=          the existing search read: sources and research reports among its hits
//   POST contract/documents/pending-refs       Add to references (an added row leaves the list)
// Scoping the search to a document's topics WOULD need a route that does not exist (a search read that takes a topic list or a hub id). The existing
// search read matches the WHOLE query as one piece of text (a source's title or text must contain it: contracts/repo/knowledge.ts search), so the
// topic names cannot be added to the person's words. Until such a route exists the tool makes these reads, all at once: the person's words as typed,
// and one search by each topic NAME (at most TOPIC_SEARCHES, the hubs the Topics tool reads). A topic search adds a source whose title or snippet shows the
// typed words (it may lie beyond the typed search's cap of 25) and names the topic on a row whose title or snippet holds that name as whole words (mergeRows). A document with no topic names (or whose topics could not be
// read) gets the typed words alone, and the tool says so. Every read is given up at FIND_READ_MS (its request is aborted): none can hold the tool for ever.
import { readBack, type ReadBack } from "../../lib/lost-answer";
import { findCandidates, readHolders, readPending, type Candidate, type HolderRow, type PendingRow } from "./refs-data";
import { isBareId, readHubs, type Hub } from "./topics-data";

export const FIND_READ_MS = { ms: 12000 };
export const TOPIC_SEARCHES = 5; // topics whose names the search is aimed at (the Topics tool reads the same hubs)
export const MIN_LETTERS = 2;
export const CANDIDATE_CAP = 25;  // documents/candidates returns at most this many sources (newest first): at the cap, uncited matches may be left out
export const SNIPPET_MAX = 300;   // the snippet is the first 300 characters of the source's text (contracts/repo/knowledge.ts search)

export type FoundRow = { id: string; title: string; snippet: string; kind: "source" | "report"; topics: string[]; tags: string[] };
export type Found = {
  term: string;                          // the words that were sent (trimmed): every sentence about this list speaks of these, never of the box
  rows: FoundRow[];                      // every source and research report KNOWN to match them, each once: the ones with a topic first
  capped: boolean;                       // the typed search returned CANDIDATE_CAP or more: there may be matches nobody has seen
  cited: Set<string>;                    // lowercased ids the document cited when this was read
  queued: Set<string>;                   // lowercased ids already waiting in To place when this was read (only when queuedKnown)
  queuedKnown: boolean;
  topics: "used" | "none" | "unread";    // used: the search was aimed at the document's topic names; none: it has none; unread: they could not be read
  searches: number;                      // the topic searches made (one per topic name)
  unanswered: number;                    // of them, how many gave no answer in time or failed (a row or its topic may then be missing)
};
// why a search made no list at all: what the document cites could not be read (a result could be a source it already cites), or no search answered
// "who": who is signed in could not be read, so the words were not sent; "person": another person is signed in (the tool drops everything)
export class FindFailed extends Error {
  constructor(public why: "cited" | "search" | "who" | "person") { super(why); this.name = "FindFailed"; }
}

/** The topic names to aim at: the hubs' own titles, each once, never an id and never the neutral label of a lone cited source. */
export function topicNamesOf(hubs: { title: string }[]): string[] {
  const out: string[] = [];
  for (const h of hubs) {
    const t = h.title.replace(/\s+/g, " ").trim();
    if (!t || isBareId(t) || t === "a source you cited") continue;
    if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= TOPIC_SEARCHES) break;
  }
  return out;
}

const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Is `phrase` in `text` as whole words (no letter, digit or _ touching it)? `cut`: the text was cut off at its end, so a match ending there does not count. */
export function wholeWords(text: string, phrase: string, cut = false): boolean {
  const rx = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])${escapeRx(phrase)}(?![\\p{L}\\p{M}\\p{N}_])`, "giu");
  for (const m of text.matchAll(rx)) if (!cut || (m.index ?? 0) + m[0].length < text.length) return true;
  return false;
}
const namesTopic = (c: Candidate, topic: string) => wholeWords(c.title, topic) || wholeWords(c.snippet, topic, Array.from(c.snippet).length >= SNIPPET_MAX);
// the server's search finds a source whose title or text holds the whole query: when the title or the snippet it sent shows it, the match is certain
const showsPhrase = (c: Candidate, term: string) => [c.title, c.snippet].some((t) => t.toLowerCase().includes(term.toLowerCase()));
const isSource = (c: Candidate): c is Candidate & { kind: "source" | "report" } => c.kind === "source" || c.kind === "report";

/**
 * The sources KNOWN to match the words, each once: the typed words' hits, and a topic search's hit whose title or snippet shows the words (it may lie beyond the
 * typed search's cap). A row names a topic only when that topic's own search returned it AND its title or snippet holds the topic's name as whole words: a
 * substring hit ("AI" in "maintain") or a hit deeper in the text than the snippet names nothing. Rows with a topic come first.
 */
export function mergeRows(term: string, typed: Candidate[], perTopic: { topic: string; list: Candidate[] }[]): FoundRow[] {
  const rows = new Map<string, FoundRow>();
  const add = (c: Candidate & { kind: "source" | "report" }) => {
    const key = c.id.toLowerCase();
    if (!rows.has(key)) rows.set(key, { id: c.id, title: c.title, snippet: c.snippet, kind: c.kind, topics: [], tags: c.tags });
  };
  typed.filter(isSource).forEach(add);
  for (const { list } of perTopic) list.filter(isSource).filter((c) => showsPhrase(c, term)).forEach(add);
  for (const { topic, list } of perTopic) {
    for (const c of list.filter(isSource)) {
      const row = rows.get(c.id.toLowerCase());
      if (row && !row.topics.includes(topic) && namesTopic(c, topic)) row.topics.push(topic);
    }
  }
  const all = [...rows.values()];
  return [...all.filter((r) => r.topics.length > 0), ...all.filter((r) => r.topics.length === 0)];
}

export type Gone = "cited" | "waiting";
/** What is left to show, and where the rest went: cited in the document, or waiting in To place (a row added from this list is one of the two). */
export function visibleRows(f: Found, gone: ReadonlyMap<string, Gone>): { rows: FoundRow[]; waiting: number; cited: number } {
  const rows: FoundRow[] = [];
  let waiting = 0, cited = 0;
  for (const r of f.rows) {
    const k = r.id.toLowerCase();
    const went = f.cited.has(k) ? "cited" : gone.get(k) ?? (f.queuedKnown && f.queued.has(k) ? "waiting" : null);
    if (went === "cited") cited++;
    else if (went === "waiting") waiting++;
    else rows.push(r);
  }
  return { rows, waiting, cited };
}

// At most this many reads of one search are in flight at once (the side reads, then the typed words and the topic names together)
export const FIND_AT_ONCE = 3;
// Run the tasks with at most `limit` in flight, in order; the answers come back in the tasks' order.
async function pool<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const lane = async () => { while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); } };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, lane));
  return out;
}

/**
 * One search: 3 side reads (what is cited, what waits, the topics), then the typed words and at most TOPIC_SEARCHES topic names, which is at most
 * 1 + 5 reads of the search route, never more than FIND_AT_ONCE in flight. Every read is cut at FIND_READ_MS; `cancel` (a newer search, or the tool
 * closing) aborts every request still open.
 */
export async function runFind(path: string, term: string, cancel?: AbortSignal, who?: () => Promise<"same" | "other" | "unknown">): Promise<Found> {
  const ms = FIND_READ_MS.ms;
  // a read that also stops when the search is cancelled
  const one = <T,>(read: (s: AbortSignal) => Promise<T>): Promise<ReadBack<T>> => cancel?.aborted ? Promise.resolve({ ok: false }) : readBack((inner) => {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    inner.addEventListener("abort", stop); cancel?.addEventListener("abort", stop);
    if (cancel?.aborted) stop();
    return read(ctl.signal).finally(() => { inner.removeEventListener("abort", stop); cancel?.removeEventListener("abort", stop); });
  }, ms);
  const [holders, pending, hubs] = await pool([
    () => one((s) => readHolders(path, s)),
    () => one((s) => readPending(path, s)),
    () => one((s) => readHubs(path, s)),
  ] as (() => Promise<any>)[], FIND_AT_ONCE) as [Awaited<ReturnType<typeof one<HolderRow[]>>>, Awaited<ReturnType<typeof one<{ rows: PendingRow[]; total: number }>>>, Awaited<ReturnType<typeof one<{ hubs: Hub[] }>>>];
  if (cancel?.aborted) throw new FindFailed("search");
  // asked right before the words (and the document's topic names) leave the page: another person signed in meanwhile receives none of them
  const there = who ? await who() : "same";
  if (cancel?.aborted) throw new FindFailed("search");
  if (there !== "same") throw new FindFailed(there === "other" ? "person" : "who");
  if (!holders.ok) throw new FindFailed("cited");
  const names = hubs.ok ? topicNamesOf(hubs.value.hubs) : [];
  const got = await pool([
    () => one((s) => findCandidates(path, term, s)),
    ...names.map((t) => () => one((s) => findCandidates(path, t, s))),
  ], FIND_AT_ONCE);
  const typed = got[0];
  if (cancel?.aborted || !typed.ok) throw new FindFailed("search");
  const answered: { topic: string; list: Candidate[] }[] = [];
  names.forEach((t, i) => { const g = got[i + 1]; if (g.ok) answered.push({ topic: t, list: g.value }); });
  return {
    term,
    rows: mergeRows(term, typed.value, answered),
    capped: typed.value.filter(isSource).length >= CANDIDATE_CAP,
    cited: new Set(holders.value.map((h) => h.source_id.toLowerCase())),
    queued: new Set(pending.ok ? pending.value.rows.flatMap((r) => (r.source_id ? [r.source_id.toLowerCase()] : [])) : []),
    queuedKnown: pending.ok,
    topics: !hubs.ok ? "unread" : names.length ? "used" : "none",
    searches: names.length,
    unanswered: names.length - answered.length,
  };
}
