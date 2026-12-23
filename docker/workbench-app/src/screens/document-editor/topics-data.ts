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

// "See the gaps on the map" opens Library > For my document (rwr-lib-fordoc, built): the gaps drawn between the document's topics.
// (It was false until that tab existed: a link to a placeholder is a dead end.)
export const GAPS_MAP_READY = true;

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

export async function readHubs(path: string, signal?: AbortSignal): Promise<{ hubs: Hub[]; runs: string[] }> {
  const { data } = await api<any>("GET", `/workbench/contract/documents/coverage?path=${enc(path)}`, undefined, signal ? { signal } : {});
  return hubsOf(data);
}
/** the hubs (and the session ids) of an answer of the coverage route; a wrong shape throws */
export function hubsOf(data: any): { hubs: Hub[]; runs: string[] } {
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

const UUID_RX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SOURCE_PREFIX = "content/source/";
// a source's id when the link IS a source: kind source or report, or a page link to a source's leaf page (content/source/<id>)
const sourceIdOf = (l: Link): string | null => {
  if (l.kind === "source" || l.kind === "report") return l.id;
  if (l.kind === "page" && l.id.startsWith(SOURCE_PREFIX) && UUID_RX.test(l.id)) return l.id.slice(SOURCE_PREFIX.length);
  return null;
};
// a title that is only an id (the server titles a lone seed's own hub, and a page without a title, by the last part of its slug)
export const isBareId = (t: string) => UUID_RX.test(t) && t.replace(UUID_RX, "").replace(/[\s/_.-]/g, "") === "";
export const NEUTRAL_SOURCE = "a source you cited";

// The words for each reference a topic was reached through: a source or report (or a page link to a source's leaf page) by its
// title; a page by its name; a claim by the fact that it is a claim (its sources are what the topic is built from). A source
// that cannot be read (404) gets a plain "a source you cannot open" - never the id's own words, never an id.
export async function nameLinks(hubs: Hub[]): Promise<Map<string, Via>> {
  const out = new Map<string, Via>();
  const need: { v: Via; id: string }[] = [];
  for (const h of hubs) for (const l of h.links) {
    const key = l.kind + ":" + l.id;
    if (out.has(key)) continue;
    const sid = sourceIdOf(l);
    const v: Via = { key, kind: l.kind, label: "" };
    out.set(key, v);
    if (sid) need.push({ v, id: sid });
    else if (l.kind === "claim") v.label = "a claim you cite";
    else { const tail = l.id.split("/").pop() || ""; v.label = tail && !isBareId(tail) ? tail : "a page you link to"; }
  }
  await Promise.all(need.slice(0, TITLES_READ).map(async ({ v, id }) => {
    try { v.label = (await readSourceTitle(id)) ?? "a source you cannot open"; } catch { v.label = "a source (its title could not be read)"; }
  }));
  for (const { v } of need.slice(TITLES_READ)) v.label = "another source";
  for (const v of out.values()) if (!v.label) v.label = "a source";
  return out;
}

// What a topic is called: its centre's title, unless that is only an id (a lone cited source is its own topic); then the title
// of the reference it was reached through, else a neutral label. Never an id.
export function hubTitle(h: Hub, via: Map<string, Via>): string {
  if (!isBareId(h.title)) return h.title;
  const labels = [...new Set(h.links.map((l) => via.get(l.kind + ":" + l.id)?.label).filter((x): x is string => !!x && !isBareId(x)))];
  return labels.length === 1 ? labels[0] : NEUTRAL_SOURCE;
}

// The pages next to each topic's centre that the document does not already touch. Distance 0 is the centre itself.
export async function readNearby(hubs: Hub[], signal?: AbortSignal): Promise<{ nearby: Nearby[]; unread: number }> {
  const touched = new Set(hubs.flatMap((h) => [h.slug, ...h.seeds]));
  const take = hubs.slice(0, HUBS_NEARBY);
  const per = await Promise.all(take.map(async (h) => {
    try {
      const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(h.slug)}&depth=1&limit=40`, undefined, signal ? { signal } : {});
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
      const t = str(x.title);
      nearby.push({ id, title: t && !isBareId(t) ? t : "a source page", from: h.title });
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
