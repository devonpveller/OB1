// The caller's scope. A metadata filter (the cloud gateway forces {"share":"cloud"}) narrows
// every read to records whose metadata contains it; a record kind with no metadata to test
// returns nothing at all while a filter is present. Fail closed, never open.
export type MetadataFilter = Record<string, unknown> | null;

export class BadRequest extends Error {}

// rw-own-runs-complete: a filter asks a record "do you hold this value", so whatever it may name is readable by guessing. A run
// stamps its question, key and session on the pages it files (a private run too), so the keys a caller may TEST are listed, not
// the ones it may not; a value is a plain scalar (an object or array would test keys one level down). "share" is what the cloud
// door forces, and no caller in this code sends another key.
export const FILTER_KEYS: ReadonlySet<string> = new Set(["share"]);
// A filter with anything else in it matches NOTHING, whatever its values: the value is unguessable and was stored by nobody.
const NOTHING = { share: `not-testable-${crypto.randomUUID()}` };
const testable = ([k, v]: [string, unknown]) =>
  FILTER_KEYS.has(k) && (v === null || ["string", "number", "boolean"].includes(typeof v));

export function parseMetadataFilter(raw: string | undefined | null): MetadataFilter {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new BadRequest("metadata_filter must be a JSON object");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw new BadRequest("metadata_filter must be a JSON object");
  }
  const entries = Object.entries(v as Record<string, unknown>);
  if (!entries.length) return null;
  return entries.every(testable) ? v as Record<string, unknown> : { ...NOTHING };
}

// For record kinds that carry no metadata (pages, sessions, ideas, documents, jobs): a present
// filter means an empty answer.
export function blocksMetadataless(f: MetadataFilter): boolean {
  return f !== null;
}

export function parseLimit(raw: string | undefined, def: number, max: number): number {
  const n = Number(raw ?? def);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(max, Math.max(1, Math.trunc(n)));
}

export function parseFlag(raw: string | undefined): boolean {
  return raw === "true";
}

export function parseList(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}
