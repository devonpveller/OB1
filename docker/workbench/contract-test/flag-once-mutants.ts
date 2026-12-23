// rw-flag-once mutants: each one breaks ONE guard in a copy of the source, runs the NAMED test, and demands that it fails.
// A mutant counts as killed only when that named test ran and failed (its name is in the output as FAILED); a run that
// fails for any other reason, or hangs past the timeout, is reported as NOT killed.
//   deno run --allow-read --allow-write --allow-run contract-test/flag-once-mutants.ts [--only M2] [--lab]
// Without --lab only the mutants a unit test can kill run (no database). With --lab the database mutants (they need the lab's
// workbench and database, set FLAGS_TEST_BASE etc. as run-flags-tests.ps1 does) are run too; run-flags-tests.ps1 -Mutants does that.
// The files are restored byte for byte after every mutant, also when this script is interrupted (try/finally); a hard kill leaves
// the working tree changed: `git -C <ob1> status` shows it, `git checkout -- <file>` restores it.
const root = new URL("../", import.meta.url); // docker/workbench/
const FILES = {
  repo: new URL("src/contracts/repo/flags.ts", root),
  init: new URL("../init-flag-once.sql", root),
};
interface Mutant {
  id: string;
  what: string;
  file: keyof typeof FILES;
  from: string | RegExp;
  to: string;
  test: string; // the test file
  killer: string; // the name (prefix) of the test that must fail
  lab?: boolean;
}
const M: Mutant[] = [
  { id: "M1", what: "the index left out of slot 823", file: "init", from: /CREATE UNIQUE INDEX IF NOT EXISTS uq_user_flags_one_open\s+ON public\.user_flags \(owner_sub, item_kind, item_id\) WHERE state = 'open';/, to: "SELECT 1;", test: "src/contracts/flag_once_test.ts", killer: "FM1" },
  { id: "M1b", what: "the index left out (the database answers two open rows)", file: "init", from: /CREATE UNIQUE INDEX IF NOT EXISTS uq_user_flags_one_open\s+ON public\.user_flags \(owner_sub, item_kind, item_id\) WHERE state = 'open';/, to: "SELECT 1;", test: "src/contracts/flag_once_integration_test.ts", killer: "F9", lab: true },
  { id: "M2", what: "the second answer reported as new", file: "repo", from: "return { flag: shape(old[0], false), already: true };", to: "return { flag: shape(old[0], false), already: false };", test: "src/contracts/flag_once_test.ts", killer: "FO2" },
  { id: "M3", what: "the first flag's note overwritten by the second", file: "repo", from: "DO NOTHING RETURNING", to: "DO UPDATE SET note = EXCLUDED.note, reason = EXCLUDED.reason RETURNING", test: "src/contracts/flag_once_test.ts", killer: "FO1" },
  { id: "M3b", what: "the first flag's note overwritten (the database sees it)", file: "repo", from: "DO NOTHING RETURNING", to: "DO UPDATE SET note = EXCLUDED.note, reason = EXCLUDED.reason RETURNING", test: "src/contracts/flag_once_integration_test.ts", killer: "F10", lab: true },
  { id: "M4", what: "the owner left out of the rule (the conflict key)", file: "repo", from: "ON CONFLICT (owner_sub, item_kind, item_id) WHERE", to: "ON CONFLICT (item_kind, item_id) WHERE", test: "src/contracts/flag_once_test.ts", killer: "FO1" },
  { id: "M4b", what: "the owner left out of the rule (the index key)", file: "init", from: "ON public.user_flags (owner_sub, item_kind, item_id) WHERE state = 'open'", to: "ON public.user_flags (item_kind, item_id) WHERE state = 'open'", test: "src/contracts/flag_once_test.ts", killer: "FM1" },
  { id: "M4c", what: "the owner left out of the rule (two people, one item)", file: "init", from: "ON public.user_flags (owner_sub, item_kind, item_id) WHERE state = 'open'", to: "ON public.user_flags (item_kind, item_id) WHERE state = 'open'", test: "src/contracts/flag_once_integration_test.ts", killer: "F13", lab: true },
  { id: "M5", what: "the read-back gives away another person's flag (no owner in it)", file: "repo", from: "WHERE owner_sub = $1 AND item_kind = $2 AND item_id = $3 AND state = 'open'", to: "WHERE $1::text IS NOT NULL AND item_kind = $2 AND item_id = $3 AND state = 'open'", test: "src/contracts/flag_once_test.ts", killer: "FO2" },
  { id: "M5b", what: "the refusal carries the database's own words", file: "repo", from: 'throw new Conflict("This item is already flagged by you with another open flag. Take that one back first, then reopen this one.", { rule: "one_open_flag" });', to: 'throw new Conflict((e as Error).message, { rule: "one_open_flag" });', test: "src/contracts/flag_once_test.ts", killer: "FO7" },
  { id: "M6", what: "a withdrawn flag counts (the index has no WHERE)", file: "init", from: "ON public.user_flags (owner_sub, item_kind, item_id) WHERE state = 'open'", to: "ON public.user_flags (owner_sub, item_kind, item_id)", test: "src/contracts/flag_once_test.ts", killer: "FM1" },
  { id: "M7", what: "any database error read as 'no index' (swallowed)", file: "repo", from: 'const noMatchingIndex = (e: unknown) => (e as { fields?: { code?: string } })?.fields?.code === "42P10";', to: "const noMatchingIndex = (_e: unknown) => true;", test: "src/contracts/flag_once_test.ts", killer: "FO5" },
  { id: "M8", what: "the missing index is not remembered (a failed statement per flag)", file: "repo", from: "onceIndex.absentUntil = onceIndex.now() + onceIndex.retryMs;", to: "onceIndex.absentUntil = 0;", test: "src/contracts/flag_once_test.ts", killer: "FO4" },
  { id: "M8b", what: "the missing index is remembered for ever (needs a restart)", file: "repo", from: "onceIndex.absentUntil = onceIndex.now() + onceIndex.retryMs;", to: "onceIndex.absentUntil = Infinity;", test: "src/contracts/flag_once_test.ts", killer: "FO4" },
  { id: "M9", what: "the item check dropped (a missing item reaches the flags)", file: "repo", from: 'if (!found[0]?.ok) throw new NotFound(`no such ${b.item_kind}`);', to: "", test: "src/contracts/flag_once_test.ts", killer: "FO6" },
  { id: "M10", what: "the database's refusal on reopen passes through as it is", file: "repo", from: 'if ((e as { fields?: { code?: string } })?.fields?.code === "23505") {', to: "if (false) {", test: "src/contracts/flag_once_test.ts", killer: "FO7" },
  { id: "M11", what: "the plain list carries next", file: "repo", from: "const paged = o.itemIds !== undefined || o.after !== undefined;", to: "const paged = true;", test: "src/contracts/flag_once_test.ts", killer: "FL1" },
  { id: "M12", what: "a page with no look-ahead (the last page of a full set claims a next)", file: "repo", from: "args.push(paged ? o.limit + 1 : o.limit);", to: "args.push(o.limit);", test: "src/contracts/flag_once_test.ts", killer: "FL2" },
  { id: "M16", what: "next claimed when the last page holds exactly limit rows (>= for >)", file: "repo", from: "rows.length > o.limit && last", to: "rows.length >= o.limit && last", test: "src/contracts/flag_once_test.ts", killer: "FL4" },
  { id: "M13", what: "item_ids without a cap", file: "repo", from: "if (ids.length > MAX_ITEM_IDS)", to: "if (false)", test: "src/contracts/flag_once_test.ts", killer: "FL2" },
  { id: "M14", what: "the NEWEST doubled open flag stays open instead of the oldest", file: "init", from: "ORDER BY created_at, id) AS rn", to: "ORDER BY created_at DESC, id) AS rn", test: "src/contracts/flag_once_test.ts", killer: "FM1", lab: false },
  { id: "M15", what: "a plain insert refused by the new index inside the window is a 500, not 'already flagged'", file: "repo", from: "if (!retried && (e as", to: "if (false && (e as", test: "src/contracts/flag_once_test.ts", killer: "FO8" },
];

const only = Deno.args.includes("--only") ? Deno.args[Deno.args.indexOf("--only") + 1] : null;
const lab = Deno.args.includes("--lab");
const deno = Deno.execPath();
let bad = 0;
for (const m of M) {
  if (only && m.id !== only) continue;
  if (m.lab && !lab) continue;
  const url = FILES[m.file];
  const original = await Deno.readTextFile(url);
  const hit = typeof m.from === "string" ? original.includes(m.from) : m.from.test(original);
  if (!hit) {
    console.log(`${m.id}  NOT APPLIED (the text to break is not there): ${m.what}`);
    bad++;
    continue;
  }
  try {
    await Deno.writeTextFile(url, original.replace(m.from, () => m.to));
    const p = await new Deno.Command(deno, {
      args: ["test", "--allow-read", "--allow-env", "--allow-net", m.test],
      stdout: "piped", stderr: "piped", cwd: `${import.meta.dirname}/..`,
      signal: AbortSignal.timeout(180_000),
    }).output();
    const out = new TextDecoder().decode(p.stdout) + new TextDecoder().decode(p.stderr);
    const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
    const killed = new RegExp(`^${m.killer}[: ].*\\.\\.\\. FAILED`, "m").test(plain);
    console.log(`${m.id}  ${killed ? "KILLED by " + m.killer : "SURVIVED / not killed by " + m.killer}  (${m.what})`);
    if (!killed) bad++;
  } finally {
    await Deno.writeTextFile(url, original);
  }
}
console.log(bad === 0 ? "every mutant run was killed by its named test" : `${bad} mutant(s) NOT killed`);
Deno.exit(bad === 0 ? 0 : 1);
