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
export const R_SOURCE = 8, R_PAGE = 7.5, R_TOPIC = 15, R_CLAIM = 9, R_REPORT = 8.5;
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
  shape?: Shape;              // the canvas's look(): source = teal dot, claim = plum diamond, topic page = grey square, report = blue leaf
  lab?: { x: number; y: number; anchor: "start" | "middle" | "end"; text: string } | null; // a topic's name, placed clear of every dot and every other name; null = no room (the name is still in the panel and the aria-label)
};
export type Shape = "dot" | "diamond" | "square" | "leaf";
// The line's class follows the canvas's relStyle (v95 Library.dc.html :887-893): supports teal solid, contradicts red dashed, gap amber dashed, same claim
// purple dotted, cites / belongs to / a page link grey (the cites line from the document stays amber, as the canvas's hop-0 lines are). A page link has no type
// in the contract, so only a claim's edge_type ever makes a line teal, red or purple.
export type EdgeClass = "cites" | "belongs" | "link" | "gap" | "supports" | "contradicts" | "same";
export type Edge = { from: string; to: string; kind: "cites" | "near" | "belongs" | "claim"; cls: EdgeClass; rel: string };
export type Near = { id: string; label: string; topic: string; source?: string; cls?: string };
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

export type GapDef = { key: string; a: string; z: string; text: string }; // a gap between two drawn topics (their slugs) and its chip text
export type Chip = { key: string; x: number; y: number; w: number; h: number; text: string };
export type Picture = { chips: Chip[]; nodes: Node[]; edges: Edge[]; topics: { slug: string; title: string; thin: boolean; contested: boolean; cited: number }[]; moreTopics: number; cappedCited: number };

// ---- the layout rule (rwr-fordoc-refocus): every position follows from how many things there ARE, never from a fixed slot ----
// n topics sit evenly on an ellipse round the document from 12 o'clock (angle -90 deg + i*360/n, as the canvas's focus ellipse does); each topic's k cited
// items fan out on the far side of it, away from the document (one ring up to RING_A of them, a second ring behind it for the rest), and its m near pages
// fan farther out. A fan is centred on the topic's own angle, so 1 item sits straight out, 3 spread by FAN_STEP, and a wider fan is capped so it never wraps.
export type Geom = { w: number; h: number; rx: number; ry: number; cited: [number, number]; near: number; name: number; clip: number; cloudMin: number; cloudMax: number; cloudK: number };
// The wide board is the canvas's own (820 x 660 at 1:1 in the app: the picture takes the row, the panel goes below, as a 960 px column leaves no room beside it).
export const GEOM_WIDE: Geom = { w: W, h: H, rx: 280, ry: 200, cited: [40, 66], near: 92, name: 12, clip: 20, cloudMin: 130, cloudMax: 190, cloudK: 1 };
// Under about 700 px of map the canvas's board would draw its type at 5 px: a narrower, taller board with larger type (as the Discover focus view does).
export const GEOM_NARROW: Geom = { w: 520, h: 660, rx: 150, ry: 235, cited: [36, 60], near: 82, name: 17, clip: 13, cloudMin: 130, cloudMax: 190, cloudK: 0.7 };
export const NARROW_BELOW = 700;
export const TOPIC_RING = { rx: GEOM_WIDE.rx, ry: GEOM_WIDE.ry } as const;
export const RING_A = 6;
const FAN_STEP = 0.55, NEAR_STEP = 0.36, FAN_MAX = 3.4;
export const ringAngle = (i: number, n: number): number => -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
// m angles centred on `centre`, `step` apart (narrowed so the whole fan never spans more than FAN_MAX radians)
export function fan(m: number, centre: number, step: number): number[] {
  const s = m <= 1 ? 0 : Math.min(step, FAN_MAX / (m - 1));
  return Array.from({ length: m }, (_, j) => centre + (j - (m - 1) / 2) * s);
}

type Rect = { x0: number; y0: number; x1: number; y1: number };
const hit = (a: Rect, b: Rect, pad = 0) => a.x0 < b.x1 + pad && b.x0 < a.x1 + pad && a.y0 < b.y1 + pad && b.y0 < a.y1 + pad;
const rectOfCircle = (x: number, y: number, r: number): Rect => ({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
export const labelWidth = (text: string, size: number) => Math.ceil(Array.from(text).length * size * 0.64) + 6;

// Where each topic's name goes: beside its dot, on the side the fan does not use first, in a spot that overlaps no other name, no topic dot and not the document
// box; nothing fits = null (the name stays in the panel and the aria-label). Greedy in topic order, so the same data gives the same picture.
function placeLabels(topics: Node[], g: Geom, doc: { x: number; y: number }): Rect[] {
  const placed: Rect[] = [];
  const fixed: Rect[] = [{ x0: doc.x - 58, y0: doc.y - 12, x1: doc.x + 58, y1: doc.y + 12 }, ...topics.map((t) => rectOfCircle(t.x, t.y, R_TOPIC + 2))];
  const hh = g.name + 4;
  for (const t of topics) {
    const text = cutLabel(t.label, g.clip), w = labelWidth(text, g.name);
    const below = t.y <= doc.y + 20;
    const cands: { x: number; y: number; anchor: "start" | "middle" | "end"; box: Rect }[] = [];
    const vert = (up: boolean) => { const y1 = up ? t.y - R_TOPIC - 3 : t.y + R_TOPIC + 3 + hh; return { x: t.x, y: y1 - 4, anchor: "middle" as const, box: { x0: t.x - w / 2, y0: y1 - hh, x1: t.x + w / 2, y1 } }; };
    const side = (right: boolean) => ({ x: right ? t.x + R_TOPIC + 5 : t.x - R_TOPIC - 5, y: t.y + g.name / 2 - 1, anchor: (right ? "start" : "end") as "start" | "end", box: right ? { x0: t.x + R_TOPIC + 4, y0: t.y - hh / 2, x1: t.x + R_TOPIC + 4 + w, y1: t.y + hh / 2 } : { x0: t.x - R_TOPIC - 4 - w, y0: t.y - hh / 2, x1: t.x - R_TOPIC - 4, y1: t.y + hh / 2 } });
    cands.push(vert(!below), vert(below), side(t.x >= doc.x), side(t.x < doc.x));
    const ok = cands.find((c) => c.box.x0 >= 2 && c.box.x1 <= g.w - 2 && c.box.y0 >= 2 && c.box.y1 <= g.h - 2
      && !placed.some((p) => hit(p, c.box, 2)) && !fixed.some((f) => hit(f, c.box, 1)));
    if (ok) { placed.push(ok.box); t.lab = { x: ok.x, y: ok.y, anchor: ok.anchor, text }; } else t.lab = null;
  }
  return placed;
}

// Dots that fall on each other (two clusters reaching into one another) or on a name are pushed apart, a few passes, deterministic; topic dots, names and the
// document box never move. Dots stay inside the board.
function relax(nodes: Node[], reserved: Rect[], g: Geom, doc: { x: number; y: number }) {
  const mv = nodes.filter((n) => n.kind !== "topic");
  const fixedC = nodes.filter((n) => n.kind === "topic");
  const rects = [...reserved, { x0: doc.x - 58, y0: doc.y - 12, x1: doc.x + 58, y1: doc.y + 12 }];
  const gap = 5; // the amber ring is 3 px: a little air as well
  for (let it = 0; it < 90; it++) {
    let moved = false;
    for (let i = 0; i < mv.length; i++) {
      const a = mv[i];
      for (let j = i + 1; j < mv.length; j++) {
        const b = mv[j];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 0.01, need = a.r + b.r + gap;
        if (d < need) { const k = (need - d) / 2 / d; const ux = dx === 0 && dy === 0 ? 1 : dx, uy = dx === 0 && dy === 0 ? 0 : dy; a.x -= ux * k; a.y -= uy * k; b.x += ux * k; b.y += uy * k; if (d < need - 0.01) moved = true; }
      }
      for (const t of fixedC) {
        const dx = a.x - t.x, dy = a.y - t.y, d = Math.sqrt(dx * dx + dy * dy) || 0.01, need = a.r + t.r + gap;
        if (d < need) { const k = (need - d) / d; a.x += (dx || 1) * k; a.y += dy * k; if (d < need - 0.01) moved = true; }
      }
      for (const r of rects) {
        const cx = Math.min(r.x1, Math.max(r.x0, a.x)), cy = Math.min(r.y1, Math.max(r.y0, a.y));
        const dx = a.x - cx, dy = a.y - cy, d = Math.sqrt(dx * dx + dy * dy), need = a.r + gap;
        if (d < need) {
          if (d === 0) { a.y = r.y1 + need; } else { const k = (need - d) / d; a.x += dx * k; a.y += dy * k; }
          if (d < need - 0.01) moved = true;
        }
      }
      a.x = Math.min(g.w - a.r - 3, Math.max(a.r + 3, a.x)); a.y = Math.min(g.h - a.r - 3, Math.max(a.r + 3, a.y));
    }
    if (!moved) break;
  }
}

// A dot that relax could not clear (squeezed between a name and its topic dot, or against the board edge) is moved to the nearest free spot: rings round where it
// is, growing, the first place inside the board that overlaps no name, chip, document box, topic dot or other dot. Deterministic. Nothing fits = it stays.
function settle(nodes: Node[], reserved: Rect[], g: Geom, doc: { x: number; y: number }) {
  const rects = [...reserved, { x0: doc.x - 58, y0: doc.y - 12, x1: doc.x + 58, y1: doc.y + 12 }];
  const bad = (a: { x: number; y: number; r: number }, self: Node | null) => {
    if (a.x - a.r < 0 || a.x + a.r > g.w || a.y - a.r < 0 || a.y + a.r > g.h) return true;
    const lim = a.r + 1;
    for (const r of rects) { const cx = Math.min(r.x1, Math.max(r.x0, a.x)), cy = Math.min(r.y1, Math.max(r.y0, a.y)); if ((a.x - cx) * (a.x - cx) + (a.y - cy) * (a.y - cy) < lim * lim) return true; }
    for (const o of nodes) { if (o === self) continue; const dx = a.x - o.x; const need = a.r + o.r + 1; if (dx > need || dx < -need) continue; const dy = a.y - o.y; if (dx * dx + dy * dy < need * need) return true; }
    return false;
  };
  for (const n of nodes) {
    if (n.kind === "topic" || !bad(n, n)) continue;
    let done = false;
    for (let rad = 6; rad <= 260 && !done; rad += 6) for (let k = 0; k < 24 && !done; k++) {
      const a = (k / 24) * Math.PI * 2, c = { x: n.x + Math.cos(a) * rad, y: n.y + Math.sin(a) * rad, r: n.r };
      if (!bad(c, n)) { n.x = c.x; n.y = c.y; done = true; }
    }
  }
}

// The picture for `steps` (1 or 2) on board `g`. Deterministic: the same answer gives the same picture.
// A gap's chip sits on the line between its two topics at the first spot along it (middle first, then either side, then a little off the line) that overlaps no name,
// no topic dot, no other chip and not the document box, and stays on the board; none fits = no chip (the gap is still in the panel).
function placeChips(gaps: GapDef[], topics: Node[], names: Rect[], g: Geom, doc: { x: number; y: number }): Chip[] {
  const by = new Map(topics.map((t) => [t.topic, t]));
  const blockers: Rect[] = [...names, { x0: doc.x - 58, y0: doc.y - 12, x1: doc.x + 58, y1: doc.y + 12 }, ...topics.map((t) => rectOfCircle(t.x, t.y, R_TOPIC + 2))];
  const out: Chip[] = [];
  for (const d of gaps) {
    const a = by.get(d.a), z = by.get(d.z);
    if (!a || !z || a === z) continue;
    const text = cutLabel(d.text, g.clip + 8), w = Math.ceil(Array.from(text).length * g.name * 0.6) + 16, h = g.name + 10;
    const nx = -(z.y - a.y), ny = z.x - a.x, nl = Math.hypot(nx, ny) || 1;
    let put: Chip | null = null;
    for (const off of [0, 14, -14, 28, -28]) for (const t of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      const cx = a.x + (z.x - a.x) * t + (nx / nl) * off, cy = a.y + (z.y - a.y) * t + (ny / nl) * off;
      const box = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
      if (box.x0 < 2 || box.x1 > g.w - 2 || box.y0 < 2 || box.y1 > g.h - 2 || blockers.some((b) => hit(b, box, 1)) || out.some((c) => hit({ x0: c.x - c.w / 2, y0: c.y - c.h / 2, x1: c.x + c.w / 2, y1: c.y + c.h / 2 }, box, 1))) continue;
      put = { key: d.key, x: cx, y: cy, w, h, text }; break;
    }
    if (put) out.push(put);
  }
  return out;
}

export function mapOf(hubs: Hub[], via: ViaMap, near: Near[], steps: 1 | 2, g: Geom = GEOM_WIDE, gaps: GapDef[] = [], opts: { settle?: boolean } = {}): Picture {
  const shown = hubs.slice(0, TOPICS_DRAWN);
  const doc = { x: g.w / 2, y: g.h / 2 };
  const nodes: Node[] = [];
  const edges: Edge[] = [];
  const seenCited = new Set<string>();
  let cappedCited = 0;
  shown.forEach((h, i) => {
    const ang = ringAngle(i, shown.length);
    const cx = doc.x + Math.cos(ang) * g.rx, cy = doc.y + Math.sin(ang) * g.ry;
    const tkey = "topic:" + h.slug;
    const nCited = distinctLinks(h.links).length;
    nodes.push({ key: tkey, kind: "topic", hop: 1, label: h.title, cited: false, topic: h.slug, x: cx, y: cy, r: R_TOPIC, thin: h.thin, contested: h.contested,
      cloud: Math.round(Math.min(g.cloudMax, g.cloudMin + nCited * 6) * g.cloudK), hue: i % CLOUD_RGB.length });
    // the items this topic draws (a cited item already drawn under an earlier topic is not drawn twice, but this topic still has a line to it)
    const fresh: { k: string; kind: string; label: string; source?: string }[] = [];
    for (const l of distinctLinks(h.links)) {
      const k = l.kind + ":" + l.id;
      const v = via.get(k);
      if (seenCited.has(k)) { edges.push({ from: tkey, to: "cited:" + k, kind: "belongs", cls: "belongs", rel: "belongs to" }); continue; }
      if (fresh.length >= CITED_PER_TOPIC) { cappedCited++; continue; }
      seenCited.add(k);
      fresh.push({ k, kind: l.kind, label: v?.label ?? "a reference", source: v?.source });
    }
    const first = Math.min(fresh.length, RING_A);
    fresh.forEach((f, n) => {
      const ring = n < RING_A ? 0 : 1;
      const m = ring === 0 ? first : fresh.length - first;
      const a = fan(m, ang, FAN_STEP)[ring === 0 ? n : n - RING_A];
      const shape: Shape = f.kind === "claim" ? "diamond" : f.kind === "report" ? "leaf" : f.kind === "source" ? "dot" : "square";
      const r = shape === "diamond" ? R_CLAIM : shape === "leaf" ? R_REPORT : shape === "square" ? R_PAGE : R_SOURCE;
      nodes.push({ key: "cited:" + f.k, kind: "cited", hop: 1, label: f.label, cited: true, topic: h.slug, x: cx + Math.cos(a) * g.cited[ring], y: cy + Math.sin(a) * g.cited[ring], r, source: f.source, shape });
      edges.push({ from: "doc", to: "cited:" + f.k, kind: "cites", cls: "cites", rel: "cited by your document" });
      edges.push({ from: tkey, to: "cited:" + f.k, kind: "belongs", cls: "belongs", rel: "belongs to" });
    });
    if (steps === 2) {
      const mine = near.filter((q) => q.topic === h.slug);
      const angs = fan(mine.length, ang, NEAR_STEP);
      mine.forEach((x, m) => {
        const rr = g.near + (m % 2) * 20;
        const isSrc = x.cls === "source";
        nodes.push({ key: "near:" + x.id, kind: "near", hop: 2, label: x.label, cited: false, topic: h.slug, x: cx + Math.cos(angs[m]) * rr, y: cy + Math.sin(angs[m]) * rr, r: isSrc ? R_SOURCE : R_PAGE, source: x.source, shape: isSrc ? "dot" : "square" });
        edges.push({ from: tkey, to: "near:" + x.id, kind: "near", cls: "link", rel: "next to this topic" });
      });
    }
  });
  const topicNodes = nodes.filter((n) => n.kind === "topic");
  const names = placeLabels(topicNodes, g, doc);
  const chips = placeChips(gaps, topicNodes, names, g, doc);
  relax(nodes, [...names, ...chips.map((c) => ({ x0: c.x - c.w / 2, y0: c.y - c.h / 2, x1: c.x + c.w / 2, y1: c.y + c.h / 2 }))], g, doc);
  if (opts.settle !== false) settle(nodes, [...names, ...chips.map((c) => ({ x0: c.x - c.w / 2, y0: c.y - c.h / 2, x1: c.x + c.w / 2, y1: c.y + c.h / 2 }))], g, doc);
  const clamp = (n: Node): Node => ({ ...n, x: Math.min(g.w - 3, Math.max(3, n.x)), y: Math.min(g.h - 3, Math.max(3, n.y)) });
  return {
    chips, nodes: nodes.map(clamp), edges,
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
