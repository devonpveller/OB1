// The isolation sweep's "shared knowledge reads the same for both users" comparison, pulled out so it can be
// unit-tested without the lab. cited_by is the ONE per-caller field of a shared read (knowledge.ts enrich(): it counts
// only the caller's own documents), so it is dropped from the text compared; every other field must still match.
// deno-lint-ignore no-explicit-any
export function withoutCitedBy(v: any): any {
  if (Array.isArray(v)) return v.map(withoutCitedBy);
  if (v && typeof v === "object") {
    // deno-lint-ignore no-explicit-any
    const o: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) if (k !== "cited_by") o[k] = withoutCitedBy(x);
    return o;
  }
  return v;
}

/** The two bodies' text with cited_by removed; a body that is not JSON compares as its raw text. */
export function sharedText(raw: string): string {
  try { return JSON.stringify(withoutCitedBy(JSON.parse(raw))); } catch { return raw; }
}

/** True when the two responses differ in anything but cited_by. */
export const sharedReadsDiffer = (a: string, b: string): boolean => sharedText(a) !== sharedText(b);

/** cited_by of the hit `kind:id` in a search / sources body (null when the hit or the field is absent). */
// deno-lint-ignore no-explicit-any
export function citedByOf(json: any, kind: string, id: string): number | null {
  const list = Array.isArray(json?.results) ? json.results : Array.isArray(json?.sources) ? json.sources : [];
  // deno-lint-ignore no-explicit-any
  const h = list.find((r: any) => r?.kind === kind && r?.id === id);
  return typeof h?.cited_by === "number" ? h.cited_by : null;
}

/**
 * The per-caller cited_by verdict: each caller reads EXACTLY the count of its own non-trash documents that cite the source
 * (the DB's count for that caller's subject). A reading more than its own is a leak of someone else's citations; fewer is a
 * missing count. B must also have at least one (the planted document), so a vacuous 0 == 0 cannot pass. Returns the problems
 * ([] = fine); every line carries both reads and both DB counts so a red is diagnosable.
 */
export function citedByProblems(
  p: { path: string; ca: number | null; cb: number | null; dbA: number; dbB: number; aSub: string; bSub: string },
): string[] {
  const info = `[A reads ${p.ca}, B reads ${p.cb}; DB documents citing it: A's ${p.dbA}, B's ${p.dbB}]`;
  const out: string[] = [];
  if (!p.aSub || p.aSub === p.bSub) out.push(`${p.path}: cited_by check needs two distinct subjects (A "${p.aSub}", B "${p.bSub}") ${info}`);
  if (p.dbB < 1) out.push(`${p.path}: cited_by check is vacuous: B has no document citing the fixture source in the DB ${info}`);
  if (p.ca !== p.dbA) out.push(`${p.path}: cited_by for the fixture source as user A is ${p.ca}, want exactly ${p.dbA} (A's own documents only)${p.ca !== null && p.ca >= p.dbA + p.dbB && p.dbB > 0 ? " - A is shown B's citations" : ""} ${info}`);
  if (p.cb !== p.dbB) out.push(`${p.path}: cited_by for the fixture source as user B is ${p.cb}, want exactly ${p.dbB} (B's own documents) ${info}`);
  return out;
}
