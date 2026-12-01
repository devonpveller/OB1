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
