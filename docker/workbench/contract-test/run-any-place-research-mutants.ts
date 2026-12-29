// The research service's mutants of rw-imports-any-place, against its offline tests (the ones marked "lab" run in run-any-place-tests.ps1 too).
//   deno run --allow-read --allow-write --allow-run --allow-env contract-test/run-any-place-research-mutants.ts
// Each is made in a COPY of the service's folder; this tree is never written. The unchanged copy must pass first. Exit 0 = every one is killed.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
type Row = { name: string; service?: string; file: string; from: string; to: string; offline?: string };
const src = fileURLToPath(new URL("../../../integrations/research-service/", import.meta.url));
const rows = (JSON.parse(await Deno.readTextFile(new URL("any-place-mutants.json", import.meta.url))) as Row[]).filter((r) => r.service === "research");
const dir = await Deno.makeTempDir({ prefix: "anyplace-rs-" });
async function copy(from: string, to: string) {
  await Deno.mkdir(to, { recursive: true });
  for await (const e of Deno.readDir(from)) {
    if (e.isDirectory && (e.name === "fixtures" || from !== src)) await copy(join(from, e.name), join(to, e.name));
    else if (e.isFile) await Deno.copyFile(join(from, e.name), join(to, e.name));
  }
}
const test = async (files: string) => {
  const o = await new Deno.Command(Deno.execPath(), { args: ["test", "--allow-net", "--allow-env", "--allow-read", ...files.split(" ")], cwd: dir, env: { NO_COLOR: "1" } }).output();
  const t = new TextDecoder().decode(o.stdout) + new TextDecoder().decode(o.stderr);
  return { ok: o.code === 0, sum: /(ok|FAILED) \| (\d+) passed \| (\d+) failed/.exec(t), failed: [...t.matchAll(/^(.{0,70}).*\.\.\. FAILED/gm)].map((m) => m[1]) };
};
let bad = 0;
try {
  await copy(src, dir);
  const base = await test("admission.test.ts viewer.test.ts");
  console.log(`${base.ok ? "PASS" : "FAIL"}  unchanged: ${base.sum?.[0]}`);
  if (!base.ok) Deno.exit(1);
  for (const r of rows) {
    const at = join(dir, r.file), was = await Deno.readTextFile(at), text = was.replaceAll("\r\n", "\n");
    if (text.split(r.from).length !== 2) { console.log(`FAIL  ${r.name} does not apply once to ${r.file}`); bad++; continue; }
    await Deno.writeTextFile(at, text.replace(r.from, () => r.to));
    const t = await test(r.offline!);
    // killed = a test failed; a mutant that does not compile has no count and proves nothing
    const killed = !!t.sum && Number(t.sum[3]) > 0;
    console.log(`${killed ? "PASS" : "FAIL"}  ${r.name}: ${t.sum?.[0] ?? "did not run"}${t.failed.length ? ` [${t.failed.join(" | ")}]` : ""}`);
    if (!killed) bad++;
    await Deno.writeTextFile(at, was);
  }
} finally { await Deno.remove(dir, { recursive: true }); }
console.log(bad ? `FAILED (${bad})` : `ALL KILLED (${rows.length})`);
Deno.exit(bad ? 1 : 0);
