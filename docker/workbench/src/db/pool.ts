// Repository-layer Postgres access (G8/§14.5). The workbench talks to
// openbrain-db DIRECTLY via deno-postgres for write paths, so a logical unit
// (import = source + chunks + links) lands in ONE transaction. Reads may use
// PostgREST (see rest.ts), but anything multi-row + mutating goes through
// withTransaction here.
import { Pool, type PoolClient } from "postgres";
import { config } from "../config.ts";
import { ResilientPool } from "./resilient_pool.ts";
import { QUERY_TIMEOUT_MS, serverLimitOf } from "./limits.ts";

// Exported for the retrieval contract (src/contracts/wiring.ts), which shares this pool.
// rw-wb-db-pool-reconnect: not the library's Pool itself but generations of it (resilient_pool.ts): a database restart used to leave dead
// sockets in the pool for good (sign-in down until the workbench was restarted by hand, 2026-12-20). Lazy: no connection until a request
// needs one. A workbench that STARTS while the database is down therefore does not fail at once: main.ts waits for the database
// (src/db/start_wait.ts) before its start-up clean-up and before it listens, so the clean-up of interrupted jobs still runs once.
//
// `connection: { attempts: 0 }` (review 1, B1): the driver's switch for "never reconnect inside a statement". deno-postgres v0.19.3 reads it in
// Connection.startup(): the FIRST connect of a client (is_reconnection false) still makes one try, which is what the pool's own connects use;
// a statement on a client whose connection was lost (Connection.query: `if (!this.connected) await this.startup(true)`) now throws "The client
// has been disconnected" at once. Without it that statement, the ROLLBACK after a failed transaction included, opened a NEW connection inside the
// statement - past the pool's 10 s bound, its cap and its probe - and kept its permit until that socket settled: with the database accepting and
// never answering, 8 cut transactions took all 8 permits for good. It also means a statement after a swallowed connection error inside a
// transaction fails instead of running on a new connection OUTSIDE the transaction with COMMIT reporting success.
export const pool = new ResilientPool(() =>
  new Pool(
    {
      hostname: config.db.host,
      port: config.db.port,
      database: config.db.database,
      user: config.db.user,
      password: config.db.password,
      connection: { attempts: 0 },
      // rw-db-query-timeout: the SERVER cancels a statement that runs past the default limit minus its margin (8.5 s) and rolls it back for certain;
      // resilient_pool.ts closes the connection at QUERY_TIMEOUT_MS when the server does not answer at all. A statement tagged for a longer limit
      // (limits.ts) gets its own SET before it runs.
      options: { statement_timeout: String(serverLimitOf(QUERY_TIMEOUT_MS)) },
    },
    config.db.poolSize,
    true,
  ),
  config.db.poolSize,
  // DB_POOL_TRACE=1 logs pool events (connect waits, failures, retirements) with a timestamp: how a hung request is told from a slow one
  Deno.env.get("DB_POOL_TRACE") === "1" ? { trace: (m: string) => console.log(`[pool ${new Date().toISOString()}] ${m}`) } : {},
);

// Run `fn` inside a single BEGIN/COMMIT; ROLLBACK on any throw so a
// mid-sequence failure can never leave a half-written logical unit (G8).
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.queryObject("BEGIN");
    const result = await fn(client);
    await client.queryObject("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.queryObject("ROLLBACK");
    } catch { /* connection already broken — nothing to roll back */ }
    throw err;
  } finally {
    client.release();
  }
}

// Single-statement / read convenience that still uses the pooled pg connection
// (for queries that want the server-side pgvector operators, e.g. similarity).
export async function query<T>(
  text: string,
  args: unknown[] = [],
): Promise<T[]> {
  const client = await pool.connect();
  try {
    const res = await client.queryObject<T>(text, args);
    return res.rows;
  } finally {
    client.release();
  }
}

// Liveness probe for /health - a trivial round-trip. false on ANY failure: the compose healthcheck reads this field (db must be true), so it
// must never say true for a database that does not answer. `probe` is a seam for the unit test only.
export async function dbHealthy(probe: () => Promise<unknown> = () => query("SELECT 1")): Promise<boolean> {
  try {
    await probe();
    return true;
  } catch {
    return false;
  }
}
