// What a batch of links becomes, decided before anything is written (rwr-import-batch-api). PURE over two injected lookups:
// the database's own URL key (public.contract_url_key, so two spellings of one page are one here exactly as they are for a
// tombstone) and "is this page already in the person's library".
//
//   left_out  the line is not a link (batch/lines.ts)                                   - no job
//   skipped   the same page was already earlier in THIS paste, or is already imported   - no job; the existing copy is linked
//   job       everything else                                                          - one job
import type { Checked } from "./lines.ts";

export type ExistingKind = "shared" | "own" | "held" | "batch_item";
export type Existing = { kind: ExistingKind; id: string };

export type PlannedItem =
  | { n: number; input: string; outcome: "left_out"; reason: string }
  | { n: number; input: string; outcome: "skipped"; url_key: string; reason: string; existing: Existing }
  | { n: number; input: string; outcome: "job"; url: string; url_key: string; item_id: string };

export const SKIPPED = {
  repeated: "already earlier in this paste",
  shared: "already in the shared library",
  own: "already in your Library (only you see it)",
  held: "already added to one of your ideas",
  // rw-imports-any-place: an import with a target skips only what is already a source of THAT document or idea
  here: "already a source there",
} as const;

export interface PlanDeps {
  keyOf(url: string): Promise<string>;
  // the existing copy of each key a person may be shown: a shared source, their own private item, their own held source
  existing(keys: string[]): Promise<Map<string, Existing>>;
  newId(): string;
  // the import names a document or an idea: every known copy is one that is already there
  inTarget?: boolean;
}

export async function planLinks(checked: Checked[], deps: PlanDeps): Promise<PlannedItem[]> {
  const keys = new Map<number, string>();
  for (const c of checked) if (c.ok) keys.set(c.n, await deps.keyOf(c.url));
  const known = await deps.existing([...new Set(keys.values())]);
  const first = new Map<string, string>(); // key -> the item id of the first line that made a job
  const out: PlannedItem[] = [];
  for (const c of checked) {
    if (!c.ok) {
      out.push({ n: c.n, input: c.text, outcome: "left_out", reason: c.reason });
      continue;
    }
    const key = keys.get(c.n)!;
    const earlier = first.get(key);
    if (earlier) {
      out.push({ n: c.n, input: c.text, outcome: "skipped", url_key: key, reason: SKIPPED.repeated, existing: { kind: "batch_item", id: earlier } });
      continue;
    }
    const had = known.get(key);
    if (had) {
      const reason = deps.inTarget ? SKIPPED.here : had.kind === "shared" ? SKIPPED.shared : had.kind === "own" ? SKIPPED.own : SKIPPED.held;
      out.push({ n: c.n, input: c.text, outcome: "skipped", url_key: key, reason, existing: had });
      continue;
    }
    const item_id = deps.newId();
    first.set(key, item_id);
    out.push({ n: c.n, input: c.text, outcome: "job", url: c.url, url_key: key, item_id });
  }
  return out;
}

export function totalsOf(items: PlannedItem[]) {
  return {
    lines: items.length,
    jobs: items.filter((i) => i.outcome === "job").length,
    left_out: items.filter((i) => i.outcome === "left_out").length,
    skipped: items.filter((i) => i.outcome === "skipped").length,
  };
}
