// The For my document map's model (rwr-lib-fordoc) - PURE, so every rule is a unit test. Nothing here reads, stores or sends anything.
//
// What a "step" is here: the document is step 0. Step 1 is what it touches directly: the TOPICS its references fall into (the hub
// context the server computes on read) and the CITED items that led there. Step 2 is the pages next to those topics that the document
// does not touch. Nothing is read or drawn beyond step 2: "Go further in Discover" is the way on. The setting library.how_far_out
// allows 1 to 3; this tab stops at 2.
import { spiral } from "../discover/discover-model";
import type { Hub, Via } from "../document-editor/topics-data";

export const MAX_STEPS = 2;
export const DEFAULT_STEPS = 2;
export const TOPICS_DRAWN = 12;      // topics drawn; the rest are counted, not drawn
export const CITED_PER_TOPIC = 10;   // cited items drawn around one topic
export const W = 1000;
export const H = 640;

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
  source?: string;            // a source id, when this is an item the library can open
};
export type Edge = { from: string; to: string; kind: "cites" | "near" };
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

// The picture for `steps` (1 or 2). Topics sit on a ring round the document; each topic's cited items circle it closely and, at 2 steps,
// its neighbouring pages circle it farther out. Deterministic: the same answer gives the same picture. `titleOf` names a hub (a lone
// cited source is its own topic and is named by its reference); `labelOf` names a cited link.
export function mapOf(hubs: Hub[], via: ViaMap, near: Near[], steps: 1 | 2): Picture {
  const shown = hubs.slice(0, TOPICS_DRAWN);
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const seenCited = new Set<string>();
  let cappedCited = 0;
  const ringR = shown.length <= 1 ? 0 : 205;
  shown.forEach((h, i) => {
    const ang = shown.length === 0 ? 0 : (i / shown.length) * Math.PI * 2 - Math.PI / 2;
    const cx = DOC.x + Math.cos(ang) * ringR, cy = DOC.y + Math.sin(ang) * ringR + (shown.length <= 1 ? -170 : 0);
    nodes.push({ key: "topic:" + h.slug, kind: "topic", hop: 1, label: h.title, cited: false, topic: h.slug, x: cx, y: cy, r: 17, thin: h.thin, contested: h.contested });
    let n = 0;
    const links = distinctLinks(h.links);
    for (const l of links) {
      const k = l.kind + ":" + l.id;
      if (seenCited.has(k)) continue;
      if (n >= CITED_PER_TOPIC) { cappedCited++; continue; }
      seenCited.add(k); n++;
      const p = spiral(n - 1, 26);
      const v = via.get(k);
      nodes.push({ key: "cited:" + k, kind: "cited", hop: 1, label: v?.label ?? "a reference", cited: true, topic: h.slug, x: cx + p.x + 38, y: cy + p.y + 38, r: 8, source: v?.source });
      edges.push({ from: "doc", to: "cited:" + k, kind: "cites" });
    }
    if (steps === 2) {
      let m = 0;
      for (const x of near.filter((q) => q.topic === h.slug)) {
        const a = ang + ((m - 2) * 0.28);
        const rr = 150 + (m % 2) * 28;
        nodes.push({ key: "near:" + x.id, kind: "near", hop: 2, label: x.label, cited: false, topic: h.slug, x: cx + Math.cos(a) * rr * 0.62, y: cy + Math.sin(a) * rr * 0.62, r: 6, source: x.source });
        edges.push({ from: "topic:" + h.slug, to: "near:" + x.id, kind: "near" });
        m++;
      }
    }
  });
  const clamp = (n: Node): Node => ({ ...n, x: Math.min(W - 12, Math.max(12, n.x)), y: Math.min(H - 12, Math.max(12, n.y)) });
  return {
    nodes: nodes.map(clamp), edges,
    topics: shown.map((h) => ({ slug: h.slug, title: h.title, thin: h.thin, contested: h.contested, cited: distinctLinks(h.links).length })),
    moreTopics: Math.max(0, hubs.length - shown.length), cappedCited,
  };
}
export type ViaMap = globalThis.Map<string, Via & { source?: string }>;
