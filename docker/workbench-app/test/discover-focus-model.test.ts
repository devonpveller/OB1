// rwr-discover-focus: the centre view's model - PURE. A centre with its real neighbours evenly on an ellipse from 12 o'clock (canvas v95
// Library.dc.html :1007-1019), the typed edge style per contract edge_type (relStyle, :887-893), the neighbours of each kind of centre.
import { describe, it, expect } from "vitest";
import {
  FOCUS_MAX, FOCUS_GEOM, FOCUS_GEOM_NARROW, edgeClassOf, focusLayout, sourceNeighbours, claimNeighbours, topicNeighbours,
  type FocusNbr, type Names,
} from "../src/screens/discover/focus-model";
import type { ClaimRow } from "../src/screens/discover/discover-model";

const nb = (i: number, over: Partial<FocusNbr> = {}): FocusNbr => ({
  key: `source:n${i}`, kind: "source", name: `N${i}`, rel: "same claim", edge: "same", state: "active",
  payload: { kind: "source", id: `n${i}`, lifecycle: "active", title: `N${i}` }, ...over,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => nb(i));
const C = { key: "source:centre" };
const deg = (r: number) => Math.round(((r * 180) / Math.PI) * 10) / 10;

const names: Names = {
  source: (id, lc, title) => (lc === "active" || lc === null ? title || `Source ${id.slice(0, 8)}` : `A ${lc} source`),
  claim: (c) => c.text,
  topic: (t) => t,
};
const claim = (id: string, text: string, edges: ClaimRow["edges"]): ClaimRow => ({ id, text, contradicted: edges.some((e) => e.type === "contradicts"), edges });
const edge = (type: string, sourceId: string, title = sourceId, lifecycle = "active") => ({ type, sourceId, lifecycle, title });

describe("focusLayout: the real neighbours, evenly on an ellipse from 12 o'clock", () => {
  for (const n of [1, 3, 7, 12, 15]) {
    it(`${n} neighbours: ${Math.min(n, FOCUS_MAX)} are placed${n > FOCUS_MAX ? `, '+${n - FOCUS_MAX} more' is said` : ""}`, () => {
      const l = focusLayout(C, many(n));
      expect(l.items.length).toBe(Math.min(n, FOCUS_MAX));
      expect(l.more).toBe(Math.max(0, n - FOCUS_MAX));
      expect(l.total).toBe(n);
      // the first is straight up from the centre (12 o'clock)
      expect(l.items[0].x).toBeCloseTo(l.centre.x, 6);
      expect(l.items[0].y).toBeLessThan(l.centre.y);
      // the angle step is 360 / shown
      const step = 360 / l.items.length;
      l.items.forEach((it, i) => expect(deg(it.angle)).toBeCloseTo(-90 + i * step, 0));
    });
  }
  it("n = 3 gives spokes at -90, 30 and 150 degrees", () => {
    const l = focusLayout(C, many(3));
    expect(l.items.map((i) => deg(i.angle))).toEqual([-90, 30, 150]);
  });
  it("the ellipse: x radius 300, y radius 205 around the centre", () => {
    const l = focusLayout(C, many(4));
    const [top, right, bottom, left] = l.items;
    expect(right.x - l.centre.x).toBeCloseTo(FOCUS_GEOM.rx, 6);
    expect(l.centre.y - top.y).toBeCloseTo(FOCUS_GEOM.ry, 6);
    expect(bottom.y - l.centre.y).toBeCloseTo(FOCUS_GEOM.ry, 6);
    expect(l.centre.x - left.x).toBeCloseTo(FOCUS_GEOM.rx, 6);
    expect(FOCUS_GEOM.rx).toBe(300); expect(FOCUS_GEOM.ry).toBe(205);
  });
  it("no two neighbours share a place, for any count up to the cap", () => {
    for (let n = 1; n <= 15; n++) {
      const pts = focusLayout(C, many(n)).items.map((i) => `${i.x.toFixed(2)},${i.y.toFixed(2)}`);
      expect(new Set(pts).size).toBe(pts.length);
    }
  });
  it("two different centres give different pictures (the places follow each one's own neighbours)", () => {
    const a = focusLayout({ key: "a" }, many(3)).items.map((i) => [Math.round(i.x), Math.round(i.y)]);
    const b = focusLayout({ key: "b" }, many(7)).items.map((i) => [Math.round(i.x), Math.round(i.y)]);
    const c = focusLayout({ key: "c" }, many(5)).items.map((i) => [Math.round(i.x), Math.round(i.y)]);
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(JSON.stringify(b)).not.toBe(JSON.stringify(c));
    expect(a.length).toBe(3); expect(b.length).toBe(7); expect(c.length).toBe(5);
  });
  it("the node you came from is always drawn, even when it sits beyond the 12th (it takes the last place; the count of more is unchanged)", () => {
    const l = focusLayout(C, many(15), undefined, "source:n14");
    expect(l.items.length).toBe(12);
    expect(l.items[11].nbr.key).toBe("source:n14");
    expect(l.more).toBe(3);
    expect(focusLayout(C, many(15), undefined, "source:n2").items[2].nbr.key).toBe("source:n2"); // in the first 12: where it was
    expect(focusLayout(C, many(15), undefined, "source:nope").items.map((i) => i.nbr.key)).toEqual(many(12).map((n) => n.key));
  });
  it("no neighbours: the centre alone, nothing invented", () => {
    const l = focusLayout(C, []);
    expect(l.items).toEqual([]); expect(l.more).toBe(0);
  });
  it("the order given is the order drawn, and a neighbour keeps its own key, relation and edge class", () => {
    const l = focusLayout(C, [nb(0, { edge: "contradicts", rel: "contradicts" }), nb(1, { edge: "supports", rel: "supports" })]);
    expect(l.items.map((i) => [i.nbr.key, i.nbr.edge, i.nbr.rel])).toEqual([["source:n0", "contradicts", "contradicts"], ["source:n1", "supports", "supports"]]);
  });
  it("the narrow board (phone width) keeps the rule: n evenly from 12 o'clock on its own ellipse, with larger type", () => {
    const l = focusLayout(C, many(3), FOCUS_GEOM_NARROW);
    expect(l.items.map((i) => deg(i.angle))).toEqual([-90, 30, 150]);
    expect(l.items[0].x).toBeCloseTo(FOCUS_GEOM_NARROW.cx, 6);
    expect(FOCUS_GEOM_NARROW.name).toBeGreaterThan(FOCUS_GEOM.name);
    expect(FOCUS_GEOM_NARROW.w).toBeLessThan(FOCUS_GEOM.w);
    for (const it of focusLayout(C, many(12), FOCUS_GEOM_NARROW).items) { expect(it.x).toBeGreaterThan(0); expect(it.x).toBeLessThan(FOCUS_GEOM_NARROW.w); }
  });
  it("the wide board is the canvas's own: 820 x 660, centre (410,330)", () => {
    expect([FOCUS_GEOM.w, FOCUS_GEOM.h, FOCUS_GEOM.cx, FOCUS_GEOM.cy]).toEqual([820, 660, 410, 330]);
  });
  it("MUTANT: the fixed 4-slot layout (the base behaviour: four spokes in a fixed orientation, whatever the neighbours) fails the checks above", () => {
    // what the old Discover did in effect: the same four places, however many neighbours there are
    const fixed4 = (c: { key: string }, nbrs: FocusNbr[]) => {
      const items = nbrs.slice(0, 4).map((n, i) => { const angle = -Math.PI / 2 + (i * Math.PI) / 2; return { nbr: n, angle, x: FOCUS_GEOM.cx + FOCUS_GEOM.rx * Math.cos(angle), y: FOCUS_GEOM.cy + FOCUS_GEOM.ry * Math.sin(angle) }; });
      return { centre: { key: c.key, x: FOCUS_GEOM.cx, y: FOCUS_GEOM.cy }, items, more: Math.max(0, nbrs.length - 4), total: nbrs.length };
    };
    const holds = (fn: typeof focusLayout | typeof fixed4, n: number) => {
      const l = fn(C, many(n));
      const step = 360 / l.items.length;
      return l.items.length === Math.min(n, FOCUS_MAX) && l.more === Math.max(0, n - FOCUS_MAX) && l.items.every((it, i) => Math.abs(deg(it.angle) - (-90 + i * step)) < 0.6);
    };
    for (const n of [1, 3, 7, 12, 15]) expect(holds(focusLayout, n), `real, n=${n}`).toBe(true);
    expect(holds(fixed4, 3)).toBe(false);   // spokes at -90, 0, 90 and not 30, 150
    expect(holds(fixed4, 7)).toBe(false);   // 4 drawn, not 7
    expect(holds(fixed4, 12)).toBe(false);
    expect(holds(fixed4, 15)).toBe(false);
  });
});

describe("edgeClassOf: the style follows the contract's edge_type", () => {
  it("corroborates and states are the teal solid line, contradicts the red dashed, inferred_from a plain grey link", () => {
    expect(edgeClassOf("corroborates")).toBe("supports");
    expect(edgeClassOf("states")).toBe("supports");
    expect(edgeClassOf("contradicts")).toBe("contradicts");
    expect(edgeClassOf("inferred_from")).toBe("link");
  });
  it("a claim that one source both states and contradicts is drawn contradicts (red), whichever type came first", () => {
    for (const order of [["states", "contradicts"], ["contradicts", "states"]]) {
      const got = claimNeighbours(claim("c", "X", order.map((t) => edge(t, "S1"))), names);
      expect(got.map((g) => g.edge)).toEqual(["contradicts"]);
    }
  });
  it("a type this app has no style for is a grey link, never a typed colour", () => {
    expect(edgeClassOf("some_future_type")).toBe("link");
  });
});

describe("sourceNeighbours: its claims (typed), the other sources on the same claims, the topics it sits in", () => {
  const claims = [
    claim("c1", "Claim one", [edge("states", "S0"), edge("corroborates", "S0"), edge("corroborates", "S1", "Other one")]),
    claim("c2", "Claim two", [edge("contradicts", "S0"), edge("contradicts", "S2", "Other two")]),
    claim("c3", "Claim three", [edge("inferred_from", "S0"), edge("", "S0")]),
  ];
  const topics = [{ id: "content/tool/t1", title: "Topic one" }, { id: "content/tool/t2", title: "Topic two" }];
  const got = sourceNeighbours("S0", claims, topics, names);
  it("one neighbour per claim with an edge to it, per other source, per topic: the count is the real one", () => {
    expect(got.length).toBe(3 + 2 + 2);
    expect(got.filter((g) => g.kind === "claim").length).toBe(3);
    expect(got.filter((g) => g.kind === "source").length).toBe(2);
    expect(got.filter((g) => g.kind === "topic").length).toBe(2);
  });
  it("each claim edge's class matches its edge_type (a claim with two types shows both words; contradicts wins the colour)", () => {
    const by = (id: string) => got.find((g) => g.key === `claim:${id}`)!;
    expect([by("c1").edge, by("c1").rel]).toEqual(["supports", "states + supports"]);
    expect([by("c2").edge, by("c2").rel]).toEqual(["contradicts", "contradicts"]);
    expect([by("c3").edge, by("c3").rel]).toEqual(["link", "inferred from"]);
  });
  it("sources reached through a claim are 'same claim' (purple dotted); topics are grey links, untyped", () => {
    const o = got.filter((g) => g.kind === "source");
    expect(o.map((g) => g.edge)).toEqual(["same", "same"]);
    expect(o[0].rel).toMatch(/^same claim/);
    expect(got.filter((g) => g.kind === "topic").map((g) => [g.edge, g.rel])).toEqual([["link", "topic"], ["link", "topic"]]);
  });
  it("an edge with no type is never drawn as a neighbour of its own", () => {
    const only = sourceNeighbours("S0", [claim("c9", "Untyped", [edge("", "S0"), edge("", "S5", "Five")])], [], names);
    expect(only).toEqual([]);
  });
  it("a source on a claim where THIS source's own edge has no type is not a neighbour, and is not counted (the claim is left out of the picture too)", () => {
    const cs = [
      claim("typed", "Typed", [edge("states", "S0"), edge("corroborates", "S1", "Reached")]),
      claim("untypedMine", "My edge is untyped", [edge("", "S0"), edge("corroborates", "S5", "Only through the untyped claim")]),
      claim("onlyUntyped", "Only untyped", [edge("", "S0")]),
    ];
    const got = sourceNeighbours("S0", cs, [{ id: "content/tool/t1", title: "T" }], names);
    expect(got.map((g) => g.key)).toEqual(["claim:typed", "source:S1", "topic:content/tool/t1"]);
    expect(JSON.stringify(got)).not.toContain("Only through the untyped claim");
    expect(focusLayout({ key: "c" }, got).total).toBe(3);
  });
  it("a source reached through two claims is one neighbour", () => {
    const two = sourceNeighbours("S0", [claim("a", "A", [edge("states", "S0"), edge("corroborates", "S7", "Seven")]), claim("b", "B", [edge("states", "S0"), edge("corroborates", "S7", "Seven")])], [], names);
    expect(two.filter((g) => g.kind === "source").length).toBe(1);
  });
  it("a hidden source on the same claim is named by its state, never its title", () => {
    const h = sourceNeighbours("S0", [claim("a", "A", [edge("states", "S0"), edge("corroborates", "S8", "SECRET TITLE", "suppressed")])], [], names);
    const s = h.find((g) => g.kind === "source")!;
    expect(s.name).toBe("A suppressed source");
    expect(JSON.stringify(s)).not.toContain("SECRET TITLE");
    expect(s.state).toBe("suppressed");
  });
});

describe("claimNeighbours: its sources, each typed", () => {
  it("one neighbour per source, the types merged, typed by edge_type; untyped edges are left out", () => {
    const c = claim("c", "A claim", [edge("states", "S1", "One"), edge("corroborates", "S1", "One"), edge("contradicts", "S2", "Two"), edge("", "S3", "Three")]);
    const got = claimNeighbours(c, names);
    expect(got.map((g) => [g.key, g.edge, g.rel])).toEqual([["source:S1", "supports", "states + supports"], ["source:S2", "contradicts", "contradicts"]]);
  });
});

describe("topicNeighbours: its member pages and related topics, grey and untyped", () => {
  const pages = [
    { id: "content/source/b3000000-0000-4000-8000-000000000001", title: "SRC 1", cls: "source" as const, lifecycle: "active", contested: false },
    { id: "content/source/b3000000-0000-4000-8000-0000000000a1", title: "HIDDEN TITLE", cls: "source" as const, lifecycle: "suppressed", contested: false },
    { id: "content/tool/other", title: "Other topic", cls: "entity" as const, lifecycle: null, contested: false },
  ];
  const got = topicNeighbours(pages, names, (t) => t.trim() || "a topic page");
  it("sources are 'in this topic', topic pages 'related topic'; every line is a grey link, never a typed colour", () => {
    expect(got.map((g) => [g.kind, g.rel, g.edge])).toEqual([["source", "in this topic", "link"], ["source", "in this topic", "link"], ["topic", "related topic", "link"]]);
  });
  it("a suppressed member keeps its state and never its title", () => {
    expect(got[1].state).toBe("suppressed");
    expect(JSON.stringify(got)).not.toContain("HIDDEN TITLE");
  });
});
