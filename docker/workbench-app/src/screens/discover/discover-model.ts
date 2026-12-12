// The Discover map's model (rwr-lib-discover) - PURE, so every rule is a unit test. Nothing here reads, stores or sends anything.
//
// The map's neighbourhoods are the library's TOPICS as the server counts them (contract/library/topics: the entity and notebook pages with
// source pages linked, most sources first, with the exact total). They are not computed here: the page graph's walk gives an arbitrary 200
// neighbours per step, which on the live library (~57,000 entity pages) is a 0.35% slice (attempt 1, Case 10). The old page graph panel's
// modularity grouping (ws/panels/graph/model.ts) was therefore NOT kept; its force layout was not either (too slow for 800 nodes; a
// deterministic sunflower layout is used) and its drawn page links are not (a page link has no type in the contract).
//
// What is drawn as an EDGE anywhere in Discover is a claim-to-source edge whose `edge_type` came from the contract's claims answer
// (registry claim_edge_types). Nothing is guessed or inferred in the front end: an edge with no type is not shown, and counted.

export const MAX_NODES = 800;                 // the contract's own limit for one neighbours answer (the P8a bar)
export const TOPICS_ASKED = 120;              // the topics read for the map: the most sources first
export const MAX_HOODS = 120;                 // neighbourhoods drawn as bubbles; the rest are listed by name only
export const WORLD_W = 1000;
export const WORLD_H = 640;
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 8;

export type PageClass = "entity" | "notebook" | "source";
export type PNode = { id: string; title: string; cls: PageClass; lifecycle: string | null; contested: boolean; distance: number };
export type PLink = { source: string; target: string };

// Only these pages are material of the library. A thought, a legacy note and a hub (root) page are never drawn: a thought is personal,
// a note is a person's own writing, and a root page is an index, not a topic.
const SHOWN: readonly string[] = ["entity", "notebook", "source"];
export const isShown = (cls: unknown): cls is PageClass => typeof cls === "string" && SHOWN.includes(cls);
export const isActive = (n: { lifecycle: string | null }) => n.lifecycle === null || n.lifecycle === "active";

// ── neighbourhoods ──
// One topic page of the library, as the server counted it. `material` is the exact number of ACTIVE source pages linked to it; `notActive`
// the hidden, cut-loose and erased ones (a count, never a title).
export type Hood = {
  key: string;            // the topic page's slug: stable, so a breadcrumb can name it
  title: string;
  cls: "entity" | "notebook";
  material: number;
  notActive: number;
};
export const hoodsOf = (topics: { slug: string; title: string; page_class: string; sources: number; not_active: number }[]): Hood[] =>
  topics.map((t) => ({ key: t.slug, title: t.title.trim() || "a topic page", cls: t.page_class === "notebook" ? "notebook" : "entity", material: t.sources, notActive: t.not_active }));

// ── layout: deterministic, no simulation ──
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
// the i-th of a sunflower spiral, `gap` apart: even spacing, any count, no overlap
export function spiral(i: number, gap: number) {
  const r = gap * Math.sqrt(i + 0.5), a = i * GOLDEN;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r };
}

export type Bubble = { hood: Hood; x: number; y: number; r: number; dots: { x: number; y: number }[] };
export const bubbleRadius = (material: number) => Math.min(150, 22 + 11 * Math.sqrt(Math.max(1, material)));
export const DOT_BUDGET = 800; // dots on the map in all: one per source, shared out by material (a dot stands for a source; a large topic shows at most 250)

export function bubbles(hoods: Hood[]): { shown: Bubble[]; more: Hood[] } {
  const take = hoods.slice(0, MAX_HOODS);
  const total = take.reduce((n, h) => n + h.material, 0) || 1;
  const placed: Bubble[] = [];
  for (const h of take) {
    const r = bubbleRadius(h.material);
    let k = 0, pos = { x: 0, y: 0 };
    for (; k < 4000; k++) {
      pos = spiral(k, 26);
      if (placed.every((p) => Math.hypot(p.x - pos.x, p.y - pos.y) >= p.r + r + 8)) break;
    }
    const n = Math.min(h.material, 250, Math.max(Math.min(h.material, 3), Math.round((DOT_BUDGET * h.material) / total)));
    const gap = (r * 0.84) / Math.sqrt(Math.max(1, n));
    const dots: { x: number; y: number }[] = [];
    for (let i = 0; i < n; i++) { const sp = spiral(i, gap); dots.push({ x: pos.x + sp.x, y: pos.y + sp.y }); }
    placed.push({ hood: h, x: pos.x, y: pos.y, r, dots });
  }
  return { shown: placed, more: hoods.slice(MAX_HOODS) };
}

export type Placed = { node: PNode; x: number; y: number };
export function memberLayout(members: PNode[]): Placed[] {
  return members.map((node, i) => ({ node, ...spiral(i, 17) }));
}

// ── the viewport: a pan and a zoom, saved with a breadcrumb so a step back is the exact earlier view ──
export type Vp = { x: number; y: number; k: number };
export const clampK = (k: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, k));
export function fit(points: { x: number; y: number; r?: number }[]): Vp {
  if (!points.length) return { x: WORLD_W / 2, y: WORLD_H / 2, k: 1 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { const r = p.r ?? 6; x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r); }
  const k = clampK(Math.min((WORLD_W - 40) / Math.max(1, x1 - x0), (WORLD_H - 40) / Math.max(1, y1 - y0)));
  return { k, x: WORLD_W / 2 - ((x0 + x1) / 2) * k, y: WORLD_H / 2 - ((y0 + y1) / 2) * k };
}
export function zoomAt(vp: Vp, cx: number, cy: number, factor: number): Vp {
  const k = clampK(vp.k * factor);
  const f = k / vp.k;
  return { k, x: cx - (cx - vp.x) * f, y: cy - (cy - vp.y) * f };
}
export const panBy = (vp: Vp, dx: number, dy: number): Vp => ({ ...vp, x: vp.x + dx, y: vp.y + dy });
export const sameVp = (a: Vp, b: Vp) => a.x === b.x && a.y === b.y && a.k === b.k;

// ── typed connections: from the contract's claims answer only ──
// The words for the contract's claim_edge_types (init-research-contract.sql:211-214). A type this table does not hold is still a type the
// contract sent: it is shown as it came. No type at all: the edge is not shown (and counted), never given one.
export const EDGE_WORDS: Record<string, string> = { states: "states", corroborates: "supports", contradicts: "contradicts", inferred_from: "inferred from" };
export const edgeWord = (t: string) => EDGE_WORDS[t] ?? t;

export type ClaimEdge = { type: string; sourceId: string; lifecycle: string; title: string };
export type ClaimRow = { id: string; text: string; contradicted: boolean; edges: ClaimEdge[] };
export type OnSource = { claim: ClaimRow; types: string[] };
export type Other = { claim: ClaimRow; source: { id: string; lifecycle: string; title: string }; type: string };

export function connectionsOf(sourceId: string, claims: ClaimRow[]): { onSource: OnSource[]; others: Other[]; untyped: number } {
  const me = sourceId.toLowerCase();
  const onSource: OnSource[] = [];
  const others: Other[] = [];
  let untyped = 0;
  for (const c of claims) {
    const types: string[] = [];
    for (const e of c.edges) {
      if (!e.type) { untyped++; continue; }
      if (e.sourceId.toLowerCase() === me) { if (!types.includes(e.type)) types.push(e.type); }
      else others.push({ claim: c, source: { id: e.sourceId, lifecycle: e.lifecycle, title: e.title }, type: e.type });
    }
    if (types.length) onSource.push({ claim: c, types });
  }
  return { onSource, others, untyped };
}
