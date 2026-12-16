// rwr-lib-fordoc: the pure rules of the For my document map (src/screens/library/fordoc-model.ts).
import { describe, it, expect } from "vitest";
import { DEFAULT_STEPS, TOPICS_DRAWN, W, H, mapOf, pairOf, stepsOf, topicNamed, type Near, type ViaMap } from "../src/screens/library/fordoc-model";
import type { Hub } from "../src/screens/document-editor/topics-data";

const hub = (slug: string, title: string, links: { kind: string; id: string }[] = []): Hub => ({ slug, title, thin: false, contested: false, sources: 3, why: [], links, seeds: [] });
const via = (hubs: Hub[]): ViaMap => new Map(hubs.flatMap((h) => h.links.map((l) => [l.kind + ":" + l.id, { key: l.kind + ":" + l.id, kind: l.kind, label: "L " + l.id }] as const)));

describe("stepsOf: the registry's 1 to 3 as the steps this tab shows", () => {
  it("1 is 1; 2 and 3 are 2 (this tab stops at 2); anything else is the default", () => {
    expect([1, 2, 3, "1", "3"].map(stepsOf)).toEqual([1, 2, 2, 1, 2]);
    for (const x of [0, -1, 1.5, NaN, null, undefined, "x", "", {}, true]) expect(stepsOf(x), String(x)).toBe(DEFAULT_STEPS);
  });
});
describe("pairOf and topicNamed", () => {
  it("reads the research service's line and nothing else", () => {
    expect(pairOf(`How does "A b" relate to "C"?`)).toEqual(["A b", "C"]);
    expect(pairOf(`  How does "A" relate to "B"?  `)).toEqual(["A", "B"]);
    for (const t of ["", "What is A?", `How does "A" relate to B?`]) expect(pairOf(t)).toBeNull();
  });
  it("names a topic by its title without case or edge space, and never a title that is not drawn", () => {
    const t = [{ slug: "p/a", title: "Cooling" }, { slug: "p/b", title: "Noise" }];
    expect(topicNamed("  cooling ", t)).toBe("p/a");
    expect(topicNamed("Heat", t)).toBeNull();
  });
});
describe("mapOf", () => {
  const hubs = [hub("t/a", "A", [{ kind: "source", id: "s1" }, { kind: "claim", id: "c1" }]), hub("t/b", "B", [{ kind: "source", id: "s1" }, { kind: "source", id: "s2" }])];
  const near: Near[] = [{ id: "n1", label: "N1", topic: "t/a" }, { id: "n2", label: "N2", topic: "t/b" }];
  it("1 step: topics and cited items only (hop 1); a cited item two topics share is drawn once", () => {
    const m = mapOf(hubs, via(hubs), near, 1);
    expect(m.nodes.every((n) => n.hop === 1)).toBe(true);
    expect(m.nodes.filter((n) => n.kind === "cited").map((n) => n.key)).toEqual(["cited:source:s1", "cited:claim:c1", "cited:source:s2"]);
    expect(m.nodes.some((n) => n.kind === "near")).toBe(false);
  });
  it("2 steps adds the near pages at hop 2 and never anything past 2", () => {
    const m = mapOf(hubs, via(hubs), near, 2);
    expect(m.nodes.filter((n) => n.kind === "near").map((n) => n.hop)).toEqual([2, 2]);
    expect(Math.max(...m.nodes.map((n) => n.hop))).toBe(2);
  });
  it("cited items are amber (cited) and nothing else is", () => {
    const m = mapOf(hubs, via(hubs), near, 2);
    expect(m.nodes.filter((n) => n.cited).every((n) => n.kind === "cited")).toBe(true);
    expect(m.nodes.filter((n) => n.kind === "cited").every((n) => n.cited)).toBe(true);
  });
  it("is deterministic and keeps every node inside the picture; topics beyond the cap are counted, not drawn", () => {
    const many = Array.from({ length: TOPICS_DRAWN + 5 }, (_, i) => hub("t/" + i, "T" + i, [{ kind: "source", id: "s" + i }]));
    const a = mapOf(many, via(many), [], 2), b = mapOf(many, via(many), [], 2);
    expect(a).toEqual(b);
    expect(a.topics).toHaveLength(TOPICS_DRAWN);
    expect(a.moreTopics).toBe(5);
    for (const n of a.nodes) { expect(n.x).toBeGreaterThanOrEqual(0); expect(n.x).toBeLessThanOrEqual(W); expect(n.y).toBeGreaterThanOrEqual(0); expect(n.y).toBeLessThanOrEqual(H); }
  });
  it("no topics: nothing is drawn", () => { expect(mapOf([], new Map(), [], 2).nodes).toEqual([]); });
});
