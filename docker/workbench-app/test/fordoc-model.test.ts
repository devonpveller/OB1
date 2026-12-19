// rwr-lib-fordoc: the pure rules of the For my document map (src/screens/library/fordoc-model.ts).
import { describe, it, expect } from "vitest";
import { DEFAULT_STEPS, TOPICS_DRAWN, W, H, cutLabel, distinctLinks, mapOf, pairOf, stepsOf, topicNamed, type Near, type ViaMap } from "../src/screens/library/fordoc-model";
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
describe("cutLabel (F7): never splits a grapheme", () => {
  it("short labels are untouched; a long one is cut to 25 + an ellipsis at a whole character", () => {
    expect(cutLabel("Short")).toBe("Short");
    const long = "x".repeat(40);
    expect(cutLabel(long)).toBe("x".repeat(25) + "\u2026");
  });
  it("an emoji family (a ZWJ sequence) or an accented letter at the cut is kept whole or dropped whole, never half", () => {
    const fam = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    const s = "a".repeat(24) + fam + "b".repeat(10);
    const out = cutLabel(s);
    expect(out.endsWith("\u2026")).toBe(true);
    const body = out.slice(0, -1);
    expect(/[\uD800-\uDBFF]$/.test(body)).toBe(false);            // no lone high surrogate
    expect(/\u200D$/.test(body)).toBe(false);                      // no dangling joiner
    expect(body === "a".repeat(24) || body === "a".repeat(24) + fam).toBe(true);
    const acc = "a".repeat(24) + "e\u0301" + "b".repeat(10);
    const o2 = cutLabel(acc).slice(0, -1);
    expect(/\u0301/.test(o2) ? o2.endsWith("e\u0301") : !o2.endsWith("e")).toBe(true);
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

describe("rwr-fordoc-distinct: a hub counts each cited item once",()=>{
  const dup = [hub("t/a", "A", [{ kind: "claim", id: "c1" }, { kind: "source", id: "s1" }, { kind: "claim", id: "c1" }])];
  it("distinctLinks keeps the first of each kind+id, in order; a source and a claim with equal ids are two items", () => {
    expect(distinctLinks([{ kind: "claim", id: "1" }, { kind: "source", id: "1" }, { kind: "claim", id: "1" }, { kind: "source", id: "2" }])).toEqual([{ kind: "claim", id: "1" }, { kind: "source", id: "1" }, { kind: "source", id: "2" }]);
  });
  it("mapOf: a hub holding the same claim twice has one cited node and cited = 2, not 3", () => {
    const m = mapOf(dup, via(dup), [], 1);
    const keys = m.nodes.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(m.nodes.filter((n) => n.kind === "cited")).toHaveLength(2);
    expect(m.topics[0].cited).toBe(2);
  });
  it("mapOf: a duplicate of an item past the per-topic cap is not counted as capped twice", () => {
    const links = Array.from({ length: 11 }, (_, i) => ({ kind: "source", id: "s" + i }));
    const h = [hub("t/a", "A", [...links, links[10]])];
    expect(mapOf(h, via(h), [], 1).cappedCited).toBe(1);
  });
});
