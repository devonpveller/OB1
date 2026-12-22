// The contract's database seam. Repositories take a Db, so the routes can run over the real
// pool (pool.ts) or a disposable test database, and pure logic never touches either.
import type { PoolClient } from "postgres";

export interface Db {
  query<T>(sql: string, args?: unknown[]): Promise<T[]>;
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

// A Db bound to one connection inside an open transaction. Nested tx() reuses it.
export function clientDb(client: PoolClient): Db {
  const db: Db = {
    query: async <T>(sql: string, args: unknown[] = []) =>
      (await client.queryObject<T>(sql, args)).rows,
    tx: (fn) => fn(db),
  };
  return db;
}

export interface PoolLike {
  connect(): Promise<PoolClient>;
}

// rw-topics-pool-bound: a read that can be abandoned. deno-postgres v0.19.3 sets neither a TCP keepalive nor a per-query timeout, so a
// half-open connection that never answers would keep its caller waiting for good. A Db built with a signal races every connect and
// query against it; when the signal fires, the connection in use is CLOSED (end()) - not handed back - and the call rejects. The pool
// reconnects a closed client the next time it hands it out (DeferredAccessStack checks `connected`), so a dropped connection costs one
// reconnect and a hung one is never reused. A connect that answers after the abandon is closed at once.
export const ABANDONED = "database read abandoned: its connection was dropped";
// How long a dropped connection's end() may take before its slot goes back to the pool anyway (a Terminate written to a dead peer can
// stall). The pool hands a client out as live while `connected` is true, and end() clears that only when its write has finished, so the
// normal case waits for it; a stalled one must not keep the slot for good (rw-topics-pool-bound fix round 1, probe C).
export const dropTiming = { graceMs: 1000 };
function dropClient(c: PoolClient): void {
  let released = false;
  const give = () => {
    if (released) return;
    released = true;
    try {
      c.release();
    } catch { /* already back in the pool */ }
  };
  const t = setTimeout(give, dropTiming.graceMs);
  try {
    c.end().catch(() => {}).finally(() => {
      clearTimeout(t);
      give();
    });
  } catch { // end() threw before returning a promise: nothing to wait for, the slot goes back now and the caller still gets ABANDONED
    clearTimeout(t);
    give();
  }
}
// hand a healthy connection back; a release that throws must not replace the caller's result or error (fault matrix, review 7)
function giveBack(c: PoolClient): void {
  try {
    c.release();
  } catch { /* already back in the pool */ }
}
// a Db on one borrowed connection that refuses to send anything once the signal has fired: an abandoned transaction keeps running its
// callback after its connection was closed and handed back, and a statement on a closed client would reconnect a client the pool may
// already have given to someone else (fix round 1, probe B)
function guardedDb(c: PoolClient, signal: AbortSignal): Db {
  const db: Db = {
    query: async <T>(sql: string, args: unknown[] = []) => {
      if (signal.aborted) throw new Error(ABANDONED);
      const rows = (await c.queryObject<T>(sql, args)).rows;
      if (signal.aborted) throw new Error(ABANDONED);
      return rows;
    },
    tx: (fn) => fn(db),
  };
  return db;
}
// One connect at a time, and a pending connect is never forgotten (fix round 1, tester Case 5): when the signal fires while the pool
// has not yet handed a connection over, the call stays PENDING until it does (then the connection is closed unused and the call rejects).
// So the caller (the topics cache) sees a load that is still pending, keeps its `hung` mark, and starts no second connect: a database
// that hangs gets ONE pending connect, not one per abandon. Once a connection IS in hand, an abandon rejects at once and drops it.
async function boundedUse<T>(pool: PoolLike, signal: AbortSignal, use: (c: PoolClient) => Promise<T>): Promise<T> {
  if (signal.aborted) throw new Error(ABANDONED);
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error(ABANDONED));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  aborted.catch(() => {});
  let client: PoolClient | undefined;
  let dropped = false;
  const drop = (c: PoolClient) => {
    if (dropped) return;
    dropped = true;
    dropClient(c);
  };
  try {
    client = await pool.connect(); // not raced against the abort: a connect that has not answered keeps this call pending
    if (signal.aborted) throw new Error(ABANDONED); // answered after the abandon: never used
    const work = use(client);
    work.catch(() => {}); // an answer or failure after the abandon is dropped
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (client) {
      if (signal.aborted) drop(client);
      else giveBack(client);
    }
  }
}

// A Db over a pool: every query takes a connection; tx() is BEGIN/COMMIT on one connection.
// With a `signal` (rw-topics-pool-bound) each call is abandonable as described above: abort = the connection is closed and the call rejects.
export function poolDb(pool: PoolLike, signal?: AbortSignal): Db {
  if (signal) {
    return {
      query: <T>(sql: string, args: unknown[] = []) =>
        boundedUse(pool, signal, async (c) => (await c.queryObject<T>(sql, args)).rows),
      tx: <T>(fn: (db: Db) => Promise<T>) =>
        boundedUse(pool, signal, async (c) => {
          const g = guardedDb(c, signal);
          await g.query("BEGIN");
          try {
            const out = await fn(g);
            await g.query("COMMIT");
            return out;
          } catch (e) {
            if (!signal.aborted) {
              try {
                await c.queryObject("ROLLBACK");
              } catch { /* connection already broken */ }
            }
            throw e;
          }
        }),
    };
  }
  return {
    query: async <T>(sql: string, args: unknown[] = []) => {
      const c = await pool.connect();
      try {
        return (await c.queryObject<T>(sql, args)).rows;
      } finally {
        c.release();
      }
    },
    tx: async <T>(fn: (db: Db) => Promise<T>) => {
      const c = await pool.connect();
      try {
        await c.queryObject("BEGIN");
        const out = await fn(clientDb(c));
        await c.queryObject("COMMIT");
        return out;
      } catch (e) {
        try {
          await c.queryObject("ROLLBACK");
        } catch { /* connection already broken */ }
        throw e;
      } finally {
        c.release();
      }
    },
  };
}
