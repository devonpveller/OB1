// Mutation proofs for the Ctrl+K overlay (rwr-search): one mutant per guard or rule, each of which must turn test/search.test.tsx RED.
//   node scripts/search-mutants.mjs            (from docker/workbench-app; needs node_modules)
// Each mutant is a one-line text change to ONE source file; the file is put back byte for byte afterwards (also on a crash or Ctrl+C). The run
// prints "KILLED" (the suite failed, as it must) or "SURVIVED" (a guard with no test: exit 1). A mutant whose text is not found in the file is a
// failure of THIS list (the code moved), never a pass. Nothing here is part of the app's image build (the image's gate runs vitest, not this).
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const MUTANTS = [
  { id: "M1 a thought in any scope", only: "switching away drops the thought", file: "src/components/picker/model.ts", from: 'if (i.kind === "thought") return scope.kind === "library+mine";', to: "" },
  { id: "M2 thoughts asked for in every scope", only: "never ask for, show or count a thought", file: "src/components/picker/search.ts", from: 'const wantMine = sc.kind === "library+mine";', to: "const wantMine = true;" },
  { id: "M3 the lock is ignored for the default scope", only: "is the locked document", file: "src/shell/SearchOverlay.tsx", from: 'useState<PickerScope["kind"]>(doc ? "document" : "library")', to: 'useState<PickerScope["kind"]>("library")' },
  { id: "M4 Space ticks even before an arrow key (a space in the query is lost)", only: "a space typed before any arrow key", file: "src/components/picker/ItemPicker.tsx", from: "props.onOpen && arrowed.current && shown[at]", to: "props.onOpen && shown[at]" },
  { id: "M5 what the document holds is shown by default", only: "is hidden by default in one line", file: "src/components/picker/ItemPicker.tsx", from: "props.linkedHiddenByDefault ? {", to: "false ? {" },
  { id: "M6 the dialog stays open when a different person is on the page", only: "a different person on the page without a reload", file: "src/shell/SearchOverlay.tsx", from: "if (epoch !== born.current) close.current();", to: "" },
  { id: "M7 the scroll position is not given back", only: "over /documents", file: "src/shell/SearchOverlay.tsx", from: "if (m) { m.scrollTop = at.top; m.scrollLeft = at.left; }", to: "" },
  { id: "M8 a document in the tray is sent as a cite", only: "a document in the tray is named as not added", file: "src/shell/search-data.ts", from: "if (!isCitable(it)) { out.notAdded.push({ title: it.title, why: ONLY }); continue; }", to: "" },
  { id: "M9 the private words are 'private' not 'private to you'", only: "never ask for, show or count a thought", file: "src/shell/SearchOverlay.tsx", from: 'privateLabel="private to you"', to: 'privateLabel="private"' },
  { id: "M10 the fake returns a private-report claim to anyone", only: "matches the real search", file: "e2e/library-fake.mjs", from: "(!privateClaims.has(c.id) || privateClaims.get(c.id) === who?.sub)", to: "true" },
  { id: "M11 Esc does not give focus back", only: "over /documents", file: "src/shell/SearchOverlay.tsx", from: "before?.focus?.({ preventScroll: true });", to: "" },
  { id: "M12 Save for reading saves a thought or a document too", only: "Save for reading leaves a document", file: "src/shell/search-data.ts", from: "if (!isCitable(it)) { out.skipped++; continue; }", to: "" },
  { id: "M14 the fake's pending-refs accepts another person's private claim", only: "the fake matches the server on the call", file: "e2e/library-fake.mjs", from: "(privateClaims.has(body.claim_id) && privateClaims.get(body.claim_id) !== who.sub)", to: "false" },
  { id: "M15 Add all does not check the person before a request", only: "the fake matches the server on the call", file: "src/shell/search-data.ts", from: "    if (!alive()) { out.stopped = true; return out; }\n    const o: AddOutcome", to: "    const o: AddOutcome" },
  { id: "M13 Add all sends one request for the first only", only: "Add all puts every ticked source", file: "src/shell/search-data.ts", from: "for (const it of items) {\n    if (!isCitable(it)) { out.notAdded", to: "for (const it of items.slice(0, 1)) {\n    if (!isCitable(it)) { out.notAdded" },
];

let bad = 0;
const base = spawnSync("npx", ["vitest", "run", "test/search.test.tsx"], { encoding: "utf8", shell: true });
if (base.status !== 0) { console.log("the suite is not green before any mutation: stop"); process.exit(2); }
console.log("baseline: test/search.test.tsx green");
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
    const r = spawnSync("npx", ["vitest", "run", "test/search.test.tsx", "-t", JSON.stringify(m.only)], { encoding: "utf8", shell: true });
    const out = ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\x1b\[[0-9;]*m/g, "");
    const failed = /Tests\s+(\d+) failed/.exec(out);
    const names = [...new Set([...out.matchAll(/^ FAIL  test\/search\.test\.tsx > (.+)$/gm)].map((x) => x[1].slice(0, 110)))];
    if (r.status !== 0 && failed) console.log(`KILLED   ${m.id} (${failed[1]} test(s) failed: ${names.join(" | ")})`);
    else { console.log(`SURVIVED ${m.id}`); bad++; }
  } finally { restore(); }
}
console.log(bad ? `\n${bad} mutant(s) not killed` : `\nall ${MUTANTS.length} mutants killed`);
process.exit(bad ? 1 : 0);
