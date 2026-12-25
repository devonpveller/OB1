// deno test --allow-read src/db/limit_tags_test.ts - rw-db-query-timeout, test 1 (D1, D2): a statement that reads a large table must carry a limit tag or be on the
// allow-list WITH A REASON. The scan is db/limit_tags_scan_test.ts (the source text of every non-test file under src/).
//   L1  every statement that uses HIDDEN_RUN_SETS_CTE starts with a limit tag (D2: derived_unlinked.ts:123, ownership.ts:199)
//   L2  every untagged read of a large table without a key condition is on the allow-list; every allow-list entry has a reason, still exists, and is still untagged
//   L3  the scanner itself: it finds a missing tag (so that removing a tag turns L1 or L2 red: mutants T1 and T2 of run-query-timeout-mutants.py)
import { assert, assertEquals } from "jsr:@std/assert@1";
import { scanText, scanTree } from "./limit_tags_scan_test.ts";
import { limitOf, SCAN_QUERY_TIMEOUT_MS } from "./limits.ts";
import { ALLOWED } from "./limit_tags_allowlist_test.ts";

const SRC = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");

Deno.test("L1: every statement that uses HIDDEN_RUN_SETS_CTE starts with a limit tag", async () => {
  const f = await scanTree(SRC);
  assert(f.filter((x) => x.usesHiddenCte).length >= 7, "the scan found the statements that use the CTE (the scan itself is not empty)");
  const bad = f.filter((x) => x.usesHiddenCte && !x.tagged).map((x) => `${x.file}:${x.line}`);
  assertEquals(bad, [], "a statement that uses HIDDEN_RUN_SETS_CTE has no /*limit:..*/ tag (it reads every research job's result: 1 to 7 s at live size)");
});

Deno.test("L2: an untagged read of a large table without a key condition is on the allow-list, with a reason; the allow-list has no stale or tagged entry", async () => {
  const f = await scanTree(SRC);
  const allowed = new Set(ALLOWED.map((a) => `${a.file} :: ${a.key}`));
  const untagged = f.filter((x) => x.reads && !x.tagged && !x.keyed);
  const missing = untagged.filter((x) => !allowed.has(`${x.file} :: ${x.key}`)).map((x) => `${x.file}:${x.line} ${x.key}`);
  assertEquals(missing, [], "untagged reads of large tables not on the allow-list: tag them (/*limit:scan*/) or add them to limit_tags_allowlist_test.ts with a reason");
  for (const a of ALLOWED) assert(a.reason.length >= 40, `no real reason for ${a.file} :: ${a.key}`);
  const live = new Set(untagged.map((x) => `${x.file} :: ${x.key}`));
  const stale = ALLOWED.filter((a) => !live.has(`${a.file} :: ${a.key}`)).map((a) => `${a.file} :: ${a.key}`);
  assertEquals(stale, [], "allow-list entries that no longer match an untagged read (removed, tagged, or keyed): delete them");
  assertEquals(new Set(ALLOWED.map((a) => `${a.file} :: ${a.key}`)).size, ALLOWED.length, "an entry twice");
});

Deno.test("L3: the scanner sees a missing tag, a tag, a keyed read and a non-statement", () => {
  const code = [
    "const a = await db.query(`SELECT s.id FROM public.sources s WHERE s.url LIKE $1`, []);",
    "const b = await db.query(`/*limit:scan*/ SELECT s.id FROM public.sources s WHERE s.url LIKE $1`, []);",
    "const c = await db.query(`SELECT s.id FROM public.sources s WHERE s.id = $1`, []);",
    "const d = await db.query(`WITH ${HIDDEN_RUN_SETS_CTE(\"$1\", \"$2\", false)} SELECT id FROM hidden_reports`, []);",
    "const e = `just a string with FROM public.sources in it`;",
  ].join("\n");
  const f = scanText("x.ts", code);
  assertEquals(f.length, 4);
  assertEquals(f.map((x) => [x.tagged, x.keyed, x.usesHiddenCte]), [[false, false, false], [true, false, false], [false, true, false], [false, false, true]]);
});

Deno.test("L4: the found-via read of an idea (ideas.ts) carries the scan limit: its owner test runs for every research job (7.5 s at 3,000 jobs and 1,500 revisions in the lab)", async () => {
  const text = await Deno.readTextFile(`${SRC}/contracts/repo/ideas.ts`);
  const at = text.indexOf("SELECT COALESCE(l.source_id, a.found_via)::text AS from_id");
  assert(at > 0, "the found-via statement was not found");
  const sql = text.slice(text.lastIndexOf("`", at), at + 60).slice(1);
  assertEquals(limitOf(sql), SCAN_QUERY_TIMEOUT_MS);
});
