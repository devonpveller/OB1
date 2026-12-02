// deno test -A src/contracts/trail_claim_ids_guard_test.ts - no database (rw-trail-score-shared).
//
// The guard behind /trail's claim-id filter (rw-claim-actas-trail F2): the ONLY trail event kind allowed to carry a claim id
// is 'severed', in its `claims` list, because knowledge.ts trail() filters exactly that list through withKeptClaims. A new
// event kind (or a new field on an old one) that names a claim anywhere else would reach every reader unfiltered. This test
// reads every non-test writer of public.source_trail_events in the workbench (the lifecycle trail() helper's calls, the inline
// INSERTs, the extra detail of the suppress callers), enumerates the kinds it finds, and fails when
//   - the set of kinds is not the one listed here (a new kind is a conscious decision: list it after checking its detail), or
//   - a kind other than 'severed' has a detail that mentions a claim at all (claim, claims, claim_id, claimId ...), or
//   - 'severed' carries a claim id in a field other than `claims`.
import { assert, assertEquals } from "jsr:@std/assert@1";

const SRC = new URL("../", import.meta.url);
const read = (rel: string) => Deno.readTextFileSync(new URL(rel, SRC));

// kind -> the text of its detail expression, from each writer
export function trailWriters(): { kind: string; detail: string; where: string }[] {
  const out: { kind: string; detail: string; where: string }[] = [];
  const life = read("contracts/repo/lifecycle.ts");
  for (const m of life.matchAll(/\btrail\(\s*\w+\s*,\s*[^,"]+?,\s*"(\w+)"\s*,\s*(\{[^\n]*\})\s*,/g)) {
    out.push({ kind: m[1], detail: m[2], where: "lifecycle.ts trail()" });
  }
  // the suppress door's extra detail rides on the 'suppressed' event (...extra)
  for (const f of ["routes/sources.ts", "contracts/routes/lifecycle.ts"]) {
    for (const m of read(f).matchAll(/lifecycle\.suppress\([^{]*?\{([^}]*)\}\s*\)/gs)) out.push({ kind: "suppressed", detail: m[1], where: `${f} suppress extra` });
  }
  for (const f of ["contracts/repo/lifecycle.ts", "repositories/sources.ts"]) {
    const text = read(f);
    for (const m of text.matchAll(/INSERT INTO public\.source_trail_events[^`]*?(?:VALUES|SELECT)[^`]*?'(\w+)'[^`]*`\s*,\s*\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]/gs)) {
      out.push({ kind: m[1], detail: m[2], where: `${f} inline INSERT` });
    }
  }
  return out;
}

export const KNOWN_KINDS = ["erased", "lifted", "readmitted", "reopen_attempt", "restored", "severed", "suppressed", "unlinked"];

export function violations(w: { kind: string; detail: string; where: string }[]): string[] {
  const bad: string[] = [];
  const kinds = [...new Set(w.map((x) => x.kind))].sort();
  if (JSON.stringify(kinds) !== JSON.stringify(KNOWN_KINDS)) bad.push(`the writer kinds are ${kinds.join(",")}, expected ${KNOWN_KINDS.join(",")}`);
  for (const x of w) {
    const names = /claim/i.test(x.detail);
    if (x.kind !== "severed" && names) bad.push(`${x.kind} (${x.where}) carries a claim field: ${x.detail.trim().slice(0, 120)}`);
    if (x.kind === "severed") {
      // the only claim-bearing field is `claims:`; no claim_id / claimId / claim_ids / claimRef beside it
      const stripped = x.detail.replace(/\bclaims\s*:\s*[\w.]+/g, "");
      if (/claim/i.test(stripped)) bad.push(`severed (${x.where}) carries a claim id outside 'claims': ${x.detail.trim().slice(0, 120)}`);
      if (!/\bclaims\s*:/.test(x.detail)) bad.push(`severed (${x.where}) no longer lists its claims under 'claims'`);
    }
  }
  return bad;
}

Deno.test("trail guard: every trail event kind the workbench writes is enumerated, and only 'severed' names claims, only in 'claims'", () => {
  const w = trailWriters();
  assert(w.length >= 8, `the scan found the writers (${w.length})`);
  assertEquals(violations(w), []);
});

Deno.test("trail guard: it can fail - a claim field on any other kind, or a second claim field on severed, is a violation", () => {
  const w = trailWriters();
  for (const k of ["lifted", "unlinked", "reopen_attempt", "readmitted", "restored", "suppressed"]) {
    const mutated = w.map((x) => x.kind === k ? { ...x, detail: x.detail.replace(/\{/, "{ claim_id: id,") } : x);
    assert(violations(mutated).some((v) => v.startsWith(k)), `a claim_id on ${k} is caught`);
  }
  assert(violations(w.map((x) => x.kind === "severed" ? { ...x, detail: x.detail.replace(/\{/, "{ claim_ids: r.claims,") } : x)).length > 0, "a second claim field on severed is caught");
  assert(violations([...w, { kind: "newkind", detail: "{ a: 1 }", where: "x" }]).length > 0, "an unlisted kind is caught");
});

Deno.test("trail guard: the trail route filters exactly the 'claims' list", () => {
  const k = read("contracts/repo/knowledge.ts");
  assert(/ctx\?\.claims/.test(k) && /ctx\.claims/.test(k), "claimIdsOf / withKeptClaims read context.claims");
});
