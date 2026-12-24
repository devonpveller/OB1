// rw-wiki-compile-portions: the mutants. One change each, in a COPY of the tree; the named test must go red.
//   node catch-up-mutants.mjs              every unit mutant (the baseline runs first and must be green)
//   node catch-up-mutants.mjs make <id> <dir>   write the tree of one LAB mutant to <dir> (catch-up-lab.sh mutants uses it)
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OB1 = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const L = "docker/wiki-service/lib/";
const S = "docker/wiki-service/wiki-service.mjs";
const R = "recipes/_shared/";
const T = { catchUp: `${L}catch-up.test.mjs`, child: `${L}child-failure.test.mjs`, hidden: `${L}hidden-leaves.test.mjs`, rows: `${R}wiki-pages.held-and-old.test.mjs` };
const UNIT = [
  ["U1 progress not kept", `${L}catch-up.mjs`, "  return { mark: next, done: kept };", "  return { mark, done };", T.catchUp],
  ["U2 the newest first (the query)", `${L}catch-up.mjs`, "&order=updated_at.asc,id.asc", "&order=updated_at.desc,id.asc", T.catchUp],
  ["U3 the newest first (the portion)", `${L}catch-up.mjs`, "...due.map((r) => r.id)])]", "...due.map((r) => r.id).reverse()])]", T.catchUp],
  ["U4 an entity dropped at a portion's edge (the mark passes its time)", `${L}catch-up.mjs`, "updated_at=gte.${e(markIso", "updated_at=gt.${e(markIso", T.catchUp],
  ["U5 an entity dropped at a page's edge (equal times)", `${L}catch-up.mjs`, "or=(updated_at.gt.${e(after.updated_at)},and(updated_at.eq.${e(after.updated_at)},id.gt.${after.id}))", "updated_at=gt.${e(after.updated_at)}", T.catchUp],
  ["U6 the finished pages forgotten", `${L}catch-up.mjs`, "if (all[r.id] === r.updated_at && Date", "if (false && Date", T.catchUp],
  ["U7 no overlap with the present", `${L}catch-up.mjs`, "readAtMs - OVERLAP_MS", "readAtMs", T.catchUp],
  ["U8 a short page ends the list", `${L}catch-up.mjs`, "if (!rows.length) return out;\n    out.push(...rows);", "out.push(...rows);\n    if (rows.length < pageSize) return out;", T.catchUp],
  ["U9 a change during the run counts as done", `${L}catch-up.mjs`, "done[r.id] !== r.updated_at", "!done[r.id]", T.catchUp],
  ["U10 a portion counts though a page is on no record", `${L}catch-up.mjs`, "if (said > failed) return", "if (false) return", T.catchUp],
  ["U11 a portion counts though the rows could not be recorded", `${L}catch-up.mjs`, "if (/recording the unsynced rows for retry FAILED/.test(stderr)) return", "if (false) return", T.catchUp],
  ["U12 a portion counts though the model is down", `${L}catch-up.mjs`, "failed === ids.length) return", "false) return", T.catchUp],
  ["U13 the size ignores the time limit", `${L}catch-up.mjs`, "Math.min(targetMs, limitMs / 4)", "targetMs", T.catchUp],
  ["U14 the failed pages always from the first one", `${L}catch-up.mjs`, "const from = i < 0 ? 0 : i;", "const from = 0;", T.catchUp],
  ["U15 the reason from the start of stderr", `${L}child-failure.mjs`, ".slice(-STDERR_TAIL)", ".slice(0, STDERR_TAIL)", T.child],
  ["U16 the time limit not named", `${L}child-failure.mjs`, "else if (e?.killed)", "else if (false)", T.child],
  ["U17 a stopped compile reported as a database outage", `${L}outage-notify.mjs`, "if (failure && STOPPED.has(failure.kind))", "if (false)", T.child],
  ["U18 hidden sources withdrawn once per compile", S, "for (let n = 1; ; n++) {\n      await withdrawHidden();", "await withdrawHidden();\n    for (let n = 1; ; n++) {", T.hidden],
  ["U19 withheld rows stay on the record", `${R}wiki-pages.mjs`, "...heldSlugs, ...knownHeld]) if (same", "...heldSlugs]) if (same", T.rows],
  ["U20 withheld rows not counted", `${R}wiki-pages.mjs`, "heldSlugs.length + knownHeld.length", "heldSlugs.length", T.rows],
  ["U21 a saved row stays older than its file", `${R}wiki-pages.mjs`, "fs.statSync(abs).mtimeMs > ms)", "false)", T.rows],
  ["U22 a drifted row sent while its request may still run", `${R}wiki-pages.mjs`, "nextAt: Math.round(mtimeMs) + backoffMs(1)", "nextAt: 0", T.rows],
  ["U23 an old drift is not a fault", `${R}reconcile-wiki-pages.mjs`, "<= HEAL_MS)", "<= Infinity)", T.rows],
  ["U24 any number of rows is a small drift", `${R}reconcile-wiki-pages.mjs`, "young.length <= HEAL_MAX", "true", T.rows],
  ["U25 a person's note counts as healing", `${R}reconcile-wiki-pages.mjs`, "compileOwns(s) && !future", "!future", T.rows],
];
const LAB = {
  L1: ["progress not kept after a portion", S, "        ...markPatch(advance({ mark: st.last_compile_iso, done: st.done, rows, ids, readAtMs })),\n        urgent", "        urgent"],
  L2: ["a portion marked done before its rows landed", S, "        ms = await runPortion(ids, `portion ${n}`);", "        await save(markPatch(advance({ mark: st.last_compile_iso, done: st.done, rows, ids, readAtMs })));\n        ms = await runPortion(ids, `portion ${n}`);"],
  L3: ["a hanging page holds up the others", S, "const alone = ids.length === 1 && await ledgerFailed(ids[0]);", "const alone = false;"],
};

function tree(dir) {
  for (const p of ["docker/wiki-service", "recipes/_shared", "recipes/entity-wiki", "recipes/wiki-synthesis"]) cpSync(join(OB1, p), join(dir, p), { recursive: true });
}
function change(dir, file, from, to) {
  const p = join(dir, file);
  const s = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  if (s.split(from).length !== 2) throw new Error(`${file}: the text to change stands there ${s.split(from).length - 1} times: ${from.slice(0, 80)}`);
  writeFileSync(p, s.replace(from, () => to));
}
const runTest = (dir, t) => spawnSync(process.execPath, ["--test", "--test-timeout=60000", join(dir, t)], { encoding: "utf8", timeout: 120_000 });

if (process.argv[2] === "make") {
  const [, , , id, dir] = process.argv;
  mkdirSync(dir, { recursive: true });
  tree(dir);
  if (id !== "none") change(dir, ...LAB[id].slice(1));
  console.log(id === "none" ? "unchanged" : LAB[id][0]);
} else {
  const dir = mkdtempSync(join(tmpdir(), "wcp-mut-"));
  let bad = 0;
  try {
    tree(dir);
    for (const t of Object.values(T)) {
      const r = runTest(dir, t);
      if (r.status !== 0) { console.log(`BASELINE RED ${t}\n${r.stdout.slice(-1500)}`); process.exitCode = 2; bad++; }
    }
    if (!bad) {
      for (const [name, file, from, to, t] of UNIT) {
        const p = join(dir, file);
        const keep = readFileSync(p);
        change(dir, file, from, to);
        const r = runTest(dir, t);
        writeFileSync(p, keep);
        const named = (/^not ok \d+ - (.*)$/m.exec(r.stdout) || [])[1];
        const killed = r.status === 1 && !!named && !/SyntaxError|test timed out/.test(r.stdout);
        if (!killed) bad++;
        console.log(`${killed ? "killed  " : "SURVIVED"} ${name}${named ? ` <- ${named.slice(0, 90)}` : ""}`);
      }
      console.log(`MUTANTS: ${UNIT.length - bad} of ${UNIT.length} killed`);
      process.exitCode = bad ? 1 : 0;
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
