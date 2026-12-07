/**
 * retry-backoff - the change watch's retry of a compile that left failed entities (rw-wiki-hidden-source, round 3).
 *
 * A compile that hits a transient LLM failure records the entity ids in .failed-entity-ids.json and advances the watermark;
 * before this, nothing retried them until some unrelated change triggered a compile. While that ledger is NOT empty the
 * watch now schedules a retry compile, with a doubling, capped backoff so a model that stays down is never hammered:
 * the first retry waits `baseMs`, then 2x, 4x ... up to `capMs`. An empty ledger resets everything.
 * Pure: the caller keeps `state` ({ attempts, notBefore }) between ticks.
 */
export function retryDelayMs(attempt, baseMs, capMs) {
  return Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

export function planRetry(state, { nowMs, failedCount, baseMs, capMs }) {
  if (!(failedCount > 0)) return { fire: false, state: { attempts: 0, notBefore: 0 } };
  if (!state || !state.notBefore) return { fire: false, state: { attempts: 0, notBefore: nowMs + retryDelayMs(1, baseMs, capMs) } };
  if (nowMs < state.notBefore) return { fire: false, state };
  const attempts = state.attempts + 1;
  return { fire: true, state: { attempts, notBefore: nowMs + retryDelayMs(attempts + 1, baseMs, capMs) } };
}

/**
 * The settled-change compile's gate (round 6, review finding 3). Back off ONLY when the last compile THREW (it held the
 * watermark, so the same work is due again and hammering it helps nobody). A compile that COMPLETED, even with failures
 * (recipe / synthesis / row failures: ledgered, watermark advanced), must not delay the next real change - a suppress waits for
 * nothing but its own settle. Returns { proceed, state, attempts }.
 */
export function watchGate(state, { lastCompileThrew, nowMs, baseMs, capMs }) {
  if (!lastCompileThrew) return { proceed: true, state: { attempts: 0, notBefore: 0 }, attempts: 0 };
  const plan = planRetry(state, { nowMs, failedCount: 1, baseMs, capMs });
  return { proceed: plan.fire, state: plan.state, attempts: plan.state.attempts };
}
