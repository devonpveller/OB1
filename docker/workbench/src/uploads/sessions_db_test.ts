// deno test -A src/uploads/sessions_db_test.ts - rwr-upload-sessions fix round 1: the session logic over a REAL (throwaway) Postgres
// with the real slot-610 tables, no workbench process and no network. SKIPPED unless UPLOADS_DB_SOCKET (a directory holding the
// server's unix socket) is set; contract-test/run-uploads-db-unit.ps1 starts a `--network none` Postgres, creates the stand-ins
// the slot needs (the ob_workbench / service_role / anon roles, default privileges as init-grants.sql leaves them, a two-column
// import_jobs), applies init-upload-sessions.sql and runs this file. Never point it at a live database.
//   D2  three starts of 450 MB sent together against the 1 GB unfinished limit: exactly two pass (the advisory lock; without it all pass)
//   D4  a finish whose add cannot be made ends FAILED (reason, file removed, quota freed, cancellable), never stuck in 'finishing'
//   D5  a finished upload whose add has not held its source still counts against the person's limit (C: is bounded); it stops counting once held
//   M16 service_role and anon cannot read either table; ob_workbench can
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { Pool } from "postgres";
import { poolDb } from "../contracts/db.ts";
import type { Db } from "../contracts/db.ts";
import type { Identity } from "../middleware/identity.ts";
import { uploadLimits } from "./limits.ts";
import { Sha256 } from "./sha256.ts";
import { UploadRefused, uploadSessions } from "./sessions.ts";
import { uploadStore } from "./store.ts";

const SOCK = Deno.env.get("UPLOADS_DB_SOCKET") ?? "";
const ignore = !SOCK;
const MB = 1024 * 1024;
const opts = { ignore, sanitizeOps: false, sanitizeResources: false };
const who = (sub: string): Identity => ({ sub, actor: sub, name: sub, key: sub });
const pool = (user: string) => new Pool({ hostname: SOCK, host_type: "socket", port: 5432, database: "openbrain", user }, 12, true);
const streamOf = (b: Uint8Array) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(b); c.close(); } });
const rnd = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8);

async function rig(over: Record<string, string> = {}, failInsert = false) {
  const wb = pool("ob_workbench");
  const db: Db = poolDb(wb);
  const dir = await Deno.makeTempDir();
  const limits = uploadLimits((k) => over[k] ?? (k === "UPLOAD_DIR" ? dir : undefined));
  const store = uploadStore(dir);
  const ran: string[] = [];
  const s = uploadSessions({
    db, store, limits,
    intake: {
      target: () => Promise.resolve({ refineryId: null, docPath: null }),
      fileType: () => ({ type: "pdf" }),
      insertJob: async (t) => {
        if (failInsert) throw new Error("the add job could not be written");
        return (await t.query<{ id: string; status: string }>(`INSERT INTO public.import_jobs (status) VALUES ('queued') RETURNING id::text AS id, status`))[0];
      },
      run: (id) => { ran.push(id); },
    },
  });
  return { s, db, dir, store, ran, close: async () => { await wb.end(); await Deno.remove(dir, { recursive: true }).catch(() => {}); } };
}
// a small file, sent whole as one piece
async function uploadWhole(r: Awaited<ReturnType<typeof rig>>, p: Identity, n = 3000) {
  const data = new Uint8Array(n).fill(7);
  data.set(new TextEncoder().encode("%PDF-1.4\n"), 0);
  const v = await r.s.start(p, { filename: `f-${rnd()}.pdf`, size: n, sha256: new Sha256().update(data).hex() });
  await r.s.piece(p, v.id, "0", String(n), streamOf(data));
  return v.id;
}
const rowOf = async (r: { db: Db }, id: string) => (await r.db.query<{ state: string; reason: string | null; job_id: string | null }>(`SELECT state, reason, job_id::text AS job_id FROM public.upload_sessions WHERE id = $1::uuid`, [id]))[0];
const dirExists = async (p: string) => { try { await Deno.stat(p); return true; } catch { return false; } };

Deno.test({ ...opts, name: "D2: three starts of 450 MB sent together against the 1 GB unfinished limit: exactly two pass, the third is refused 409 with the reason", fn: async () => {
  const r = await rig();
  try {
    for (let round = 0; round < 5; round++) {
      const p = who(`race-${round}-${rnd()}`);
      const out = await Promise.allSettled([0, 1, 2].map(() => r.s.start(p, { filename: "race.pdf", size: 450 * MB, sha256: "ab".repeat(32) })));
      const ok = out.filter((x) => x.status === "fulfilled").length;
      const refused = out.filter((x) => x.status === "rejected" && (x.reason as UploadRefused).status === 409);
      assertEquals([ok, refused.length], [2, 1], `round ${round}: ${out.map((x) => x.status === "fulfilled" ? 201 : (x.reason as UploadRefused).status).join(",")}`);
      assert(/pass your limit of 1073741824 bytes/.test((refused[0] as PromiseRejectedResult).reason.message));
      assertEquals((await r.s.list(p)).unfinished_bytes, 900 * MB);
    }
    // one file over the per-file limit is a 413 before any of this
    const big = await r.s.start(who("big"), { filename: "b.pdf", size: 600 * MB, sha256: "ab".repeat(32) }).catch((e) => e as UploadRefused);
    assertEquals((big as UploadRefused).status, 413);
  } finally { await r.close(); }
} });

Deno.test({ ...opts, name: "D4: a finish whose add job cannot be written ends FAILED with a reason: the file is removed, the quota is freed, it can be cancelled", fn: async () => {
  const r = await rig({ UPLOAD_MAX_UNFINISHED_BYTES: "4000" }, true);
  try {
    const p = who(`d4-${rnd()}`);
    const id = await uploadWhole(r, p, 3000);
    assertEquals((await r.s.list(p)).unfinished_bytes, 3000);
    await assertRejects(() => r.s.finish(p, id, {}), Error, "the add job could not be written");
    const row = await rowOf(r, id);
    assertEquals(row.state, "failed", "not left in 'finishing'");
    assert(/start the upload again|could not be added/.test(row.reason ?? ""), `reason: ${row.reason}`);
    assertEquals(row.job_id, null);
    assert(!(await dirExists(`${r.dir}/${id}`)), "the joined file is removed");
    assertEquals((await r.s.list(p)).unfinished_bytes, 0, "the quota is free again");
    const again = await r.s.start(p, { filename: "again.pdf", size: 3000, sha256: "cd".repeat(32) });
    assertEquals(again.state, "open", "a new upload fits");
    await r.s.cancel(p, id); // a failed upload can be cancelled (it was refused while 'finishing')
    await assertRejects(() => r.s.status(p, id), UploadRefused, "no such upload");
  } finally { await r.close(); }
} });

Deno.test({ ...opts, name: "D4: a finish that fails after another process moved the session on does not remove that session's file", fn: async () => {
  const r = await rig({}, true);
  try {
    const p = who(`d4b-${rnd()}`);
    const id = await uploadWhole(r, p, 3000);
    // another request marks it done between the join and the failure
    const realTx = r.db.tx.bind(r.db);
    r.db.tx = async (fn) => { await r.db.query(`UPDATE public.upload_sessions SET state = 'done', job_id = gen_random_uuid() WHERE id = $1::uuid`, [id]); return await realTx(fn); };
    await assertRejects(() => r.s.finish(p, id, {}));
    assertEquals((await rowOf(r, id)).state, "done", "a session someone else completed is left as it is");
    assert(await dirExists(`${r.dir}/${id}`), "and so is its file");
  } finally { await r.close(); }
} });

Deno.test({ ...opts, name: "D5: a finished upload whose add has not held its source counts against the limit until it is held (the volume on C: is bounded)", fn: async () => {
  const r = await rig({ UPLOAD_MAX_UNFINISHED_BYTES: "5000" });
  try {
    const p = who(`d5-${rnd()}`);
    const id = await uploadWhole(r, p, 3000);
    const fin = await r.s.finish(p, id, {});
    assertEquals(fin.created, true);
    assert(await dirExists(`${r.dir}/${id}`), "the verified file waits for the add");
    // the add failed (extraction): the file stays for its retry, and still counts
    await r.db.query(`UPDATE public.import_jobs SET status = 'failed' WHERE id = $1::uuid`, [fin.job_id]);
    assertEquals((await r.s.list(p)).unfinished_bytes, 3000, "done but not held: counted");
    const refused = await r.s.start(p, { filename: "two.pdf", size: 3000, sha256: "ab".repeat(32) }).catch((e) => e as UploadRefused);
    assertEquals((refused as UploadRefused).status, 409, "a second 3000-byte upload would pass the 5000 limit");
    assertEquals(((refused as UploadRefused).detail as { unfinished_bytes: number }).unfinished_bytes, 3000);
    // another person is not affected
    assertEquals((await r.s.start(who(`d5-other-${rnd()}`), { filename: "x.pdf", size: 3000, sha256: "ab".repeat(32) })).state, "open");
    // the source is held: the file goes, the count goes
    await r.db.query(`UPDATE public.import_jobs SET status = 'held' WHERE id = $1::uuid`, [fin.job_id]);
    await r.s.payloads.held(fin.job_id);
    assertEquals((await r.s.list(p)).unfinished_bytes, 0);
    assert(!(await dirExists(`${r.dir}/${id}`)));
    assertEquals((await r.s.start(p, { filename: "two.pdf", size: 3000, sha256: "ab".repeat(32) })).state, "open");
  } finally { await r.close(); }
} });

Deno.test({ ...opts, name: "M16: service_role and anon cannot read either upload table; ob_workbench can (the REVOKE loop of slot 610)", fn: async () => {
  const su = pool("postgres");
  try {
    for (const role of ["service_role", "anon"]) {
      const c = await su.connect();
      try {
        await c.queryObject(`SET ROLE ${role}`);
        for (const t of ["upload_sessions", "upload_session_pieces"]) {
          await assertRejects(() => c.queryObject(`SELECT count(*) FROM public.${t}`), Error, "permission denied", `${role} reads ${t}`);
        }
      } finally { await c.queryObject("RESET ROLE").catch(() => {}); c.release(); }
    }
    const c = await su.connect();
    try {
      await c.queryObject("SET ROLE ob_workbench");
      assertEquals((await c.queryObject<{ n: number }>(`SELECT count(*)::int AS n FROM public.upload_sessions WHERE false`)).rows[0].n, 0);
    } finally { await c.queryObject("RESET ROLE").catch(() => {}); c.release(); }
  } finally { await su.end(); }
} });
