// rw-db-query-timeout, test 1 D1: the note-save link lookup (repositories/notes.ts, the statement tagged `/*limit:scan*/`) under load, with and without its tag.
//   docker run ... -e N=100 -e CONC=4 [-e STRIP=1] deno run --allow-all /app/contract-test/query-timeout-note-links.ts
// The statement text is read from the shipped source file (so this is the statement as it ships), N links x the wiki_pages of the lab database are looked up CONC at a time
// through the REAL pool (src/db/pool.ts). STRIP=1 removes the tag: the statement then has the default 10 s and is cancelled by the server (57014) under load.
// Prints one JSON line per call {i, ms, ok, error}.
import { query } from "/app/src/db/pool.ts";

const N = Number(Deno.env.get("N") ?? "100"), CONC = Number(Deno.env.get("CONC") ?? "4"), STRIP = Deno.env.get("STRIP") === "1";
const src = await Deno.readTextFile("/app/src/repositories/notes.ts");
const i = src.indexOf("`/*limit:scan*/ SELECT t.raw, w.slug");
if (i < 0) throw new Error("the tagged note-save statement is not in notes.ts");
let sql = src.slice(i + 1, src.indexOf("`", i + 1));
if (STRIP) sql = sql.replace("/*limit:scan*/ ", "");
const esc = (s: string) => s.replace(/([\\%_])/g, "\\$1");
const raws = Array.from({ length: N }, (_, k) => `note-link-${k}`);
await Promise.all(Array.from({ length: CONC }, async (_, c) => {
  const t0 = performance.now();
  try {
    await query(sql, [raws, raws.map(esc)]);
    console.log(JSON.stringify({ i: c, ms: Math.round(performance.now() - t0), ok: true, error: "" }));
  } catch (e) {
    console.log(JSON.stringify({ i: c, ms: Math.round(performance.now() - t0), ok: false, error: String((e as Error).message ?? e).slice(0, 80) }));
  }
}));
Deno.exit(0);
