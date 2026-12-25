// rw-upload-pool-reconnect: the ONE place that says how the workbench builds a protected database pool, so the main pool (pool.ts) and the upload
// store's worker (util/upload_store_worker.ts, which has its own pool in its own thread) cannot drift apart: the rules live in resilient_pool.ts (a bounded
// connect, a cap on abandoned attempts, permits given back on every path, no caller stranded on a retired generation) and in the driver parameters here.
//
// Imports nothing of the workbench (no config.ts, no pool.ts): the worker gets its connection details by message and must not load the main pool.
import { Pool } from "postgres";
import { ResilientPool, type PoolOptions } from "./resilient_pool.ts";

export type Conn = { hostname: string; port: number; database: string; user: string; password: string };

// `connection: { attempts: 0 }` (rw-wb-db-pool-reconnect, review 1 B1): the driver's switch for "never reconnect inside a statement". deno-postgres v0.19.3
// reads it in Connection.startup(): the FIRST connect of a client (is_reconnection false) still makes one try, which is what the pool's own connects use;
// a statement on a client whose connection was lost (Connection.query: `if (!this.connected) await this.startup(true)`) throws "The client has been
// disconnected" at once. Without it that statement, the ROLLBACK after a failed transaction included, opened a NEW connection inside the statement - past
// the pool's 10 s bound, its cap and its probe - and kept its permit until that socket settled. It also means a statement after a swallowed connection
// error inside a transaction fails instead of running on a new connection OUTSIDE the transaction with COMMIT reporting success.
export function poolParams(conn: Conn) {
  return {
    hostname: conn.hostname,
    port: conn.port,
    database: conn.database,
    user: conn.user,
    password: conn.password,
    connection: { attempts: 0 },
  };
}

// A protected pool of `size` connections over the library's Pool (lazy: no connection until one is asked for).
export function protectedPool(conn: Conn, size: number, opts: PoolOptions = {}): ResilientPool {
  return new ResilientPool(() => new Pool(poolParams(conn), size, true), size, opts);
}
