// What the Topics tab reads (rwr-doc-topics). Every call goes through lib/api.ts (the one door); this file never names a user,
// never sends a user field, and keeps nothing in the browser (no storage, no cache, no title). All reads are the caller's own.
//   GET contract/documents/coverage?path=   { hubs: [{ centre, seeds, links: [{kind, id}], thin, contested, ... }], sessions: [{ id }] }
//                                           the topics the document's references fall into (the hub context, computed on read)
//   GET contract/references/<id>            a source's title, to NAME the reference a topic was reached through
//   GET contract/neighbours?id=&depth=1     the pages next to a topic's centre: the nearby topics
//   GET contract/sessions?state=running     every running session as a card; an open "interhub" branch of one of THIS document's
//                                           research runs is a pair of topics the run found thinly connected ("unclear between")
// Adding one of those as a gap is the Coverage tab's own write (POST contract/gaps, origin "topic"); the list there is the
// authority for "already a gap" and the server's 409 is the backstop.
import { api, ApiError } from "../../lib/api";
import { normalizeGapText } from "./coverage-data";
import { readSourceTitle } from "./refs-data";

// "See the gaps on the map" opens Library > For my document, which is rwr-lib-fordoc (phase 2). Until that tab is built the
// button is not shown at all (a link to a placeholder is a dead end). The item that builds it flips this.
export const GAPS_MAP_READY = false;

export const NEARBY_PER_TOPIC = 8;   // nearby pages kept per topic centre
export const HUBS_NEARBY = 6;        // the topics (centres) whose neighbours are read: one request each
export const TITLES_READ = 24;       // reference titles read to name the topics' references

export type Link = { kind: string; id: string };
export type Hub = { slug: string; title: string; thin: boolean; contested: boolean; sources: number; why: string[]; links: Link[]; seeds: string[] };
export type Via = { key: string; kind: string; label: string };
export type Nearby = { id: string; title: string; from: string };
export type Between = { text: string; key: string; run: string };

const enc = encodeURIComponent;
const bad = () => new Error("unexpected answer");
const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function readHubs(path: string): Promise<{ hubs: Hub[]; runs: string[] }> {
  const { data } = await api<any>("GET", `/workbench/contract/documents/coverage?path=${enc(path)}`);
  if (!data || !Array.isArray(data.hubs)) throw bad();
  const hubs: Hub[] = [];
  for (const h of data.hubs) {
    const slug = str(h?.centre?.slug);
    if (!slug) continue;
    hubs.push({
      slug, title: str(h.centre.title) || slug.split("/").pop() || slug, thin: h.thin === true, contested: h.contested === true,
      sources: Number.isFinite(+h.sources) ? +h.sources : 0, why: Array.isArray(h.why) ? h.why.map(str).filter(Boolean) : [],
      links: (Array.isArray(h.links) ? h.links : []).filter((l: any) => l && typeof l.kind === "string" && typeof l.id === "string").map((l: any) => ({ kind: l.kind, id: l.id })),
      seeds: Array.isArray(h.seeds) ? h.seeds.map(str) : [],
    });
  }
  const runs = (Array.isArray(data.sessions) ? data.sessions : []).map((s: any) => str(s?.id)).filter(Boolean);
  return { hubs, runs };
}

// The words for each reference a topic was reached through: a source or report by its title; a page by its name; a claim by
// the fact that it is a claim (its sources are what the topic is built from). A source that cannot be read (404) gets a plain
// "a source you cannot open" - never the id's own words.
export async function nameLinks(hubs: Hub[]): Promise<Map<string, Via>> {
  const out = new Map<string, Via>();
  const need: Link[] = [];
  for (const h of hubs) for (const l of h.links) {
    const key = l.kind + ":" + l.id;
    if (out.has(key)) continue;
    if (l.kind === "source" || l.kind === "report") { out.set(key, { key, kind: l.kind, label: "" }); need.push(l); }
    else if (l.kind === "claim") out.set(key, { key, kind: l.kind, label: "a claim you cite" });
    else out.set(key, { key, kind: l.kind, label: l.id.split("/").pop() || l.id });
  }
  await Promise.all(need.slice(0, TITLES_READ).map(async (l) => {
    const v = out.get(l.kind + ":" + l.id)!;
    try { v.label = (await readSourceTitle(l.id)) ?? "a source you cannot open"; } catch { v.label = "a source (its title could not be read)"; }
  }));
  for (const l of need.slice(TITLES_READ)) out.get(l.kind + ":" + l.id)!.label = "another source";
  for (const v of out.values()) if (!v.label) v.label = "a source";
  return out;
}

// The pages next to each topic's centre that the document does not already touch. Distance 0 is the centre itself.
export async function readNearby(hubs: Hub[]): Promise<{ nearby: Nearby[]; unread: number }> {
  const touched = new Set(hubs.flatMap((h) => [h.slug, ...h.seeds]));
  const take = hubs.slice(0, HUBS_NEARBY);
  const per = await Promise.all(take.map(async (h) => {
    try {
      const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(h.slug)}&depth=1&limit=40`);
      return { h, nodes: Array.isArray(data?.nodes) ? data.nodes : null };
    } catch { return { h, nodes: null }; }
  }));
  const seen = new Set<string>();
  const nearby: Nearby[] = [];
  let unread = 0;
  for (const { h, nodes } of per) {
    if (!nodes) { unread++; continue; }
    let n = 0;
    for (const x of nodes) {
      const id = str(x?.id);
      if (!id || touched.has(id) || seen.has(id) || (typeof x.distance === "number" && x.distance < 1) || n >= NEARBY_PER_TOPIC) continue;
      seen.add(id); n++;
      nearby.push({ id, title: str(x.title) || id.split("/").pop() || id, from: h.title });
    }
  }
  return { nearby, unread };
}

// The pairs of topics this document's own research runs found thinly connected and have not researched yet (an open branch of
// kind "interhub"). Only the caller's own cards of THIS document's runs: another person's card has no text and is not `mine`.
export async function readBetween(runs: string[]): Promise<Between[]> {
  if (!runs.length) return [];
  const { data } = await api<any>("GET", "/workbench/contract/sessions?state=running&limit=200");
  if (!data || !Array.isArray(data.sessions)) throw bad();
  const mine = new Set(runs.map((r) => r.toLowerCase()));
  const out: Between[] = [];
  const seen = new Set<string>();
  for (const s of data.sessions) {
    if (s?.mine !== true || !mine.has(str(s.id).toLowerCase())) continue;
    for (const b of Array.isArray(s.tree) ? s.tree : []) {
      const text = str(b?.query).trim();
      if (b?.branch_kind !== "interhub" || b.open !== true || !text) continue;
      const key = normalizeGapText(text);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ text, key, run: str(s.id) });
    }
  }
  return out;
}

// What the server's 409 says is already there (its own row, the caller's): the words, and whether it was dismissed.
export function existingOf(e: unknown): { text: string; dismissed: boolean } | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null;
  const ex = (e.body as any)?.detail?.existing;
  return ex && typeof ex.text === "string" ? { text: ex.text, dismissed: ex.state === "dismissed" } : null;
}
