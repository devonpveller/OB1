// rwr-fordoc-refocus: the For my document picture follows the data. Node counts, angles and positions come from how many topics, cited items and
// near pages there ARE (fixtures of 0, 1, 3, 7, 12 and 15+ topics, and 1 to 10 cited items per topic), never from a fixed ring or a fixed slot.
// Red on the base layout (a circle of fixed radius with cited items at a fixed (+38,+38) offset and near pages at fixed offsets); green on the new rule.
import { describe, it, expect } from "vitest";
import { GEOM_NARROW, GEOM_WIDE, labelWidth, DOC, W, H, R_SOURCE, R_PAGE, R_TOPIC, CLOUD_RGB, TOPICS_DRAWN, CITED_PER_TOPIC, TOPIC_RING, mapOf, ringAngle, fan, neighboursOf, claimLines, type Near, type ViaMap, type Edge } from "../src/screens/library/fordoc-model";
import type { Hub } from "../src/screens/document-editor/topics-data";

const hub = (i: number, k: number): Hub => ({
  slug: "t/" + i, title: "T" + i, thin: false, contested: false, sources: k, why: [],
  links: Array.from({ length: k }, (_, j) => ({ kind: "source", id: `s-${i}-${j}` })), seeds: [],
});
const hubsOf = (n: number, k: (i: number) => number = (i) => (i % 4) + 1): Hub[] => Array.from({ length: n }, (_, i) => hub(i, k(i)));
const viaOf = (hubs: Hub[]): ViaMap => new Map(hubs.flatMap((h) => h.links.map((l) => [l.kind + ":" + l.id, { key: l.kind + ":" + l.id, kind: l.kind, label: "L " + l.id, source: l.id }] as const)));
const nearOf = (hubs: Hub[], m: (i: number) => number): Near[] => hubs.flatMap((h, i) => Array.from({ length: m(i) }, (_, j) => ({ id: `n-${i}-${j}`, label: `N ${i}.${j}`, topic: h.slug })));
const deg = (r: number) => (r * 180) / Math.PI;

describe("the topics follow the data: 0, 1, 3, 7, 12 and 15+ topics", () => {
  for (const n of [0, 1, 3, 7, 12, 15, 20]) {
    it(`${n} topics: ${Math.min(n, TOPICS_DRAWN)} topic nodes at ringAngle(i, ${Math.min(n, TOPICS_DRAWN)}), ${Math.max(0, n - TOPICS_DRAWN)} counted not drawn`, () => {
      const hubs = hubsOf(n);
      const m = mapOf(hubs, viaOf(hubs), nearOf(hubs, () => 1), 2);
      const topics = m.nodes.filter((x) => x.kind === "topic");
      const shown = Math.min(n, TOPICS_DRAWN);
      expect(topics).toHaveLength(shown);
      expect(m.moreTopics).toBe(Math.max(0, n - shown));
      topics.forEach((t, i) => {
        // undo the ellipse: the angle of the topic from the document, in the ellipse's own units
        const a = Math.atan2((t.y - DOC.y) / TOPIC_RING.ry, (t.x - DOC.x) / TOPIC_RING.rx);
        const want = ringAngle(i, shown);
        expect(deg(a)).toBeCloseTo(deg(Math.atan2(Math.sin(want), Math.cos(want))), 3);
      });
    });
  }
  it("3 topics sit at -90, 30 and 150 degrees; 7 topics are NOT at the 3-topic angles (the spokes change with the count)", () => {
    expect([0, 1, 2].map((i) => Math.round(deg(ringAngle(i, 3))))).toEqual([-90, 30, 150]);
    expect(Math.round(deg(ringAngle(1, 7)))).not.toBe(30);
  });
  it("every node count equals the data: cited = distinct cited items (capped per topic), near = the near pages, edges point at drawn nodes", () => {
    for (const n of [1, 3, 7, 12]) {
      const hubs = hubsOf(n, (i) => i + 1);
      const near = nearOf(hubs, (i) => (i * 2) % 5);
      const m = mapOf(hubs, viaOf(hubs), near, 2);
      const want = hubs.reduce((s, h) => s + Math.min(h.links.length, CITED_PER_TOPIC), 0);
      expect(m.nodes.filter((x) => x.kind === "cited")).toHaveLength(want);
      expect(m.nodes.filter((x) => x.kind === "near")).toHaveLength(near.length);
      const keys = new Set(m.nodes.map((x) => x.key)); keys.add("doc");
      for (const e of m.edges) { expect(keys.has(e.from), e.from).toBe(true); expect(keys.has(e.to), e.to).toBe(true); }
    }
  });
});

describe("the cited items and near pages follow the data too", () => {
  const fanOf = (k: number, m: number, n = 3) => {
    const hubs = hubsOf(n, () => k);
    return { hubs, pic: mapOf(hubs, viaOf(hubs), nearOf(hubs, () => m), 2) };
  };
  for (const k of [1, 3, 7, 10]) {
    it(`a topic with ${k} cited items: they fan out AWAY from the document, centred on the topic's own direction, one picture per count`, () => {
      const { pic } = fanOf(k, 0);
      for (const t of pic.nodes.filter((x) => x.kind === "topic")) {
        const mine = pic.nodes.filter((x) => x.kind === "cited" && x.topic === t.topic);
        expect(mine).toHaveLength(k);
        const mx = mine.reduce((s, x) => s + x.x, 0) / k - t.x, my = mine.reduce((s, x) => s + x.y, 0) / k - t.y;
        const outX = t.x - DOC.x, outY = t.y - DOC.y;
        expect(mx * outX + my * outY, `centroid of ${t.topic}'s cited items points away from the document`).toBeGreaterThan(0);
      }
    });
  }
  it("the same topic with 1, 3 and 7 cited items is three different pictures, and the cited nodes of two different topics are not the same offset from their topic", () => {
    const shapes = [1, 3, 7].map((k) => JSON.stringify(fanOf(k, 2).pic.nodes.map((x) => [Math.round(x.x), Math.round(x.y)])));
    expect(new Set(shapes).size).toBe(3);
    const { pic } = fanOf(1, 0);
    const off = pic.nodes.filter((x) => x.kind === "cited").map((c) => { const t = pic.nodes.find((x) => x.key === "topic:" + c.topic)!; return `${Math.round(c.x - t.x)},${Math.round(c.y - t.y)}`; });
    expect(new Set(off).size, "one cited item per topic points a different way for each of three topics").toBe(3);
  });
  it("a 4-topic document is not always the same cross: topics with different cited counts draw different pictures", () => {
    const a = mapOf(hubsOf(4, () => 1), viaOf(hubsOf(4, () => 1)), [], 1);
    const b = mapOf(hubsOf(4, (i) => 1 + i * 2), viaOf(hubsOf(4, (i) => 1 + i * 2)), [], 1);
    expect(a.nodes.length).not.toBe(b.nodes.length);
    expect(a.nodes.filter((x) => x.kind === "topic").map((x) => [x.x, x.y])).toEqual(b.nodes.filter((x) => x.kind === "topic").map((x) => [x.x, x.y]));
  });
  it("near pages fan farther out than the cited items, on the same side, for 1, 3 and 8 pages", () => {
    for (const m of [1, 3, 8]) {
      const { pic } = fanOf(2, m);
      for (const t of pic.nodes.filter((x) => x.kind === "topic")) {
        const near = pic.nodes.filter((x) => x.kind === "near" && x.topic === t.topic);
        expect(near).toHaveLength(m);
        const mx = near.reduce((s, x) => s + x.x, 0) / m - t.x, my = near.reduce((s, x) => s + x.y, 0) / m - t.y;
        expect(mx * (t.x - DOC.x) + my * (t.y - DOC.y)).toBeGreaterThan(0);
        const dc = Math.max(...pic.nodes.filter((x) => x.kind === "cited" && x.topic === t.topic).map((x) => Math.hypot(x.x - t.x, x.y - t.y)));
        for (const x of near) expect(Math.hypot(x.x - t.x, x.y - t.y)).toBeGreaterThan(dc);
      }
    }
  });
  it("1 to 7 topics of up to 4 cited items and 3 near pages: no two nodes sit on top of each other (closer than 9 units)", () => {
    for (const n of [1, 3, 5, 7]) {
      const hubs = hubsOf(n, (i) => (i % 4) + 1);
      const p = mapOf(hubs, viaOf(hubs), nearOf(hubs, () => 3), 2).nodes;
      for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) expect(Math.hypot(p[i].x - p[j].x, p[i].y - p[j].y), `${n} topics: ${p[i].key} vs ${p[j].key}`).toBeGreaterThan(9);
    }
  });
  it("fan(): m angles, centred, narrowed so a wide fan never wraps", () => {
    expect(fan(1, 1, 0.5)).toEqual([1]);
    expect(fan(3, 0, 0.5)).toEqual([-0.5, 0, 0.5]);
    const w = fan(20, 0, 0.5); expect(w[19] - w[0]).toBeLessThanOrEqual(3.4 + 1e-9);
    expect(fan(0, 0, 0.5)).toEqual([]);
  });
  it("a cited item two topics share is drawn once, with a grey 'belongs to' line from EACH topic and one amber 'cites' line from the document", () => {
    const hubs = [hub(0, 0), hub(1, 0)];
    hubs[0].links = [{ kind: "source", id: "x" }]; hubs[1].links = [{ kind: "source", id: "x" }];
    const p = mapOf(hubs, viaOf(hubs), [], 1);
    expect(p.nodes.filter((x) => x.kind === "cited")).toHaveLength(1);
    expect(p.edges.filter((e) => e.kind === "cites" && e.to === "cited:source:x")).toHaveLength(1);
    expect(p.edges.filter((e) => e.kind === "belongs" && e.to === "cited:source:x").map((e) => e.from).sort()).toEqual(["topic:t/0", "topic:t/1"]);
    expect(p.edges.every((e) => e.cls !== "supports" && e.cls !== "contradicts" && e.cls !== "same")).toBe(true); // nothing typed is guessed
  });
  it("every node stays inside the picture at 12 topics of 10 cited items and 8 near pages", () => {
    const hubs = hubsOf(12, () => 10);
    const p = mapOf(hubs, viaOf(hubs), nearOf(hubs, () => 8), 2);
    for (const x of p.nodes) { expect(x.x).toBeGreaterThanOrEqual(12); expect(x.x).toBeLessThanOrEqual(W - 12); expect(x.y).toBeGreaterThanOrEqual(12); expect(x.y).toBeLessThanOrEqual(H - 12); }
  });
});

describe("the canvas's own sizes and clouds (Library.dc.html look(): source 16 px, page 15, topic 30; docHubs clouds)", () => {
  it("a cited source is 16 px across, a near page 15, a topic dot 30; the board is the canvas's 820 x 660 with the document at its middle", () => {
    expect([R_SOURCE * 2, R_PAGE * 2, R_TOPIC * 2]).toEqual([16, 15, 30]);
    expect([W, H, DOC.x, DOC.y]).toEqual([820, 660, 410, 330]);
    const hubs = hubsOf(3, () => 2), p = mapOf(hubs, viaOf(hubs), nearOf(hubs, () => 1), 2);
    expect(p.nodes.filter((n) => n.kind === "cited").every((n) => n.r === 8)).toBe(true);
    expect(p.nodes.filter((n) => n.kind === "near").every((n) => n.r === 7.5)).toBe(true);
    expect(p.nodes.filter((n) => n.kind === "topic").every((n) => n.r === 15)).toBe(true);
  });
  it("every topic has a cloud whose size follows its references (more references, bigger, capped) and whose colour cycles the canvas's three", () => {
    const hubs = [hub(0, 1), hub(1, 5), hub(2, 9), hub(3, 30)];
    const t = mapOf(hubs, viaOf(hubs), [], 1).nodes.filter((n) => n.kind === "topic");
    const c = t.map((n) => n.cloud!);
    expect(c[0]).toBeGreaterThanOrEqual(130); expect(c[0]).toBeLessThan(c[1]); expect(c[1]).toBeLessThan(c[2]); expect(c[3]).toBe(190); // the canvas hubs are 130-190 px
    const many = mapOf(hubsOf(12, () => 9), viaOf(hubsOf(12, () => 9)), [], 1).nodes.filter((n) => n.kind === "topic");
    expect(many.every((n) => n.cloud === 184)).toBe(true); // no shrinking with more topics
    expect(t.map((n) => n.hue)).toEqual([0, 1, 2, 0]);
    expect(CLOUD_RGB).toHaveLength(3);
  });
});

describe("neighboursOf: what a click re-focuses on", () => {
  const hubs = hubsOf(3, () => 2);
  const pic = mapOf(hubs, viaOf(hubs), nearOf(hubs, () => 1), 2);
  it("a topic: its cited items, its near pages and, through a gap line, the other topic; each once", () => {
    const n = neighboursOf("topic:t/0", pic.edges, [["t/0", "t/1"].map((s) => "topic:" + s) as [string, string]]);
    expect(n.map((x) => x.key).sort()).toEqual(["cited:source:s-0-0", "cited:source:s-0-1", "near:n-0-0", "topic:t/1"].sort());
    expect(n.find((x) => x.key === "topic:t/1")).toMatchObject({ rel: "gap", cls: "gap" });
    expect(n.find((x) => x.key === "near:n-0-0")).toMatchObject({ rel: "next to this topic", cls: "link" });
  });
  it("a cited item: its topic (and nothing else); a near page: its topic; the document is never a neighbour", () => {
    expect(neighboursOf("cited:source:s-1-0", pic.edges)).toEqual([{ key: "topic:t/1", rel: "topic", cls: "belongs" }]);
    expect(neighboursOf("near:n-2-0", pic.edges).map((x) => x.key)).toEqual(["topic:t/2"]);
    expect(neighboursOf("topic:t/0", pic.edges).some((x) => x.key === "doc")).toBe(false);
  });
  it("two different nodes have different neighbour sets (the focus is real, not a constant)", () => {
    const a = neighboursOf("topic:t/0", pic.edges).map((x) => x.key).join(), b = neighboursOf("topic:t/1", pic.edges).map((x) => x.key).join();
    expect(a).not.toBe(b);
  });
  it("an edge list with a dangling end still answers (no throw)", () => {
    const e: Edge[] = [{ from: "a", to: "zzz", kind: "near", cls: "link", rel: "r" }];
    expect(neighboursOf("a", e).map((x) => x.key)).toEqual(["zzz"]);
  });
});

describe("claimLines: typed lines only from a claim's edge_type", () => {
  const drawn = [{ key: "cited:source:B", source: "bbbb" }, { key: "cited:source:C", source: "cccc" }, { key: "near:D", source: "dddd" }, { key: "topic:T" }];
  it("contradicts is red, two supporting sources are 'same claim', an untyped edge is no line, an item not drawn is no line, the item itself is no line", () => {
    const claims = [
      { id: "c1", edges: [{ type: "corroborates", sourceId: "AAAA" }, { type: "contradicts", sourceId: "bbbb" }, { type: "", sourceId: "cccc" }, { type: "states", sourceId: "zzzz" }] },
      { id: "c2", edges: [{ type: "states", sourceId: "aaaa" }, { type: "corroborates", sourceId: "dddd" }] },
    ];
    expect(claimLines("aaaa", claims, drawn)).toEqual([{ key: "cited:source:B", cls: "contradicts", rel: "contradicts" }, { key: "near:D", cls: "same", rel: "same claim, supports" }]);
  });
  it("a claim the item is not on, or only with an untyped edge, draws nothing", () => {
    expect(claimLines("aaaa", [{ id: "c", edges: [{ type: "states", sourceId: "bbbb" }, { type: "states", sourceId: "cccc" }] }], drawn)).toEqual([]);
    expect(claimLines("aaaa", [{ id: "c", edges: [{ type: "", sourceId: "aaaa" }, { type: "states", sourceId: "bbbb" }] }], drawn)).toEqual([]);
  });
  it("inferred_from (no style in the registry's table) is a grey link worded as the contract sent it, not a teal or red line", () => {
    const r = claimLines("aaaa", [{ id: "c", edges: [{ type: "states", sourceId: "aaaa" }, { type: "inferred_from", sourceId: "bbbb" }] }], drawn);
    expect(r).toEqual([{ key: "cited:source:B", cls: "link", rel: "same claim, inferred from" }]);
  });
});

describe("rwr-fordoc-refocus round 3: nothing sits on anything (3, 7, 12 and 20 topics, cited up to 12, near up to 9; wide and narrow board)", () => {
  const cases: [number, (i: number) => number, (i: number) => number][] = [
    [1, () => 12, () => 9], [3, (i) => [12, 1, 6][i], (i) => [9, 2, 0][i]], [7, (i) => [1, 5, 0, 10, 3, 7, 2][i], (i) => [3, 8, 0, 9, 1, 4, 2][i]],
    [12, (i) => (i * 5) % 13, (i) => (i * 3) % 10], [20, (i) => (i * 7) % 13, (i) => (i * 4) % 10],
  ];
  // a tight ring puts every topic close to its neighbours and to the document box: names would land on dots and the box, fans would reach it
  const TIGHT = { ...GEOM_WIDE, rx: 60, ry: 40 };
  const CLOSE = { ...GEOM_WIDE, rx: 0, ry: 0 }; // one topic ON the document box, with a full fan sweeping across it
  const boards = [["wide", GEOM_WIDE], ["narrow", GEOM_NARROW], ["tight", TIGHT], ["close", CLOSE]] as const;
  for (const [n, k, m] of cases) for (const [name, g] of boards) {
    if (name === "tight" && n > 3) continue;
    if (name === "close" && n !== 1) continue;
    it(`${n} topics, ${name} board: no two dots overlap, no name overlaps a dot or another name, everything inside`, () => {
      const hubs = hubsOf(n, k), shownN = Math.min(n, 12);
      const gaps = Array.from({ length: Math.min(shownN, 6) }, (_, i) => ({ key: "g" + i, a: "t/" + i, z: "t/" + ((i + 2) % shownN), text: `unclear: Topic ${i} / Topic ${(i + 2) % shownN}` })).filter((x) => x.a !== x.z);
      const p = mapOf(hubs, viaOf(hubs), nearOf(hubs, m), 2, g, gaps);
      const d = p.nodes;
      for (let i = 0; i < d.length; i++) {
        expect(d[i].x - d[i].r, d[i].key).toBeGreaterThanOrEqual(0); expect(d[i].x + d[i].r, d[i].key).toBeLessThanOrEqual(g.w);
        expect(d[i].y - d[i].r, d[i].key).toBeGreaterThanOrEqual(0); expect(d[i].y + d[i].r, d[i].key).toBeLessThanOrEqual(g.h);
        for (let j = i + 1; j < d.length; j++) expect(Math.hypot(d[i].x - d[j].x, d[i].y - d[j].y), `${d[i].key} / ${d[j].key}`).toBeGreaterThanOrEqual(d[i].r + d[j].r);
      }
      const boxes = d.filter((x) => x.kind === "topic" && x.lab).map((t) => {
        const l = t.lab!, w = labelWidth(l.text, g.name), x0 = l.anchor === "middle" ? l.x - w / 2 : l.anchor === "start" ? l.x : l.x - w;
        return { key: t.key, x0, x1: x0 + w, y0: l.y - g.name, y1: l.y + 3 };
      });
      boxes.forEach((b, i) => {
        for (const x of d) { const near = x.x + x.r > b.x0 && x.x - x.r < b.x1 && x.y + x.r > b.y0 && x.y - x.r < b.y1; expect(near, `${b.key} name on ${x.key}`).toBe(false); }
        for (let j = i + 1; j < boxes.length; j++) expect(b.x0 < boxes[j].x1 && boxes[j].x0 < b.x1 && b.y0 < boxes[j].y1 && boxes[j].y0 < b.y1, `${b.key} name on ${boxes[j].key}`).toBe(false);
      });
      const docBox = { x0: g.w / 2 - 58, x1: g.w / 2 + 58, y0: g.h / 2 - 12, y1: g.h / 2 + 12 };
      for (const x of d.filter((q) => q.kind !== "topic")) expect(x.x + x.r > docBox.x0 && x.x - x.r < docBox.x1 && x.y + x.r > docBox.y0 && x.y - x.r < docBox.y1, `${x.key} on the document box`).toBe(false);
      for (const b of boxes) expect(b.x0 < docBox.x1 && docBox.x0 < b.x1 && b.y0 < docBox.y1 && docBox.y0 < b.y1, `${b.key} name on the document box`).toBe(false);
      // the gap chips: inside the board, on no dot, no name and no other chip
      const hit = (a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const cb = p.chips.map((c) => ({ key: c.key, x0: c.x - c.w / 2, x1: c.x + c.w / 2, y0: c.y - c.h / 2, y1: c.y + c.h / 2 }));
      cb.forEach((c, i) => {
        expect(c.x0 >= 0 && c.x1 <= g.w && c.y0 >= 0 && c.y1 <= g.h, `${c.key} inside`).toBe(true);
        for (const x of d) expect(hit(c, { x0: x.x - x.r, x1: x.x + x.r, y0: x.y - x.r, y1: x.y + x.r }), `chip ${c.key} on ${x.key}`).toBe(false);
        for (const b of boxes) expect(hit(c, b), `chip ${c.key} on name ${b.key}`).toBe(false);
        for (let j = i + 1; j < cb.length; j++) expect(hit(c, cb[j]), `chip ${c.key} on chip ${cb[j].key}`).toBe(false);
      });
      if (name === "wide" && n <= 7) expect(p.chips.length, "every gap has its chip on the wide board up to 7 topics").toBe(gaps.length);
      if (name === "wide" && n <= 12) expect(boxes.length, "every name is placed on the wide board").toBe(Math.min(n, 12));
    });
  }
  it("shapes follow the canvas: a cited claim is a diamond, a report a leaf, a page a square, a source a dot; a near source is a dot and a near page a square", () => {
    const hubs = [{ ...hub(0, 0), links: [{ kind: "source", id: "a" }, { kind: "claim", id: "b" }, { kind: "report", id: "c" }, { kind: "page", id: "d" }] }];
    const p = mapOf(hubs, viaOf(hubs), [{ id: "n1", label: "x", topic: "t/0", cls: "source" }, { id: "n2", label: "y", topic: "t/0", cls: "entity" }], 2);
    expect(p.nodes.filter((n) => n.kind === "cited").map((n) => n.shape)).toEqual(["dot", "diamond", "leaf", "square"]);
    expect(p.nodes.filter((n) => n.kind === "near").map((n) => n.shape)).toEqual(["dot", "square"]);
  });
  it("the narrow board is narrower and its type larger than the wide one", () => {
    expect(GEOM_NARROW.w).toBeLessThan(700); expect(GEOM_NARROW.name).toBeGreaterThan(GEOM_WIDE.name); expect(GEOM_WIDE.w).toBe(820);
  });
});

describe("names against OTHER topics' dots: long titles (~29 characters), 8-12 topics, 0-2 cited each", () => {
  const long = (i: number): Hub => ({ ...hub(i, i % 3), title: `Topic ${i} on a long working title x`.slice(0, 29) });
  for (const n of [8, 10, 12]) for (const [name, g] of [["narrow", GEOM_NARROW], ["wide", GEOM_WIDE]] as const) {
    it(`${n} topics, ${name} board: no name box meets another topic's dot, the document box or another name`, () => {
      const hubs = Array.from({ length: n }, (_, i) => long(i));
      expect(hubs[0].title.length).toBeGreaterThanOrEqual(28);
      const p = mapOf(hubs, viaOf(hubs), [], 1, g);
      const tops = p.nodes.filter((x) => x.kind === "topic");
      const boxes = tops.filter((t) => t.lab).map((t) => {
        const l = t.lab!, w = labelWidth(l.text, g.name), x0 = l.anchor === "middle" ? l.x - w / 2 : l.anchor === "start" ? l.x : l.x - w;
        return { key: t.key, x0, x1: x0 + w, y0: l.y - g.name, y1: l.y + 3 };
      });
      expect(boxes.length, "some names are placed").toBeGreaterThan(0);
      for (const b of boxes) for (const t of tops) expect(t.x + t.r > b.x0 && t.x - t.r < b.x1 && t.y + t.r > b.y0 && t.y - t.r < b.y1, `${b.key} name on ${t.key}'s dot`).toBe(false);
      const doc = { x0: g.w / 2 - 58, x1: g.w / 2 + 58, y0: g.h / 2 - 12, y1: g.h / 2 + 12 };
      boxes.forEach((b, i) => {
        expect(b.x0 < doc.x1 && doc.x0 < b.x1 && b.y0 < doc.y1 && doc.y0 < b.y1, `${b.key} name on the document box`).toBe(false);
        for (let j = i + 1; j < boxes.length; j++) expect(b.x0 < boxes[j].x1 && boxes[j].x0 < b.x1 && b.y0 < boxes[j].y1 && boxes[j].y0 < b.y1, `${b.key} name on ${boxes[j].key}`).toBe(false);
      });
    });
  }
});
