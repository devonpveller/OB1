// What the For my document tab reads (rwr-lib-fordoc). Every call goes through lib/api.ts (the one door); this file never names a user,
// never sends a user field, keeps nothing in the browser and sends nothing to a model. The document is the caller's OWN (its path comes
// from the account's locked document); every read below is the caller's own or the shared library's:
//   GET contract/documents/coverage?path=   the hub context: the topics the document's references fall into and the cited links of each
//   GET contract/references/<id>            the title of a cited source (404 = a source the person cannot open: named as that)
//   GET contract/neighbours?id=&depth=1     the pages next to a topic: step 2. Depth is ALWAYS 1: a page two steps from a topic is the
//                                           document's third step and is never asked for
//   GET contract/sessions?state=running     the open "unclear between topics" lines of this document's own research runs
//   GET contract/gaps?path=                 the caller's gap list for the document (to say "already on your list")
//   GET settings                            library.how_far_out, read once when the tab opens
// The one write is the Coverage tab's own (POST contract/gaps, origin "topic"), which is coverage-data.addGap.
// A claim is named as "a claim you cite", never by its text: the claim's words are not needed to draw it, and a claim drawn from a private
// report must not be read for anyone but its owner.
import { api, ApiError } from "../../lib/api";
import { readSettings } from "../../lib/settings-read";
import { pageSubject } from "../../lib/page-subject";
import { isActive, isShown } from "../discover/discover-model";
import { readClaimsOf, sourceIdOf as leafSource } from "../discover/discover-data";
import { gapProblem } from "../document-editor/coverage-data";
import { HUBS_NEARBY, NEARBY_PER_TOPIC, hubTitle, isBareId, nameLinks, readBetween, readHubs, type Between, type Hub, type Link } from "../document-editor/topics-data";
import { TOPICS_DRAWN, stepsOf, type Near, type ViaMap } from "./fordoc-model";

export const HOW_FAR_KEY = "library.how_far_out";
const enc = encodeURIComponent;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === "string" ? v : "");

// the steps this tab opens at: the person's setting (1 to 3, capped to 2 here), else 2. A failed read is the default, not an error.
export async function readSteps(): Promise<1 | 2> {
  try {
    const data = await readSettings(pageSubject());
    const row = (Array.isArray(data?.settings) ? data.settings : []).find((s: any) => s && s.key === HOW_FAR_KEY) as { value?: unknown } | undefined;
    return stepsOf(row?.value);
  } catch { return stepsOf(null); }
}

const sourceOfLink = (l: Link): string | undefined => {
  if ((l.kind === "source" || l.kind === "report") && UUID.test(l.id)) return l.id.toLowerCase();
  if (l.kind === "page") return leafSource(l.id) ?? undefined;
  return undefined;
};

export type Context = { hubs: Hub[]; via: ViaMap; runs: string[] };
export async function readContext(path: string): Promise<Context> {
  const { hubs, runs } = await readHubs(path);
  const named = await nameLinks(hubs);
  const via: ViaMap = new Map();
  for (const [k, v] of named) via.set(k, { ...v });
  for (const h of hubs) {
    h.title = hubTitle(h, named);
    for (const l of h.links) { const v = via.get(l.kind + ":" + l.id); const s = sourceOfLink(l); if (v && s) v.source = s; }
  }
  return { hubs, via, runs };
}

// Step 2: the pages next to each drawn topic that the document does not already touch. A page that is not library material (a thought, a
// note, a hub page) is not drawn; a source that is not active is named by its state, never its title.
export async function readNear(hubs: Hub[]): Promise<{ near: Near[]; unread: number }> {
  const touched = new Set(hubs.flatMap((h) => [h.slug, ...h.seeds]));
  const take = hubs.slice(0, Math.min(HUBS_NEARBY, TOPICS_DRAWN));
  const per = await Promise.all(take.map(async (h) => {
    try {
      const { data } = await api<any>("GET", `/workbench/contract/neighbours?id=${enc(h.slug)}&depth=1&limit=40`);
      return { h, nodes: Array.isArray(data?.nodes) ? data.nodes : null };
    } catch { return { h, nodes: null }; }
  }));
  const seen = new Set<string>();
  const near: Near[] = [];
  let unread = 0;
  for (const { h, nodes } of per) {
    if (!nodes) { unread++; continue; }
    let n = 0;
    for (const x of nodes) {
      const id = str(x?.id);
      const cls = x?.page_class ?? "entity";
      if (!id || !isShown(cls) || touched.has(id) || seen.has(id) || (typeof x.distance === "number" && x.distance < 1) || n >= NEARBY_PER_TOPIC) continue;
      seen.add(id); n++;
      const lifecycle = typeof x.lifecycle === "string" ? x.lifecycle : null;
      const t = str(x.title).trim();
      const source = cls === "source" ? leafSource(id) ?? undefined : undefined;
      const label = cls === "source" && !isActive({ lifecycle }) ? "a source that is hidden or no longer available" : t && !isBareId(t) ? t : "a source page";
      near.push({ id, label, topic: h.slug, cls, source: source && isActive({ lifecycle }) ? source : undefined });
    }
  }
  return { near, unread };
}

export { readBetween, readClaimsOf };
export type { Between };

// What a failed read may say: ONLY a fixed sentence picked by the kind of answer, never the server's own words, a body or a status text.
export function readProblem(e: unknown): string {
  const s = e instanceof ApiError ? e.status : 0;
  if (s === 404) return "This document is not available, so there is nothing to draw. It may have been moved to the trash or removed.";
  if (s === 503 || s === 429 || s === 408 || s === 504) return "The library was busy. Nothing was changed. Trying again in a moment often works.";
  return "Could not read what your document connects to. Nothing was changed. You can try again.";
}
export { gapProblem };
