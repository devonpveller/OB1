// rw-db-query-timeout round 7 (review 1: B1, B2): what a caller does when the database's COMMIT is held for longer than the client waits (reads keep answering).
// The held commit: `ALTER SYSTEM SET synchronous_standby_names = 'nobody'` (a COMMIT waits for a standby that does not exist; reads are unaffected), reloaded; undone after 15 s.
// Run in the deno image against ANY tree mounted at /app (the base f8883810, f7090728 and the tree under test), with the lab database as postgres:
//   docker run --rm --network <net> --cpus 2 --memory 2g -v <tree>/docker/workbench:/app:ro -v <ct>:/ct:ro -e DB_HOST=<db> -w /app denoland/deno:2.3.3 run --config /app/deno.json --allow-all /ct/query-timeout-held-commit.ts
// B1: the real pool, the real putNote (the shipped INSERT text), two notes (an old one and a new one). Prints the answer, the files and the rows.
// B2: the real pool and a real transaction that does what the seed does at its end (a listing row INSERT and a file), the COMMIT held; then the catch of the tree under
//     test: a tree that has settleFailedSeed (src/documents/seed.ts) runs it; an older tree is shown the catch it has (the file is taken out on any error).
//     NOT the whole seedFromIdea (it needs the full schema, the registry, a vault with git): the transaction is a stand-in, the pool, the COMMIT and the cut are real.
import { protectedPool } from "/app/src/db/pool_params.ts";
import { putNote } from "/app/src/util/note-put.ts";

const conn = { hostname: Deno.env.get("DB_HOST") ?? "localhost", port: 5432, database: "postgres", user: "postgres", password: "lab" };
const pool = protectedPool(conn, 8), admin = protectedPool(conn, 2);
// deno-lint-ignore no-explicit-any
const q = async (p: any, s: string, a: unknown[] = []) => { const c = await p.connect(); try { return (await c.queryObject(s, a)).rows; } finally { c.release(); } };
const HOLD_S = Number(Deno.env.get("HOLD_S") ?? "15"); // how long the COMMIT is held (v16 landing B1: 15 and 20 s end with a success on the tree with the write wait; over 25 s stays unknown)
const t0 = performance.now();
// the lab host is shared: print every stall of OUR event loop over 1 s, so that a slow answer is not mistaken for the pool's
let lastTick = performance.now(), maxLag = 0;
const lagTimer = setInterval(() => { const n = performance.now(), lag = n - lastTick - 100; lastTick = n; if (lag > 1000) console.log(`event loop stalled ${Math.round(lag)} ms at ${Math.round(n - t0)} ms`); maxLag = Math.max(maxLag, lag); }, 100);
const ms = () => `${Math.round(performance.now() - t0)} ms`;

await q(admin, `CREATE TABLE IF NOT EXISTS wiki_pages (slug text primary key, page_class text, title text, body text, tags jsonb, links jsonb, updated_at timestamptz)`);
await q(admin, `CREATE TABLE IF NOT EXISTS seed_listing (path text primary key, idea text)`);
await q(admin, `CREATE TABLE IF NOT EXISTS held_w (id int)`);
await q(admin, `CREATE TABLE IF NOT EXISTS settings_lab (k text primary key, v int)`);
// a function with the NAME of the settings writer (db/limits.ts WRITING_FUNCTIONS): a person's save is `SELECT public.user_setting_set(...)`, an autocommit statement
await q(admin, `CREATE OR REPLACE FUNCTION public.user_setting_set(a text, b int) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN INSERT INTO settings_lab VALUES (a, b) ON CONFLICT (k) DO UPDATE SET v = b; END $f$`);
await q(admin, `TRUNCATE wiki_pages, seed_listing, held_w, settings_lab`);
const src = await Deno.readTextFile("/app/src/repositories/notes.ts");
const INSERT = src.slice(src.indexOf("WITH who AS"), src.indexOf("`", src.indexOf("WITH who AS")));
const files = new Map<string, string>([["notes/a.md", "OLD text\n"]]);
await q(admin, `INSERT INTO wiki_pages VALUES ('notes/a','note','a','OLD text','[]','[]',now())`);
// deno-lint-ignore no-explicit-any
const deps: any = {
  exists: (r: string) => Promise.resolve(files.has(r)), read: (r: string) => Promise.resolve(files.get(r)!), write: (r: string, c: string) => { files.set(r, c); return Promise.resolve(); },
  del: (r: string) => { files.delete(r); return Promise.resolve(); }, commitPath: async () => {}, sha256: (s: string) => Promise.resolve(String(s.length)),
  ask: () => async () => (await q(pool, "SELECT false AS refused"))[0].refused, // a READ: answers during the hold
  syncRow: async (r: string, c: string, a: string) => { await q(pool, INSERT, [r.replace(/\.md$/, ""), r, c, "[]", "[]", a ?? ""]); },
};

await q(admin, `ALTER SYSTEM SET synchronous_standby_names = 'nobody'`); await q(admin, `SELECT pg_reload_conf()`); await new Promise((r) => setTimeout(r, 1000));
console.log(`COMMIT held for ${HOLD_S} s (reads answer)`);
setTimeout(async () => { await q(admin, `ALTER SYSTEM RESET synchronous_standby_names`); await q(admin, `SELECT pg_reload_conf()`); console.log(`hold over at ${ms()}`); }, HOLD_S * 1000);

// ---- B1
const b1 = ["notes/a.md", "content/notebooks/nb/new.md"].map((p) =>
  putNote(deps, p, "NEW text\n", null, { authorSub: "u" }).then((r) => `saved ${JSON.stringify(r)}`, (e) => `${e.status} "${e.message}"`).then((x) => console.log(`B1 ${p} -> ${x} after ${ms()}`)));

// ---- B3 an autocommit INSERT, B4 the settings save (a SELECT of a writing function)
// each: connect first (its time is printed: a slow lab host shows here, not as a slow statement), then the statement on that connection
const one = async (label: string, text: string, args: unknown[] = []) => {
  const c0 = performance.now();
  const c = await pool.connect();
  const s0 = performance.now();
  let r = "ok";
  try { await c.queryObject(text, args); } catch (e) { r = (e as Error).name; } finally { try { c.release(); } catch { /* cut */ } }
  console.log(`${label} -> ${r}: connect ${Math.round(s0 - c0)} ms, statement ${Math.round(performance.now() - s0)} ms, after ${ms()}`);
};
const b34 = [
  one("B3 autocommit INSERT", "INSERT INTO held_w VALUES (1)"),
  one("B4 settings save (SELECT user_setting_set)", "SELECT public.user_setting_set($1, $2)", ["research_depth", 43]),
];
// ---- B2
const seedFile = "documents/u/idea-doc.md";
const b2 = (async () => {
  const made: { path?: string } = {};
  const c = await pool.connect();
  let err: unknown = null;
  try {
    await c.queryObject("BEGIN");
    await c.queryObject("INSERT INTO seed_listing VALUES ($1, 'idea-1')", [seedFile]);
    files.set(seedFile, "# seeded\n"); made.path = seedFile; // the seed writes its file inside the transaction
    await c.queryObject("COMMIT");
  } catch (e) { err = e; } finally { try { c.release(); } catch { /* the cut connection */ } }
  console.log(`B2 the transaction ends with: ${err ? `${(err as Error).name}: ${String((err as Error).message).slice(0, 90)}` : "committed"} after ${ms()}`);
  let how = "";
  try {
    // deno-lint-ignore no-explicit-any
    const mod: any = await import("/app/src/documents/seed.ts").catch(() => null);
    if (err && mod?.settleFailedSeed) {
      how = "settleFailedSeed (this tree)";
      await mod.settleFailedSeed(err, made, "u", { del: (p: string) => { files.delete(p); return Promise.resolve(); }, commit: () => Promise.resolve() });
    } else if (err) {
      how = "the catch of this tree: the file is taken out on ANY error";
      if (made.path) files.delete(made.path);
    }
  } catch (e) { console.log(`B2 answer: ${(e as Error).name} ${(e as { status?: number }).status ?? ""} "${(e as Error).message}"`); }
  console.log(`B2 caught by ${how}`);
})();
await Promise.all([...b1, ...b34, b2]);
await new Promise((r) => setTimeout(r, 8000));
console.log("files:", JSON.stringify([...files]));
console.log("wiki rows:", JSON.stringify(await q(admin, "SELECT slug, body FROM wiki_pages ORDER BY 1")));
console.log("seed_listing rows:", JSON.stringify(await q(admin, "SELECT * FROM seed_listing")));
console.log("held_w rows:", JSON.stringify(await q(admin, "SELECT count(*)::int AS n FROM held_w")), "settings_lab:", JSON.stringify(await q(admin, "SELECT * FROM settings_lab")));
console.log(`max event-loop lag ${Math.round(maxLag)} ms`);
clearInterval(lagTimer);
Deno.exit(0);
