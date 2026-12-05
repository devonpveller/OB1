// deno test report-privacy.test.ts - rw-personal-reports-private (slot 796): POST /research/persist files a run's report
// in research_private_reports when the database's rule names a report owner, and REFUSES (409, nothing written) a
// 'personal' run the rule does not cover - a personal report is never filed as a shared source for want of the rule.
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { PersonalReportUnruled, REPORT_PRIVACY_SQL, reportIsPrivate } from "./research-filed.ts";

const JOB = "3f2b8c1a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const db = (privateReport: boolean, personal: boolean) => ({
  queryObject: <T>(_sql: string, _args?: unknown[]) => Promise.resolve({ rows: [{ private_report: privateReport, personal }] as unknown as T[] }),
});

Deno.test("persist privacy: the rule names an owner -> private; no owner and not personal -> shared", async () => {
  assertEquals(await reportIsPrivate(db(true, true), JOB), true);
  assertEquals(await reportIsPrivate(db(true, false), JOB), true);
  assertEquals(await reportIsPrivate(db(false, false), JOB), false);
});
Deno.test("persist privacy: a personal run the rule does not cover is refused (fail closed)", async () => {
  await assertRejects(() => reportIsPrivate(db(false, true), JOB), PersonalReportUnruled);
});
Deno.test("persist privacy: the SQL reads the rule and the root's kind only", () => {
  assertEquals(/research_job_report_owner\(\$1::uuid\)/.test(REPORT_PRIVACY_SQL) && /request_kind = 'personal'/.test(REPORT_PRIVACY_SQL), true);
  assertEquals(/query|result|synthesis/.test(REPORT_PRIVACY_SQL), false);
});
Deno.test("persist privacy: the persist door asks it and answers 409 with nothing written on a refusal (index.ts)", async () => {
  const src = await Deno.readTextFile(new URL("./index.ts", import.meta.url));
  const i = src.indexOf("privateReport = await reportIsPrivate(client, filedJob.jobId);");
  assertEquals(i > 0, true, "persist asks reportIsPrivate");
  const after = src.slice(i, i + 600);
  assertEquals(/e instanceof PersonalReportUnruled/.test(after) && /ROLLBACK/.test(after) && /409/.test(after), true, "refused: rolled back, 409");
  // and it is asked BEFORE any write of the filing (the private report insert and the shared synthesis insert come after)
  assertEquals(i < src.indexOf("INSERT INTO public.research_private_reports") && i < src.search(/INSERT INTO sources\s*\r?\n\s*\(url, title, content, content_type, notebook, research_key/), true);
});
