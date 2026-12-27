// What the Discover tab reads (rwr-lib-discover). Every call goes through lib/api.ts (the one door), for the subject the server resolves:
// this file never names a user, keeps nothing in the browser and sends nothing to a model. Routes, all server-side and landed in this item's
// OB1 branch or before:
//   GET contract/library/topics?limit=    (NEW in fix round 1: contracts/routes/library.ts, repo/library.ts topics) the library's topics, most
//        sources first, with the exact total: the map's neighbourhoods and their sizes.
//   GET contract/neighbours?id=<slug>&depth=&limit=   (contracts/routes/appendix.ts, repo/knowledge.ts neighbours) the page graph around a page:
//        nodes (page_class, lifecycle, contested, distance) and links ({source, target}: NO type). Read around one topic page for the pages
//        inside it, around one source's leaf page for the topics it sits in.
//   GET contract/claims?source_id=&limit=             (repo/knowledge.ts claims) the claims with an edge to a source, each with every edge
//        {source_id, edge_type, lifecycle, title}: the ONLY place a typed edge comes from.
// What the server withholds stays withheld: a hidden source's title arrives blank, a private-report claim never arrives for anyone but its
// owner. This file adds no second filter of its own on those; it only drops what is not library material (a thought, a note, a hub page) and
// anything whose shape it does not recognise.
import { api, ApiError } from "../../lib/api";
import { MAX_NODES, TOPICS_ASKED, hoodsOf, isShown, type ClaimRow, type Hood, type PLink, type PNode } from "./discover-model";

const enc = encodeURIComponent;
const bad = () => new Error("unexpected answer");
const str = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SOURCE_PAGE = "content/source/";
export const sourceIdOf = (pageId: string): string | null => {
  if (!pageId.startsWith(SOURCE_PAGE)) return null;
  const id = pageId.slice(SOURCE_PAGE.length);
  return UUID.test(id) ? id.toLowerCase() : null;
};

function nodeOf(x: any): PNode | null {
  if (!x || typeof x.id !== "string" || !isShown(x.page_class)) return null;
  return {
    id: x.id, title: str(x.title, 300), cls: x.page_class, lifecycle: typeof x.lifecycle === "string" ? x.lifecycle : null,
    contested: x.contested === true, distance: Number.isInteger(x.distance) ? x.distance : 0,
  };
}

type Walk = { nodes: PNode[]; links: PLink[]; truncated: boolean; root: string };
async function walk(slug: string, depth: number, limit: number): Promise<Walk> {
  const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(slug)}&depth=${depth}&limit=${limit}`);
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.links)) throw bad();
  const nodes: PNode[] = [];
  const seen = new Set<string>();
  for (const x of data.nodes) { const n = nodeOf(x); if (n && !seen.has(n.id)) { seen.add(n.id); nodes.push(n); } }
  const links: PLink[] = data.links.filter((l: any) => l && typeof l.source === "string" && typeof l.target === "string").map((l: any) => ({ source: l.source as string, target: l.target as string }));
  return { nodes, links, truncated: data.truncated === true, root: str(data.root, 300) };
}

// The map: the library's topics as the server counts them, the ones with the most sources first, and the exact number of topics there are.
// (A page-graph walk from a hub page cannot do this: it gives an arbitrary 200 neighbours per step, and on the live library the one hub
// page that exists, content/entities, has ~5,000 links over ~57,000 entity pages.)
export type Library = { hoods: Hood[]; total: number };
export async function readLibrary(): Promise<Library> {
  const { data } = await api<any>("GET", `/workbench/contract/library/topics?limit=${TOPICS_ASKED}`);
  if (!data || !Array.isArray(data.topics) || !Number.isInteger(data.total)) throw bad();
  const rows = data.topics.filter((t: any) => t && typeof t.slug === "string" && isShown(t.page_class) && t.page_class !== "source" && Number.isInteger(t.sources) && Number.isInteger(t.not_active));
  return { hoods: hoodsOf(rows.map((t: any) => ({ slug: t.slug, title: str(t.title, 300), page_class: t.page_class, sources: t.sources, not_active: t.not_active }))), total: data.total as number };
}

// Inside one topic: the topic page and the pages next to it. The walk gives at most 200 neighbours of a page (the server's own step cap), an
// arbitrary 200 when there are more; `truncated` and the topic's exact counts let the screen say "N of M".
export async function readHood(slug: string): Promise<{ members: PNode[]; truncated: boolean }> {
  const w = await walk(slug, 1, MAX_NODES);
  const members = [...w.nodes].sort((a, b) => (a.cls === b.cls ? (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1) : a.cls < b.cls ? -1 : 1));
  return { members, truncated: w.truncated };
}

export type Topic = { id: string; title: string };
// What a failed read may say in "Show details": ONLY a fixed sentence picked by the answer's status class. Never the server's own text, a
// body, a url, an id or a message (R4: no raw server text on the page).
export function whyFailed(e: unknown, what = "the topics"): string {
  const st = e instanceof ApiError ? e.status : -1;
  if (st === 0 || st < 0) return "The page could not get an answer from the library. The connection may be down, or the read was refused here.";
  if (st === 401 || st === 403) return "The library refused this read (HTTP " + st + "). You may need to sign in again.";
  if (st === 408 || st === 429 || st === 503 || st === 504) return "The library was busy or slow (HTTP " + st + "). Trying again in a moment often works.";
  if (st >= 500) return "The library had a problem reading this (HTTP " + st + "). It was not your doing; trying again may work.";
  return "The library answered with HTTP " + st + " instead of " + what + ".";
}
export async function readTopicsOf(sourceId: string): Promise<Topic[]> {
  const w = await walk(`${SOURCE_PAGE}${sourceId}`, 1, 60);
  const out: Topic[] = [];
  for (const n of w.nodes) if (n.distance >= 1 && (n.cls === "entity" || n.cls === "notebook") && n.title.trim() && !out.some((t) => t.id === n.id)) out.push({ id: n.id, title: n.title.trim() });
  return out;
}

export type TopicPage = { id: string; title: string; cls: "entity" | "notebook" | "source"; lifecycle: string | null; contested: boolean };
export async function readPagesNear(slug: string): Promise<{ pages: TopicPage[]; truncated: boolean }> {
  const w = await walk(slug, 1, 200);
  return { pages: w.nodes.filter((n) => n.id !== slug && n.distance >= 1).map((n) => ({ id: n.id, title: n.title, cls: n.cls, lifecycle: n.lifecycle, contested: n.contested })), truncated: w.truncated };
}

// The claims that have an edge to this source, with their typed edges. [] when the source has none, or when it is hidden to this caller
// (the server answers a hidden source's selector like a missing one).
export async function readClaimsOf(sourceId: string): Promise<ClaimRow[]> {
  try {
    const { data } = await api<any>("GET", `/workbench/contract/claims?source_id=${enc(sourceId)}&limit=200`);
    if (!data || !Array.isArray(data.claims)) throw bad();
    return data.claims.filter((c: any) => c && typeof c.id === "string").map((c: any): ClaimRow => ({
      id: c.id, text: str(c.text, 2000), contradicted: c.contradicted === true,
      edges: (Array.isArray(c.sources) ? c.sources : []).filter((e: any) => e && typeof e.source_id === "string").map((e: any) => ({
        type: str(e.edge_type, 40), sourceId: e.source_id as string, lifecycle: str(e.lifecycle, 20) || "active", title: str(e.title, 300),
      })),
    }));
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return [];
    throw e;
  }
}

// ── rwr-lib-discover-fid: when things joined, and the two filters Home links to ──
// GET contract/library/joined?ids=  (contracts/routes/library.ts + repo/library.ts joinedOf): the join moment (created_at) of each id that is an
// ACTIVE shared source or claim; any other id is simply absent. At most 200 ids a read, so a longer list goes in batches. An answer that is not
// the shape asked for is an error, never "nothing joined".
export const JOINED = { batch: 200 }; // an object so a test can make the batch small (a neighbourhood of 800 pages is four reads)
export async function readJoined(ids: string[]): Promise<Map<string, string>> {
  const { data } = await api<any>("GET", `/workbench/contract/library/joined?ids=${ids.map(enc).join(",")}`);
  if (!data || !Array.isArray(data.items)) throw bad();
  const out = new Map<string, string>();
  for (const x of data.items) if (x && typeof x.id === "string" && typeof x.joined_at === "string") out.set(x.id.toLowerCase(), x.joined_at);
  return out;
}

// GET contract/library/recent?days=7 : `?added=week` (what Home's "New in the library" card counts). The exact totals and the newest 50.
export type RecentWeek = { sources: { id: string; title: string }[]; sourcesTotal: number; claimsTotal: number };
export async function readRecentWeek(): Promise<RecentWeek> {
  const { data } = await api<any>("GET", "/workbench/contract/library/recent?days=7&limit=50");
  if (!data || !Array.isArray(data.sources) || !Number.isInteger(data.sources_total) || !Number.isInteger(data.claims_total)) throw bad();
  return {
    sources: data.sources.filter((s: any) => s && typeof s.id === "string").map((s: any) => ({ id: s.id as string, title: str(s.title, 300) })),
    sourcesTotal: data.sources_total as number, claimsTotal: data.claims_total as number,
  };
}

// GET contract/library/waiting-claims : `?backing=one-source` (active claims backed by exactly one active source, not contradicted). The exact total and the newest 50.
export type Waiting = { claims: { id: string; text: string }[]; total: number };
export async function readWaiting(): Promise<Waiting> {
  const { data } = await api<any>("GET", "/workbench/contract/library/waiting-claims?limit=50");
  if (!data || !Array.isArray(data.claims) || !Number.isInteger(data.total)) throw bad();
  return { claims: data.claims.filter((c: any) => c && typeof c.id === "string").map((c: any) => ({ id: c.id as string, text: str(c.text, 600) })), total: data.total as number };
}
