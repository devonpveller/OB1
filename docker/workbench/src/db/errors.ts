// deno-postgres surfaces the SQLSTATE on the thrown error's `.fields.code`.
// 23505 = unique_violation (used for slug de-collision).
export function isUniqueViolation(err: unknown): boolean {
  // deno-postgres PostgresError shape.
  const code = (err as { fields?: { code?: string } } | undefined)?.fields?.code;
  return code === "23505";
}

// rw-db-query-timeout: a statement the DATABASE DID NOT ANSWER within its limit; the pool closed the connection and gave up on it. What the caller may
// say: for a write, "it may or may not have been saved" (outcome "unknown"): the statement is atomic, so it is either applied whole or not at all,
// but the pool cannot tell which, and it NEVER sends it again. When the server is alive and the statement is merely too slow, the server cancels it
// first (statement_timeout, SQLSTATE 57014, answered as a PostgresError): that one is rolled back for certain and is not this class.
export class DbTimeoutError extends Error {
  readonly outcome = "unknown" as const;
  constructor(readonly limitMs: number, readonly tag: string | null) {
    super(`database did not answer within ${limitMs} ms${tag ? ` (limit:${tag})` : ""}; the connection was closed and the statement may or may not have been applied`);
    this.name = "DbTimeoutError";
  }
}
