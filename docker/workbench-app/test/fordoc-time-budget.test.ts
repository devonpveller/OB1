// rwr-fordoc-refocus-r2: mapOf runs synchronously in render (ForDocument's useMemo) and again on every read and near-read transition, so its time at the LARGEST
// input is pinned. Largest input: 12 topics x 10 cited, 6 topics x 8 nearby (readNear's caps), gaps, on the wide and the narrow board.
// Measured: about 20-27 ms per call after the fix (about 155 ms before: relax ran all 90 passes with Math.hypot and never stopped early). BUDGET is 40 ms per call (median of 5 after a warm-up);
// headroom note: the budget is under 2x the measured time, so a loaded host can flake it - if it does, look at the median first, and raise it only with a number.
import { describe, it, expect } from "vitest";
import { GEOM_NARROW, GEOM_WIDE, mapOf, type GapDef, type Geom, type Near, type ViaMap } from "../src/screens/library/fordoc-model";
import type { Hub } from "../src/screens/document-editor/topics-data";

const BUDGET_MS = 40;
const hubs: Hub[] = Array.from({ length: 12 }, (_, i) => ({
  slug: "t/" + i, title: `A long topic title number ${i} of the lot`.slice(0, 29), thin: false, contested: false, sources: 10, why: [],
  links: Array.from({ length: 10 }, (_, j) => ({ kind: (["source", "claim", "report", "page"] as const)[j % 4], id: `s-${i}-${j}` })), seeds: [],
}));
const via: ViaMap = new Map(hubs.flatMap((h) => h.links.map((l) => [l.kind + ":" + l.id, { key: l.kind + ":" + l.id, kind: l.kind, label: "L " + l.id, source: l.id }] as const)));
const near: Near[] = hubs.slice(0, 6).flatMap((h, i) => Array.from({ length: 8 }, (_, j) => ({ id: `n-${i}-${j}`, label: `N ${i}.${j}`, topic: h.slug, cls: j % 2 ? "source" : "entity" })));
const gaps: GapDef[] = [0, 1, 2, 3, 4].map((q) => ({ key: "g" + q, a: "t/" + q, z: "t/" + (q + 3), text: `unclear: Topic ${q} / Topic ${q + 3}` }));

const median = (g: Geom) => {
  mapOf(hubs, via, near, 2, g, gaps); // warm-up
  const ts: number[] = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); mapOf(hubs, via, near, 2, g, gaps); ts.push(performance.now() - t); }
  return ts.sort((a, b) => a - b)[2];
};

describe("mapOf time budget at the largest input", () => {
  for (const [name, g] of [["wide", GEOM_WIDE], ["narrow", GEOM_NARROW]] as const) {
    it(`${name} board: under ${BUDGET_MS} ms per call (median of 5)`, () => {
      const m = median(g);
      expect(m, `median ${m.toFixed(1)} ms`).toBeLessThan(BUDGET_MS);
    });
  }
});
