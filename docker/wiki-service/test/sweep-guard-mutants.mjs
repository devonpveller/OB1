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
const NOTE = "            ...key, latest: true, outDir: dir,";
// id: [what, file, old text, new text]
export const MUTANTS = {
  M1: ["the guard removed (every clean-up goes through)", G, "  let v = verdict();", "  let v = { hold: false };"],
  M2: ["the guard on empty lists only (no limit on the number)", G, "if (!unlimited && count + spent > limit) return", "if (false) return"],
  M3: ["the guard on the limit only (an empty list is trusted)", G, '  if (basisEmpty) return { hold: true, why: "empty" };\n', ""],
  M4: ["the guard also holds back privacy withdrawals", H,
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n",
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n  if (gone.length > 50) return { checked: leaves.length, deleted: 0 }; // a guard on the withdrawals\n"],
  M5: ["the notice left out", G, "took = (await notify({ ...subj,", "took = (await (async () => true)({ ...subj,"],
  M6: ["the compile reporting ok (the held clean-ups are not in its failures)", W, "      ...heldMessages([sweepEntities.held, sweepNotebooks.held, sweepLeaves.held, standingHeld]),\n", ""],
  M7: ["one notice per compile (the held record does not remember it was told)", G, "notified: !!h[step]?.notified", "notified: false"],
  M8: ["a release that lets the whole set through (not bound to the names it carries)", G, "const released = alwaysHold ? [] : candidates.filter((n) => listed.has(n));", "const released = alwaysHold || !fresh ? [] : candidates;"],
  M9: ["a release that is never used up", G, "async finish(step) { await dropRelease(step); },", "async finish() {},"],
  M10: ["a release of another step lets this one through", G, "const rel = (await readJson(file(RELEASE_FILE)))[step];", "const rel = Object.values(await readJson(file(RELEASE_FILE)))[0];"],
  M11: ["the outbox drops a notice the database did not take", G, "if (took) { delete box[key]; changed = true; }", "if (true) { delete box[key]; changed = true; }"],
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
  M24: ["the notice counts as told whatever the answer (a refusal, the ledger file)", G, "})) === true; // only", "})) !== undefined; // only"],
  M25: ["the 24-hour count is not kept", G, "if (rest.length && !waive) await spend(step, rest.length);", ""],
  M26: ["released pages are counted as spent", G, "if (released.length) waive = true;", "if (released.length) { waive = true; await spend(step, released.length); }"],
  M27: ["no notice for many pages removed on proof", G, "if (!(count > maxPagesOf(maxPages))) return false;", "return false;"],
  M28: ["the held leaf step does not hand on what the pages cite", S, "return { kept: keptThoughts.size + keptSources.size, deleted, cites, proven: gate.proven,", "return { kept: keptThoughts.size + keptSources.size, deleted, proven: gate.proven,"],
  M29: ["the hubs' total counts folders that have no hub", S, "total: withHub.length,", "total: folders.length,"],
  M30: ["the notice shows the first incident's text", G, "latest: true, outDir: dir, error: n.error + late", "outDir: dir, error: n.error + late"],
  M31: ["the notice goes without the wiki folder", G, "latest: true, outDir: dir, error: n.error + late", "latest: true, error: n.error + late"],
  M32: ["a page whose source is only missing from the list is withdrawn (absence in the standing check)", W, "applyProof(raw, gone)", "applyProof(raw, new Set(missing))"],
  M33: ["the pages that name an unproven source are not held", W, "alwaysHold: true });", "alwaysHold: false });"],
  M34: ["the notebooks are read with a flat limit again", W, 'obFetchAll("threads?select=slug&status=eq.active&slug=not.is.null&order=slug.asc")', 'obFetch("GET", "threads?select=slug&status=eq.active&slug=not.is.null&limit=20000")'],
  M35: ["a stale release (older than 7 days) lets pages through", G, "&& now() - Date.parse(rel.at) < RELEASE_MAX_AGE_MS;", ";"],
  M36: ["thought leaves go through the guard (and are not removed)", S, "drop.filter((l) => !l.isSource || removeSet.has(", "drop.filter((l) => l.isSource && removeSet.has("],
  M37: ["a failed lookup does not leave the compile unfinished", W, "if (proofFailures) { waiting = Math.max(waiting, 1);", "if (false) { waiting = Math.max(waiting, 1);"],
  M38: ["malformed ids are asked", P, ".filter((i) => UUID.test(i));", ";"],
  M39: ["a malformed id in a page text counts as a source", H, "([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;", "([0-9a-fA-F-]{36})/g;"],
  M40: ["a page that names only thoughts waits for the guard", S, "|| n.thoughtOnly)", ")"],
  M41: ["a future entry counts in the 24-hour count", G, "e[0] <= t && ", ""],
  M42: ["a used release does not carry the later steps", G, "if (released.length) waive = true;", "if (released.length) waive = false;"],
  M43: ["a late notice does not say when its event was", G, "const late = now() - Date.parse(n.at) > LATE_MS ?", "const late = false ?"],
  M44: ["a hold that ended is still remembered as noticed", G, "if (step in h) { delete h[step]; try", "if (false) { delete h[step]; try"],
  M45: ["a compile does not start by delivering what waits", W, "  await sweepGuard.deliver().catch((e) => console.error(`[wiki-service] waiting notices: ${e?.message || e}`)); // what a refusal kept\n", ""],
  M46: ["the number removed on proof is the list, not what was withdrawn", W, "!e.hidden.length && out.has(e.slug)", "!e.hidden.length && true"],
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
