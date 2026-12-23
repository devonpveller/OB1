// describeRuns() (src/screens/document-editor/details-runs.ts) against an INDEPENDENT rule, over a generated table of EVERY combination of the state of
// the two records (never read, fresh, old, failed) and what each holds (nothing, one running run, a run the list does not name the document of, an
// archived running run, an archived finished run, a queued run, a cut list, a missing session...). Not picked examples: the whole product.
import { describe, it, expect } from "vitest";
import { describeRuns, type Read, type Session } from "../src/screens/document-editor/details-runs";
import type { RunRow } from "../src/screens/research/runs-data";

const PATH = "documents/k-a/Hardware/cpu.md";
const row = (id: string, o: Partial<RunRow> = {}): RunRow => ({ id, question: "q " + id, topic: null, document: PATH, status: "running", group: "running", branches: 0, created_at: "2026-12-01T00:00:00Z", finished_at: null, archived: false, archived_at: null, ...o });
const filler = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => row(`${prefix}${String(i).padStart(6, "0")}-0000-4000-8000-000000000000`, { document: "documents/k-a/other.md", status: "done", group: "done" }));
const A = row("a0000000-0000-4000-8000-00000000000a");                                                  // a Start-dialog run of this document, running
const B = row("b0000000-0000-4000-8000-00000000000b", { document: null });                              // a Research-this run: document null, found only through the sessions
const C = row("c0000000-0000-4000-8000-00000000000c", { archived: true });                              // archived but still running
const D = row("d0000000-0000-4000-8000-00000000000d", { archived: true, status: "done", group: "done" });// archived and finished
const E = row("e0000000-0000-4000-8000-00000000000e", { status: "queued", group: "queued" });           // waiting
const F = row("f0000000-0000-4000-8000-00000000000f", { status: "queued", group: "running" });          // queued root with open branches: the server says running
const G = row("90000000-0000-4000-8000-000000000009", { document: "documents/k-a/other.md" });          // another document's run
const sess = (r: RunRow): Session => ({ id: r.id, status: r.status });

const fifty = Array.from({ length: 50 }, (_, i) => row(`5${String(i).padStart(7, "0")}-0000-4000-8000-000000000000`, { status: "done", group: "done" }));
const LISTS: [string, RunRow[] | null][] = [["null", null], ["empty", []], ["A", [A]], ["B", [B]], ["B+G", [B, G]], ["C", [C]], ["D", [D]], ["E", [E]], ["F", [F]], ["A+D+E", [A, D, E]], ["G", [G]], ["cut", [...filler(1000, "1"), A]], ["fifty", fifty]];
const COVS: [string, Session[] | null][] = [["null", null], ["empty", []], ["sB", [sess(B)]], ["sB+sE", [sess(B), sess(E)]], ["sX", [{ id: "x0000000-0000-4000-8000-000000000001", status: "running" }]], ["sC", [sess(C)]], ["cut", filler(50, "2").map(sess)], ["fifty", fifty.map(sess)]];
const READS: Read[] = ["never", "fresh", "old", "failed"];

// the rule, written the other way round: from the facts the SCREEN says, never from describeRuns' own steps
function oracle(listRead: Read, list: RunRow[] | null, covRead: Read, cov: Session[] | null, unreadable: number) {
  const listRows = list ?? [], covRows = cov ?? [];
  const relevant = (r: RunRow) => r.document === PATH || covRows.some((s) => s.id.toLowerCase() === r.id.toLowerCase());
  const outOf = (r: RunRow) => r.group === "running" || r.group === "queued";
  const shown = listRows.filter((r) => relevant(r) && (!r.archived || outOf(r)));
  const out = shown.filter(outOf);
  const cutRuns = listRows.length >= 1000, cutSessions = covRows.length >= 50;
  const missing = !cutRuns && covRows.some((s) => !listRows.some((r) => r.id.toLowerCase() === s.id.toLowerCase()));
  const reading = listRead === "never" || covRead === "never";
  const whole = listRead === "fresh" && covRead === "fresh" && list !== null && cov !== null && !cutRuns && !cutSessions && !missing && unreadable === 0;
  return {
    reading, exact: whole, none: !reading && whole && out.length === 0, unknown: !reading && !whole && shown.length === 0,
    old: listRead === "old" || covRead === "old",
    failed: !reading && (listRead === "failed" || covRead === "failed" || unreadable > 0),
    cutRuns, cutSessions,
    shown: shown.map((r) => r.id).sort(), out: out.map((r) => r.id).sort(), running: out.filter((r) => r.group === "running").length,
  };
}

describe("describeRuns against an independent rule, over every combination", () => {
  let n = 0;
  const bad: string[] = [];
  for (const lr of READS) for (const [ln, lv] of LISTS) for (const cr of READS) for (const [cn, cv] of COVS) for (const un of [0, 1]) {
    // a record that has an answer is fresh or old; one that has none is never or failed (the other combinations cannot be made by the panel)
    if ((lv === null) !== (lr === "never" || lr === "failed")) continue;
    if ((cv === null) !== (cr === "never" || cr === "failed")) continue;
    if (cv === null && un) continue;
    n++;
    const v = describeRuns({ v: lv, read: lr }, { v: cv, read: cr }, PATH, un);
    const o = oracle(lr, lv, cr, cv, un);
    const got = { reading: v.reading, exact: v.exact, none: v.none, unknown: v.unknown, old: v.old, failed: v.failed, cutRuns: v.cutRuns, cutSessions: v.cutSessions, shown: v.rows.map((r) => r.id).sort(), out: v.out.map((r) => r.id).sort(), running: v.running.length };
    if (JSON.stringify(got) !== JSON.stringify(o)) bad.push(`${lr}/${ln} + ${cr}/${cn} + ${un} unreadable: got ${JSON.stringify(got)} want ${JSON.stringify(o)}`);
  }
  it("every combination agrees with the rule", () => { expect(bad.slice(0, 3)).toEqual([]); expect(n).toBeGreaterThan(400); });
  it("'none' is said only when both reads are fresh, complete and hold nothing: never while reading, old, failed, cut short or with a session the list does not name", () => {
    for (const lr of READS) for (const cr of READS) {
      const v = describeRuns({ v: lr === "never" || lr === "failed" ? null : [], read: lr }, { v: cr === "never" || cr === "failed" ? null : [], read: cr }, PATH);
      expect(v.none).toBe(lr === "fresh" && cr === "fresh");
    }
    expect(describeRuns({ v: filler(1000, "3"), read: "fresh" }, { v: [], read: "fresh" }, PATH).none).toBe(false);
    expect(describeRuns({ v: [], read: "fresh" }, { v: filler(50, "4").map(sess), read: "fresh" }, PATH).none).toBe(false);
    expect(describeRuns({ v: [], read: "fresh" }, { v: [], read: "fresh" }, PATH, 1).none).toBe(false); // a row that could not be read
    expect(describeRuns({ v: [], read: "fresh" }, { v: [sess(B)], read: "fresh" }, PATH).none).toBe(false);
  });
  it("a failed or old read keeps what the last good answer held", () => {
    const v = describeRuns({ v: [A], read: "old" }, { v: null, read: "failed" }, PATH);
    expect(v.out.map((r) => r.id)).toEqual([A.id]);
    expect(v.old).toBe(true);
    expect(v.failed).toBe(true);
    expect(v.none).toBe(false);
  });
  it("50 finished runs read out of a list that holds 50 at most is a cut, not a failure: no 'could not be read' (G4)", () => {
    const v = describeRuns({ v: fifty, read: "fresh" }, { v: fifty.map(sess), read: "fresh" }, PATH);
    expect(v.cutSessions).toBe(true);
    expect(v.failed).toBe(false);
    expect(v.old).toBe(false);
  });
  it("a run shown from an old answer is old (G3), and a finished, archived run alone is not 'no runs' (G7)", () => {
    expect(describeRuns({ v: [A], read: "old" }, { v: [], read: "fresh" }, PATH).old).toBe(true);
    const v = describeRuns({ v: [D], read: "fresh" }, { v: [], read: "fresh" }, PATH);
    expect(v.exact).toBe(true); // nothing is out and nothing is missing: the Content line says "No current research runs", which is true here and when D was never archived
    expect(v.rows).toEqual([]);
  });
  it("an archived running run is shown as what it is: running (and counted so); an archived finished run is left out; a queued root with open branches is running", () => {
    const v = describeRuns({ v: [C, D, F, E], read: "fresh" }, { v: [sess(C)], read: "fresh" }, PATH);
    expect(v.out.map((r) => r.id).sort()).toEqual([C.id, E.id, F.id].sort());
    expect(v.running.map((r) => r.id).sort()).toEqual([C.id, F.id].sort());
    expect(v.waiting).toBe(1);
    expect(v.rows.some((r) => r.id === D.id)).toBe(false);
  });
});
