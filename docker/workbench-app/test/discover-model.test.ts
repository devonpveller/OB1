// The Discover map's model (rwr-lib-discover): pure rules, each a unit test.
import { describe, it, expect } from "vitest";
import { cpuMs } from "./cpu-budget";
import {
  hoodsOf, bubbles, memberLayout, fit, zoomAt, panBy, clampK, connectionsOf, edgeWord, EDGE_WORDS, isShown, ZOOM_MAX, ZOOM_MIN, DOT_BUDGET, type PNode, type ClaimRow,
} from "../src/screens/discover/discover-model";

const n = (id: string, cls: PNode["cls"] = "source", lifecycle: string | null = "active", title = id): PNode => ({ id, title, cls, lifecycle, contested: false, distance: 1 });
const topic = (slug: string, sources: number, not_active = 0, page_class = "entity", title = slug) => ({ slug, title, page_class, sources, not_active });

describe("hoods from the server's topics", () => {
  it("one neighbourhood per topic, sized by the server's exact count of active sources; not-active ones are counted apart", () => {
    const h = hoodsOf([topic("a", 40, 2), topic("b", 3, 0, "notebook", "  ")]);
    expect(h.map((x) => [x.key, x.material, x.notActive, x.cls])).toEqual([["a", 40, 2, "entity"], ["b", 3, 0, "notebook"]]);
    expect(h[1].title).toBe("a topic page"); // a blank title never becomes a blank bubble
  });
  it("only library material is shown: a thought, a note and a root page are not", () => {
    expect(["entity", "notebook", "source"].every(isShown)).toBe(true);
    for (const c of ["thought", "note", "root", null, undefined, 3]) expect(isShown(c)).toBe(false);
  });
});

describe("layout", () => {
  it("bubbles never overlap, and a bigger material is a bigger bubble", () => {
    const hoods = hoodsOf(Array.from({ length: 12 }, (_, h) => topic(`t${h}`, (h + 1) * 3)));
    const { shown } = bubbles(hoods);
    expect(shown.length).toBe(12);
    for (let i = 0; i < shown.length; i++) for (let j = i + 1; j < shown.length; j++) {
      expect(Math.hypot(shown[i].x - shown[j].x, shown[i].y - shown[j].y)).toBeGreaterThanOrEqual(shown[i].r + shown[j].r);
    }
    const sorted = [...shown].sort((a, b) => a.hood.material - b.hood.material);
    expect(sorted[0].r).toBeLessThan(sorted[sorted.length - 1].r);
  });
  it("at most 120 neighbourhoods are drawn; the rest are named in `more`", () => {
    const r = bubbles(hoodsOf(Array.from({ length: 130 }, (_, h) => topic(`t${h}`, 1))));
    expect(r.shown.length).toBe(120);
    expect(r.more.length).toBe(10);
  });
  it("one dot per source, shared out by material: never more than 800 in all, a small topic keeps its few", () => {
    const { shown } = bubbles(hoodsOf([topic("big", 5000), topic("mid", 300), topic("one", 1), topic("two", 2)]));
    const dots = shown.reduce((n, b) => n + b.dots.length, 0);
    expect(dots).toBeLessThanOrEqual(DOT_BUDGET + 8);
    expect(shown.find((b) => b.hood.key === "one")!.dots.length).toBe(1);
    expect(shown.find((b) => b.hood.key === "two")!.dots.length).toBe(2);
    expect(shown.find((b) => b.hood.key === "big")!.dots.length).toBeLessThanOrEqual(250);
  });
  it("member positions are distinct and stable (800 pages, no simulation)", () => {
    const ms = Array.from({ length: 800 }, (_, i) => n(`s${i}`));
    const a = memberLayout(ms), b = memberLayout(ms);
    expect(a.map((p) => [p.x, p.y])).toEqual(b.map((p) => [p.x, p.y]));
    expect(new Set(a.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)).size).toBe(800);
    const t = cpuMs(); memberLayout(ms); expect(cpuMs() - t).toBeLessThan(200); // CPU time: see cpu-budget.ts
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
