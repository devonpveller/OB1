// deno test --allow-read src/db/writing_functions_test.ts - rw-db-query-timeout (the longer client wait of a write): limits.ts WRITING_FUNCTIONS is a hand-kept list of the SQL functions that
// src/ calls as `SELECT [public.]fn(...)` and that WRITE (they commit by themselves like an INSERT, so the pool waits WRITE_ANSWER_MS for their answer). This test keeps it honest, as
// limit_tags_test.ts does for the limit tags: it reads the init SQL (docker/init-*.sql), finds every function whose body INSERTs / UPDATEs / DELETEs, or calls one that does (to a fixed
// point), and requires that every such function which src/ calls in a SELECT is on the list or on the short named EXCEPTIONS list below (with a reason). The other way too: every name on the
// list is defined in the init SQL and called by src/. The init files live beside the workbench folder (docker/): where they are not there (the gate image holds only the workbench) the test is ignored, as the slot tests of src/batch are.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { WRITING_FUNCTIONS } from "./limits.ts";

// Functions that write but are NOT listed, and why. Empty means: every writing function src/ calls in a SELECT is on the list.
const EXCEPTIONS: Record<string, string> = {};

const SRC = new URL("../", import.meta.url);
const DOCKER = new URL("../../../", import.meta.url);
const LF = String.fromCharCode(10);

async function walk(dir: URL, out: URL[] = []): Promise<URL[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) await walk(u, out);
    else if (e.name.endsWith(".ts") && !e.name.endsWith("_test.ts")) out.push(u);
  }
  return out;
}

async function initBodies(): Promise<Map<string, string[]>> {
  const bodies = new Map<string, string[]>();
  for await (const e of Deno.readDir(DOCKER)) {
    if (!/^init-.*[.]sql$/.test(e.name)) continue;
    const text = await Deno.readTextFile(new URL(e.name, DOCKER));
    const def = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public[.])?([a-z_][a-z0-9_]*)\s*[(]/gi;
    for (const m of text.matchAll(def)) {
      const end = text.indexOf("$$;", m.index! + m[0].length);
      const body = text.slice(m.index!, end > 0 ? end + 3 : m.index! + 6000);
      const name = m[1].toLowerCase();
      bodies.set(name, [...(bodies.get(name) ?? []), body]);
    }
  }
  return bodies;
}

const WRITES = /\b(?:INSERT\s+INTO|UPDATE\s+[a-z_.]+\s+SET|DELETE\s+FROM)\b/i;

function writingSet(bodies: Map<string, string[]>): Set<string> {
  const writing = new Set<string>();
  for (const [name, defs] of bodies) if (defs.some((d) => WRITES.test(d))) writing.add(name);
  // a function that calls a writing function writes (to a fixed point)
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, defs] of bodies) {
      if (writing.has(name)) continue;
      const callsWriter = defs.some((d) => [...writing].some((w) => new RegExp("(?:public[.])?" + w + "\\s*[(]", "i").test(d.slice(d.indexOf("$$") + 2))));
      if (callsWriter) { writing.add(name); changed = true; }
    }
  }
  return writing;
}

// the image gate holds only the workbench folder: there the test is ignored (as the slot tests of src/batch are); in the repo and in the labs docker/init-*.sql is beside it
const haveRepo = (() => { try { Deno.statSync(new URL("init-import-batch.sql", DOCKER)); return true; } catch { return false; } })();

Deno.test("WF1: every SQL function that src/ calls in a SELECT and that writes is on WRITING_FUNCTIONS (or named in EXCEPTIONS); every listed name exists and is called", { ignore: !haveRepo }, async () => {
  const bodies = await initBodies();
  assert(bodies.size > 0, "docker/init-*.sql defines no function");
  const writing = writingSet(bodies);
  const called = new Map<string, string>(); // name -> first file
  for (const f of await walk(SRC)) {
    const text = await Deno.readTextFile(f);
    for (const m of text.matchAll(/SELECT\s+(?:public[.])?([a-z_][a-z0-9_]*)\s*[(]/gi)) {
      const n = m[1].toLowerCase();
      if (bodies.has(n) && !called.has(n)) called.set(n, f.pathname.split("/src/")[1] ?? f.pathname);
    }
  }
  assert(called.size >= 10, `the scan found ${called.size} SQL functions called in a SELECT (expected at least 10): the scan itself is broken`);
  const listed = new Set<string>(WRITING_FUNCTIONS);
  const missing = [...called].filter(([n]) => writing.has(n) && !listed.has(n) && !(n in EXCEPTIONS)).map(([n, f]) => `${n} (called in ${f})`);
  assertEquals(missing, [], "SQL functions that write and are called by SELECT but are not in limits.ts WRITING_FUNCTIONS: add them (the pool waits WRITE_ANSWER_MS for their answer), or name them in EXCEPTIONS with a reason");
  for (const n of listed) {
    assert(bodies.has(n), `${n} is on WRITING_FUNCTIONS but no init-*.sql defines it`);
    assert(called.has(n), `${n} is on WRITING_FUNCTIONS but no file under src/ calls it in a SELECT: delete it from the list`);
    assert(writing.has(n), `${n} is on WRITING_FUNCTIONS but its body (and the functions it calls) writes nothing`);
  }
  for (const n of Object.keys(EXCEPTIONS)) assert(EXCEPTIONS[n].length >= 20 && writing.has(n), `EXCEPTIONS[${n}] needs a reason and must be a writing function`);
  void LF;
});
