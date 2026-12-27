// The Discover centre view's model (rwr-discover-focus) - PURE: nothing here reads, stores or sends anything.
//
// The picked item sits in the centre; its REAL neighbours (as many as there are, cut to 12 with "+N more") sit evenly on an ellipse from
// 12 o'clock, one line from the centre to each, the line styled by what the connection is. This is the canvas's focus view (v95,
// project/Library.dc.html: layout :1007-1019, relStyle :887-893, nbrs :894-903). Nothing is guessed: the neighbours come only from reads
// Discover already makes (a source's claims and its topics, a claim's sources, a topic's pages), and a line is TYPED only when the contract
// sent a type (a claim's edge_type). A page link has no type in the contract, so a topic's lines are grey links and the screen says so.
import { connectionsOf, edgeWord, type ClaimRow } from "./discover-model";
import { sourceIdOf } from "./discover-data";
import { reportName, type ReportRef } from "./report-data";

export const FOCUS_MAX = 12; // canvas nbrs(): .slice(0, 12)
// The canvas's own board and ellipse (project/Library.dc.html :1011): centre (410,330), x radius 300, y radius 205, on an 820 x 660 board.
// A phone-width main cannot hold that (the text would be about 4 px high), so under 700 px the board is narrower and taller with a
// narrower ellipse and larger type (FOCUS_GEOM_NARROW); the rule (n neighbours evenly from 12 o'clock) is the same.
export type FocusGeom = { w: number; h: number; cx: number; cy: number; rx: number; ry: number; name: number; rel: number; clip: number };
export const FOCUS_GEOM: FocusGeom = { w: 820, h: 660, cx: 410, cy: 330, rx: 300, ry: 205, name: 12, rel: 11, clip: 26 };
export const FOCUS_GEOM_NARROW: FocusGeom = { w: 520, h: 680, cx: 260, cy: 340, rx: 165, ry: 240, name: 18, rel: 15, clip: 11 };

export type FocusKind = "source" | "claim" | "topic" | "report";
// supports = teal solid, contradicts = red dashed, gap = amber dashed, same = purple dotted (same claim), link = grey (cites, belongs, a page link)
export type EdgeClass = "supports" | "contradicts" | "gap" | "same" | "link";
export type Payload =
  | { kind: "source"; id: string; lifecycle: string | null; title: string }
  | { kind: "claim"; claim: ClaimRow }
  | { kind: "topic"; slug: string; title: string }
  | { kind: "report"; report: ReportRef };
export type FocusNbr = { key: string; kind: FocusKind; name: string; rel: string; edge: EdgeClass; state: string; payload: Payload };

export type Names = {
  source: (id: string, lifecycle: string | null, title: string) => string; // title when active, the STATE when not (never a hidden title)
  claim: (c: ClaimRow) => string;
  topic: (title: string) => string;
};

// ── the edge style, by the contract's edge_type (registry claim_edge_types: states, corroborates, contradicts, inferred_from) ──
export function edgeClassOf(type: string): EdgeClass {
  if (type === "corroborates" || type === "states") return "supports"; // the canvas's teal: "supports" / "backed by"
  if (type === "contradicts") return "contradicts";
  return "link"; // inferred_from, and any type this app has no style for: grey, still worded as the contract sent it
}
const classOfTypes = (types: string[]): EdgeClass => (types.includes("contradicts") ? "contradicts" : edgeClassOf(types[0] ?? ""));
const wordsOf = (types: string[]) => types.map(edgeWord).join(" + ");
const stateOf = (lc: string | null | undefined) => lc ?? "active";

// ── which neighbours are drawn ──
// Up to FOCUS_MAX, in the order given (reports are given last). Reports are not crowded out by the other connections: when there are more
// neighbours than places, reports keep at least REPORT_PLACES of them (or every place the others do not need).
export const REPORT_PLACES = 4;
export function drawnOf(nbrs: FocusNbr[], keep: string | null = null): FocusNbr[] {
  if (nbrs.length <= FOCUS_MAX) return nbrs;
  const reports = nbrs.filter((n) => n.kind === "report");
  const others = nbrs.filter((n) => n.kind !== "report");
  const places = Math.min(reports.length, Math.max(REPORT_PLACES, FOCUS_MAX - others.length));
  const shown = others.slice(0, FOCUS_MAX - places);
  // the node you came from is always drawn (it takes the last other place when it would have been cut), so its ring is never lost
  const came = keep && !shown.some((n) => n.key === keep) ? others.find((n) => n.key === keep) : undefined;
  if (came) shown[shown.length - 1] = came;
  return [...shown, ...reports.slice(0, places)];
}

// ── the layout ──
export type FocusItem = { nbr: FocusNbr; x: number; y: number; angle: number };
export type FocusLayout = { centre: { key: string; x: number; y: number }; items: FocusItem[]; more: number; total: number };
// `keep` is the key of the node you came from (drawnOf).
export function focusLayout(centre: { key: string }, nbrs: FocusNbr[], geom: FocusGeom = FOCUS_GEOM, keep: string | null = null): FocusLayout {
  const shown = drawnOf(nbrs, keep);
  const items = shown.map((nbr, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / shown.length;
    return { nbr, angle, x: geom.cx + geom.rx * Math.cos(angle), y: geom.cy + geom.ry * Math.sin(angle) };
  });
  return { centre: { key: centre.key, x: geom.cx, y: geom.cy }, items, more: nbrs.length - shown.length, total: nbrs.length };
}

// ── the neighbours of each kind of centre, from reads Discover already makes ──
// A SOURCE: the claims with an edge to it (typed), the other sources on those claims ("same claim"), the topics it sits in (a page link, grey).
export function sourceNeighbours(sourceId: string, claims: ClaimRow[], topics: { id: string; title: string }[], names: Names): FocusNbr[] {
  const { onSource } = connectionsOf(sourceId, claims);
  const me = sourceId.toLowerCase();
  const out: FocusNbr[] = onSource.map((r) => ({
    key: `claim:${r.claim.id}`, kind: "claim", name: names.claim(r.claim), rel: wordsOf(r.types), edge: classOfTypes(r.types), state: "active",
    payload: { kind: "claim", claim: r.claim },
  }));
  // Other sources are reached only through a claim THE PICTURE SHOWS (one where this source's own edge is typed): a claim whose edge to
  // this source has no type is left out, and so is every source that is only on it.
  const seen = new Set<string>();
  for (const r of onSource) {
    for (const e of r.claim.edges) {
      const id = e.sourceId.toLowerCase();
      if (!e.type || id === me || seen.has(id)) continue;
      seen.add(id);
      out.push({
        key: `source:${e.sourceId}`, kind: "source", name: names.source(e.sourceId, e.lifecycle, e.title), rel: `same claim, ${edgeWord(e.type)}`, edge: "same",
        state: stateOf(e.lifecycle), payload: { kind: "source", id: e.sourceId, lifecycle: e.lifecycle, title: e.lifecycle === "active" ? e.title : "" },
      });
    }
  }
  for (const t of topics) {
    out.push({ key: `topic:${t.id}`, kind: "topic", name: names.topic(t.title), rel: "topic", edge: "link", state: "active", payload: { kind: "topic", slug: t.id, title: t.title } });
  }
  return out;
}

// A CLAIM: its sources, each with its edge_type(s). An edge with no type is left out (the claim's list below counts it).
export function claimNeighbours(claim: ClaimRow, names: Names): FocusNbr[] {
  const by = new Map<string, { e: ClaimRow["edges"][number]; types: string[] }>();
  for (const e of claim.edges) {
    if (!e.type) continue;
    const k = e.sourceId.toLowerCase();
    const got = by.get(k);
    if (got) { if (!got.types.includes(e.type)) got.types.push(e.type); } else by.set(k, { e, types: [e.type] });
  }
  return [...by.values()].map(({ e, types }) => ({
    key: `source:${e.sourceId}`, kind: "source" as const, name: names.source(e.sourceId, e.lifecycle, e.title), rel: wordsOf(types), edge: classOfTypes(types), state: stateOf(e.lifecycle),
    payload: { kind: "source" as const, id: e.sourceId, lifecycle: e.lifecycle, title: e.lifecycle === "active" ? e.title : "" },
  }));
}

// A TOPIC: the pages next to it (member sources, then related topics, as the canvas lists them). A page link has no type: every line is grey.
export type PageIn = { id: string; title: string; cls: "entity" | "notebook" | "source"; lifecycle: string | null; contested: boolean };
export function topicNeighbours(pages: PageIn[], names: Names, topicName: (t: string) => string): FocusNbr[] {
  const mk = (pg: PageIn): FocusNbr => {
    if (pg.cls === "source") {
      const id = sourceIdOf(pg.id) ?? pg.id;
      return { key: `source:${id}`, kind: "source", name: names.source(id, pg.lifecycle, pg.title), rel: "in this topic", edge: "link", state: stateOf(pg.lifecycle),
        payload: { kind: "source", id, lifecycle: pg.lifecycle, title: pg.lifecycle === null || pg.lifecycle === "active" ? pg.title : "" } };
    }
    return { key: `topic:${pg.id}`, kind: "topic", name: topicName(pg.title), rel: "related topic", edge: "link", state: "active", payload: { kind: "topic", slug: pg.id, title: pg.title } };
  };
  return [...pages.filter((p) => p.cls === "source"), ...pages.filter((p) => p.cls !== "source")].map(mk);
}

// A SOURCE is "cited by" a report, a CLAIM was "produced by" one. The canvas draws these as grey lines.
export function reportNeighbours(centre: "source" | "claim", reports: ReportRef[]): FocusNbr[] {
  return reports.map((r) => ({
    key: `report:${r.id}`, kind: "report", name: reportName(r.title), rel: centre === "source" ? "cited by" : "produced by", edge: "link", state: "active",
    payload: { kind: "report", report: r },
  }));
}
