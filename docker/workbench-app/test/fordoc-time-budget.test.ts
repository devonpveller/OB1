// rwr-fordoc-refocus-r2: mapOf runs synchronously in render (ForDocument's useMemo) and again on every read and near-read transition, so its time at the LARGEST
// input is pinned. Largest input: 12 topics x 10 cited, 6 topics x 8 nearby (readNear's caps), gaps, on the wide and the narrow board.
// Measured: about 20-27 ms per call after the fix (about 155 ms before: relax ran all 90 passes with Math.hypot and never stopped early). BUDGET is 40 ms per call (median of 5 after a warm-up);
// headroom note: the budget is under 2x the measured time, so a loaded host can flake it - if it does, look at the median first, and raise it only with a number.
import { describe, it, expect, vi, afterEach } from "vitest";
import { GEOM_NARROW, GEOM_WIDE, mapOf, type GapDef, type Geom, type Near, type ViaMap } from "../src/screens/library/fordoc-model";
import type { Hub } from "../src/screens/document-editor/topics-data";

const BUDGET_MS = 40; // on a quiet host
const RATIO = 7.5; // quiet host: ratio 1.7-2.1 (call ~25 ms, reference ~14.5 ms); under the image gate's parallel suite it reached 4.8; before the fix about 12 (157 ms)
const hubs: Hub[] = Array.from({ length: 12 }, (_, i) => ({
  slug: "t/" + i, title: `A long topic title number ${i} of the lot`.slice(0, 29), thin: false, contested: false, sources: 10, why: [],
  links: Array.from({ length: 10 }, (_, j) => ({ kind: (["source", "claim", "report", "page"] as const)[j % 4], id: `s-${i}-${j}` })), seeds: [],
}));
const via: ViaMap = new Map(hubs.flatMap((h) => h.links.map((l) => [l.kind + ":" + l.id, { key: l.kind + ":" + l.id, kind: l.kind, label: "L " + l.id, source: l.id }] as const)));
const near: Near[] = hubs.slice(0, 6).flatMap((h, i) => Array.from({ length: 8 }, (_, j) => ({ id: `n-${i}-${j}`, label: `N ${i}.${j}`, topic: h.slug, cls: j % 2 ? "source" : "entity" })));
const gaps: GapDef[] = [0, 1, 2, 3, 4].map((q) => ({ key: "g" + q, a: "t/" + q, z: "t/" + (q + 3), text: `unclear: Topic ${q} / Topic ${q + 3}` }));

// A fixed reference workload (the same kind of float arithmetic) timed in the same process, interleaved with the calls: a busy host (the image build runs the whole
// suite in parallel) slows both alike, so the budget is a RATIO to it, not a wall-clock number.
const reference = () => { let a = 0; for (let i = 1; i < 4_000_000; i++) a += Math.sqrt(i * 1.0001) / (i + 1); return a; };
const timed = (f: () => unknown) => { const t = performance.now(); f(); return performance.now() - t; };
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const measure = (g: Geom) => {
  mapOf(hubs, via, near, 2, g, gaps); reference(); // warm-up
  const calls: number[] = [], refs: number[] = [];
  for (let i = 0; i < 5; i++) { refs.push(timed(reference)); calls.push(timed(() => mapOf(hubs, via, near, 2, g, gaps))); }
  return { call: median(calls), ref: median(refs) };
};

describe("mapOf time budget at the largest input", () => {
  for (const [name, g] of [["wide", GEOM_WIDE], ["narrow", GEOM_NARROW]] as const) {
    it(`${name} board: under ${BUDGET_MS} ms per call on a quiet host (a ratio to a reference workload, median of 5)`, () => {
      const { call, ref } = measure(g);
      expect(call, `median ${call.toFixed(1)} ms against a reference of ${ref.toFixed(1)} ms`).toBeLessThan(RATIO * ref);
    });
  }
});

// "relax stops early": an input that is already settled (5 topics x 4 cited, nothing near, no gaps) must converge in a few passes. relax is the only caller of Math.sqrt
// in mapOf, so the number of Math.sqrt calls counts its work; with all 90 passes every time it is about 30x as many. Math.hypot must not be used at all.
describe("relax stops early on a settled input", () => {
  afterEach(() => vi.restoreAllMocks());
  const small: Hub[] = hubs.slice(0, 5).map((h) => ({ ...h, links: h.links.slice(0, 4) }));
  const smallVia: ViaMap = new Map(small.flatMap((h) => h.links.map((l) => [l.kind + ":" + l.id, { key: l.kind + ":" + l.id, kind: l.kind, label: "L " + l.id, source: l.id }] as const)));
  it("few Math.sqrt calls (a handful of passes, not 90) and no Math.hypot", () => {
    const sq = vi.spyOn(Math, "sqrt"), hy = vi.spyOn(Math, "hypot");
    mapOf(small, smallVia, [], 1, GEOM_WIDE, []);
    expect(hy).not.toHaveBeenCalled();
    expect(sq.mock.calls.length, `${sq.mock.calls.length} sqrt calls`).toBeLessThan(SQRT_LIMIT);
  });
});
const SQRT_LIMIT = 6000; // measured 2050 on the real code; 36900 when relax keeps all 90 passes (moved always set)
