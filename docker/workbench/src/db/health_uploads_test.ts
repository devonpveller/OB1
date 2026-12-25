// deno test --allow-env --allow-read --allow-net src/db/health_uploads_test.ts - rw-upload-pool-reconnect: /health says when the upload store cannot reach the database.
// The REAL health route over the real pool and the real upload store worker, against a small fake Postgres: `uploads` is true while the database answers, false while it
// refuses (and `db` with it), and it never changes the other fields or the status (the compose healthcheck reads `db` and the status; a 200 stays a 200).
import { assert, assertEquals } from "jsr:@std/assert@1";
import { fakePg } from "../util/fake_pg.ts";

const opts = { sanitizeOps: false, sanitizeResources: false };
const db = fakePg();
Deno.env.set("DB_HOST", "127.0.0.1");
Deno.env.set("DB_PORT", String(db.s.port));
Deno.env.set("DB_NAME", "x");
Deno.env.set("DB_USER", "x");
Deno.env.set("DB_PASSWORD", "s3cr3t-pw");
Deno.env.set("OPEN_BRAIN_URL", "http://127.0.0.1:1"); // the REST door refuses at once
const { health } = await import("../routes/health.ts");
const store = await import("../util/upload_store.ts");
const { pool } = await import("./pool.ts");

const get = async () => {
  const t = performance.now();
  const r = await health.request("/");
  return { status: r.status, body: await r.json() as Record<string, unknown>, ms: performance.now() - t };
};
const until = async (ms: number, f: () => Promise<boolean>) => { const t = performance.now(); while (performance.now() - t < ms) { if (await f()) return true; await new Promise((r) => setTimeout(r, 100)); } return false; };
store.storeLimits.askEveryMs = 50; // the question is asked at most this often; production 10 s

Deno.test({ name: "H1: /health carries `uploads`: null the first time (not known yet), then true while the database answers; the other fields are untouched", ...opts, fn: async () => {
  db.s.cutNew = false;
  const first = await get();
  assertEquals(first.status, 200);
  assertEquals(first.body.uploads, null, "nobody has had an answer yet: unknown, the call did not wait for one");
  assertEquals(first.body.db, true);
  assertEquals(first.body.ok, true);
  assertEquals(first.body.service, "openbrain-workbench");
  assert("rest" in first.body, "the other fields are still there");
  assertEquals(await until(6000, async () => (await get()).body.uploads === true), true, "then true");
} });

Deno.test({ name: "H2: it says uploads:false while the database refuses new connections, still with status 200; and true again after, with no restart", ...opts, fn: async () => {
  db.s.cutNew = true; db.cut();
  assertEquals(await until(8000, async () => (await get()).body.uploads === false), true, "false");
  assertEquals((await get()).status, 200, "the status stays 200 (the compose healthcheck reads the fields)");
  db.s.cutNew = false;
  assertEquals(await until(8000, async () => (await get()).body.uploads === true), true, "true again");
} });

Deno.test({ name: "H3: only the upload store failing shows as uploads:false while db stays true (the two connections are separate); the upload part of the call is under 50 ms in every state", ...opts, fn: async () => {
  assertEquals(await until(6000, async () => (await get()).body.uploads === true), true);
  store.closeUploadStore(); // a new worker, with no connection yet
  store.forgetUploadsHealth();
  db.s.cutNew = true;
  let slowest = 0;
  const one = async () => { const t = performance.now(); const v = store.uploadsHealth(); slowest = Math.max(slowest, performance.now() - t); return v; };
  await one(); // null while the new worker starts
  assertEquals(await until(8000, async () => (await one()) === false), true, "false: the upload store has no connection and cannot make one");
  const r = await get();
  assertEquals(r.body.db, true, "the main pool's open connection still answers");
  db.s.cutNew = false;
  assertEquals(await until(8000, async () => (await one()) === true), true);
  assert(slowest < 50, `an answer took ${slowest} ms`);
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  store.closeUploadStore();
  await pool.end();
  await db.close();
} });
