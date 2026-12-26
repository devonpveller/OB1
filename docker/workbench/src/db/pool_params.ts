// rw-upload-pool-reconnect: the ONE place that says how the workbench builds a protected database pool, so the main pool (pool.ts) and the upload
// store's worker (util/upload_store_worker.ts, which has its own pool in its own thread) cannot drift apart: the rules live in resilient_pool.ts (a bounded
// connect, a cap on abandoned attempts, permits given back on every path, no caller stranded on a retired generation) and in the driver parameters here.
//
// Imports nothing of the workbench (no config.ts, no pool.ts): the worker gets its connection details by message and must not load the main pool.
import { Pool } from "postgres";
import { ResilientPool, type PoolOptions } from "./resilient_pool.ts";
import { QUERY_TIMEOUT_MS } from "./limits.ts";

export type Conn = { hostname: string; port: number; database: string; user: string; password: string };

// `connection: { attempts: 0 }` (rw-wb-db-pool-reconnect, review 1 B1): the driver's switch for "never reconnect inside a statement". deno-postgres v0.19.3
// reads it in Connection.startup(): the FIRST connect of a client (is_reconnection false) still makes one try, which is what the pool's own connects use;
// a statement on a client whose connection was lost (Connection.query: `if (!this.connected) await this.startup(true)`) throws "The client has been
// disconnected" at once. Without it that statement, the ROLLBACK after a failed transaction included, opened a NEW connection inside the statement - past
// the pool's 10 s bound, its cap and its probe - and kept its permit until that socket settled. It also means a statement after a swallowed connection
// error inside a transaction fails instead of running on a new connection OUTSIDE the transaction with COMMIT reporting success.
// rw-db-query-timeout: `statementTimeoutMs` is the SERVER limit every connection of the pool starts with (the pool's default limit; resilient_pool.ts closes the
// connection CLIENT_GRACE_MS later when the server does not answer at all). It comes from the same number the ResilientPool gets, so the two cannot differ.
export function poolParams(conn: Conn, statementTimeoutMs: number = QUERY_TIMEOUT_MS) {
  return {
    hostname: conn.hostname,
    port: conn.port,
    database: conn.database,
    user: conn.user,
    password: conn.password,
    connection: { attempts: 0 },
    // jit = off: PostgreSQL cannot be interrupted while LLVM compiles a statement whose estimated cost passes jit_above_cost (100000), so a statement_timeout of
    // 3 s was overrun by 5 to 10 s on a busy processor (measured, rw-db-query-timeout round 3: knowledge.ts leads 8 to 12 s with jit on, 0.6 to 2.4 s with it off). A server
    // limit that can be overrun makes the client's later limit cut the connection where the server would have cancelled: the outcome of a write turns from certain to unknown.
    options: { statement_timeout: String(statementTimeoutMs), jit: "off" },
  };
}

// A protected pool of `size` connections over the library's Pool (lazy: no connection until one is asked for).
export function protectedPool(conn: Conn, size: number, opts: PoolOptions = {}): ResilientPool {
  const ms = opts.queryTimeoutMs ?? QUERY_TIMEOUT_MS;
  return new ResilientPool(() => new Pool(poolParams(conn, ms), size, true), size, { ...opts, queryTimeoutMs: ms });
}
