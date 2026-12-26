// rw-db-query-timeout (the longer client wait of a write, check 3): which statements in src/ that START WITH `WITH` does mayBeCommitting() send to the 25 s wait, and is each one a real write?
// A `WITH ... SELECT` that merely contains the word insert / update / delete / merge (a string literal, a comment, a column) would wait 25 s instead of 11.5 s. Lists every such statement
// with the keyword's context so that a person can judge it. Run: deno run --allow-read --config deno.json contract-test/with-write-scan.ts
import { mayBeCommitting } from "../src/db/limits.ts";

async function walk(dir: URL, out: URL[] = []): Promise<URL[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) await walk(u, out);
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) out.push(u);
  }
  return out;
}
const START = /^\s*(?:\/\*.*?\*\/\s*)?WITH\b/is;
const KW = /\b(INSERT|UPDATE|DELETE|MERGE)\b/gi;
let withs = 0, long = 0;
const lines: string[] = [];
for (const f of await walk(new URL("../src/", import.meta.url))) {
  const text = await Deno.readTextFile(f);
  for (const m of text.matchAll(/`([^`]*)`/g)) {
    const sql = m[1].replace(/\$\{[^}]*\}/g, "X");
    if (!START.test(sql)) continue;
    withs++;
    if (!mayBeCommitting(sql, false)) continue;
    long++;
    const line = text.slice(0, m.index).split("\n").length;
    const hits = [...sql.matchAll(KW)].map((k) => sql.slice(Math.max(0, k.index! - 25), k.index! + 30).replace(/\s+/g, " "));
    lines.push(`${f.pathname.split("/src/")[1]}:${line}  waits 25 s; keyword contexts: ${hits.join(" | ")}`);
  }
}
console.log(`${withs} statements start with WITH; ${long} of them wait for a write's answer:`);
for (const l of lines) console.log(l);
