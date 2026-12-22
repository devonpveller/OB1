// node mutant-verdict.test.mjs - hermetic (no vitest, no install): the shared node kill rule and the three runners that use it.
import { judge, namedFailure } from "./mutant-verdict.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
let bad = 0;
const expect = (ok, m) => { console.log((ok ? "  PASS  " : "  FAIL  ") + m); if (!ok) bad++; };
expect(judge(1, ["a.test.tsx"]) === "killed", "non-zero status with a named failing test is killed");
expect(judge(1, []) === "error", "non-zero status with no failing test is an error");
expect(judge(null, []) === "error", "a timeout (status null) with nothing named is an error, not a kill");
expect(judge(null, ["a.test.tsx"]) === "killed", "a timeout after a named failure is a kill (a test did fail)");
expect(judge(0, []) === "survived", "status 0 is survived");
expect(judge(0, ["x"]) === "survived", "status 0 is never a kill");
expect(namedFailure(" FAIL  test/a.test.tsx > case")?.[1] === "test/a.test.tsx" && namedFailure("nothing failed here") === null, "a vitest FAIL line names the test file; no line, no name");
const here = dirname(fileURLToPath(import.meta.url));
for (const f of ["about-mutants.mjs", "podcasts-mutants.mjs", "attention-mutants.mjs"]) {
  const s = readFileSync(join(here, f), "utf8");
  expect(s.includes('from "./mutant-verdict.mjs"') && s.includes("judge(r.status") && !/const killed = r\.status !== 0;/.test(s), `${f} judges with mutant-verdict.mjs`);
}
if (bad) { console.log(`${bad} check(s) FAILED`); process.exit(1); }
console.log("all checks passed");
