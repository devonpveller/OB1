// deno test --allow-read src/contracts/topics_writers_test.ts - rw-discover-follow-r2: the structural guard behind the shared topics list's
// clear-on-change rule (topics_cache.ts). Every workbench route handler that calls a lifecycle WRITER (suppress, sever, erase, restore, lift,
// the cleanup doors' severFor / eraseFor / processAll / liftFor) must clear the shared list once the write SETTLED, on the error path too
// (rw-topics-pool-bound: a COMMIT that landed while the client saw an error): the handler must wrap the write in topicsWrite( . A bare
// topicsChanged() after the await runs on success only, so it no longer counts, and no source file outside topics_cache.ts may call it.
// A new writer added without it leaves a hidden source listed until the bound (the list's backstop, 5 minutes by default). No database: it reads the source text. The DB lab's cases (library_integration_test.ts) show the
// behaviour of the call sites that exist; this one fails for a writer that is added later, or one that loses its call.
import { assert, assertEquals } from "jsr:@std/assert@1";

// a lifecycle writer call: the module aliases the route files use for contracts/repo/lifecycle.ts, repo/cleanup.ts and
// repositories/sources.ts (restore), by their function names
const WRITER = /\b(?:lc|lifecycle|cl|repo)\.(suppress|sever|severFor|erase|eraseFor|processAll|liftFor|liftTombstoneAs|restore)\(/g;
// the start of a route handler: contracts/routes use op(app, createRoute({...}), async (c) => {...}); the legacy routers use
// <router>.<verb>("/path", handler)
const HANDLER_START = /^[ \t]*(?:op\(app,|[A-Za-z_]+\.(?:get|post|put|patch|delete)\()/gm;
const CLEARS = /\btopicsWrite\(/;
// a clear that runs on success only (a bare call after the await): refused anywhere outside topics_cache.ts
const BARE = /\b(?:topicsChanged|afterTopicsChange)\(/;

/** the writer calls in `text` whose route handler does not clear the shared topics list: "file: writer (line N)" */
export function unclearedWriters(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    const starts = [...text.matchAll(HANDLER_START)].map((m) => m.index!);
    const handlerOf = (at: number) => {
      let from = 0, to = text.length;
      for (const s of starts) { if (s <= at) from = s; else { to = s; break; } }
      return text.slice(from, to);
    };
    for (const m of text.matchAll(WRITER)) {
      if (!CLEARS.test(handlerOf(m.index!))) out.push(`${name}: ${m[1]} (line ${text.slice(0, m.index!).split("\n").length})`);
    }
  }
  return out;
}

const ROOT = new URL("../", import.meta.url); // src/
async function walk(dir: URL, acc: URL[] = []): Promise<URL[]> {
  for await (const e of Deno.readDir(dir)) {
    const u = new URL(e.name + (e.isDirectory ? "/" : ""), dir);
    if (e.isDirectory) await walk(u, acc);
    else if (e.name.endsWith(".ts") && !/_test\.ts$/.test(e.name)) acc.push(u);
  }
  return acc;
}

Deno.test("topics writers: every route handler that calls a lifecycle writer clears the shared topics list", async () => {
  const files: Record<string, string> = {};
  for (const u of await walk(ROOT)) {
    const rel = u.pathname.slice(ROOT.pathname.length);
    if (!/(^|\/)routes\//.test(rel)) continue; // the writers are reached from route handlers
    files[rel] = (await Deno.readTextFile(u)).replace(/\r\n/g, "\n");
  }
  // the three route files that hold the writers today must be among those scanned (a rename must not turn this test into a no-op)
  for (const must of ["contracts/routes/lifecycle.ts", "contracts/routes/cleanup.ts", "routes/sources.ts"]) assert(must in files, `${must} was scanned`);
  let writers = 0;
  for (const t of Object.values(files)) writers += [...t.matchAll(WRITER)].length;
  assert(writers >= 12, `the scan sees the writers that exist (${writers})`);
  assertEquals(unclearedWriters(files), []);
});

Deno.test("topics writers: the checker goes red on a planted writer without the clear (and stays green with it)", () => {
  const bare = `
op(app, createRoute({ method: "post", path: "/sources/{id}/hide-more" }), async (c) => {
  try {
    return send(c, X, await lc.suppress(deps.db, id, "r", null));
  } catch (e) { return fail(c, e); }
});
`;
  assertEquals(unclearedWriters({ "contracts/routes/planted.ts": bare }).length, 1);
  assertEquals(unclearedWriters({ "contracts/routes/planted.ts": bare.replace("await lc.suppress(", "await topicsWrite(lc.suppress(").replace("null))", "null)))") }), []);
  // a legacy-router handler
  const legacy = `
sources.post("/:id/restore2", async (c) => {
  const res = await repo.restore(c.req.param("id"), "x", null);
  return c.json(res);
});
`;
  assertEquals(unclearedWriters({ "routes/planted.ts": legacy }).length, 1);
  assertEquals(unclearedWriters({ "routes/planted.ts": legacy.replace("  return c.json", "  await topicsWrite(Promise.resolve());\n  return c.json") }), []);
  // the clear belongs to the SAME handler: one in a neighbour does not cover a bare writer
  assertEquals(unclearedWriters({ "routes/planted.ts": legacy + `\nsources.post("/:id/other", async (c) => {\n  await topicsWrite(Promise.resolve());\n  return c.json({});\n});\n` }).length, 1);
});

// a bare clear after the await is a success-only clear: it must not come back at any site (or anywhere new)
export function bareClears(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [name, text] of Object.entries(files)) {
    if (name.endsWith("logic/topics_cache.ts")) continue; // the helper itself
    for (const m of text.matchAll(new RegExp(BARE.source, "g"))) out.push(`${name}: ${m[0]} (line ${text.slice(0, m.index!).split("\n").length})`);
  }
  return out;
}
Deno.test("topics writers (error path): no source file calls topicsChanged() or afterTopicsChange() on its own - every site clears through topicsWrite()", async () => {
  const files: Record<string, string> = {};
  for (const u of await walk(ROOT)) files[u.pathname.slice(ROOT.pathname.length)] = (await Deno.readTextFile(u)).replace(/\r\n/g, "\n");
  // each site family holds its clears: lifecycle, cleanup (contract routes), sources (legacy routes), notes (a deleted wiki page)
  const need: [string, number][] = [["contracts/routes/lifecycle.ts", 7], ["contracts/routes/cleanup.ts", 4], ["routes/sources.ts", 2], ["repositories/notes.ts", 1]];
  for (const [f, n] of need) {
    assert(f in files, `${f} was scanned`);
    assertEquals([...files[f].matchAll(/\btopicsWrite\(/g)].length, n, `${f}: the clears through topicsWrite(`);
  }
  assertEquals(bareClears(files), []);
});

Deno.test("topics writers (error path): the checker goes red on a bare clear, and on a writer whose handler clears only the old way", () => {
  assertEquals(bareClears({ "routes/x.ts": "const r = await w();\ntopicsChanged();\nreturn r;" }).length, 1);
  assertEquals(bareClears({ "routes/x.ts": "return send(c, X, afterTopicsChange(await w()));" }).length, 1);
  assertEquals(bareClears({ "routes/x.ts": "return send(c, X, await topicsWrite(w()));" }), []);
  const old = `\nop(app, createRoute({ method: "post", path: "/sources/{id}/hide-more" }), async (c) => {\n  return send(c, X, afterTopicsChange(await lc.suppress(deps.db, id, "r", null)));\n});\n`;
  assertEquals(unclearedWriters({ "contracts/routes/planted.ts": old }).length, 1);
});
