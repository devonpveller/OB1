// deno test src/inlet/private_report_claims_derived_guard_test.ts - the derived-question guard slot
// (init-private-report-claims-derived-guard.sql, research-workbench-redesign rw-570-derived-question-guard): the migration files read
// as text. Inside the image the migrations are not in the build context and every case returns early; on a checkout they run (the
// unit runner run-private-report-claims-derived-guard-unit.ps1 runs the SQL itself).
import { assert, assertEquals } from "jsr:@std/assert@1";

const dir = new URL("../../../", import.meta.url); // OB1/docker/
async function read(name: string): Promise<string | null> {
  try {
    return (await Deno.readTextFile(new URL(name, dir))).replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}
async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
// a CREATE OR REPLACE FUNCTION statement, through the "$$;" that closes its body
function fn(text: string, name: string): string {
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${name}`);
  assert(start >= 0, `${name} is defined`);
  const open = text.indexOf("AS $$\n", start);
  const close = text.indexOf("\n$$;", open);
  assert(open > start && close > open, `${name}: a $$ body`);
  return text.slice(start, close + 4);
}
// the SQL a file runs: comment lines and trailing comments dropped
function code(text: string): string {
  return text.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
}
// the slot's own files: on a checkout (the compose file is there) a missing one is a FAIL, not a skip
async function readOwn(name: string): Promise<string | null> {
  const t = await read(name);
  if (t === null && (await read("docker-compose.yml")) !== null) throw new Error(`${name} is missing on this checkout`);
  return t;
}
const GUARD = "public.trg_private_report_claims_derived_guard()";

Deno.test("slots 570, 575 and 660 init and revert files are byte-unchanged (this slot edits none of them)", async () => {
  const want: Record<string, string> = {
    "init-private-report-claims.sql": "e825e87894b768646772ed0d7a899856421d5701742936e78ce05ad82ae97aff",
    "revert-private-report-claims.sql": "7e1689ad39c1ffaeeaadb67d1bb77bbf49ca54b07ec71cc2cb9d87a3f21c2865",
    "init-private-report-claims-scope.sql": "9c38bb96ef46719516d247419320c54c57cf1ad5bc341cb1d6f1b5c1856c001c",
    "revert-private-report-claims-scope.sql": "473e7a14f84fe84121195a377898fa33c4581b3755eac66ee132ceb8d4025248",
    "init-private-report-claims-withheld.sql": "49f7252fe6a6f784a337f8f8ac2f7ba145c149bf96dd0a6b4dc2fb402b0e83ec",
    "revert-private-report-claims-withheld.sql": "dca65e4739b9bfc2c4ac918505de9c117796e2dd61612fe6e35bf0bf972347c7",
  };
  for (const [f, h] of Object.entries(want)) {
    const t = await read(f);
    if (t === null) return;
    assertEquals(await sha256(t), h, `${f} unchanged`);
  }
});

Deno.test("the slot's guard keeps 570's shape and asks the own-sentence check instead of the inline store-only query", async () => {
  const s570 = await read("init-private-report-claims.sql");
  const fwd = await readOwn("init-private-report-claims-derived-guard.sql");
  if (s570 === null || fwd === null) return;
  const f570 = fn(s570, GUARD), fNew = fn(fwd, GUARD);
  // the same name, signature, security and the same firing rule and refusal as 570
  for (const s of ["RETURNS TRIGGER", "LANGUAGE plpgsql", "SECURITY DEFINER", "SET search_path = public, pg_temp",
                   "IF NEW.job_id IS NULL THEN RETURN NEW; END IF;",
                   "IF TG_OP = 'UPDATE' AND NEW.job_id IS NOT DISTINCT FROM OLD.job_id AND NEW.owner_sub IS NOT DISTINCT FROM OLD.owner_sub THEN",
                   "to_jsonb(j) ->> 'request_kind' = 'derived'",
                   "RAISE EXCEPTION 'private report claims: a derived question carries a private report''s claim' USING ERRCODE = '23514';"]) {
    assert(f570.includes(s) && fNew.includes(s), `both keep: ${s}`);
  }
  // the new guard: one call, with the requester, the question and the anchor
  assert(fNew.includes("public.private_report_claims_own_text_shows(NEW.owner_sub, v_query, v_anchor)"), "asks own_text_shows(requester, question, anchor)");
  assert(fNew.includes("j.query, j.anchor"), "reads the job's question and anchor");
  // and the inline store-only query is gone
  const c = code(fNew);
  assert(!c.includes("inlet_private_claims") && !c.includes("research_private_report_claims"), "no inline store query");
  assert(!c.includes("length(public.private_report_claim_norm"), "the 24-letter rule lives in own_text_shows now");
  assert(f570.includes("FROM public.inlet_private_claims c"), "570's guard is the inline one (the baseline of this slot)");
});

Deno.test("the slot moves no row, takes no table lock, creates nothing, grants nothing, and refuses without 570 and 660", async () => {
  const fwd = await readOwn("init-private-report-claims-derived-guard.sql");
  if (fwd === null) return;
  const c = code(fwd);
  for (const rx of [/\bLOCK\s+TABLE\b/i, /\bALTER\s+TABLE\b/i, /\bCREATE\s+TRIGGER\b/i, /\bDROP\s+TRIGGER\b/i, /\bCREATE\s+(UNIQUE\s+)?INDEX\b/i, /\bCREATE\s+TABLE\b/i,
                    /\bINSERT\s+INTO\s+public\./i, /\bUPDATE\s+public\./i, /\bDELETE\s+FROM\s+public\./i, /\bTRUNCATE\b/i, /\bCREATE\s+(OR\s+REPLACE\s+)?VIEW\b/i, /\bGRANT\s/i]) {
    assert(!rx.test(c), `the slot runs no ${rx}`);
  }
  assertEquals((c.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length, 1, "replaces exactly one function");
  assert(c.includes("slot 570 (init-private-report-claims.sql) and slot 660 (init-private-report-claims-withheld.sql) must be applied first"), "refuses without 570 and 660");
  assert(c.includes("to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL"), "keys on 660's helper");
  assert(c.includes("BEGIN;") && c.includes("COMMIT;"), "one transaction");
  assert(c.includes("SET LOCAL lock_timeout = '10s'"), "a bounded lock wait");
  assert(c.includes("REVOKE ALL ON FUNCTION public.trg_private_report_claims_derived_guard() FROM PUBLIC;"), "570's grant rule");
});

Deno.test("the revert puts 570's guard back text for text; the check names the guard, the ACL, the trigger and the re-run", async () => {
  const s570 = await read("init-private-report-claims.sql");
  const rev = await readOwn("revert-private-report-claims-derived-guard.sql");
  const chk = await readOwn("check-private-report-claims-derived-guard.sql");
  if (s570 === null || rev === null || chk === null) return;
  assertEquals(fn(rev, GUARD), fn(s570, GUARD), "the revert's guard is 570's, text for text");
  assert(rev.includes("SET LOCAL check_function_bodies = off;"), "570's helpers may be gone: the body is not resolved");
  assert(rev.includes("DROP FUNCTION IF EXISTS public.trg_private_report_claims_derived_guard();"), "570 reverted first: no function left behind");
  assert(!/\bDROP\s+TRIGGER\b/i.test(code(rev)), "the revert leaves 570's trigger alone");
  for (const s of ["re-run the slot", "derived-guard: OK", "derived-guard: FAIL", "private_report_claims_own_text_shows(NEW.owner_sub", "enabled BEFORE INSERT OR UPDATE row trigger"]) {
    assert(chk.includes(s), `the check says: ${s}`);
  }
});

Deno.test("slot 667 is mounted once, after 660 and before 690 (and after 665 when 665 is mounted), with its live order, revert and check", async () => {
  const compose = await read("docker-compose.yml");
  if (compose === null) return;
  const mount = "./init-private-report-claims-derived-guard.sql:/docker-entrypoint-initdb.d/667-init-private-report-claims-derived-guard.sql:ro";
  assertEquals(compose.split(mount).length - 1, 1, "mounted once");
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/667-/g) ?? []).length, 1, "slot 667 is this file's alone");
  const i660 = compose.indexOf("660-init-private-report-claims-withheld.sql"), i665 = compose.indexOf("665-init-private-report-claims-withheld-list.sql"), i667 = compose.indexOf(mount), i690 = compose.indexOf("690-init-idea-reopen-trail.sql");
  assert(i660 > 0 && i667 > i660 && i690 > i667, "660, then 667, then 690");
  if (i665 >= 0) assert(i667 > i665, "665 is mounted: 667 comes after it");
  const line = compose.slice(i667, compose.indexOf("\n", i667));
  for (const s of ["live: psql -f AFTER 660", "RE-RUN IT AFTER ANY 570 OR 660 RE-RUN", "revert: revert-private-report-claims-derived-guard.sql FIRST, before 660's and 570's", "check: check-private-report-claims-derived-guard.sql"]) {
    assert(line.includes(s), `the mount's comment says: ${s}`);
  }
});
