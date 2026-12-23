// Runs the mutants of chat-used-mutants.json (rwr-chat-used-panel): each edits one file of src/, runs test/chat-used.test.tsx and must go RED.
//   node e2e/run-chat-used-mutants.mjs [id ...]      from OB1/docker/workbench-app. Exit 1 if any mutant stays green.
// Every file is put back after each mutant and again on exit; each vitest run has a hard time limit (a hang is a failure of the run, never a pass).
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const cfg = JSON.parse(readFileSync("e2e/chat-used-mutants.json", "utf8"));
const only = process.argv.slice(2);
const originals = new Map();
const restore = () => { for (const [f, t] of originals) writeFileSync(f, t); };
process.on("exit", restore);
process.on("SIGINT", () => { restore(); process.exit(130); });
let alive = 0;
for (const m of cfg.mutants) {
  if (only.length && !only.includes(m.id)) continue;
  const edits = [{ file: m.file, find: m.find, replace: m.replace }, ...(m.also || [])];
  let bad = false;
  for (const e of edits) {
    if (!originals.has(e.file)) originals.set(e.file, readFileSync(e.file, "utf8"));
    const parts = readFileSync(e.file, "utf8").split(e.find);
    if (parts.length !== 2) { console.log(`ERROR ${m.id}: the find text occurs ${parts.length - 1} times in ${e.file} (must be 1)`); bad = true; break; }
    writeFileSync(e.file, parts[0] + e.replace + parts[1]);
  }
  if (bad) { restore(); alive++; continue; }
  const r = spawnSync("npx", ["vitest", "run", "--maxWorkers=2", cfg.tests, "--testTimeout", "8000", "--bail", "1"], { encoding: "utf8", shell: true, timeout: 240000 });
  restore();
  const out = (r.stdout || "") + (r.stderr || "");
  const red = /Tests\s+.*\d+ failed/.test(out.replace(/\x1b\[[0-9;]*m/g, "")) || r.status === 1;
  const names = [...out.replace(/\x1b\[[0-9;]*m/g, "").matchAll(/^\s*(?:×|FAIL)\s+(.*)$/gm)].map((x) => x[1].slice(0, 110)).slice(0, 2);
  const timedOut = r.error && r.error.code === "ETIMEDOUT";
  if (timedOut) { console.log(`HUNG  ${m.id}: the run hit its time limit (not a pass)`); alive++; continue; }
  console.log(`${red ? "RED  " : "GREEN"} ${m.id}: ${m.why}${red ? " -> " + names.join(" | ") : " (SURVIVED)"}`);
  if (!red) alive++;
}
restore();
console.log(alive ? `${alive} mutant(s) survived or failed to run` : "all mutants killed");
process.exit(alive ? 1 : 0);
