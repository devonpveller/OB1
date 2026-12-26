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
// bound, so no caller waits for ever for a PERMIT or for a CONNECTION made by this pool. It does not bound a statement already sent on a connection
// that stays open (rw-db-query-timeout), nor a connect the driver makes by itself inside a statement: pool.ts builds the library Pool with
// `connection.attempts: 0`, so the driver never reconnects inside a statement (review 1, B1). A client that arrives after its caller gave up is
// closed and released, never leaked.
// Whenever a client reports a connection-level failure (a FATAL/PANIC from the server, or anything the server did not answer), or a
// connect fails or times out, the generation is RETIRED: its idle clients are closed, its borrowed ones are closed when they come back, and
// the next connect() builds a fresh generation. A statement error the server answered (severity ERROR, whatever its code) keeps its connection.
import { Pool, PostgresError, type PoolClient } from "postgres";
import { DbTimeoutError } from "./errors.ts";
import { encodeByteArgs } from "./bytes_arg.ts";
import { LIMITS, limitOf, CLIENT_GRACE_MS, mayBeCommitting, QUERY_TIMEOUT_MS, tagOf, WRITE_ANSWER_MS } from "./limits.ts";

export interface InnerPool {
  connect(): Promise<PoolClient>;
}
export type PoolFactory = () => InnerPool;

// The most a connect() may take, queueing for a permit and the connection attempt together. Under the 25 s the anchor allows an in-flight request,
// and the same figure as the contract's 10 s read limit (contracts/db.ts).
export const CONNECT_BOUND_MS = 10_000;

// Abandoned connect attempts (fix round 2, test 2): a connect that does not answer within the bound is abandoned by its caller, but the driver cannot
// cancel it: its socket stays open until the server answers or closes it. Against a database that accepts and never answers that is one socket per
// request (179 in a minute, 87 backends at once when it woke), and Postgres' connection limit is shared with every other service. So past
// MAX_UNANSWERED_CONNECTS unanswered attempts a new caller fails AT ONCE with the same clean error instead of opening another. The cap cannot
// wedge the pool: an attempt that settles (answers late, fails, or is closed by the peer) frees its place; ONE probe attempt is let through every
// PROBE_INTERVAL_MS while the cap holds, and the first attempt that is answered clears the count. A recovered database is used again at once when the old
// attempts settle or the probe is answered; when the old sockets never settle and the probe itself hangs it takes up to about 20 s (a hanging probe takes
// the 10 s bound, and the next is due 10 s after it was abandoned; 18.4 s measured), inside the anchor's 30 s.
// 4 = half the default pool of 8: a healthy pool never has an unanswered attempt. A silent database then costs the first wave in flight (up to the pool
// size, 8, callers that all pass before any times out) + up to 3 more below the cap = up to 11 sockets, then about one per 20 s while the probes hang
// (12-14 measured in 60 s). Known limit: while capped, healthy idle connections are not used (it ends by itself after one probe interval).
// All the pool's timing uses the monotonic clock (performance.now): the wall clock jumps under WSL, and a jump back made every caller wait or be refused.
export const MAX_UNANSWERED_CONNECTS = 4;
export const PROBE_INTERVAL_MS = CONNECT_BOUND_MS;

// true when the failure says the CONNECTION is unusable (not just the statement)
export function isConnectionBroken(e: unknown): boolean {
  if (e instanceof PostgresError) {
    // An answered ERROR keeps its connection whatever its code (08P01 is how Postgres answers a wrong argument count);
    // a FATAL or PANIC means the server is closing the session (57P01 admin_shutdown, 57P02 crash_shutdown, 57P03 ...).
    const f = e.fields as { severity?: string };
    return f.severity === "FATAL" || f.severity === "PANIC";
  }
  return true; // not an answer from the server: a socket, protocol or driver failure
}

export interface PoolOptions {
  connectBoundMs?: number;
  maxUnanswered?: number;
  probeIntervalMs?: number;
  // rw-db-query-timeout: the statement limits (limits.ts); tests pass short ones
  queryLimits?: Readonly<Record<string, number>>;
  queryTimeoutMs?: number;
  clientGraceMs?: number;
  writeAnswerMs?: number; // the client deadline of a COMMIT / a write outside a transaction (limits.ts WRITE_ANSWER_MS)
  trace?: (message: string) => void;
}

type Gen = { id: number; pool: InnerPool; clients: Set<PoolClient>; busy: Set<PoolClient>; retired: boolean };
type ClientState = { gen: Gen; broken: boolean; held: boolean; serverMs: number | undefined; inTx: boolean };
type Waiter = { grant: () => void; timer: ReturnType<typeof setTimeout> };

// statements that end or tune a transaction: no SET is sent before them (a SET inside an aborted transaction fails)
const NO_SET = /^\s*(\/\*.*?\*\/\s*)?(SET|RESET|COMMIT|ROLLBACK|ABORT|END|SAVEPOINT|RELEASE)\b/is;
const ENDS_TX = /^\s*(\/\*.*?\*\/\s*)?(COMMIT|ROLLBACK|ABORT|END)\b/is;
const BEGINS_TX = /^\s*(\/\*.*?\*\/\s*)?(BEGIN|START\s+TRANSACTION)\b/is;
// ROLLBACK TO [SAVEPOINT] x undoes work after a savepoint and leaves the transaction OPEN: for the pool's `inTx` it is not an end (ENDS_TX still matches it for the SET bookkeeping)
const ROLLS_BACK_TO = /^\s*(\/\*.*?\*\/\s*)?ROLLBACK(\s+(WORK|TRANSACTION))?\s+TO\b/is;
const leavesTx = (text: string) => ENDS_TX.test(text) && !ROLLS_BACK_TO.test(text);
function textOf(q: unknown): string {
  if (typeof q === "string") return q;
  if (Array.isArray(q)) return String(q[0] ?? "");
  return String((q as { text?: unknown } | null | undefined)?.text ?? "");
}

export class ResilientPool {
  #factory: PoolFactory;
  #gen: Gen;
  #state = new WeakMap<PoolClient, ClientState>();
  #generations = 1;
  #free: number;
  #waiters: Waiter[] = [];
  #bound: number;
  #maxUnanswered: number;
  #probeEvery: number;
  #unanswered = new Set<object>(); // connect attempts that timed out and have not settled
  #probing = false;
  #lastProbeAt = -Infinity;
  #trace?: (m: string) => void;
  #limits: Readonly<Record<string, number>>;
  #queryMs: number;
  #grace: number;
  #writeMs: number;

  constructor(factory: PoolFactory, size = 8, opts: PoolOptions = {}) {
    this.#factory = factory;
    this.#free = size;
    this.#bound = opts.connectBoundMs ?? CONNECT_BOUND_MS;
    this.#maxUnanswered = opts.maxUnanswered ?? MAX_UNANSWERED_CONNECTS;
    this.#probeEvery = opts.probeIntervalMs ?? PROBE_INTERVAL_MS;
    this.#trace = opts.trace;
    this.#limits = opts.queryLimits ?? LIMITS;
    this.#queryMs = opts.queryTimeoutMs ?? QUERY_TIMEOUT_MS;
    this.#grace = opts.clientGraceMs ?? CLIENT_GRACE_MS;
    this.#writeMs = opts.writeAnswerMs ?? WRITE_ANSWER_MS;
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
  // permits not in use; for tests and the lab (free + borrowed + connecting is always the pool size)
  get free(): number {
    return this.#free;
  }
  // connect attempts that timed out and have not settled yet; for tests and the lab
  get unanswered(): number {
    return this.#unanswered.size;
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
    const t0 = performance.now();
    await this.#acquire(this.#bound);
    this.#t(`connect: permit after ${performance.now() - t0} ms (waiting ${this.#waiters.length}, unanswered ${this.#unanswered.size})`);
    let probe = false;
    if (this.#unanswered.size >= this.#maxUnanswered) {
      const now = performance.now();
      if (this.#probing || now - this.#lastProbeAt < this.#probeEvery) {
        this.#giveBackPermit();
        this.#t(`connect: refused at once, ${this.#unanswered.size} attempts unanswered`);
        throw new Error(`database pool: connect did not answer within ${this.#bound} ms (${this.#unanswered.size} earlier attempts are still unanswered; not opening another)`);
      }
      probe = true; // one attempt is let through to find out whether the database answers again
      this.#probing = true;
      this.#lastProbeAt = now;
    }
    const gen = this.#gen;
    const attempt = gen.pool.connect();
    const token = {};
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        this.#unanswered.add(token); // abandoned, not settled: its socket is still open
        this.#lastProbeAt = performance.now(); // the next probe is one interval after the latest abandoned attempt
        reject(new Error(`database pool: connect did not answer within ${this.#bound} ms`));
      }, Math.max(1, this.#bound - (performance.now() - t0))); // what is LEFT of the caller's bound: waiting and connecting share one
    });
    // a client that arrives after its caller gave up: closed and handed back to its (retired) generation, never leaked
    attempt.then((late) => {
      this.#unanswered.delete(token);
      if (!timedOut) return;
      this.#t(`connect: an abandoned attempt answered late (unanswered now ${this.#unanswered.size})`);
      this.#t(`connect: late client closed (gen ${gen.id})`);
      late.end().catch(() => {}).finally(() => {
        try {
          late.release();
        } catch { /* the library's stack is gone */ }
      });
    }, (e) => {
      if (timedOut) this.#t(`connect: an abandoned attempt failed late (unanswered now ${this.#unanswered.size - (this.#unanswered.has(token) ? 1 : 0)}): ${String(e).slice(0, 60)}`);
      this.#unanswered.delete(token);
    });
    let c: PoolClient;
    try {
      c = await Promise.race([attempt, bound]);
    } catch (e) {
      this.#t(`connect: failed after ${performance.now() - t0} ms in gen ${gen.id}: ${String(e).slice(0, 80)}`);
      this.#giveBackPermit();
      this.#retire(gen); // the slot the library took for this connect is gone with its generation
      throw e;
    } finally {
      clearTimeout(timer);
      if (probe) this.#probing = false;
    }
    this.#unanswered.clear(); // the database answered: whatever is still unanswered is dead or will settle on its own
    this.#t(`connect: ok after ${performance.now() - t0} ms in gen ${gen.id}`);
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

  // Before a statement whose server limit differs from the session's, set it (one extra round trip, only on a change). A refusal by the server is
  // not the caller's error: the statement itself then answers truthfully (and the session value is unknown until the next try).
  async #ensureServerLimit(orig: (...a: unknown[]) => Promise<unknown>, st: ClientState, text: string, want: number): Promise<void> {
    if (st.serverMs === want || NO_SET.test(text)) return;
    try {
      await orig(`SET statement_timeout = ${Math.floor(want)}`);
      st.serverMs = want;
    } catch (e) {
      if (e instanceof PostgresError) {
        st.serverMs = undefined;
        return;
      }
      throw e;
    }
  }

  #instrument(c: PoolClient): ClientState {
    // serverMs: the statement_timeout the server session has now. A new connection starts at the default (pool.ts passes it as a start-up option);
    // undefined = not known, sent again before the next statement.
    const dfltServer = this.#queryMs;
    const st: ClientState = { gen: this.#gen, broken: false, held: false, serverMs: dfltServer, inTx: false };
    this.#state.set(c, st);
    // deno-lint-ignore no-explicit-any
    const anyc = c as any;
    const origEnd = anyc.end.bind(c);
    anyc.end = () => {
      st.serverMs = dfltServer; // the next connection of this client starts at the default
      return origEnd();
    };
    for (const m of ["queryObject", "queryArray"]) {
      const orig = anyc[m].bind(c);
      anyc[m] = async (...a0: unknown[]) => {
        const q0 = performance.now();
        const a = encodeByteArgs(a0); // a Uint8Array argument becomes its bytea text here, in one fast pass (bytes_arg.ts)
        const text = textOf(a[0]);
        const limit = limitOf(text, this.#limits, this.#queryMs);
        let timer: ReturnType<typeof setTimeout> | undefined;
        // The client deadline (rw-db-query-timeout): when the server does not answer in time the connection is CLOSED (never reused: broken, so the
        // generation retires on release) and the caller gets a DbTimeoutError. Nothing here sends the statement again. A statement the server is
        // still running when its socket closes is atomic, whole or not at all, and the pool cannot tell which: outcome "unknown".
        // The bound is one plain figure per limit: limit + grace (11.5 s for the default). Our own thread must not hold the event loop for seconds while a socket
        // waits to be read (test 2, S2): the one thing that did, the driver's encoding of a big byte argument, is done here, fast, BEFORE the timer is armed (bytes_arg.ts).
        // rw-db-query-timeout (v16 landing B1): something that may already be committing waits longer for its ANSWER (limits.ts WRITE_ANSWER_MS); the server limit is unchanged
        const bound = mayBeCommitting(text, st.inTx) ? Math.max(limit + this.#grace, this.#writeMs) : limit + this.#grace;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            st.serverMs = dfltServer;
            origEnd().catch(() => {}); // not awaited: a Terminate written to a dead peer can stall
            reject(new DbTimeoutError(bound, tagOf(text)));
          }, bound);
        });
        deadline.catch(() => {});
        const work = (async () => {
          await this.#ensureServerLimit(orig, st, text, limit);
          const r = await orig(...a);
          if (BEGINS_TX.test(text)) st.inTx = true;
          if (leavesTx(text)) st.inTx = false;
          // a rollback undoes a session SET made inside the transaction it ends
          if (ENDS_TX.test(text) && st.serverMs !== dfltServer) st.serverMs = undefined;
          return r;
        })();
        work.catch(() => {}); // an answer or failure after the deadline is dropped
        try {
          return await Promise.race([work, deadline]);
        } catch (e) {
          if (isConnectionBroken(e)) st.broken = true;
          if (leavesTx(text)) st.inTx = false;
          if (ENDS_TX.test(text) && st.serverMs !== dfltServer) st.serverMs = undefined;
          this.#t(`query failed after ${performance.now() - q0} ms (gen ${st.gen.id}, broken=${st.broken}): ${String(e).slice(0, 80)}`);
          throw e;
        } finally {
          clearTimeout(timer);
        }
      };
    }
    const release = c.release.bind(c);
    c.release = () => {
      if (!st.held) return; // a second release() of the same borrow is ignored: no second permit, and the library never holds one client twice
      st.held = false;
      const g = st.gen;
      g.busy.delete(c);
      this.#giveBackPermit();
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
