// MUTANT M4: the resilient pool as committed in 58030228 (callers queue inside the library pool; no permit counter, no connect bound)
// rw-wb-db-pool-reconnect: a pool that survives its database restarting.
//
// WHY (read from deno-postgres v0.19.3 and reproduced in the lab: contract-test/run-pool-reconnect-lab.ps1, red run on the base tree):
//   1. A FAILED RECONNECT LOSES THE SLOT (the cause that was reproduced). The library's DeferredAccessStack.pop() takes a client off its stack and,
//      if initialising it throws (the database is still down), never pushes it back. Each request that arrives during an outage costs one slot;
//      after pool-size (8) of them the stack is empty, and every later connect() - /health, sign-in, every read - waits for ever for a client that
//      will never come, whatever the database is doing. /health then HANGS instead of answering db:false, the container healthcheck times out
//      and the only way out is a workbench restart. A pool built eagerly with the database down is worse still: its `#ready` promise is
//      rejected once and every connect() awaits that rejected promise.
//   2. A DEAD SOCKET IS NOT DETECTED (a hardening, NOT reproduced: a plain `docker restart` of the lab database recovered on the base tree in
//      one round). The library calls a client dead only when `client.connected` is false, and that goes false only when the driver itself
//      closes it (end(), or a ConnectionError, which only the "session terminated unexpectedly" read raises). Any other socket failure
//      (a reset, a broken pipe) leaves the client `connected`, release() puts it back and it is handed out again. Cheap to close off, so it is.
//
// WHAT: the pool is a chain of GENERATIONS of the library's Pool (lazy: no connection until one is asked for). Whenever a client reports a
// connection-level failure (anything but a statement error the server answered), or a connect fails, the generation is RETIRED: its idle
// clients are closed, its borrowed ones are closed when they come back, and the next connect() builds a fresh generation. So the first request
// after the database is back opens a fresh connection, one failed request costs one retired generation, and nothing is ever lost for good.
// Statement errors (a PostgresError of severity ERROR: syntax, constraint, missing table) keep their connection: it is healthy.
import { Pool, PostgresError, type PoolClient } from "postgres";

export interface InnerPool {
  connect(): Promise<PoolClient>;
}
export type PoolFactory = () => InnerPool;

// true when the failure says the CONNECTION is unusable (not just the statement)
export function isConnectionBroken(e: unknown): boolean {
  if (e instanceof PostgresError) {
    const f = e.fields as { severity?: string; code?: string };
    if (f.severity === "FATAL" || f.severity === "PANIC") return true; // 57P01 admin_shutdown, 57P02 crash_shutdown, 08xxx ...
    const code = f.code ?? "";
    return code.startsWith("08") || code.startsWith("57P");
  }
  return true; // not an answer from the server: a socket, protocol or driver failure
}

type Gen = { pool: InnerPool; clients: Set<PoolClient>; busy: Set<PoolClient>; retired: boolean };
type ClientState = { gen: Gen; broken: boolean };

export class ResilientPool {
  #factory: PoolFactory;
  #gen: Gen;
  #state = new WeakMap<PoolClient, ClientState>();
  #generations = 1;

  constructor(factory: PoolFactory) {
    this.#factory = factory;
    this.#gen = this.#newGen();
  }

  #newGen(): Gen {
    return { pool: this.#factory(), clients: new Set(), busy: new Set(), retired: false };
  }

  // how many generations this pool has built (1 = never retired); for tests and the lab
  get generations(): number {
    return this.#generations;
  }

  async connect(): Promise<PoolClient> {
    const gen = this.#gen;
    let c: PoolClient;
    try {
      c = await gen.pool.connect();
    } catch (e) {
      this.#retire(gen); // the slot the library took for this connect is gone with its generation
      throw e;
    }
    gen.clients.add(c);
    gen.busy.add(c);
    const st = this.#state.get(c) ?? this.#instrument(c);
    st.gen = gen;
    st.broken = false;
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
      this.#gen = this.#newGen();
      this.#generations++;
    }
    for (const c of gen.clients) {
      if (!gen.busy.has(c)) c.end().catch(() => {}); // idle: close now; a borrowed one is closed when it is released
    }
  }

  #instrument(c: PoolClient): ClientState {
    const st: ClientState = { gen: this.#gen, broken: false };
    this.#state.set(c, st);
    // deno-lint-ignore no-explicit-any
    const anyc = c as any;
    for (const m of ["queryObject", "queryArray"]) {
      const orig = anyc[m].bind(c);
      anyc[m] = async (...a: unknown[]) => {
        try {
          return await orig(...a);
        } catch (e) {
          if (isConnectionBroken(e)) st.broken = true;
          throw e;
        }
      };
    }
    const release = c.release.bind(c);
    c.release = () => {
      const g = st.gen;
      g.busy.delete(c);
      if (st.broken) this.#retire(g);
      if (g.retired) {
        // never reused: close it, then hand the slot back to the retired generation's own stack so a connect() still waiting on it is answered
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
