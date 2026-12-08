// What the Discover tab reads (rwr-lib-discover). Every call goes through lib/api.ts (the one door), for the subject the server resolves:
// this file never names a user, keeps nothing in the browser and sends nothing to a model. Existing routes only, all landed:
//   GET contract/neighbours?id=<slug>&depth=&limit=   (contracts/routes/appendix.ts, repo/knowledge.ts neighbours) the page graph around a page:
//        nodes (page_class, lifecycle, contested, distance) and links ({source, target}: NO type). Read from the library's two hub
//        pages (the compiler-owned `notebooks` and `entities`, wiki-service.mjs "Vault-root home") to get the topics and the sources
//        they hold; read around one source's leaf page for the topics it sits in; read around one topic page for the pages next to it.
//   GET contract/claims?source_id=&limit=             (repo/knowledge.ts claims) the claims with an edge to a source, each with every edge
//        {source_id, edge_type, lifecycle, title}: the ONLY place a typed edge comes from.
// No hubs read was added: the neighbourhoods are computed from the page links on read (model.ts), as the old page graph did.
// What the server withholds stays withheld: a hidden source's title arrives blank, a private-report claim never arrives for anyone but its
// owner, another person's private page never arrives. This file adds no second filter of its own on those; it only drops what is not
// library material (a thought, a note, a hub page) and anything whose shape it does not recognise.
import { api, ApiError } from "../../lib/api";
import { MAX_NODES, isShown, type ClaimRow, type PLink, type PNode } from "./discover-model";

const enc = encodeURIComponent;
const bad = () => new Error("unexpected answer");
const str = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");

// The library's hub pages, by the slug each might have in wiki_pages (wiki-service.mjs writes the vault-root home linking [[entities]] and
// [[notebooks]]; the entities hub is content/entities.md and notebook hubs are content/notebooks/<nb>/<nb>). The live rows were not
// checked from the build host (findings, "Open risk"): a slug with no row answers with no nodes, so every candidate is asked and only the
// ones that exist contribute. This ONE constant is where a wrong guess is fixed.
export const ROOTS = ["notebooks", "entities", "content/notebooks", "content/entities"] as const;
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

export type Library = { nodes: PNode[]; links: PLink[]; truncated: boolean; unread: number };
// The whole map's material: the topics and sources around each hub page (depth 2: hub, topic, source), nearest first, at most 800.
export async function readLibrary(): Promise<Library> {
  const got = await Promise.allSettled(ROOTS.map((r) => walk(r, 2, MAX_NODES)));
  const ok = got.filter((g): g is PromiseFulfilledResult<Walk> => g.status === "fulfilled").map((g) => g.value);
  if (!ok.length) throw bad();
  const roots = new Set<string>(ROOTS);
  const byId = new Map<string, PNode>();
  for (const w of ok) for (const n of w.nodes) {
    if (roots.has(n.id)) continue; // a hub page is an index, never a topic
    const have = byId.get(n.id);
    if (!have || n.distance < have.distance) byId.set(n.id, n);
  }
  const all = [...byId.values()].sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
  const keep = all.slice(0, MAX_NODES);
  const ids = new Set(keep.map((n) => n.id));
  const seen = new Set<string>();
  const links: PLink[] = [];
  for (const w of ok) for (const l of w.links) {
    const k = `${l.source} ${l.target}`;
    if (!ids.has(l.source) || !ids.has(l.target) || seen.has(k)) continue;
    seen.add(k); links.push(l);
  }
  return { nodes: keep, links, truncated: ok.some((w) => w.truncated) || all.length > keep.length, unread: got.length - ok.length };
}

export type Topic = { id: string; title: string };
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
