// rw-flag-once, the app's mutants: each breaks ONE line of the already-flagged handling, runs test/flag-buttons.test.tsx and demands that the
// NAMED test fails (a mutant counts as killed only when that test ran and failed). The file is restored after every mutant (finally).
//   node e2e/flag-once-app-mutants.mjs [A2]
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const C = "src/components/flag/FlagForCleanup.tsx", D = "src/components/flag/flag-data.ts";
const NEW_NOTE = "an earlier flag, a new reason AND a note";
const NO_NOTE = "an earlier flag, a new reason, no note";
const M = [
  { id: "A1", what: "the already-flagged branch removed (the success toast again)", file: C, from: "out.kind === \"flagged\" && out.already", to: "false", killer: NEW_NOTE },
  { id: "A2", what: "a typed note does not keep the form open (it is dropped)", file: C, from: "if (note.trim() !== \"\") { setAlready(ALREADY); return; }", to: "if (false) { setAlready(ALREADY); return; }", killer: NEW_NOTE },
  { id: "A3", what: "the short sentence is never used", file: C, from: "out.sameReason ? ALREADY_SHORT : ALREADY", to: "ALREADY", killer: NO_NOTE },
  { id: "A4", what: "the first flag's reason is not compared (always the same)", file: D, from: "sameReason: data.reason === reason", to: "sameReason: true", killer: NO_NOTE },
  { id: "A5", what: "the person is not shown as flagged after an already answer", file: C, from: "flagged.add(memo); setDone(true);\n      if (note.trim()", to: "flagged.add(memo);\n      if (note.trim()", killer: NEW_NOTE },
];
const only = process.argv[2];
let bad = 0;
for (const m of M) {
  if (only && m.id !== only) continue;
  const p = join(root, m.file);
  const orig = readFileSync(p, "utf8");
  if (!orig.includes(m.from)) { console.log(`${m.id}  NOT APPLIED: ${m.what}`); bad++; continue; }
  try {
    writeFileSync(p, orig.replace(m.from, () => m.to));
    const r = spawnSync("npx", ["vitest", "run", "test/flag-buttons.test.tsx", "-t", "\"rw-flag-once: an item that is already flagged\""], { cwd: root, encoding: "utf8", shell: true, timeout: 420000 });
    const out = (r.stdout ?? "") + (r.stderr ?? "");
    const plain = out.replace(/\x1b\[[0-9;]*m/g, "");
    const killed = plain.split("\n").some((l) => l.includes("×") && l.includes(m.killer));
    console.log(`${m.id}  ${killed ? "KILLED by" : "NOT killed by"} "${m.killer}"  (${m.what})`);
    if (!killed) bad++;
  } finally {
    writeFileSync(p, orig);
  }
}
console.log(bad ? `${bad} mutant(s) NOT killed` : "every mutant was killed by its named test");
process.exit(bad ? 1 : 0);
