// deno test report-privacy.test.ts - rw-personal-reports-private (slot 796): the curator files a run's report and claims
// privately when the database's rule names a report owner, and REFUSES a 'personal' run the rule does not cover (fail closed).
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { isPrivateRun, PersonalReportUnruled, REPORT_PRIVACY_SQL } from "./report-privacy.ts";

const JOB = "3f2b8c1a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
// a fake client answering the one privacy query: the rule's verdict and the root's kind
const db = (privateReport: boolean, personal: boolean, seen: unknown[][] = []) => ({
  queryObject: <T>(sql: string, args?: unknown[]) => {
    seen.push([sql, args]);
    return Promise.resolve({ rows: [{ private_report: privateReport, personal }] as unknown as T[] });
  },
});

Deno.test("report-privacy: the rule names an owner (an idea's run, or a personal run under slot 796) -> private", async () => {
  const seen: unknown[][] = [];
  assertEquals(await isPrivateRun(db(true, true, seen), JOB), true);
  assertEquals(await isPrivateRun(db(true, false), JOB), true);
  assertEquals(seen[0], [REPORT_PRIVACY_SQL, [JOB]], "the one query, keyed by the job id only");
});
Deno.test("report-privacy: no owner and not a personal request (a direct / derived / service run) -> shared, as before", async () => {
  assertEquals(await isPrivateRun(db(false, false), JOB), false);
});
Deno.test("report-privacy: a personal run the rule does not cover (a database without slot 796) is REFUSED, never filed shared", async () => {
  await assertRejects(() => isPrivateRun(db(false, true), JOB), PersonalReportUnruled, "slot 796 not applied");
});
Deno.test("report-privacy: no job id (an interactive or legacy caller) -> not a private run, nothing asked", async () => {
  const seen: unknown[][] = [];
  assertEquals(await isPrivateRun(db(true, true, seen), undefined), false);
  assertEquals(await isPrivateRun(db(true, true, seen), "not-a-uuid"), false);
  assertEquals(seen.length, 0);
});
Deno.test("report-privacy: the SQL asks the database's rule and the ROOT's kind (never the job's text)", () => {
  assertEquals(/research_job_report_owner\(\$1::uuid\)/.test(REPORT_PRIVACY_SQL), true);
  assertEquals(/r\.id = coalesce\(j\.root_job_id, j\.id\)/.test(REPORT_PRIVACY_SQL) && /request_kind = 'personal'/.test(REPORT_PRIVACY_SQL), true);
  assertEquals(/query|result|synthesis/.test(REPORT_PRIVACY_SQL), false);
});
Deno.test("report-privacy: the curator's filing asks it at the privacy stage (index.ts)", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  assertEquals(/stage = "privacy";\s*\n\s*const privateRun = await isPrivateReportRun\(pkg\.job_id\);/.test(src), true);
  assertEquals(/return await isPrivateRun\(c, jobIdRaw\)/.test(src), true);
});
