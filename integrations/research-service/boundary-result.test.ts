// boundary-result.test.ts - rw-boundary-brainstorm: the narrow read of a finished brainstorm-gap job (derivedResultVisible).
//   deno test --allow-read boundary-result.test.ts      (no database: a fake of handback_deliverables)
import { DERIVED_RESULT_PURPOSE, derivedResultVisible } from "./boundary.ts";

const eq = (a: unknown, b: unknown, m = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const JOB = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

function fake(rows: Array<{ job_id: string; deliver: Record<string, unknown> | null }>) {
  const calls: Array<{ text: string; args: unknown[] }> = [];
  const c = { queryObject: (text: string, args: unknown[] = []) => { calls.push({ text, args }); return Promise.resolve({ rows }); } };
  // deno-lint-ignore no-explicit-any
  return { c: c as any, calls };
}

Deno.test("the caller that opened the hand-back reads its finished job", async () => {
  const { c, calls } = fake([{ job_id: JOB, deliver: { caller: "shared-key", mm_channel: "ch" } }]);
  eq(await derivedResultVisible(c, JOB, "shared-key"), true);
  eq(calls.length, 1);
  eq(calls[0].args, [DERIVED_RESULT_PURPOSE], "scoped to brainstorm-gap in the query");
  eq(DERIVED_RESULT_PURPOSE, "brainstorm-gap");
});

Deno.test("another caller, another job, no stamped caller, a blank caller, a malformed id: all false", async () => {
  const rows = [{ job_id: JOB, deliver: { caller: "shared-key" } }, { job_id: OTHER, deliver: {} }, { job_id: "33333333-3333-4333-8333-333333333333", deliver: null }];
  eq(await derivedResultVisible(fake(rows).c, JOB, "agent-org"), false, "another caller");
  eq(await derivedResultVisible(fake(rows).c, JOB, "owui-tool"), false, "another caller");
  eq(await derivedResultVisible(fake(rows).c, OTHER, "shared-key"), false, "no stamped caller");
  eq(await derivedResultVisible(fake(rows).c, "33333333-3333-4333-8333-333333333333", "shared-key"), false, "null deliver");
  eq(await derivedResultVisible(fake(rows).c, "44444444-4444-4444-8444-444444444444", "shared-key"), false, "an id that is not listed (running / delivered / other purpose)");
  eq(await derivedResultVisible(fake(rows).c, JOB, ""), false, "blank caller");
  eq(await derivedResultVisible(fake(rows).c, JOB, "   "), false, "blank caller");
  const f = fake(rows);
  eq(await derivedResultVisible(f.c, "not-a-uuid", "shared-key"), false, "malformed id");
  eq(f.calls.length, 0, "a malformed id asks nothing");
});

Deno.test("index.ts: the route answers the missing-id 404 unless derivedResultVisible, and returns only the shared allow-list view", async () => {
  const src = (await Deno.readTextFile(new URL("./index.ts", import.meta.url))).replace(/\/\/.*$/gm, "");
  const i = src.indexOf("const resultMatch");
  const blk = src.slice(i, src.indexOf("/research/derived/approve", i));
  if (!/derivedResultVisible\(c, resultMatch\[1\], caller\.name\)\)\) return Response\.json\(\{ error: "not found" \}, \{ status: 404 \}\)/.test(blk)) throw new Error("the visibility check is missing or does not 404");
  if (!/sharedJobView\(row\)/.test(blk)) throw new Error("the body is not the shared allow-list view");
  if (/steerScopeOf|privateOther|x-on-behalf-of/.test(blk)) throw new Error("the route takes no viewer / on-behalf header");
  if (!/GET/.test(blk.slice(0, 120))) throw new Error("GET only");
});
