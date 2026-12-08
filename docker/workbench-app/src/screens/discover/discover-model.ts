// The Discover map's model (rwr-lib-discover) - PURE, so every rule is a unit test. Nothing here reads, stores or sends anything.
//
// Taken from the old page graph panel's model (ws/panels/graph/model.ts, as of f24a1643; the old app was removed by rwr-remove-workspace):
//   - the neighbourhoods: greedy modularity (Clauset-Newman-Moore) over the page links, deterministic, nothing stored (D1: hubs are
//     emergent link-density neighbourhoods, never a stored hub);
// and NOT taken: its force layout (a 60-iteration simulation per read is too slow to pan with 800 nodes; a deterministic phyllotaxis
// layout is) and its edges (a page link has no type in the contract, so no page link is ever DRAWN: links decide the grouping only).
//
// What is drawn as an EDGE anywhere in Discover is a claim-to-source edge whose `edge_type` came from the contract's claims answer
// (registry claim_edge_types). Nothing is guessed or inferred in the front end: an edge with no type is not shown, and counted.

export const MAX_NODES = 800;                 // the contract's own limit for one neighbours answer (the P8a bar)
export const MAX_HOODS = 120;                 // neighbourhoods drawn as bubbles; the rest are listed by name only
export const LOOSE = "~loose";                // the one group of pages that are linked to nothing else that was read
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
export type Hood = {
  key: string;            // the id of its centre page (or LOOSE): stable for one read, so a breadcrumb can name it
  title: string;
  members: PNode[];
  material: number;       // active sources: what the bubble's size stands for
  notActive: number;      // hidden, cut-loose or erased sources: shown by their state, never counted as material
  topics: number;
};

export function neighbourhoods(nodes: PNode[], links: PLink[]): Hood[] {
  const ids = [...new Set(nodes.map((n) => n.id))].sort();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const index = new Map(ids.map((id, i) => [id, i]));
  const pairs = new Set<string>();
  const deg = ids.map(() => 0);
  const adj: number[][] = ids.map(() => []);
  for (const l of links) {
    const a = index.get(l.source), b = index.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    const k = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (pairs.has(k)) continue;
    pairs.add(k);
    deg[a]++; deg[b]++;
    adj[a].push(b); adj[b].push(a);
  }
  const m2 = 2 * pairs.size;
  const e = new Map<number, Map<number, number>>();
  const av = new Map<number, number>();
  ids.forEach((_x, i) => { e.set(i, new Map()); av.set(i, m2 ? deg[i] / m2 : 0); });
  for (const k of pairs) {
    const [a, b] = k.split("|").map(Number);
    e.get(a)!.set(b, (e.get(a)!.get(b) ?? 0) + 1 / m2);
    e.get(b)!.set(a, (e.get(b)!.get(a) ?? 0) + 1 / m2);
  }
  const members = new Map<number, number[]>(ids.map((_x, i) => [i, [i]]));
  for (;;) {
    let best = 0, bi = -1, bj = -1;
    for (const [i, row] of e) {
      for (const [j, eij] of row) {
        if (j <= i) continue;
        const dq = 2 * (eij - av.get(i)! * av.get(j)!);
        if (dq > best + 1e-12 || (Math.abs(dq - best) <= 1e-12 && dq > 0 && (i < bi || (i === bi && j < bj)))) { best = dq; bi = i; bj = j; }
      }
    }
    if (bi < 0 || best <= 1e-12) break;
    const rowJ = e.get(bj)!, rowI = e.get(bi)!;
    for (const [k, v] of rowJ) {
      if (k === bi) continue;
      rowI.set(k, (rowI.get(k) ?? 0) + v);
      const rk = e.get(k)!;
      rk.set(bi, (rk.get(bi) ?? 0) + v);
      rk.delete(bj);
    }
    rowI.delete(bj);
    e.delete(bj);
    av.set(bi, av.get(bi)! + av.get(bj)!);
    av.delete(bj);
    members.set(bi, [...members.get(bi)!, ...members.get(bj)!]);
    members.delete(bj);
  }
  const hoods: Hood[] = [];
  const loose: number[] = [];
  for (const ms of members.values()) {
    if (ms.length === 1 && adj[ms[0]].length === 0) { loose.push(ms[0]); continue; }
    // the centre: the best-linked topic page in it, else the best-linked page (ties: the id)
    const topics = ms.filter((x) => byId.get(ids[x])!.cls !== "source");
    const pool = topics.length ? topics : ms;
    const centre = [...pool].sort((a, b) => adj[b].length - adj[a].length || a - b)[0];
    hoods.push(make(ids[centre], titleOf(byId.get(ids[centre])!), ms.map((x) => byId.get(ids[x])!)));
  }
  if (loose.length) hoods.push(make(LOOSE, "Not linked to a topic", loose.map((x) => byId.get(ids[x])!)));
  return hoods.sort((a, b) => b.material - a.material || b.members.length - a.members.length || (a.key < b.key ? -1 : 1));
}

const titleOf = (n: PNode) => (n.title.trim() || "a topic page");
function make(key: string, title: string, members: PNode[]): Hood {
  const sorted = [...members].sort((a, b) => (a.cls === b.cls ? (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1) : a.cls < b.cls ? -1 : 1));
  const sources = sorted.filter((m) => m.cls === "source");
  return {
    key, title, members: sorted,
    material: sources.filter(isActive).length,
    notActive: sources.filter((m) => !isActive(m)).length,
    topics: sorted.length - sources.length,
  };
}

// ── layout: deterministic, no simulation ──
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
// the i-th of a sunflower spiral, `gap` apart: even spacing, any count, no overlap
export function spiral(i: number, gap: number) {
  const r = gap * Math.sqrt(i + 0.5), a = i * GOLDEN;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r };
}

export type Bubble = { hood: Hood; x: number; y: number; r: number; dots: { x: number; y: number }[] };
export const bubbleRadius = (material: number) => Math.min(150, 22 + 11 * Math.sqrt(Math.max(1, material)));

export function bubbles(hoods: Hood[]): { shown: Bubble[]; more: Hood[] } {
  const take = hoods.slice(0, MAX_HOODS);
  const placed: Bubble[] = [];
  for (const h of take) {
    const r = bubbleRadius(h.material || h.members.length);
    let k = 0, pos = { x: 0, y: 0 };
    for (; k < 4000; k++) {
      pos = spiral(k, 26);
      if (placed.every((p) => Math.hypot(p.x - pos.x, p.y - pos.y) >= p.r + r + 8)) break;
    }
    const dots: { x: number; y: number }[] = [];
    const n = Math.min(h.members.length, 250); // every page of a neighbourhood is a dot (the contract's walk gives a topic at most 200 neighbours)
    const gap = (r * 0.84) / Math.sqrt(Math.max(1, n));
    for (let i = 0; i < n; i++) { const s = spiral(i, gap); dots.push({ x: pos.x + s.x, y: pos.y + s.y }); }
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
