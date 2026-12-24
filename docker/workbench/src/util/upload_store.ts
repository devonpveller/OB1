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
// (the body cap is 32 MiB; a 32 MiB save takes about 3 s when the database answers); a read `readMs`; the health question `pingMs` (1.5 s: the compose healthcheck gives /health 5 s; an unanswered question is `uploads: false`). Long on purpose: a pause
// of the database of a minute is waited out, and only a database that has gone silent for good costs a restart of the worker.
export const storeLimits = { baseMs: 60_000, perMiBMs: 3_000, readMs: 120_000, pingMs: 1_500, startMs: 8_000 };
const MiB = 1024 * 1024;

// The worker and the timers go through these so the tests can drive them: a fake worker, and a clock that moves only when the test says (a save slower than a second
// must not be cut, and the test must not wait 60 s to show it). Nothing sets them in production.
export const storeHooks = {
  make: (url: string): Worker => new Worker(url, { type: "module" }),
  after: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clear: (t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>),
};

// workers that have said they are up (the module and its dependencies are loaded), and the questions waiting for that
const ready = new WeakSet<object>();
const onReady = new Map<object, (() => void)[]>();

type Pending = { ping?: true; ok: (r: StoreReply) => void; fail: (e: Error) => void; limitMs: number; timer?: unknown };
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, Pending>();

function dead(why: string) {
  worker = null;
  for (const [, w] of waiting) {
    storeHooks.clear(w.timer);
    w.fail(new Error(why));
  }
  waiting.clear();
}

function start(): Worker {
  if (worker) return worker;
  const w = storeHooks.make(new URL("./upload_store_worker.ts", import.meta.url).href);
  w.onmessage = (ev: MessageEvent<StoreReply>) => {
    if (w !== worker) return; // a worker that was replaced says nothing more
    if ((ev.data as { ready?: boolean }).ready) {
      ready.add(w);
      for (const fn of onReady.get(w) ?? []) fn();
      onReady.delete(w);
      return;
    }
    const p = waiting.get(ev.data.id);
    if (!p) return;
    if (ev.data.started) {
      // the worker took it off its queue: the clock starts here, not while it waited behind another upload
      storeHooks.clear(p.timer);
      p.timer = storeHooks.after(() => {
        if (waiting.get(ev.data.id) !== p) return;
        storeStats.replaced++;
        console.error(`[upload-store] no answer within ${Math.round(p.limitMs / 1000)} s: the worker is replaced`);
        w.terminate();
        dead(`the upload store did not answer within ${Math.round(p.limitMs / 1000)} s and was restarted: send the file again`);
      }, p.limitMs);
      return;
    }
    waiting.delete(ev.data.id);
    storeHooks.clear(p.timer);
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
    const ask = () => {
      const id = ++seq;
      const timer = storeHooks.after(() => { waiting.delete(id); done(false); }, storeLimits.pingMs);
      waiting.set(id, { ok: () => { storeHooks.clear(timer); done(true); }, fail: () => { storeHooks.clear(timer); done(false); }, limitMs: storeLimits.pingMs, ping: true });
      try { w.postMessage({ id, ping: true } as PingRequest); } catch { waiting.delete(id); storeHooks.clear(timer); done(false); }
    };
    if (ready.has(w)) { ask(); return; }
    // A worker that has not finished starting is not a database that cannot be reached: the question's own clock starts when the worker says it is up (a cold start loads the
    // module and the driver, which on a cold host took more than the question's limit), and the start has its own, longer one.
    let over = false;
    const startTimer = storeHooks.after(() => { over = true; done(false); }, storeLimits.startMs);
    onReady.set(w, [...(onReady.get(w) ?? []), () => { if (over) return; storeHooks.clear(startTimer); ask(); }]);
  });
}

export function closeUploadStore(): void {
  if (worker) worker.terminate();
  dead("the upload store was closed");
}
