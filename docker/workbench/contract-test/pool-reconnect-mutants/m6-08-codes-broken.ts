// rw-wb-db-pool-reconnect: a pool that survives its database restarting.
//
// WHY (read from deno-postgres v0.19.3 and reproduced in the lab: contract-test/run-pool-reconnect-lab.ps1, red run on the base tree):
//   1. A FAILED RECONNECT LOSES THE SLOT (reproduced). The library's DeferredAccessStack.pop() takes a client off its stack and, if
//      initialising it throws (the database is still down), never pushes it back. Each request that arrives during an outage costs one slot;
//      after pool-size (8) of them the stack is empty, and every later connect() - /health, sign-in, every read - waits for ever for a client
//      that will never come, whatever the database is doing. A pool built eagerly with the database down is worse still: its `#ready` promise
//      is rejected once and every connect() awaits that rejected promise.
//   2. A DEAD SOCKET IS NOT DETECTED (a hardening, NOT reproduced: a plain `docker restart` of the lab database recovered on the base tree
//      in one round). The library calls a client dead only when `client.connected` is false, which only end() or a ConnectionError sets.
//   3. (fix round 1, test 1 D1) A CALLER QUEUED IN THE LIBRARY POOL IS NEVER ANSWERED once its generation is retired: callers beyond the
//      pool size wait on the library's own queue, which only a released client refills, and a generation whose slots were lost never refills it.
//
// WHAT: the pool is a chain of GENERATIONS of the library's Pool (lazy: no connection until one is asked for), and the callers queue HERE,
// not in the library. A permit counter of `size` admits at most `size` borrowers and connect attempts at a time, so a generation (which has
// `size` slots) never has a caller waiting inside it: no caller can ever be stranded on a retired generation. A caller that cannot get a
// permit, or whose connect attempt does not answer, is rejected after `connectBoundMs` (CONNECT_BOUND_MS): connect() has a named upper
// bound, so no queue waits for ever for a reason nobody foresaw. A client that arrives after its caller gave up is closed and released,
// never leaked.
// Whenever a client reports a connection-level failure (a FATAL/PANIC from the server, or anything the server did not answer), or a
// connect fails or times out, the generation is RETIRED: its idle clients are closed, its borrowed ones are closed when they come back, and
// the next connect() builds a fresh generation. A statement error the server answered (severity ERROR, whatever its code) keeps its connection.
import { Pool, PostgresError, type PoolClient } from "postgres";

export interface InnerPool {
  connect(): Promise<PoolClient>;
}
export type PoolFactory = () => InnerPool;

// The most a connect() may take, queueing for a permit and the connection attempt together. Under the 25 s the anchor allows an in-flight request,
// and the same figure as the contract's 10 s read limit (contracts/db.ts).
export const CONNECT_BOUND_MS = 10_000;

// true when the failure says the CONNECTION is unusable (not just the statement)
export function isConnectionBroken(e: unknown): boolean {
  if (e instanceof PostgresError) {
    // An answered ERROR keeps its connection whatever its code (08P01 is how Postgres answers a wrong argument count);
    // a FATAL or PANIC means the server is closing the session (57P01 admin_shutdown, 57P02 crash_shutdown, 57P03 ...).
    const f = e.fields as { severity?: string };
    return f.severity === "FATAL" || f.severity === "PANIC" || (e.fields.code ?? "").startsWith("08"); // MUTANT M6
  }
  return true; // not an answer from the server: a socket, protocol or driver failure
}

export interface PoolOptions {
  connectBoundMs?: number;
  trace?: (message: string) => void;
}

type Gen = { id: number; pool: InnerPool; clients: Set<PoolClient>; busy: Set<PoolClient>; retired: boolean };
type ClientState = { gen: Gen; broken: boolean; held: boolean };
type Waiter = { grant: () => void; timer: number };

export class ResilientPool {
  #factory: PoolFactory;
  #gen: Gen;
  #state = new WeakMap<PoolClient, ClientState>();
  #generations = 1;
  #free: number;
  #waiters: Waiter[] = [];
  #bound: number;
  #trace?: (m: string) => void;

  constructor(factory: PoolFactory, size = 8, opts: PoolOptions = {}) {
    this.#factory = factory;
    this.#free = size;
    this.#bound = opts.connectBoundMs ?? CONNECT_BOUND_MS;
    this.#trace = opts.trace;
    this.#gen = this.#newGen();
  }

  #newGen(): Gen {
    return { id: this.#generations, pool: this.#factory(), clients: new Set(), busy: new Set(), retired: false };
  }
  #t(m: string) {
    if (this.#trace) this.#trace(m);
  }

  // how many generations this pool has built (1 = never retired); for tests and the lab
  get generations(): number {
    return this.#generations;
  }
  // callers waiting for a permit; for tests
  get waiting(): number {
    return this.#waiters.length;
  }

  #acquire(ms: number): Promise<void> {
    if (this.#free > 0) {
      this.#free--;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const w: Waiter = {
        grant: () => {
          clearTimeout(w.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const i = this.#waiters.indexOf(w);
          if (i >= 0) this.#waiters.splice(i, 1);
          reject(new Error(`database pool: no connection free within ${ms} ms`));
        }, ms),
      };
      this.#waiters.push(w);
    });
  }
  #giveBackPermit(): void {
    const w = this.#waiters.shift();
    if (w) w.grant(); // the permit passes straight to the oldest waiter
    else this.#free++;
  }

  async connect(): Promise<PoolClient> {
    const t0 = Date.now();
    await this.#acquire(this.#bound);
    this.#t(`connect: permit after ${Date.now() - t0} ms (waiting ${this.#waiters.length})`);
    const gen = this.#gen;
    const attempt = gen.pool.connect();
    let timedOut = false;
    let timer: number | undefined;
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`database pool: connect did not answer within ${this.#bound} ms`));
      }, Math.max(1, this.#bound - (Date.now() - t0)));
    });
    // a client that arrives after its caller gave up: closed and handed back to its (retired) generation, never leaked
    attempt.then((late) => {
      if (!timedOut) return;
      this.#t(`connect: late client closed (gen ${gen.id})`);
      late.end().catch(() => {}).finally(() => {
        try {
          late.release();
        } catch { /* the library's stack is gone */ }
      });
    }, () => {});
    let c: PoolClient;
    try {
      c = await Promise.race([attempt, bound]);
    } catch (e) {
      this.#t(`connect: failed after ${Date.now() - t0} ms in gen ${gen.id}: ${String(e).slice(0, 80)}`);
      this.#giveBackPermit();
      this.#retire(gen); // the slot the library took for this connect is gone with its generation
      throw e;
    } finally {
      clearTimeout(timer);
    }
    this.#t(`connect: ok after ${Date.now() - t0} ms in gen ${gen.id}`);
    gen.clients.add(c);
    gen.busy.add(c);
    const st = this.#state.get(c) ?? this.#instrument(c);
    st.gen = gen;
    st.broken = false;
    st.held = true;
    return c;
  }

  // close every connection of the current generation (tests and one-shot scripts); the pool stays usable and reconnects on the next connect()
  async end(): Promise<void> {
    const g = this.#gen;
    this.#retire(g);
    await Promise.all([...g.clients].map((c) => c.end().catch(() => {})));
  }

  #retire(gen: Gen): void {
    if (gen.retired) return;
    gen.retired = true;
    if (this.#gen === gen) {
      this.#generations++;
      this.#gen = this.#newGen();
    }
    this.#t(`retire gen ${gen.id} (idle closed: ${gen.clients.size - gen.busy.size}, borrowed: ${gen.busy.size})`);
    for (const c of gen.clients) {
      if (!gen.busy.has(c)) c.end().catch(() => {}); // idle: close now; a borrowed one is closed when it is released
    }
  }

  #instrument(c: PoolClient): ClientState {
    const st: ClientState = { gen: this.#gen, broken: false, held: false };
    this.#state.set(c, st);
    // deno-lint-ignore no-explicit-any
    const anyc = c as any;
    for (const m of ["queryObject", "queryArray"]) {
      const orig = anyc[m].bind(c);
      anyc[m] = async (...a: unknown[]) => {
        const q0 = Date.now();
        try {
          const r = await orig(...a);
          return r;
        } catch (e) {
          if (isConnectionBroken(e)) st.broken = true;
          this.#t(`query failed after ${Date.now() - q0} ms (gen ${st.gen.id}, broken=${st.broken}): ${String(e).slice(0, 80)}`);
          throw e;
        }
      };
    }
    const release = c.release.bind(c);
    c.release = () => {
      const g = st.gen;
      g.busy.delete(c);
      if (st.held) { // a second release() of the same borrow does not give a second permit
        st.held = false;
        this.#giveBackPermit();
      }
      if (st.broken) this.#retire(g);
      if (g.retired) {
        // never reused: close it, then hand the slot back to the retired generation's own stack (nobody waits there)
        const back = () => {
          try {
            release();
          } catch { /* the library's stack is gone */ }
        };
        c.end().catch(() => {}).finally(back);
        return;
      }
      release();
    };
    return st;
  }
}
