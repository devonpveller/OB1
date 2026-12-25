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
// (the body cap is 32 MiB; a 32 MiB save takes about 3 s when the database answers); a read `readMs`; a worker that has not said it is up within `startMs` is replaced like one that hangs. Long on purpose: a pause
// of the database of a minute is waited out, and only a database that has gone silent for good costs a restart of the worker.
export const storeLimits = { baseMs: 60_000, perMiBMs: 3_000, readMs: 120_000, startMs: 8_000, askEveryMs: 10_000, staleMs: 30_000 };
const MiB = 1024 * 1024;

// The worker and the timers go through these so the tests can drive them: a fake worker, and a clock that moves only when the test says (a save slower than a second
// must not be cut, and the test must not wait 60 s to show it). Nothing sets them in production.
export const storeHooks = {
  make: (url: string): Worker => new Worker(url, { type: "module" }),
  after: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
  clear: (t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>),
  now: (): number => performance.now(),
};

// workers that have said they are up (the module and its dependencies are loaded), and the clocks of the ones that have not yet
const ready = new WeakSet<object>();
const startClocks = new Map<object, unknown>();

type Pending = { ok: (r: StoreReply) => void; fail: (e: Error) => void; limitMs: number; timer?: unknown };
let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, Pending>();

function dead(why: string) {
  worker = null;
  health.asking = false;
  health.waitingForReady = false;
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
    const d = ev.data as { ready?: boolean; pong?: boolean; ok?: boolean; id: number };
    if (d.ready) {
      ready.add(w);
      storeHooks.clear(startClocks.get(w));
      startClocks.delete(w);
      if (health.waitingForReady) { health.waitingForReady = false; ask(w); }
      return;
    }
    if (d.pong) { // the answer to the health question (only the one in flight counts)
      if (health.asking && d.id === health.id) settle(d.ok === true);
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
    else {
      storeStats.workerSaves++;
      storeStats.lastInWorker = ev.data.inWorker === true;
      p.ok(ev.data);
    }
  };
  w.onerror = (ev) => { ev.preventDefault?.(); dead(`the upload store worker failed: ${ev.message}`); };
  // a worker that does not get up within its start limit is replaced like one that hangs (every request fails with the same clean error)
  startClocks.set(w, storeHooks.after(() => {
    if (worker !== w || ready.has(w)) return;
    storeStats.replaced++;
    console.error(`[upload-store] the worker did not start within ${Math.round(storeLimits.startMs / 1000)} s: it is replaced`);
    w.terminate();
    dead(`the upload store worker did not start within ${Math.round(storeLimits.startMs / 1000)} s and was restarted: send the file again`);
  }, storeLimits.startMs));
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

// What /health says about the upload store: the LAST KNOWN answer, at once, never waiting for anything. One question at a time is asked in the background (a `SELECT 1` through
// a pool of the worker's own, size 1), at most every `askEveryMs` and only when somebody asks /health. `null` = nobody has had an answer yet (the first /health after a start: it
// starts the worker and asks; the honest answer is "not known yet", not a false alarm and not a promise); `false` when the last answer was "cannot reach", or when the last
// answer is older than `staleMs` (a question that never came back is a failure, not good news); `true` otherwise.
const health = { value: null as boolean | null, at: 0, firstAskAt: -Infinity, askedAt: -Infinity, asking: false, waitingForReady: false, id: 0 };
function settle(v: boolean) {
  health.value = v;
  health.at = storeHooks.now();
  health.asking = false;
}
function ask(w: Worker) {
  const id = ++seq;
  health.id = id;
  try { w.postMessage({ id, ping: true } as PingRequest); } catch { settle(false); }
}
// tests: forget every answer and every question in flight
export function forgetUploadsHealth() { Object.assign(health, { value: null, at: 0, firstAskAt: -Infinity, askedAt: -Infinity, asking: false, waitingForReady: false, id: 0 }); }
export function uploadsHealth(): boolean | null {
  const now = storeHooks.now();
  const inFlight = health.asking && now - health.askedAt < storeLimits.staleMs; // a question lost for 30 s is not waited for
  if (!inFlight && now - health.askedAt >= storeLimits.askEveryMs) {
    health.askedAt = now;
    if (health.firstAskAt === -Infinity) health.firstAskAt = now;
    health.asking = true;
    // Starting a worker thread costs the calling thread about 100 ms: it is done right after this call returns (a timer of 0), so /health itself never pays it.
    storeHooks.after(() => {
      try {
        const w = start();
        if (ready.has(w)) ask(w); else health.waitingForReady = true; // the worker is still loading: ask when it says it is up (its start has its own limit)
      } catch {
        settle(false);
      }
    }, 0);
  }
  if (health.value === null) return now - health.firstAskAt > storeLimits.staleMs ? false : null;
  return now - health.at <= storeLimits.staleMs ? health.value : false;
}

export function closeUploadStore(): void {
  if (worker) worker.terminate();
  dead("the upload store was closed");
}
