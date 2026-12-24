// rw-upload-pool-reconnect: run the single-edit mutants of contract-test/upload-pool-mutants.json against the unit tests.
//   deno run -A contract-test/run-upload-pool-mutants.ts [--only u01,u05] [--deno-flags "--no-check"]      (run from docker/workbench)
// For each mutant: the edit(s) are applied to the real file (each `from` must match EXACTLY once, or the run stops: a stale mutant is an error), the listed tests run,
// the file is put back (also when the run is interrupted by an error here). KILLED = the tests went red; SURVIVED = they stayed green. The unmutated tree is run first
// and must be green. Exit 0 = every mutant killed.
const spec = JSON.parse(await Deno.readTextFile(new URL("./upload-pool-mutants.json", import.meta.url)));
const args = Deno.args;
const only = (args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : []) as string[];
const flags = (args.includes("--deno-flags") ? args[args.indexOf("--deno-flags") + 1] : "--no-check").split(" ").filter(Boolean);
const denoBin = Deno.env.get("DENO_BIN") ?? "deno";

async function run(files: string[]): Promise<{ ok: boolean; out: string }> {
  // a mutant that makes a test spin or wait for ever is ended after 150 s and counts as killed ("hung"): it must not hold the run
  const p = new Deno.Command(denoBin, { args: ["test", "--allow-all", ...flags, ...files], stdout: "piped", stderr: "piped", signal: AbortSignal.timeout(150_000) });
  try {
    const r = await p.output();
    return { ok: r.success, out: new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr) };
  } catch {
    return { ok: false, out: "HUNG: ended after 150 s" };
  }
}
const all = Object.values(spec.tests) as string[];
console.log("baseline: the unmutated tree");
const base = await run(all);
console.log(`  ${base.ok ? "green" : "RED (stop)"}  ${(base.out.match(/(\d+) passed[^\n]*/) ?? [""])[0]}`);
if (!base.ok) { console.log(base.out.slice(-3000)); Deno.exit(2); }
let survived = 0;
for (const m of spec.mutants as { id: string; what: string; file: string; edits: { from: string; to: string }[]; tests: string[] }[]) {
  if (only.length && !only.some((o) => m.id.startsWith(o))) continue;
  const orig = await Deno.readTextFile(m.file);
  let text = orig;
  for (const e of m.edits) {
    const n = text.split(e.from).length - 1;
    if (n !== 1) { console.log(`${m.id}: STALE (the edit matches ${n} times in ${m.file}): ${e.from.slice(0, 70)}`); Deno.exit(3); }
    text = text.replace(e.from, () => e.to);
  }
  await Deno.writeTextFile(m.file, text);
  let res: { ok: boolean; out: string };
  try { res = await run(m.tests.map((t) => spec.tests[t])); } finally { await Deno.writeTextFile(m.file, orig); }
  const reds = [...res.out.matchAll(/^(\S[^\n]*?) \.\.\. \S*FAILED/gm)].map((x) => x[1].replace(/\x1b\[[0-9;]*m/g, "").slice(0, 60));
  const verdict = res.ok ? "SURVIVED" : "killed";
  if (res.ok) survived++;
  console.log(`${verdict.padEnd(9)} ${m.id}  [${m.tests.join(",")}]  ${res.ok ? "" : (res.out.match(/(\d+) passed \| (\d+) failed/) ?? [""])[0] + "  e.g. " + (reds[0] ?? "(load/compile error)")}`);
}
console.log(survived ? `${survived} mutant(s) SURVIVED` : "every mutant killed");
Deno.exit(survived ? 1 : 0);
