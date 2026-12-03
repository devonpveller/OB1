// deno test src/inlet/private_report_claims_withheld_list_test.ts - slot 665 (init-private-report-claims-withheld-list.sql,
// research-workbench rw-claims-list-withheld): the migration files read as text. Inside the image the migrations are not in
// the build context and every case returns early; on a checkout they run (the unit runner and the lab run the SQL itself).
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
// slot 665's own files: on a checkout (the compose file is there) a missing one is a FAIL, not a skip
async function read665(name: string): Promise<string | null> {
  const t = await read(name);
  if (t === null && (await read("docker-compose.yml")) !== null) throw new Error(`${name} is missing on this checkout`);
  return t;
}
const OF_IDEA = "public.private_report_claims_of_idea(p_idea_id UUID, p_sub TEXT)";

Deno.test("slot 665 is mounted once in the initdb chain, right after 660 and before 690, with its live order, revert and check", async () => {
  const compose = await read("docker-compose.yml");
  if (compose === null) return;
  const mount = "./init-private-report-claims-withheld-list.sql:/docker-entrypoint-initdb.d/665-init-private-report-claims-withheld-list.sql:ro";
  assertEquals(compose.split(mount).length - 1, 1, "mounted once");
  assertEquals((compose.match(/\/docker-entrypoint-initdb\.d\/665-/g) ?? []).length, 1, "slot 665 is this file's alone");
  const i660 = compose.indexOf("660-init-private-report-claims-withheld.sql"), i665 = compose.indexOf(mount), i690 = compose.indexOf("690-init-idea-reopen-trail.sql");
  assert(i660 > 0 && i665 > i660 && i690 > i665, "660, then 665, then 690");
  const line = compose.slice(i665, compose.indexOf("\n", i665));
  for (const s of ["live: psql -f AFTER 660", "RE-RUN IT AFTER ANY 570 OR 660 RE-RUN", "revert: revert-private-report-claims-withheld-list.sql FIRST", "check: check-private-report-claims-withheld-list.sql"]) {
    assert(line.includes(s), `the mount's comment says: ${s}`);
  }
});

Deno.test("slots 570, 575 and 660 init and revert files are byte-unchanged (OB1 58de6241 / 66ddb638)", async () => {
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

Deno.test("slot 665's claim list keeps 570's shape and UNIONs only the subject's own withheld claims of THIS idea, with no marker", async () => {
  const s570 = await read("init-private-report-claims.sql");
  const fwd = await read665("init-private-report-claims-withheld-list.sql");
  if (s570 === null || fwd === null) return;
  const f570 = fn(s570, OF_IDEA), f665 = fn(fwd, OF_IDEA);
  // the same signature, security and gate as 570
  for (const s of ["RETURNS TABLE (id UUID, text TEXT, confidence REAL)", "LANGUAGE plpgsql STABLE", "SECURITY DEFINER", "SET search_path = public, pg_temp",
                   "#variable_conflict use_column", "IF NOT public.private_report_claims_reader_ok() THEN", "USING ERRCODE = '42501'"]) {
    assert(f570.includes(s) && f665.includes(s), `both keep: ${s}`);
  }
  // 570's store branch, unchanged
  for (const s of ["FROM public.inlet_private_claims c", "JOIN public.research_private_report_claims pc ON pc.claim_id = c.id", "JOIN public.research_private_reports p ON p.id = pc.report_id",
                   "p.idea_id = p_idea_id AND p.owner_sub = p_sub AND c.inlet_owner_sub = p_sub"]) {
    assert(f665.includes(s), `the store branch keeps: ${s}`);
  }
  // the new branch: the subject's withheld claims (the helper, never the archive for the SET of claims), for the requested idea's reports the subject owns
  assert(f665.includes("FROM public.private_report_claims_withheld_of(p_sub) w"), "reads the subject's withheld claims through 660's helper");
  assert(f665.includes("WHERE pc.claim_id = w.claim_id AND p.idea_id = p_idea_id AND p.owner_sub = p_sub"), "restricted to the requested idea's reports the subject owns");
  assert(f665.includes("public.private_report_claim_subject_ok(p_sub)"), "a valid subject only");
  // the confidence is the archived claim's (x rows not restored), never a constant or a flag
  assert(f665.includes("a.action = 'x' AND a.restored_at IS NULL"), "the archived confidence is of a withheld, not restored claim");
  assert(f665.includes("(a.row_data ->> 'confidence')::real"), "the archived claim's own confidence");
  assert(f665.includes("coalesce(cf.conf, 0)::real"), "0 (the claims default) only when the archive row has none");
  // nothing marks a withheld row: no flag column, no ordering, no distinguishing literal in the select list
  assert(!/\bORDER BY\b/.test(code(f665)), "no ordering that could separate withheld rows");
  assert(!/withheld'|'withheld|is_withheld|NULL::real/i.test(code(f665)), "no marker");
  assert(f665.includes("RETURNS TABLE (id UUID, text TEXT, confidence REAL)"), "the same three columns: the workbench contract needs no change");
  // the grants stay 570's: this slot grants nothing (CREATE OR REPLACE keeps the ACL) and only takes back strays
  assert(!/\bGRANT\s/i.test(code(fwd)), "slot 665 grants nothing");
  assert(fwd.includes("'service_role', 'ob_app_memory', 'ob_workbench'"), "the strays taken back are everyone but 570's three roles");
});

Deno.test("slot 665 moves no row and takes no table lock, and refuses without 570 and 660", async () => {
  const fwd = await read665("init-private-report-claims-withheld-list.sql");
  if (fwd === null) return;
  const c = code(fwd);
  for (const rx of [/\bLOCK\s+TABLE\b/i, /\bALTER\s+TABLE\b/i, /\bCREATE\s+TRIGGER\b/i, /\bDROP\s+TRIGGER\b/i, /\bCREATE\s+(UNIQUE\s+)?INDEX\b/i, /\bCREATE\s+TABLE\b/i,
                    /\bINSERT\s+INTO\s+public\./i, /\bUPDATE\s+public\./i, /\bDELETE\s+FROM\s+public\./i, /\bTRUNCATE\b/i, /\bCREATE\s+(OR\s+REPLACE\s+)?VIEW\b/i]) {
    assert(!rx.test(c), `slot 665 runs no ${rx}`);
  }
  assert(c.includes("slot 570 (init-private-report-claims.sql) and slot 660 (init-private-report-claims-withheld.sql) must be applied first"), "refuses without 570 and 660");
  assert(c.includes("to_regprocedure('public.private_report_claims_withheld_of(text)') IS NULL"), "keys on 660's helper");
  assert(c.includes("BEGIN;") && c.includes("COMMIT;"), "one transaction");
  assert(c.includes("SET LOCAL lock_timeout = '10s'"), "a bounded lock wait");
});

Deno.test("slot 665's revert puts 570's claim list back text for text; the check names the union, the ACL and the re-run", async () => {
  const s570 = await read("init-private-report-claims.sql");
  const rev = await read665("revert-private-report-claims-withheld-list.sql");
  const chk = await read665("check-private-report-claims-withheld-list.sql");
  if (s570 === null || rev === null || chk === null) return;
  assertEquals(fn(rev, OF_IDEA), fn(s570, OF_IDEA), "the revert's is 570's, text for text");
  assert(rev.includes("tgname = 'trg_private_report_claims_wiki_guard'"), "the revert keys on 570 being installed (no stray function after a 570 revert)");
  assert(rev.includes("DROP FUNCTION IF EXISTS public.private_report_claims_of_idea(UUID, TEXT);"), "after a 570 revert the function is not left behind");
  for (const s of ["withheld-list: slot 665 in place=", "withheld-list: OK", "withheld-list: FAIL", "private_report_claims_withheld_of(p_sub)", "re-run 665",
                   "ARRAY['ob_app_memory', 'ob_workbench', 'service_role']", "SECURITY DEFINER=", "PUBLIC"]) {
    assert(chk.includes(s), `the check says: ${s}`);
  }
});
