// run-discover-focus-mutants.mjs - rwr-lib-discover-fid: apply ONE mutant of discover-focus-mutants.json to the working tree, run test/discover-focus-model.test.ts,
// restore the file, report; then the next. Foreground, one at a time; the originals are restored in a finally (and checked with git diff by the caller).
//   node e2e/run-discover-focus-mutants.mjs [FM1,FM3]
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const muts = JSON.parse(readFileSync(new URL(process.env.MUTANTS || "./discover-focus-mutants.json", import.meta.url), "utf8"));
const only = process.argv[2] ? process.argv[2].split(",") : null;
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
function vitest() {
  const r = spawnSync("npx", ["vitest", "run", ...(process.env.MUT_FILES || "test/discover-focus-model.test.ts test/discover.test.tsx").split(" "), "--maxWorkers=1", "--minWorkers=1", "-t", process.env.MUT_T || "\"focus|Focus|rwr-discover|edgeClassOf|eighbours|round 2\"", "--testTimeout", "6000"], { encoding: "utf8", shell: true, maxBuffer: 1 << 26 });
  return strip((r.stdout ?? "") + (r.stderr ?? ""));
}
const base = vitest();
const bm = /Tests\s+(?:(\d+) failed \| )?(\d+) passed/.exec(base);
console.log("baseline:", bm?.[0]);
if (!bm || bm[1]) { console.log("BASELINE RED"); process.exit(2); }
let survived = [];
for (const m of muts.filter((x) => !only || only.includes(x.name))) {
  const saved = new Map();
  let ok = true;
  try {
    for (const e of m.edits) {
      const raw = saved.has(e.file) ? readFileSync(e.file, "utf8") : (saved.set(e.file, readFileSync(e.file, "utf8")), saved.get(e.file));
      const text = raw.replace(/\r\n/g, "\n");
      const n = text.split(e.find).length - 1;
      if (n !== 1) { console.log(`BAD ${m.name}: occurs ${n} times in ${e.file}`); ok = false; break; }
      writeFileSync(e.file, text.replace(e.find, () => e.replace));
    }
    if (!ok) continue;
    const o = vitest();
    const s = /Tests\s+(\d+) failed/.exec(o);
    const names = [...new Set(o.split("\n").filter((l) => /^\s*×/.test(l)).map((l) => l.trim().slice(0, 140)))].slice(0, 2);
    if (s) console.log(`KILLED   ${m.name} (${m.what}) by ${s[1]}: ${names.join(" | ")}`);
    else { console.log(`SURVIVED ${m.name} (${m.what})`); survived.push(m.name); }
  } finally { for (const [f, t] of saved) writeFileSync(f, t); }
}
console.log("== survived:", survived.join(", ") || "none");
process.exit(survived.length ? 1 : 0);
