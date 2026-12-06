// Mutation proofs for the History tab's proposed changes (rwr-history-changes): one mutant per guard or rule, each of which must turn
// test/history-changes.test.tsx RED.
//   node scripts/history-changes-mutants.mjs            (from docker/workbench-app; needs node_modules)
// Each mutant is a one-line text change to ONE source file; the file is put back byte for byte afterwards (also on a crash or Ctrl+C). The run
// prints "KILLED" (the suite failed, as it must) or "SURVIVED" (a guard with no test: exit 1). A mutant whose text is not found in the file is a
// failure of THIS list (the code moved), never a pass. Nothing here is part of the app's image build.
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const D = "src/screens/document-editor/";
const MUTANTS = [
  { id: "M1 merged and discarded changes are asked for too", only: "three open changes", file: D + "changes-data.ts", from: "&state=open&limit=${OPEN_LIMIT}", to: "&state=all&limit=${OPEN_LIMIT}" },
  { id: "M2 the re-checked flag is shown on every row", only: "written against an older version", file: D + "HistoryTab.tsx", from: "{c.recheck != null && <span", to: "{<span" },
  { id: "M3 the re-checked flag is never shown", only: "written against an older version", file: D + "HistoryTab.tsx", from: "{c.recheck != null && <span", to: "{false && <span" },
  { id: "M4 the Review link counts from the newest", only: "the link goes to", file: D + "changes-data.ts", from: "n: list.length - i,", to: "n: i + 1," },
  { id: "M5 a 404 (not the caller's document) is an error, not 'no changes'", only: "two identities", file: D + "changes-data.ts", from: 'if (problem(e, "") === NOT_FOUND) return [];', to: "" },
  { id: "M6 a count that disagrees with the list is shown anyway", only: "count and list disagree", file: D + "changes-data.ts", from: 'if (list.length !== data.counts.open) throw new Error("count and list disagree");', to: "" },
  { id: "M7 another person starts with the last person's list", only: "starts from nothing", file: D + "changes-data.ts", from: 'setSt({ s: "loading", rows: [] }); // another person or document starts from nothing', to: "" },
  { id: "M8 the changes are not read again after a restore", only: "flags are read again", file: D + "HistoryTab.tsx", from: "void reloadChanges?.(); // the document moved on", to: "// the document moved on" },
  { id: "M9 a failed first read shows as 'no changes'", only: "request fails", file: D + "changes-data.ts", from: '(r.s === "ready" ? r : { s: "failed", rows: [] })', to: '(r.s === "ready" ? r : { s: "ready", rows: [] })' },
  { id: "M10 no number on the tab", only: "three open changes", file: D + "DocEditor.tsx", from: "history: changes.count }}", to: "}}" },
  { id: "M11 the fake lists another person's changes", only: "two identities", file: "e2e/changes-fake.mjs", from: "r.owner === who.sub && (rel == null", to: "(rel == null" },
  { id: "M12 a failed read is an empty list in the tab", only: "request fails", file: D + "HistoryTab.tsx", from: '{changes.s === "failed" && (', to: "{false && (" },
  { id: "M13 the re-read effect clears a restore failure's message", file: D + "HistoryTab.tsx", only: "Case 9", from: "if (!again) { setErr(\"\"); setNote(\"\"); }", to: "setErr(\"\"); setNote(\"\");" },
  { id: "M14 no toast on a late restore answer", only: "Case 9", file: D + "HistoryTab.tsx", from: "if (e === LATE || (e instanceof Error && e.message === \"late\")) toastRef.current(", to: "if (false) toastRef.current(" },
  { id: "M15 the toast is shown for a snapshot too", only: "Cases 10-12", file: D + "HistoryTab.tsx", from: "if (preview && (e === LATE", to: "if ((e === LATE" },
  { id: "M16 the late toast is not gated by the person", only: "Cases 10-12", file: D + "HistoryTab.tsx", from: "if (same) toastRef.current(", to: "if (true) toastRef.current(" },
  { id: "M17 the late adopt is not gated by the person", only: "Cases 10-12", file: D + "HistoryTab.tsx", from: "try { if ((await ifSamePerson(() => true)).ran) await adopt(); }", to: "try { await adopt(); }" },
  { id: "M18 Cancel keeps a refused restore's message", only: "Cases 10-12", file: D + "HistoryTab.tsx", from: 'setErr(""); setNote(""); // a refused restore', to: "// a refused restore" },
  { id: "M19 an older read overwrites a newer one", only: "an older read never overwrites", file: D + "changes-data.ts", from: "if (alive.current && mine === gen.current) setSt({ s: \"ready\", rows });", to: "if (alive.current) setSt({ s: \"ready\", rows });" },
];

let bad = 0;
const base = spawnSync("npx", ["vitest", "run", "test/history-changes.test.tsx"], { encoding: "utf8", shell: true });
if (base.status !== 0) { console.log("the suite is not green before any mutation: stop"); process.exit(2); }
console.log("baseline: test/history-changes.test.tsx green");
for (const m of MUTANTS) {
  if (process.env.MUTANT && !m.id.startsWith(process.env.MUTANT + " ")) continue; // MUTANT=M12 runs one
  const orig = readFileSync(m.file, "utf8");
  const crlf = orig.includes("\r\n");
  const from = crlf ? m.from.replace(/\n/g, "\r\n") : m.from;
  const to = crlf ? m.to.replace(/\n/g, "\r\n") : m.to;
  if (!orig.includes(from)) { console.log(`BROKEN   ${m.id}: the text is not in ${m.file}`); bad++; continue; }
  const restore = () => writeFileSync(m.file, orig);
  process.once("SIGINT", () => { restore(); process.exit(130); });
  try {
    writeFileSync(m.file, orig.replace(from, to));
    // only the test(s) that own this guard are run (a pattern on the test's name), so a run is seconds, not minutes
    const r = spawnSync("npx", ["vitest", "run", /^Case 9|^Cases 10/.test(m.only) ? "test/history.test.tsx" : "test/history-changes.test.tsx", "-t", JSON.stringify(m.only)], { encoding: "utf8", shell: true });
    const out = ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\x1b\[[0-9;]*m/g, "");
    const failed = /Tests\s+(\d+) failed/.exec(out);
    const names = [...new Set([...out.matchAll(/^ FAIL  test\/history(?:-changes)?\.test\.tsx > (.+)$/gm)].map((x) => x[1].slice(0, 110)))];
    if (r.status !== 0 && failed) console.log(`KILLED   ${m.id} (${failed[1]} test(s) failed: ${names.join(" | ")})`);
    else { console.log(`SURVIVED ${m.id}`); bad++; }
  } finally { restore(); }
}
console.log(bad ? `\n${bad} mutant(s) not killed` : `\nall ${MUTANTS.length} mutants killed`);
process.exit(bad ? 1 : 0);
