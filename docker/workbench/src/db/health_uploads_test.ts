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
  const r = await health.request("/");
  return { status: r.status, body: await r.json() as Record<string, unknown> };
};

Deno.test({ name: "H1: /health carries `uploads`: true while the database answers", ...opts, fn: async () => {
  db.s.cutNew = false;
  const r = await get();
  assertEquals(r.status, 200);
  assertEquals(r.body.uploads, true);
  assertEquals(r.body.db, true);
  assertEquals(r.body.ok, true);
  assertEquals(r.body.service, "openbrain-workbench");
  assert("rest" in r.body, "the other fields are still there");
} });

Deno.test({ name: "H2: it says uploads:false (and db:false) while the database refuses, still with status 200; and true again after, with no restart", ...opts, fn: async () => {
  db.s.cutNew = true; db.cut();
  const r = await get();
  assertEquals(r.status, 200, "the status stays 200 (the compose healthcheck reads the fields)");
  assertEquals(r.body.uploads, false);
  assertEquals(r.body.db, false);
  db.s.cutNew = false;
  const again = await get();
  assertEquals([again.body.uploads, again.body.db], [true, true]);
} });

Deno.test({ name: "H3: only the upload store failing shows as uploads:false while db stays true (the two connections are separate)", ...opts, fn: async () => {
  // the main pool already holds a good connection; the worker's pool is reset and the database then refuses NEW connections only
  const ok = await get();
  assertEquals(ok.body.uploads, true);
  store.closeUploadStore(); // a new worker, with no connection yet
  db.s.cutNew = true;
  const r = await get();
  assertEquals(r.body.db, true, "the main pool's open connection still answers");
  assertEquals(r.body.uploads, false, "the upload store has no connection and cannot make one");
  db.s.cutNew = false;
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  store.closeUploadStore();
  await pool.end();
  await db.close();
} });
