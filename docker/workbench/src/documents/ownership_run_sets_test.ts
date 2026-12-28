// rwr-cleanup-counts-scoped review 1: the shape of the run-set SQL, host-side (the lab runs it against a real database).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Eyes, FOREIGN_DOC, FOREIGN_SYNTHESIS, HIDDEN_RUN_SETS_CTE, JOB_SEEN, PRIVATE_REPORT_RUN, SET_ONLY_FOREIGN_RUNS } from "./ownership.ts";

const OWN: Eyes = { adminSees: false, acting: false };

Deno.test("FOREIGN_DOC matches the documents/ root in any letter case and compares the listing under the lower-cased root (F4)", () => {
  const sql = FOREIGN_DOC("d.ref", "$2", "$3");
  assert(sql.includes("lower(left("), "the root is compared lower-cased");
  assert(!sql.includes("LIKE 'documents/%'"), "no case-sensitive LIKE on the root");
  // the own-listing lookup uses the normalised (lower-case root) path, so `Documents/<own key>/x.md` is not foreign by case alone
  assert(sql.includes("'documents/' || substr(d.ref, 11)"), sql);
});

Deno.test("the run sets are read by the production links only, never the dead research_jobs.session_id column", () => {
  const cte = HIDDEN_RUN_SETS_CTE("$2", "$3", OWN);
  assert(!/j\.session_id|research_jobs\.session_id/.test(cte), "research_jobs.session_id is not a tie");
  for (const link of ["persist' ->> 'session_id'", "'filed'", "research_admission_trail", "persist' ->> 'synthesis_id'", "public.session_sources"]) assert(cte.includes(link), `reads ${link}`);
});

Deno.test("a job is seen unless foreign, and an unknown answer is foreign (fail closed)", () => {
  assert(JOB_SEEN("j", "$2", "$3", OWN).startsWith("NOT coalesce("));
  assert(JOB_SEEN("j", "$2", "$3", OWN).endsWith(", true)"));
  // rw-own-runs-complete: a caller acting as someone does not see a run whose report is private
  assert(!JOB_SEEN("j", "$2", "$3", OWN).includes(`AND NOT ${PRIVATE_REPORT_RUN("j")}`));
  assert(JOB_SEEN("j", "$2", "$3", { adminSees: false, acting: true }).includes(`AND NOT ${PRIVATE_REPORT_RUN("j")}`));
});

Deno.test("a set is hidden only when tied to a job AND no tied job is seen (the decision is per job, not 'every job is mine')", () => {
  const sql = SET_ONLY_FOREIGN_RUNS("(SELECT 1)", "$2", "$3", OWN);
  assert(/^\(EXISTS /.test(sql) && sql.includes("AND NOT EXISTS"), sql);
  assertEquals(FOREIGN_SYNTHESIS("y", "$2", "$3", OWN).includes("AND NOT EXISTS"), true);
});
