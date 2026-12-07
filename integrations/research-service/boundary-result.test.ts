// boundary-result.test.ts - rw-boundary-brainstorm: the narrow read of a finished brainstorm-gap job (derivedResultVisible).
//   deno test --allow-read boundary-result.test.ts      (no database: a fake of slot 798's handback_result_visible; the
//   function's own exactness - purpose, caller, id, state, status - is proven against the real database in the refinery lab)
import { derivedResultVisible } from "./boundary.ts";

const eq = (a: unknown, b: unknown, m = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const JOB = "11111111-1111-4111-8111-111111111111";

function fake(v: unknown) {
  const calls: Array<{ text: string; args: unknown[] }> = [];
  const c = { queryObject: (text: string, args: unknown[] = []) => { calls.push({ text, args }); return Promise.resolve({ rows: [{ v }] }); } };
  // deno-lint-ignore no-explicit-any
  return { c: c as any, calls };
}

Deno.test("the answer is the database's boolean for exactly this job and this caller - one call, no list", async () => {
  const f = fake(true);
  eq(await derivedResultVisible(f.c, JOB, "shared-key"), true);
  eq(f.calls.length, 1);
  eq(f.calls[0].args, [JOB, "shared-key"], "the job id and the caller are passed untouched (no case folding, no trimming, no prefix)");
  if (!/handback_result_visible\(\$1::uuid, \$2\)/.test(f.calls[0].text)) throw new Error("slot 798's function is the check");
  if (/handback_deliverables|LIMIT|500/.test(f.calls[0].text)) throw new Error("no list, no cap");
});

Deno.test("only a strict true is visible: false, null, a missing row, a truthy string are all not", async () => {
  eq(await derivedResultVisible(fake(false).c, JOB, "shared-key"), false);
  eq(await derivedResultVisible(fake(null).c, JOB, "shared-key"), false);
  eq(await derivedResultVisible(fake("t").c, JOB, "shared-key"), false);
  eq(await derivedResultVisible(fake(1).c, JOB, "shared-key"), false);
  const none = { queryObject: () => Promise.resolve({ rows: [] }) };
  // deno-lint-ignore no-explicit-any
  eq(await derivedResultVisible(none as any, JOB, "shared-key"), false);
});

Deno.test("a malformed id or a blank caller asks the database nothing", async () => {
  for (const [id, who] of [["not-a-uuid", "shared-key"], [JOB.slice(0, 8), "shared-key"], [JOB + "0", "shared-key"], [JOB, ""], [JOB, "   "]] as const) {
    const f = fake(true);
    eq(await derivedResultVisible(f.c, id, who), false, `${id} / '${who}'`);
    eq(f.calls.length, 0);
  }
});

Deno.test("a database error is not an answer: it throws (the route answers 500 result_failed, never a 404 oracle)", async () => {
  const bad = { queryObject: () => Promise.reject(new Error("42501")) };
  let threw = false;
  // deno-lint-ignore no-explicit-any
  try { await derivedResultVisible(bad as any, JOB, "shared-key"); } catch { threw = true; }
  if (!threw) throw new Error("expected a throw");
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

// the test image holds only this directory (no docker/): the checks of the SQL itself run where the OB1 tree is (deno test here,
// the mutants runner) and against the real database in the boundary lab's slot-798 drill and the refinery lab
const dockerDir = new URL("../../docker/", import.meta.url);
const hasDocker = (() => { try { return Deno.statSync(new URL("init-handback-result.sql", dockerDir)).isFile; } catch { return false; } })();
Deno.test({ name: "slot 798's files: the function is job-scoped, exact, a boolean, ob_app_memory only; mounted in compose; revert drops it", ignore: !hasDocker, fn: async () => {
  const dir = dockerDir;
  const init = await Deno.readTextFile(new URL("init-handback-result.sql", dir));
  const code = init.replace(/^--.*$/gm, "");
  for (const must of [
    /FUNCTION public\.handback_result_visible\(p_job_id UUID, p_caller TEXT\)\s+RETURNS BOOLEAN/,
    /SECURITY DEFINER/, /SET search_path = public, pg_temp/,
    /h\.job_id = p_job_id AND h\.purpose = 'brainstorm-gap' AND h\.state = 'queued'/,
    /j\.status IN \('done', 'error', 'cancelled'\)/,
    /h\.deliver ->> 'caller' = p_caller/,
    /btrim\(coalesce\(p_caller, ''\)\) <> ''/,
    /REVOKE ALL ON FUNCTION public\.handback_result_visible\(uuid,text\) FROM PUBLIC/,
    /GRANT EXECUTE ON FUNCTION public\.handback_result_visible\(uuid,text\) TO ob_app_memory/,
    /must be applied first/,
  ]) if (!must.test(code)) throw new Error(`init-handback-result.sql lacks ${must}`);
  if (/lower\(|ilike|LIKE|~\*|LIMIT|service_role|TO PUBLIC/i.test(code.replace(/REVOKE ALL[^;]*;/g, "").replace(/rolname <> 'ob_app_memory'/, ""))) throw new Error("the function is exact and unlisted");
  const rev = await Deno.readTextFile(new URL("revert-handback-result.sql", dir));
  if (!/DROP FUNCTION IF EXISTS public\.handback_result_visible\(UUID, TEXT\)/.test(rev)) throw new Error("the revert drops the function");
  const compose = await Deno.readTextFile(new URL("docker-compose.yml", dir));
  if (!/\.\/init-handback-result\.sql:\/docker-entrypoint-initdb\.d\/798-init-handback-result\.sql:ro/.test(compose)) throw new Error("compose mounts slot 798");
}});
