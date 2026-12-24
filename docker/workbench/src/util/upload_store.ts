// An upload's bytes go to Postgres from a WORKER, never from the request thread (rw-upload-store-offthread).
//
// Why: deno-postgres turns a Uint8Array parameter into bytea text synchronously, about 0.5 s per MiB, on the one
// server thread. A 25 MiB import therefore froze every other request for about 15 s. The worker holds its own
// connection, encodes there (and faster), and writes the job row and its payload in ONE transaction: a failed save
// leaves no row at all, and the job is never visible without its bytes.
//
// The stored form is unchanged (import_job_payloads.bytes, bytea): no migration, and every reader is untouched.
import { config } from "../config.ts";
import type { PingRequest, ReadRequest, StoreReply, StoreRequest } from "./upload_store_worker.ts";

// What the tests read to know a save really ran in a Worker (the reply carries the worker's own thread marker).
export const storeStats = { workerSaves: 0, lastInWorker: false, replaced: 0 };

// rw-upload-pool-reconnect: how long a request may take from the moment the worker STARTS on it. The worker handles one request at a time, so a statement
// that never answers (a database that stays silent on an open connection: the driver has no statement time-out, rw-db-query-timeout) would hold every
// later upload and read behind it for ever, and nothing ever replaced the worker. When the limit passes, that request fails with a clean error and the
// worker is TERMINATED and replaced (the open connection is closed with it, so the database rolls the transaction back: no job row without its bytes);
// the requests queued behind it fail with the same error and the next one starts a fresh worker. A save is allowed `baseMs` plus `perMiBMs` for each MiB
// (the body cap is 32 MiB; a 32 MiB save takes about 3 s when the database answers); a read `readMs`; the health ping `pingMs`. Long on purpose: a pause
// of the database of a minute is waited out, and only a database that has gone silent for good costs a restart of the worker.
export const storeLimits = { baseMs: 60_000, perMiBMs: 3_000, readMs: 120_000, pingMs: 4_000 };
const MiB = 1024 * 1024;

type Pending = { ping?: true; ok: (r: StoreReply) => void; fail: (e: Error) => void; limitMs: number; timer?: ReturnType<typeof setTimeout> };
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, Pending>();

function dead(why: string) {
  worker = null;
  for (const [, w] of waiting) {
    clearTimeout(w.timer);
    w.fail(new Error(why));
  }
  waiting.clear();
}

function start(): Worker {
  if (worker) return worker;
  const w = new Worker(new URL("./upload_store_worker.ts", import.meta.url).href, { type: "module" });
  w.onmessage = (ev: MessageEvent<StoreReply>) => {
    if (w !== worker) return; // a worker that was replaced says nothing more
    const p = waiting.get(ev.data.id);
    if (!p) return;
    if (ev.data.started) {
      // the worker took it off its queue: the clock starts here, not while it waited behind another upload
      clearTimeout(p.timer);
      p.timer = setTimeout(() => {
        if (waiting.get(ev.data.id) !== p) return;
        storeStats.replaced++;
        console.error(`[upload-store] no answer within ${Math.round(p.limitMs / 1000)} s: the worker is replaced`);
        w.terminate();
        dead(`the upload store did not answer within ${Math.round(p.limitMs / 1000)} s and was restarted: send the file again`);
      }, p.limitMs);
      return;
    }
    waiting.delete(ev.data.id);
    clearTimeout(p.timer);
    if (ev.data.error !== undefined) p.fail(new Error(ev.data.error));
    else if (p.ping) p.ok(ev.data);
    else {
      storeStats.workerSaves++;
      storeStats.lastInWorker = ev.data.inWorker === true;
      p.ok(ev.data);
    }
  };
  w.onerror = (ev) => { ev.preventDefault?.(); dead(`the upload store worker failed: ${ev.message}`); };
  w.postMessage({ conn: { hostname: config.db.host, port: config.db.port, database: config.db.database, user: config.db.user, password: config.db.password } });
  worker = w;
  return w;
}

// Insert the caller's job row (`jobSql`, which must RETURN a column `id`) and the file's payload in one
// transaction, off the request thread. Resolves to the job row.
export function insertJobWithPayload<T extends { id: string }>(
  jobSql: string,
  jobArgs: unknown[],
  filename: string,
  bytes: Uint8Array,
): Promise<T> {
  const w = start();
  const id = ++seq;
  return new Promise<T>((ok, fail) => {
    waiting.set(id, { ok: (r) => ok((r.row ?? {}) as T), fail, limitMs: storeLimits.baseMs + storeLimits.perMiBMs * (bytes.length / MiB) });
    // a COPY of the bytes: the caller still needs its own (the pipeline reads them after the save)
    const copy = bytes.slice();
    const req: StoreRequest = { id, jobSql, jobArgs, filename, bytes: copy };
    try {
      w.postMessage(req, [copy.buffer]);
    } catch (e) {
      waiting.delete(id);
      fail(e as Error);
    }
  });
}

// A job's stored file, read back in the worker (the bytes are decoded there, never on the request thread) and
// transferred. null when the job has no payload row.
export function readPayload(jobId: string): Promise<{ filename: string; bytes: Uint8Array<ArrayBuffer> } | null> {
  const w = start();
  const id = ++seq;
  return new Promise((ok, fail) => {
    waiting.set(id, { ok: (r) => ok(r.payload ? { filename: r.payload.filename, bytes: new Uint8Array(r.payload.buf) } : null), fail, limitMs: storeLimits.readMs });
    const req: ReadRequest = { id, read: jobId };
    try { w.postMessage(req); } catch (e) { waiting.delete(id); fail(e as Error); }
  });
}

// Can the upload store's own connection reach the database right now: a real `SELECT 1` in the worker, through its protected pool, not queued behind an
// upload. Never throws, never waits longer than `storeLimits.pingMs`; false says "the upload store cannot reach the database" (it is /health's `uploads`).
// It starts the worker when none is running (a worker that was never asked has not failed, but it is the only way to know), and it never replaces one.
export function uploadStoreHealthy(): Promise<boolean> {
  return new Promise<boolean>((done) => {
    let w: Worker;
    try { w = start(); } catch { done(false); return; }
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); done(false); }, storeLimits.pingMs);
    waiting.set(id, { ok: () => { clearTimeout(timer); done(true); }, fail: () => { clearTimeout(timer); done(false); }, limitMs: storeLimits.pingMs, ping: true });
    try { w.postMessage({ id, ping: true } as PingRequest); } catch { waiting.delete(id); clearTimeout(timer); done(false); }
  });
}

export function closeUploadStore(): void {
  if (worker) worker.terminate();
  dead("the upload store was closed");
}
