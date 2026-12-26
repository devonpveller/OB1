// deno test --allow-read src/db/writing_functions_test.ts - rw-db-query-timeout (the longer client wait of a write). limits.ts WRITING_FUNCTIONS is EVERY SQL function of docker/init*.sql
// that writes (a body that INSERTs / UPDATEs / DELETEs / MERGEs / TRUNCATEs, or calls such a function, to a fixed point; trigger functions aside), whether or not src/ calls it today, and
// the classifier (limits.ts mayBeCommitting) finds a call of any of them ANYWHERE in a statement. So a new CALL of an existing function needs no edit anywhere; only a NEW or changed SQL
// function does, and WF1 says which. WF1 reads docker/init*.sql, which is beside the workbench folder in the repo and in the labs but NOT in the gate image (build context: docker/workbench):
// there it is ignored. WF2 and WF3 need only src/ and run everywhere.
//
// Run WF1 (from OB1/docker): deno test --config workbench/deno.json --allow-read workbench/src/db/writing_functions_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { mayBeCommitting, WRITING_FUNCTIONS } from "./limits.ts";

const SRC = new URL("../", import.meta.url);
const DOCKER = new URL("../../../", import.meta.url);

async function walk(dir: URL, out: URL[] = []): Promise<URL[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) await walk(u, out);
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) out.push(u);
  }
  return out;
}

type Def = { name: string; body: string };

// every CREATE FUNCTION / PROCEDURE of one SQL file with its body (dollar-quoted with any tag, or a quoted string), comments removed; trigger functions are left out
export function functionsOf(sql: string): Def[] {
  const text = sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
  const head = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+(?:"?\w+"?\s*\.\s*)?"?(\w+)"?\s*\(/gi;
  const starts = [...text.matchAll(head)];
  const out: Def[] = [];
  for (const [i, m] of starts.entries()) {
    const part = text.slice(m.index!, starts[i + 1]?.index ?? text.length);
    const open = /\bAS\s+(\$\w*\$|')/i.exec(part);
    assert(open, `no body found for the SQL function ${m[1]}`);
    const from = open.index + open[0].length;
    const to = part.indexOf(open[1], from);
    assert(to > 0, `unterminated body of the SQL function ${m[1]}`);
    const around = part.slice(0, open.index) + part.slice(to + open[1].length).split(";")[0];
    if (/\bRETURNS\s+(?:event_)?trigger\b/i.test(around)) continue;
    out.push({ name: m[1].toLowerCase(), body: part.slice(from, to) });
  }
  return out;
}

const WRITES = /\b(?:INSERT\s+INTO|MERGE\s+INTO|DELETE\s+FROM|TRUNCATE|UPDATE\s+(?:ONLY\s+)?[\w."%]+(?:\s+(?:AS\s+)?\w+)?\s+SET)\b/i;

export function writingSet(defs: Def[]): string[] {
  const writing = new Set(defs.filter((d) => WRITES.test(d.body)).map((d) => d.name));
  for (let changed = true; changed;) {
    changed = false;
    for (const d of defs) {
      if (writing.has(d.name)) continue;
      if ([...writing].some((w) => new RegExp(`(?<![\\w$])"?${w}"?\\s*\\(`, "i").test(d.body))) {
        writing.add(d.name);
        changed = true;
      }
    }
  }
  return [...writing].sort();
}

async function initDefs(): Promise<Def[]> {
  const defs: Def[] = [];
  for await (const e of Deno.readDir(DOCKER)) {
    if (/^init.*[.]sql$/.test(e.name)) defs.push(...functionsOf(await Deno.readTextFile(new URL(e.name, DOCKER))));
  }
  return defs;
}

const haveRepo = (() => {
  try {
    Deno.statSync(new URL("init-import-batch.sql", DOCKER));
    return true;
  } catch {
    return false;
  }
})();

Deno.test("WF1: WRITING_FUNCTIONS is exactly the set of writing SQL functions of docker/init*.sql", { ignore: !haveRepo }, async () => {
  const derived = writingSet(await initDefs());
  assert(derived.length >= 40, `only ${derived.length} writing functions found: the derivation itself is broken`);
  const listed: string[] = [...WRITING_FUNCTIONS].sort();
  assertEquals(derived.filter((n) => !listed.includes(n)), [], "writing SQL functions missing from limits.ts WRITING_FUNCTIONS (a call of one would be cut at 11.5 s): add them");
  assertEquals(listed.filter((n) => !derived.includes(n)), [], "names on WRITING_FUNCTIONS that no init*.sql defines as writing: delete them");
});

Deno.test("WF2: a call of a listed function is found wherever it stands in the statement, with or without schema, quotes or comments", () => {
  for (const n of WRITING_FUNCTIONS) {
    for (
      const sql of [
        `SELECT ${n}($1)`, `SELECT * FROM public.${n}($1, $2)`, `SELECT x, public."${n}" ($1) FROM t`, `SELECT COALESCE(public.${n}($1), 0)`,
        `-- why\n/* a */ /* b */\nSELECT * FROM public.${n.toUpperCase()}($1)`, `WITH a AS (SELECT 1) SELECT * FROM a, public.${n}($1) f`,
      ]
    ) assert(mayBeCommitting(sql, false), `not found: ${sql}`);
    assert(!mayBeCommitting(`SELECT ${n}($1)`, true), "inside a transaction the COMMIT waits, not the statement");
  }
  assert(!mayBeCommitting("SELECT my_user_setting_set($1), user_setting_set_at FROM t", false), "another name that only contains a listed one");
});

Deno.test("WF3: no file of src/ uses the driver's createTransaction(): its commit() and rollback() pass by the pool, which would think the transaction still open", async () => {
  const hits: string[] = [];
  for (const f of await walk(SRC)) {
    if (/[.]createTransaction\s*\(/.test(await Deno.readTextFile(f))) hits.push(f.pathname.split("/src/")[1]);
  }
  assertEquals(hits, [], "use a statement BEGIN / COMMIT on the pooled client (contracts/db.ts withTx) instead");
});
