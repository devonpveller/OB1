// The For my document map's model (rwr-lib-fordoc) - PURE, so every rule is a unit test. Nothing here reads, stores or sends anything.
//
// What a "step" is here: the document is step 0. Step 1 is what it touches directly: the TOPICS its references fall into (the hub
// context the server computes on read) and the CITED items that led there. Step 2 is the pages next to those topics that the document
// does not touch. Nothing is read or drawn beyond step 2: "Go further in Discover" is the way on. The setting library.how_far_out
// allows 1 to 3; this tab stops at 2.
import type { Hub, Via } from "../document-editor/topics-data";

export const MAX_STEPS = 2;
export const DEFAULT_STEPS = 2;
export const TOPICS_DRAWN = 12;      // topics drawn; the rest are counted, not drawn
export const CITED_PER_TOPIC = 10;   // cited items drawn around one topic
// the canvas v95 map board (Library.dc.html: DN example coordinates reach x 820, y 605; the document sits at 410,355): sizes below are the canvas's own px in this world
export const W = 820;
export const H = 660;
// the canvas look() sizes, as radii: a source 16 px across, a page 15, a topic 30; a hub is a soft cloud (docHubs, :1031: radius 130-190, rgb 15,110,110 / 69,96,122 / 125,58,114)
export const R_SOURCE = 8, R_PAGE = 7.5, R_TOPIC = 15;
export const CLOUD_RGB = ["15,110,110", "69,96,122", "125,58,114"] as const;

// the registry's value (1 to 3, default 2) as the steps this tab shows: anything else is the default
export function stepsOf(v: unknown): 1 | 2 {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < 1) return DEFAULT_STEPS;
  return n === 1 ? 1 : 2;
}

// A label cut to `max` visible characters WITHOUT splitting a grapheme (an emoji sequence, a letter with its accent): never a lone half
export function cutLabel(s: string, max = 26): string {
  const seg = (globalThis as { Intl?: { Segmenter?: new (l?: string, o?: object) => { segment(x: string): Iterable<{ segment: string }> } } }).Intl?.Segmenter;
  const parts = seg ? Array.from(new seg(undefined, { granularity: "grapheme" }).segment(s), (x) => x.segment) : Array.from(s);
  return parts.length > max ? parts.slice(0, max - 1).join("") + "…" : s;
}

// rwr-fordoc-distinct: a hub's cited links, each kind+id once in first order (an older server answer can list one twice); every count and key reads this
export function distinctLinks<T extends { kind: string; id: string }>(links: T[]): T[] {
  const seen = new Set<string>();
  return links.filter((l) => { const k = l.kind + ":" + l.id; if (seen.has(k)) return false; seen.add(k); return true; });
}

export type Node = {
  key: string; kind: "topic" | "cited" | "near"; hop: 1 | 2; label: string; cited: boolean;
  topic: string;              // the topic (its slug) it is drawn around
  x: number; y: number; r: number;
  thin?: boolean; contested?: boolean;
  cloud?: number; hue?: number; // a topic: the soft cloud's radius (follows how many of the document's references lead there) and its colour (CLOUD_RGB index)
  source?: string;            // a source id, when this is an item the library can open
};
// The line's class follows the canvas's relStyle (v95 Library.dc.html :887-893): supports teal solid, contradicts red dashed, gap amber dashed, same claim
// purple dotted, cites / belongs to / a page link grey (the cites line from the document stays amber, as the canvas's hop-0 lines are). A page link has no type
// in the contract, so only a claim's edge_type ever makes a line teal, red or purple.
export type EdgeClass = "cites" | "belongs" | "link" | "gap" | "supports" | "contradicts" | "same";
export type Edge = { from: string; to: string; kind: "cites" | "near" | "belongs" | "claim"; cls: EdgeClass; rel: string };
export type Near = { id: string; label: string; topic: string; source?: string };
export type GapNode = { key: string; text: string; a: string | null; b: string | null };

export const DOC = { x: W / 2, y: H / 2 };

// A research run's "unclear between" line, as the research service writes it: How does "A" relate to "B"?
export function pairOf(text: string): [string, string] | null {
  const m = /^How does "([\s\S]+)" relate to "([\s\S]+)"\?$/.exec(text.trim());
  return m ? [m[1], m[2]] : null;
}

// the slug of the drawn topic a gap's side names: its title, compared without case or surrounding space; null = not a topic drawn here
export function topicNamed(name: string, topics: { slug: string; title: string }[]): string | null {
  const w = name.trim().toLowerCase();
  return topics.find((t) => t.title.trim().toLowerCase() === w)?.slug ?? null;
}

export type Picture = { nodes: Node[]; edges: Edge[]; topics: { slug: string; title: string; thin: boolean; contested: boolean; cited: number }[]; moreTopics: number; cappedCited: number };

// ---- the layout rule (rwr-fordoc-refocus): every position follows from how many things there ARE, never from a fixed slot ----
// n topics sit evenly on an ellipse round the document from 12 o'clock (angle -90 deg + i*360/n, as the canvas's focus ellipse does); each topic's k cited
// items fan out on the far side of it, away from the document (one ring up to RING_A of them, a second ring behind it for the rest), and its m near pages
// fan farther out. A fan is centred on the topic's own angle, so 1 item sits straight out, 3 spread by FAN_STEP, and a wider fan is capped so it never wraps.
export const TOPIC_RING = { rx: 280, ry: 200 } as const;
export const RING_A = 6;
const CITED_R = [40, 66], NEAR_R = 92, FAN_STEP = 0.55, NEAR_STEP = 0.36, FAN_MAX = 3.4;
export const ringAngle = (i: number, n: number): number => -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
// m angles centred on `centre`, `step` apart (narrowed so the whole fan never spans more than FAN_MAX radians)
export function fan(m: number, centre: number, step: number): number[] {
  const s = m <= 1 ? 0 : Math.min(step, FAN_MAX / (m - 1));
  return Array.from({ length: m }, (_, j) => centre + (j - (m - 1) / 2) * s);
}

// The picture for `steps` (1 or 2). Deterministic: the same answer gives the same picture. `titleOf` names a hub (a lone cited source is its own topic and
// is named by its reference); `labelOf` names a cited link.
export function mapOf(hubs: Hub[], via: ViaMap, near: Near[], steps: 1 | 2): Picture {
  const shown = hubs.slice(0, TOPICS_DRAWN);
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const seenCited = new Set<string>();
  let cappedCited = 0;
  shown.forEach((h, i) => {
    const ang = ringAngle(i, shown.length);
    const cx = DOC.x + Math.cos(ang) * TOPIC_RING.rx, cy = DOC.y + Math.sin(ang) * TOPIC_RING.ry;
    const tkey = "topic:" + h.slug;
    nodes.push({ key: tkey, kind: "topic", hop: 1, label: h.title, cited: false, topic: h.slug, x: cx, y: cy, r: R_TOPIC, thin: h.thin, contested: h.contested,
      cloud: Math.round(Math.min(150, 58 + distinctLinks(h.links).length * 9) * (shown.length > 6 ? 0.7 : 1)), hue: i % CLOUD_RGB.length });
    // the items this topic draws (a cited item already drawn under an earlier topic is not drawn twice, but this topic still has a line to it)
    const fresh: { k: string; label: string; source?: string }[] = [];
    for (const l of distinctLinks(h.links)) {
      const k = l.kind + ":" + l.id;
      const v = via.get(k);
      if (seenCited.has(k)) { edges.push({ from: tkey, to: "cited:" + k, kind: "belongs", cls: "belongs", rel: "belongs to" }); continue; }
      if (fresh.length >= CITED_PER_TOPIC) { cappedCited++; continue; }
      seenCited.add(k);
      fresh.push({ k, label: v?.label ?? "a reference", source: v?.source });
    }
    const first = Math.min(fresh.length, RING_A);
    fresh.forEach((f, n) => {
      const ring = n < RING_A ? 0 : 1;
      const m = ring === 0 ? first : fresh.length - first;
      const a = fan(m, ang, FAN_STEP)[ring === 0 ? n : n - RING_A];
      nodes.push({ key: "cited:" + f.k, kind: "cited", hop: 1, label: f.label, cited: true, topic: h.slug, x: cx + Math.cos(a) * CITED_R[ring], y: cy + Math.sin(a) * CITED_R[ring], r: R_SOURCE, source: f.source });
      edges.push({ from: "doc", to: "cited:" + f.k, kind: "cites", cls: "cites", rel: "cited by your document" });
      edges.push({ from: tkey, to: "cited:" + f.k, kind: "belongs", cls: "belongs", rel: "belongs to" });
    });
    if (steps === 2) {
      const mine = near.filter((q) => q.topic === h.slug);
      const angs = fan(mine.length, ang, NEAR_STEP);
      mine.forEach((x, m) => {
        const rr = NEAR_R + (m % 2) * 20;
        nodes.push({ key: "near:" + x.id, kind: "near", hop: 2, label: x.label, cited: false, topic: h.slug, x: cx + Math.cos(angs[m]) * rr, y: cy + Math.sin(angs[m]) * rr, r: R_PAGE, source: x.source });
        edges.push({ from: tkey, to: "near:" + x.id, kind: "near", cls: "link", rel: "next to this topic" });
      });
    }
  });
  const clamp = (n: Node): Node => ({ ...n, x: Math.min(W - 12, Math.max(12, n.x)), y: Math.min(H - 12, Math.max(12, n.y)) });
  return {
    nodes: nodes.map(clamp), edges,
    topics: shown.map((h) => ({ slug: h.slug, title: h.title, thin: h.thin, contested: h.contested, cited: distinctLinks(h.links).length })),
    moreTopics: Math.max(0, hubs.length - shown.length), cappedCited,
  };
}

// ---- focus: what a click on a node re-focuses on (canvas sNb / nbrs, :1050-1058) ----
export type Nbr = { key: string; rel: string; cls: EdgeClass };
// The keys connected to `key` by a drawn line (the document is "doc"), the gap lines between topics (`gaps`, pairs of topic slugs) and the typed claim lines
// Each neighbour once, in first order.
export function neighboursOf(key: string, edges: Edge[], gaps: [string, string][] = []): Nbr[] {
  const out: Nbr[] = [];
  const add = (k: string, rel: string, cls: EdgeClass) => { if (k !== key && k !== "doc" && !out.some((o) => o.key === k)) out.push({ key: k, rel, cls }); };
  for (const e of edges) {
    if (e.from === key) add(e.to, e.kind === "belongs" ? "in this topic" : e.kind === "near" ? "next to this topic" : e.rel, e.cls);
    else if (e.to === key) add(e.from, e.kind === "belongs" || e.kind === "near" ? "topic" : e.rel, e.cls);
  }
  for (const [a, b] of gaps) { if (a === key) add(b, "gap", "gap"); else if (b === key) add(a, "gap", "gap"); }
  return out;
}

// The words and classes for the contract's claim_edge_types (registry): states and corroborates back an item up (teal), contradicts is red; any other type has no style
export const EDGE_WORDS: Record<string, string> = { states: "states", corroborates: "supports", contradicts: "contradicts", inferred_from: "inferred from" };
export type ClaimEdgeIn = { type: string; sourceId: string };
export type ClaimIn = { id: string; edges: ClaimEdgeIn[] };
// The typed lines from the item with source `me` to the other drawn items that sit on the same claim: contradicts if either side contradicts it,
// "same claim" (purple dotted) when both back it up, else a grey link worded by the type. An edge with no type is never a line. One line per other item.
export function claimLines(me: string, claims: ClaimIn[], drawn: { key: string; source?: string }[]): { key: string; cls: EdgeClass; rel: string }[] {
  const lc = me.toLowerCase();
  const bySrc = new Map<string, string>();
  for (const n of drawn) if (n.source) bySrc.set(n.source.toLowerCase(), n.key);
  const out: { key: string; cls: EdgeClass; rel: string }[] = [];
  for (const c of claims) {
    const mine = c.edges.filter((e) => e.type && e.sourceId.toLowerCase() === lc).map((e) => e.type);
    if (!mine.length) continue;
    for (const e of c.edges) {
      const id = e.sourceId.toLowerCase();
      const key = bySrc.get(id);
      if (!e.type || id === lc || !key || out.some((o) => o.key === key)) continue;
      const bad = e.type === "contradicts" || mine.includes("contradicts");
      const good = (t: string) => t === "states" || t === "corroborates";
      const word = EDGE_WORDS[e.type] ?? e.type;
      if (bad) out.push({ key, cls: "contradicts", rel: "contradicts" });
      else if (good(e.type) && mine.some(good)) out.push({ key, cls: "same", rel: "same claim, " + word });
      else out.push({ key, cls: "link", rel: "same claim, " + word });
    }
  }
  return out;
}
export type ViaMap = globalThis.Map<string, Via & { source?: string }>;
