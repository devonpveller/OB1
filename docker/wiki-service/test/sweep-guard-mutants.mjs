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
const G = "lib/sweep-guard.mjs", S = "lib/orphan-sweeps.mjs", W = "wiki-service.mjs", H = "lib/hidden-leaves.mjs";
// id: [what, file, old text, new text]
export const MUTANTS = {
  M1: ["the guard removed (every clean-up goes through)", G, "      const v = judge({ count, total, basisEmpty, maxPages });\n      if (!v.hold)", "      const v = { hold: false };\n      if (!v.hold)"],
  M2: ["the guard on empty lists only (no limit on the number)", G, 'if (count > limit) return { hold: true, why: "many", limit };', "if (false) return { hold: true, why: \"many\", limit };"],
  M3: ["the guard on the limit only (an empty list is trusted)", G, '  if (basisEmpty) return { hold: true, why: "empty" };\n', ""],
  M4: ["the guard also holds back privacy withdrawals", H,
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n",
    "  const gone = leaves.filter((l) => hidden.has(l.id.toLowerCase()));\n  if (gone.length > 50) return { checked: leaves.length, deleted: 0 }; // a guard on the withdrawals\n"],
  M5: ["the notice left out", G, "          await notify({", "          await (async () => {})({"],
  M6: ["the compile reporting ok (the held clean-ups are not in its failures)", W, "      ...heldMessages([sweepEntities.held, sweepNotebooks.held, sweepLeaves.held]),\n", ""],
  M7: ["one notice per compile (the held record does not remember it was told)", G, "notified: !!was?.notified", "notified: false"],
  M8: ["a release not bound to the clean-up (any release for the step lets it through)", G, "if (rel && rel.fingerprint === fingerprint)", "if (rel)"],
  M9: ["a release that is never used up", G, "async finish(step, label) { await clear(step, label); },", "async finish() {},"],
  M10: ["a release of another step lets this one through", G, "const rel = (await readJson(releaseFile))[step];", "const rel = Object.values(await readJson(releaseFile))[0];"],
  M11: ["the hold's end is not forgotten (the next hold is not noticed)", G, "try { forget({ cls: \"structural\", subject: subject(was.label || label) }); } catch { /* best effort */ }", ""],
  M12: ["the entity sweep skips the guard", S, "  if (!gate.allow) return { kept: kept.size, deleted: 0, held: gate.held };\n", ""],
  M13: ["the notebook sweep skips the guard", S, "  if (!gate.allow) return { kept: active.size, deleted: retired, held: gate.held };\n", ""],
  M14: ["the leaf sweep skips the guard", S, "  if (!gate.allow) return { kept: keptThoughts.size + keptSources.size, deleted: 0, cites, held: gate.held };\n", ""],
  M15: ["the entity sweep's list is the empty-basis rule only on the entity list (link lists ignored)", S, "basisEmpty: kept.size === 0,", "basisEmpty: linkData.entities.length === 0,"],
  M16: ["the planned manifest is written from an empty answer", W, "writePlannedManifest(sweepEntities.held?.empty ? null : linkData)", "writePlannedManifest(linkData)"],
  M17: ["the setting is not read (the default always)", W, "maxPages: ENV.WIKI_SWEEP_MAX_PAGES,", "maxPages: undefined,"],
  M18: ["the cap is a floor (min becomes max)", G, "Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)))", "Math.max(FLOOR, Math.max(Math.floor(total * SHARE), maxPagesOf(maxPages)))"],
  M19: ["the cap is ignored (only the 10%)", G, "Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages))", "Math.floor(total * SHARE)"],
  M20: ["the floor of 50 is gone", G, "Math.max(FLOOR, Math.min(", "Math.max(0, Math.min("],
};

function run(dir) {
  return spawnSync(process.execPath, ["--test", "lib/orphan-sweeps.test.mjs", "lib/sweep-guard.test.mjs"], { cwd: dir, encoding: "utf8", timeout: 120000 });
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
