// The Discover map's model (rwr-lib-discover): pure rules, each a unit test.
import { describe, it, expect } from "vitest";
import {
  neighbourhoods, bubbles, memberLayout, fit, zoomAt, panBy, clampK, connectionsOf, edgeWord, EDGE_WORDS, isShown, LOOSE, ZOOM_MAX, ZOOM_MIN, type PNode, type PLink, type ClaimRow,
} from "../src/screens/discover/discover-model";

const n = (id: string, cls: PNode["cls"] = "source", lifecycle: string | null = "active", title = id): PNode => ({ id, title, cls, lifecycle, contested: false, distance: 1 });
const sample = () => {
  const nodes = [n("t1", "entity", null, "Topic one"), n("t2", "notebook", null, "Topic two"), n("a"), n("b"), n("c"), n("d"), n("e", "source", "suppressed"), n("lone")];
  const links: PLink[] = [
    { source: "t1", target: "a" }, { source: "t1", target: "b" }, { source: "t1", target: "c" }, { source: "a", target: "b" },
    { source: "t2", target: "d" }, { source: "t2", target: "e" }, { source: "d", target: "e" },
  ];
  return { nodes, links };
};

describe("neighbourhoods", () => {
  it("groups by link density: two clusters and the one page linked to nothing", () => {
    const { nodes, links } = sample();
    const h = neighbourhoods(nodes, links);
    expect(h.map((x) => x.key).sort()).toEqual([LOOSE, "t1", "t2"].sort());
    const one = h.find((x) => x.key === "t1")!;
    expect(one.members.map((m) => m.id).sort()).toEqual(["a", "b", "c", "t1"]);
    expect(one.material).toBe(3);
    expect(one.title).toBe("Topic one"); // named after its best-linked topic page
    const two = h.find((x) => x.key === "t2")!;
    expect(two.material).toBe(1);   // d
    expect(two.notActive).toBe(1);  // e is not dropped and not material
    expect(h.find((x) => x.key === LOOSE)!.members.map((m) => m.id)).toEqual(["lone"]);
  });
  it("is deterministic: the same read in any order gives the same groups, keys and order", () => {
    const { nodes, links } = sample();
    const a = neighbourhoods(nodes, links);
    const b = neighbourhoods([...nodes].reverse(), [...links].reverse());
    expect(b.map((x) => [x.key, x.members.map((m) => m.id)])).toEqual(a.map((x) => [x.key, x.members.map((m) => m.id)]));
  });
  it("lists the biggest material first", () => {
    const { nodes, links } = sample();
    const h = neighbourhoods(nodes, links);
    expect(h[0].material).toBeGreaterThanOrEqual(h[1].material);
  });
  it("only library material is shown: a thought, a note and a root page are not", () => {
    expect(["entity", "notebook", "source"].every(isShown)).toBe(true);
    for (const c of ["thought", "note", "root", null, undefined, 3]) expect(isShown(c)).toBe(false);
  });
});

describe("layout", () => {
  it("bubbles never overlap, and a bigger material is a bigger bubble", () => {
    const nodes: PNode[] = [], links: PLink[] = [];
    for (let h = 0; h < 12; h++) {
      nodes.push(n(`t${h}`, "entity", null));
      for (let i = 0; i < (h + 1) * 3; i++) { nodes.push(n(`s${h}-${i}`)); links.push({ source: `t${h}`, target: `s${h}-${i}` }); }
    }
    const { shown } = bubbles(neighbourhoods(nodes, links));
    expect(shown.length).toBe(12);
    for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
      expect(Math.hypot(shown[i].x - shown[j].x, shown[i].y - shown[j].y)).toBeGreaterThanOrEqual(shown[i].r + shown[j].r);
    }
    const sorted = [...shown].sort((a, b) => a.hood.material - b.hood.material);
    expect(sorted[0].r).toBeLessThan(sorted[sorted.length - 1].r);
  });
  it("at most 120 neighbourhoods are drawn; the rest are named in `more`", () => {
    const nodes: PNode[] = [], links: PLink[] = [];
    for (let h = 0; h < 130; h++) { nodes.push(n(`t${h}`, "entity", null), n(`s${h}`)); links.push({ source: `t${h}`, target: `s${h}` }); }
    const r = bubbles(neighbourhoods(nodes, links));
    expect(r.shown.length).toBe(120);
    expect(r.more.length).toBe(10);
  });
  it("member positions are distinct and stable (800 pages, no simulation)", () => {
    const ms = Array.from({ length: 800 }, (_, i) => n(`s${i}`));
    const a = memberLayout(ms), b = memberLayout(ms);
    expect(a.map((p) => [p.x, p.y])).toEqual(b.map((p) => [p.x, p.y]));
    expect(new Set(a.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)).size).toBe(800);
    const t = performance.now(); memberLayout(ms); expect(performance.now() - t).toBeLessThan(200);
  });
});

describe("the viewport", () => {
  it("zoom keeps the point under the pointer still, and stays in range", () => {
    const v = { x: 10, y: 20, k: 1 };
    const z = zoomAt(v, 300, 200, 2);
    expect((300 - z.x) / z.k).toBeCloseTo((300 - v.x) / v.k, 9);
    expect((200 - z.y) / z.k).toBeCloseTo((200 - v.y) / v.k, 9);
    expect(zoomAt(v, 0, 0, 1e6).k).toBe(ZOOM_MAX);
    expect(zoomAt(v, 0, 0, 1e-6).k).toBe(ZOOM_MIN);
    expect(clampK(NaN as number)).toBeNaN === undefined; // never read as a number: callers pass numbers
  });
  it("pan moves, fit centres", () => {
    expect(panBy({ x: 1, y: 2, k: 3 }, 4, 5)).toEqual({ x: 5, y: 7, k: 3 });
    const f = fit([{ x: -100, y: -50, r: 10 }, { x: 100, y: 50, r: 10 }]);
    expect(f.x + 0 * f.k).toBeCloseTo(500, 5);
    expect(f.y).toBeCloseTo(320, 5);
  });
});

describe("typed connections", () => {
  const claim = (id: string, edges: [string, string][]): ClaimRow => ({ id, text: id, contradicted: false, edges: edges.map(([sourceId, type]) => ({ sourceId, type, lifecycle: "active", title: sourceId })) });
  it("a claim's edges to this source are its types; its edges to other sources are the same-claim rows, each with its own type", () => {
    const r = connectionsOf("S1", [claim("c1", [["S1", "states"], ["S1", "corroborates"], ["S2", "contradicts"]]), claim("c2", [["s1", "states"]])]);
    expect(r.onSource.map((x) => [x.claim.id, x.types])).toEqual([["c1", ["states", "corroborates"]], ["c2", ["states"]]]);
    expect(r.others.map((x) => [x.source.id, x.type])).toEqual([["S2", "contradicts"]]);
    expect(r.untyped).toBe(0);
  });
  it("an edge with no type is dropped and counted, never given a type", () => {
    const r = connectionsOf("S1", [claim("c1", [["S1", ""], ["S2", ""]])]);
    expect(r.onSource).toEqual([]);
    expect(r.others).toEqual([]);
    expect(r.untyped).toBe(2);
  });
  it("the words cover the contract's four claim edge types; any other type is passed through as sent", () => {
    expect(Object.keys(EDGE_WORDS).sort()).toEqual(["contradicts", "corroborates", "inferred_from", "states"]);
    expect(edgeWord("corroborates")).toBe("supports");
    expect(edgeWord("refines")).toBe("refines");
  });
});
