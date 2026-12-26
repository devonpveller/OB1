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
const P = "lib/sweep-proof.mjs", G = "lib/sweep-guard.mjs", S = "lib/orphan-sweeps.mjs", W = "wiki-service.mjs", H = "lib/hidden-leaves.mjs";
const MAP = "Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)))";
// id: [what, file, old text, new text]
export const MUTANTS = {
  M1: ["the guard removed (every clean-up goes through)", G, "let v = verdict();", "let v = { hold: false };"],
  M2: ["the guard on empty lists only (no limit on the number)", G, "if (count + spent > limit) return", "if (false) return"],
  M3: ["the guard on the limit only (an empty list is trusted)", G, '  if (basisEmpty) return { hold: true, why: "empty" };\n', ""],
  M4: ["the guard also holds back privacy withdrawals", H,
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n",
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n  if (gone.length > 50) return { checked: leaves.length, deleted: 0 }; // a guard on the withdrawals\n"],
  M5: ["the notice left out", G, "if ((await notify({ cls: \"structural\", subject: n.subject", "if ((await (async () => true)({ cls: \"structural\", subject: n.subject"],
  M6: ["the compile reporting ok (the held clean-ups are not in its failures)", W, "      ...heldMessages([sweepEntities.held, sweepNotebooks.held, sweepLeaves.held, standingHeld]),\n", ""],
  M8: ["a release that lets the whole set through (not bound to the names it carries)", G, "const released = candidates.filter((n) => listed.has(n));", "const released = listed.size ? candidates : [];"],
  M10: ["a release of another step lets this one through", G, "?.held?.[step];", "?.held ? Object.values(JSON.parse(await readFile(file(RELEASE_FILE), 'utf8')).held)[0] : null;"],
  M11: ["a hold that ended is still remembered", G, "} else delete s.held[step];", "}"],
  M12: ["the entity sweep ignores the guard's verdict", S, "for (const abs of drop.filter((a) => removeSet.has(relOf(a)))) {", "for (const abs of drop) {"],
  M13: ["the notebook sweep ignores the guard's verdict", S, "for (const slug of gate.remove) {", "for (const slug of drop) {"],
  M14: ["the leaf sweep ignores the guard's verdict", S, "of drop.filter((l) => !l.isSource || removeSet.has(`source/${l.id}`))) {", "of drop) {"],
  M15: ["the entity sweep's list is the empty-basis rule only on the entity list (link lists ignored)", S, "basisEmpty: kept.size === 0,", "basisEmpty: linkData.entities.length === 0,"],
  M16: ["the planned manifest is written from an empty answer", W, "writePlannedManifest(sweepEntities.held?.empty ? null : linkData)", "writePlannedManifest(linkData)"],
  M17: ["the setting is not read (the default always)", W, "maxPages: ENV.WIKI_SWEEP_MAX_PAGES,", "maxPages: undefined,"],
  M18: ["the cap is a floor (min becomes max)", G, MAP, "Math.max(FLOOR, Math.max(Math.floor(total * SHARE), maxPagesOf(maxPages)))"],
  M19: ["the cap is ignored (only the 10%)", G, "Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages))", "Math.floor(total * SHARE)"],
  M20: ["the floor of 50 is gone", G, "Math.max(FLOOR, Math.min(", "Math.max(0, Math.min("],
  M21: ["absence is proof: the controls are not checked", P, "if (!controls.every((c) => got.has(c))) { failed++; continue; }", ""],
  M22: ["absence is proof: no control rows needed", P, "if (!controls.length) continue;", ""],
  M23: ["proof ignored: proven pages wait for the guard like the rest", G, "proven = rest.filter((n) => p.has(n));", "proven = [];"],
  M24: ["the notice counts as told whatever the answer (a refusal, the ledger file)", G, "=== true) taken.set(key, n)", "!== undefined) taken.set(key, n)"],
  M25: ["the 24-hour count is not kept", G, "if (ordinary.length) s.spent[step] = [...spentIn(s, step), [now(), ordinary.length]];", ""],
  M26: ["released pages are counted as spent", G, "const ordinary = holding ? [] : rest;", "const ordinary = holding ? [] : [...rest, ...released];"],
  M27: ["no notice for many pages removed on proof", G, "if (r.n > maxPagesOf(maxPages)) s.pending", "if (false) s.pending"],
  M28: ["the held leaf step does not hand on what the pages cite", S, "return { kept: keptThoughts.size + keptSources.size, deleted, cites, ...(gate.held", "return { kept: keptThoughts.size + keptSources.size, deleted, ...(gate.held"],
  M29: ["the hubs' total counts folders that have no hub", S, "total: withHub.length,", "total: folders.length,"],
  M30: ["the notice shows the first incident's text", G, "latest: true, outDir: dir, error: n.error }", "outDir: dir, error: n.error }"],
  M31: ["the notice goes without the wiki folder", G, "latest: true, outDir: dir, error: n.error }", "latest: true, error: n.error }"],
  M32: ["a page whose source is only missing from the list is withdrawn (absence in the standing check)", W, "applyProof(raw, gone)", "applyProof(raw, new Set(missing))"],
  M33: ["the pages that name an unproven source are not held", W, "alwaysHold: true });", "alwaysHold: false });"],
  M34: ["the notebooks are read with a flat limit again", W, 'obFetchAll("threads?select=slug&status=eq.active&slug=not.is.null&order=slug.asc")', 'obFetch("GET", "threads?select=slug&status=eq.active&slug=not.is.null&limit=20000")'],
  M36: ["thought leaves go through the guard (and are not removed)", S, "drop.filter((l) => !l.isSource || removeSet.has(", "drop.filter((l) => l.isSource && removeSet.has("],
  M37: ["a failed lookup or write does not leave the compile unfinished", W, "if (proofFailures || sweepGuard.failed()) { waiting", "if (false) { waiting"],
  M38: ["malformed ids are asked", P, ".filter((i) => UUID.test(i));", ";"],
  M39: ["a malformed id in a page text counts as a source", H, "([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;", "([0-9a-fA-F-]{36})/g;"],
  M40: ["a page that names only thoughts waits for the guard", S, "|| n.thoughtOnly)", ")"],
  M41: ["a future entry counts in the 24-hour count", G, "e[0] <= now() && ", ""],
  M42: ["NO RECORD, NO DELETE broken: a failed write still deletes", G, "return { remove: [], released: false, held, failed: true };", "return { remove: [...released, ...proven, ...ordinary], released: false, held, failed: true };"],
  M44: ["a hold that cannot be written is not told directly", G, "if (holding) await direct(subject(label), text);", ""],
  M45: ["a compile does not start by telling what waits", W, "  await sweepGuard.tell().catch((e) => console.error(`[wiki-service] waiting notices: ${e?.message || e}`)); // what a refusal kept, and the removals of a compile that never ended\n", ""],
  M46: ["the standing check withdraws on proof without its record", W, "!(await sweepGuard.record(mine.length))", "false"],
  M47: ["a compile does not end by telling its own removals", W, "    await sweepGuard.tell({ final: true }).catch((e) => console.error(`[wiki-service] waiting notices: ${e?.message || e}`)); // this compile's removals are told, whatever happened in it\n", ""],
  M48: ["the records of the running compile are told at its start", G, "if (!final && k === run) continue;", ""],
  M49: ["a damaged entry stops the delivery", G, "if (isObj(v) && isStr(v.subject) && isStr(v.error) && isStr(v.at)) s.pending[k] = { ...v, slugs: names(v.slugs) };", "s.pending[k] = v;"],
  M50: ["two deliveries at once post twice", G, "return (flight ??= (async () => {", "return (flight = (async () => {"],
  M51: ["a release lifts the empty-list rule", G, "const verdict = () => judge({ count: rest.length, spent, total, basisEmpty, maxPages });", "const verdict = () => judge({ count: rest.length, spent, total, basisEmpty: basisEmpty && !released.length, maxPages });"],
  M52: ["told belongs to the step, not to what was told (review 1 D1)", G, "if (!said || said.why !== why || rest.filter((n) => !known.has(n)).length > limitOf(total, maxPages) || released.length) {", "if (!said) {"],
  M53: ["another reason is not told again", G, "said.why !== why || ", ""],
  M54: ["a hold grown by more than the limit is not told again", G, "rest.filter((n) => !known.has(n)).length > limitOf(total, maxPages) || ", ""],
  M55: ["a hold in the compile that used a release is not told", G, " || released.length) {", ") {"],
  M56: ["a release covers pages that were never told", G, "return new Set(names(e.slugs).filter((n) => mine.has(n)));", "return new Set(names(e.slugs));"],
  M57: ["a copy older than the newest notice releases", G, "e.told?.at !== told.at", "false"],
  M58: ["a release can be used twice (the told pages are not used up)", G, "had.told.slugs.filter((n) => !listed.has(n))", "had.told.slugs"],
  M59: ["what a delayed notice told is taken from the hold of the day it arrives", G, "slugs: n.slugs }; // what", "slugs: h.slugs }; // what"],
};

const FILES = ["lib/orphan-sweeps.test.mjs", "lib/sweep-guard.test.mjs", "lib/sweep-proof.test.mjs"];
function run(dir) {
  return spawnSync(process.execPath, ["--test", ...FILES], { cwd: dir, encoding: "utf8", timeout: 300000 });
}
const want = process.argv.slice(2);
let killed = 0, n = 0, bad = 0;
for (const [id, [what, file, from, to]] of Object.entries(MUTANTS)) {
  if (want.length && !want.includes(id)) continue;
  n++;
  const tmp = mkdtempSync(join(tmpdir(), "sweep-mutant-"));
  const dir = join(tmp, "wiki-service");
  cpSync(SRC, dir, { recursive: true });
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
