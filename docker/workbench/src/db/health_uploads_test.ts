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

let workers = 0;
store.storeHooks.make = (url: string) => { workers++; return new Worker(url, { type: "module" }); };
const get = async () => {
  const r = await health.request("/");
  return { status: r.status, body: await r.json() as Record<string, unknown> };
};
const JOB = "INSERT INTO public.import_jobs (status) VALUES ('queued') RETURNING id";

Deno.test({ name: "H1: /health carries `uploads`: null while the upload store has not been used (not known), and asking it starts no worker; the other fields are untouched", ...opts, fn: async () => {
  db.s.cutNew = false;
  for (let i = 0; i < 6; i++) {
    const r = await get();
    assertEquals(r.status, 200);
    assertEquals(r.body.uploads, null);
    assertEquals(r.body.db, true);
    assertEquals(r.body.ok, true);
    assertEquals(r.body.service, "openbrain-workbench");
    assert("rest" in r.body, "the other fields are still there");
  }
  assertEquals(workers, 0, "six /health calls started no worker");
} });

Deno.test({ name: "H2: after a save that could not reach the database /health says uploads:false (status 200), and true after a use the database answered; asking again starts no worker", ...opts, fn: async () => {
  store.forgetUploadsHealth();
  db.s.cutNew = true;
  await store.insertJobWithPayload(JOB, [], "a.bin", new Uint8Array(4)).catch(() => {});
  const started = workers;
  assertEquals(started, 1, "the save started the worker");
  const r = await get();
  assertEquals(r.status, 200, "the status stays 200 (the compose healthcheck reads `db`)");
  assertEquals(r.body.uploads, false);
  db.s.cutNew = false; db.s.fail = true; // the database answers, with a refusal
  await store.insertJobWithPayload(JOB, [], "b.bin", new Uint8Array(4)).catch(() => {});
  db.s.fail = false;
  assertEquals((await get()).body.uploads, true);
  for (let i = 0; i < 5; i++) await get();
  assertEquals(workers, started, "asking /health started no further worker");
} });

Deno.test({ name: "cleanup", ...opts, fn: async () => {
  store.closeUploadStore();
  await pool.end();
  await db.close();
} });
