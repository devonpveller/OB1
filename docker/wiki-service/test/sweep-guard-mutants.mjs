// node docker/wiki-service/test/sweep-guard-mutants.mjs [id ...]
// rw-wiki-sweep-guard: each mutant is a copy of docker/wiki-service with ONE change; the sweep tests must go red on it.
// A mutant that survives (tests green) or whose text no longer matches is reported and the run ends non-zero.
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = join(HERE, "..");
const P = "lib/sweep-proof.mjs", G = "lib/sweep-guard.mjs", S = "lib/orphan-sweeps.mjs", W = "wiki-service.mjs", H = "lib/hidden-leaves.mjs", R = "lib/release.mjs", N = "../../recipes/_shared/compile-notify.mjs";
const HOLDING = "const holding = () => rest.length > 0 && (!!distrust || rest.length + spent > limit);";
const LIMIT = "Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)))";
// id: [what, file, old text, new text]
export const MUTANTS = {
  // the guard
  M1: ["the guard removed (every clean-up goes through)", G, HOLDING, "const holding = () => false;"],
  M2: ["the guard on empty lists only (no limit on the number)", G, HOLDING, "const holding = () => rest.length > 0 && !!distrust;"],
  M3: ["the guard on the number only (an empty list is trusted)", G, HOLDING, "const holding = () => rest.length + spent > limit;"],
  M4: ["the guard also holds back privacy withdrawals", H,
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n",
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n  if (gone.length > 50) return { checked: leaves.length, deleted: 0 }; // a guard on the withdrawals\n"],
  M5: ["the notice left out", G, "        s.notices.push(notice(`wiki clean-up held back", "        void (notice(`wiki clean-up held back"],
  M6: ["the compile reporting ok (the held clean-ups are not in its failures)", W, "      ...heldMessages([sweepEntities.held, sweepNotebooks.held, sweepLeaves.held, standingHeld]),\n", ""],
  M18: ["the cap is a floor (min becomes max)", G, LIMIT, "Math.max(FLOOR, Math.max(Math.floor(total * SHARE), maxPagesOf(maxPages)))"],
  M19: ["the cap is ignored (only the 10%)", G, "Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages))", "Math.floor(total * SHARE)"],
  M20: ["the floor of 50 is gone", G, "Math.max(FLOOR, Math.min(", "Math.max(0, Math.min("],
  M23: ["proven pages wait for the guard like the rest", G, "if (holding() && prove) {", "if (false) {"],
  M25: ["the 24-hour count is not kept", G, "if (rest.length) s.spent[step] = [...recent, [now(), rest.length]];", ""],
  M26: ["released pages are counted", G, "[now(), rest.length]", "[now(), rest.length + go.length]"],
  M41: ["a future entry counts in the 24-hour count", G, "at <= now() && ", ""],
  M60: ["what already went is not named (T10)", G, "${spent ? `, of which ${spent} were already used` : \"\"}", ""],
  // a hold and the command
  H1: ["a release works on an empty list", G, "const used = !distrust && (await", "const used = (await"],
  H2: ["a release lets everything of that compile through, not the names of the hold", G, "const free = new Set(used ? s.holds[step].names : []);", "const free = new Set(used ? candidates : []);"],
  H3: ["any id releases (the release is not bound to the hold)", G, ".split(/\\s+/).includes(hold.id)", ".length > 0"],
  H4: ["a hold is remembered after its release was used", G, "        if (!holding()) {\n", "        if (used) { remove = [...go, ...rest]; return; }\n        if (!holding()) {\n"],
  H5: ["a page that was listed again stays in the hold", G, "{ s.holds[key].names = still; return; }", "return;"],
  H6: ["growth is measured with the big limit on small kinds (T8)", G, "rest.length - still.length <= limit", "rest.length - still.length <= maxPagesOf(maxPages)"],
  H7: ["growth is never told", G, "still.length && rest.length - still.length <= limit", "still.length"],
  H8: ["one more page is a new hold (a notice per compile with drift)", G, "rest.length - still.length <= limit", "rest.length === still.length"],
  H9: ["a hold of which nothing is left goes on", G, "if (still.length && rest", "if (named.size && rest"],
  H10: ["a hold that ended is remembered", G, "          delete s.holds[key];\n", ""],
  H11: ["the empty-list hold does not end when the list is right", G, "        if (!distrust) delete s.holds[`${step}?`];\n", ""],
  H12: ["an empty list replaces the hold for a number", G, "const key = distrust ? `${step}?` : step;", "const key = step;"],
  H13: ["the id is a counter that starts again when the state is lost", G, "${randomBytes(3).toString(\"hex\")}", "${String(1e6 + unsaved.length).slice(1)}"],
  H14: ["the id is not in the subject", G, "subject: `${what} (${id})`", "subject: what"],
  H15: ["the command in the notice names no id", G, "${COMMAND} ${id} -", "${COMMAND} -"],
  H16: ["the notice of an empty list offers the command", G, "and there is no command to remove it", "or run ${COMMAND} ${id}"],
  H17: ["the command takes an id nobody holds", R, "h.id === id && ", ""],
  H18: ["the command takes the id of an empty-list hold", R, ' && !step.endsWith("?")', ""],
  H19: ["the command writes behind a cut-off line", R, "`\\n${id}\\n`", "`${id}\\n`"],
  H20: ["the command says 'noted' and does not note", R, "await appendFile(", "void ("],
  // the state and the notices
  M42: ["NO RECORD, NO DELETE broken: a failed write still deletes", G, "remove: ok ? remove : []", "remove"],
  S1: ["a failed read counts as an empty state", G, 'if (e?.code !== "ENOENT") throw e;', ""],
  S2: ["a damaged state stops everything", G, "    } catch { /* not a state */ }\n", "    } finally { /* not a state */ }\n"],
  S3: ["the blocked state is not told", G, "if (now() - stopped >= DAY_MS) {", "if (false) {"],
  S4: ["the blocked state is told in every compile", G, "if (now() - stopped >= DAY_MS) {", "if (true) {"],
  S5: ["the blocked state is told only once", G, "if (now() - stopped >= DAY_MS) {", "if (stopped < 0) {"],
  S6: ["the failures are not counted", G, "    failures++;\n", ""],
  S7: ["nothing to delete, a disk that refuses: counted as a clean-up left out", G, "(candidates.length ? decide : change)", "decide"],
  S8: ["the operations of the guard overlap", G, "const p = turn.then(() => fn(...a));", "const p = fn(...a);"],
  M24: ["a notice counts as shown whatever the answer", G, "!== true) break;", "=== undefined) break;"],
  M31: ["the notice goes without the wiki folder", G, ", outDir: dir })", " })"],
  S9: ["a refused notice is dropped", G, "if (shown.size) await change((s) => { s.notices = left(s.notices); });", "await change((s) => { s.notices = []; });"],
  S10: ["every waiting notice asks a door that is down", G, "!== true) break;", "!== true) continue;"],
  M27: ["no notice for many pages removed on proof", G, "if (s.removed?.n > maxPagesOf(maxPages)) s.notices", "if (false) s.notices"],
  S11: ["the removals of two compiles are added up", G, "if (s.removed && s.removed.run !== run) tellRemoved(s);", ""],
  S12: ["the steps of one compile are not added up", G, "n: (s.removed?.n || 0) + n", "n"],
  N1: ["'no such function' ends the asking", N, "    console.error(`[notify] contract sink refused", "    if (/PGRST202/.test(t)) return true;\n    console.error(`[notify] contract sink refused"],
  N2: ["any yes is a yes, whatever text the row shows (r2 test 1, D1)", N, "return (JSON.parse(t)?.error ?? null) === err;", "return true;"],
  // the sweeps, the proof, the wiring
  M12: ["the entity sweep ignores the guard's verdict", S, "for (const abs of drop.filter((a) => removeSet.has(relOf(a)))) {", "for (const abs of drop) {"],
  M13: ["the notebook sweep ignores the guard's verdict", S, "for (const slug of gate.remove) {", "for (const slug of drop) {"],
  M14: ["the leaf sweep ignores the guard's verdict", S, "of drop.filter((l) => !l.isSource || removeSet.has(`source/${l.id}`))) {", "of drop) {"],
  M15: ["only the entity list counts as empty (link lists ignored)", S, "distrust: kept.size === 0", "distrust: linkData.entities.length === 0"],
  M16: ["the planned manifest is written from an empty answer", W, "writePlannedManifest(sweepEntities.held && !sweepEntities.kept ? null : linkData)", "writePlannedManifest(linkData)"],
  M17: ["the setting is not read (the default always)", W, "maxPages: ENV.WIKI_SWEEP_MAX_PAGES,", "maxPages: undefined,"],
  M21: ["absence is proof: the controls are not checked", P, "if (!controls.every((c) => got.has(c))) { failed++; continue; }", ""],
  M22: ["absence is proof: no control rows needed", P, "if (!controls.length) continue;", ""],
  M28: ["the held leaf step does not hand on what the pages cite", S, "return { kept: keptThoughts.size + keptSources.size, deleted, cites, ...(gate.held", "return { kept: keptThoughts.size + keptSources.size, deleted, ...(gate.held"],
  M29: ["the hubs' total counts folders that have no hub", S, "total: withHub.length,", "total: folders.length,"],
  M32: ["a page whose source is only missing from the list is withdrawn (absence in the standing check)", W, "applyProof(raw, gone)", "applyProof(raw, new Set(missing))"],
  M33: ["the pages that name an unproven source are not held", W, "distrust: \"the database's list", "ignored: \"the database's list"],
  M34: ["the notebooks are read with a flat limit again", W, 'obFetchAll("threads?select=slug&status=eq.active&slug=not.is.null&order=slug.asc")', 'obFetch("GET", "threads?select=slug&status=eq.active&slug=not.is.null&limit=20000")'],
  M36: ["thought leaves go through the guard (and are not removed)", S, "drop.filter((l) => !l.isSource || removeSet.has(", "drop.filter((l) => l.isSource && removeSet.has("],
  M37: ["a failed lookup or write does not leave the compile unfinished", W, "if (proofFailures || sweepGuard.failed()) { waiting", "if (false) { waiting"],
  M38: ["malformed ids are asked", P, ".filter((i) => UUID.test(i));", ";"],
  M39: ["a malformed id in a page text counts as a source", H, "([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;", "([0-9a-fA-F-]{36})/g;"],
  M40: ["a page that names only thoughts waits for the guard", S, "|| n.thoughtOnly)", ")"],
  M45: ["a compile does not start by telling what waits", W, "  await sweepGuard.begin().catch(", "  void (() => {})("],
  M46: ["the standing check withdraws on proof without its record", W, "!(await sweepGuard.record(mine.length))", "false"],
  M47: ["a compile does not end by telling", W, "    await sweepGuard.tell().catch((e)", "    void ((e)"],
  M48: ["pages that had to stay are remembered as withdrawn (review 1, F1)", W, "        j.next = Object.fromEntries(Object.entries(j.next).filter(([k]) => !proofOnly.has(k)));\n", ""],
  M49: ["pages of hidden sources wait for the record too", W, "j.withdraw = j.withdraw.filter((s) => !proofOnly.has(s));", "j.withdraw = [];"],
};

const FILES = ["../../recipes/_shared/compile-notify.test.mjs", "lib/standing-check.test.mjs", "lib/sweep-guard.test.mjs", "lib/orphan-sweeps.test.mjs", "lib/sweep-proof.test.mjs"];
function run(dir) { // one file after the other: the first that goes red is enough
  let r;
  for (const f of FILES) if ((r = spawnSync(process.execPath, ["--test", f], { cwd: dir, encoding: "utf8", timeout: 300000 })).status !== 0) break;
  return r;
}
const want = process.argv.slice(2);
let killed = 0, n = 0, bad = 0;
for (const [id, [what, file, from, to]] of Object.entries(MUTANTS)) {
  if (want.length && !want.includes(id)) continue;
  n++;
  const tmp = mkdtempSync(join(tmpdir(), "sweep-mutant-"));
  const dir = join(tmp, "docker", "wiki-service");
  cpSync(SRC, dir, { recursive: true });
  cpSync(join(SRC, "../../recipes/_shared"), join(tmp, "recipes/_shared"), { recursive: true });
  const p = join(dir, file);
  const text = readFileSync(p, "utf8");
  if (text.split(from).length !== 2) { console.log(`NO MATCH  ${id} ${what}`); bad++; rmSync(tmp, { recursive: true, force: true }); continue; }
  writeFileSync(p, text.replace(from, () => to));
  const r = run(dir);
  const fails = (r.stdout.match(/^not ok .*/gm) || []);
  if (r.status !== 0 && fails.length) { killed++; console.log(`killed    ${id} ${what} <- ${fails[0].slice(0, 100)}`); }
  else { bad++; console.log(`SURVIVED  ${id} ${what} (exit ${r.status})`); }
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`MUTANTS: ${killed} of ${n} killed`);
process.exit(bad ? 1 : 0);
