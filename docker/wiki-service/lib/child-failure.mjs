/**
 * child-failure - why a compile step (a child process) ended, in words (rw-wiki-compile-portions).
 *
 * The service used to report the first 1000 characters of the child's stderr, where the OLDEST warning stands: five compiles
 * in a row were killed by the time limit and each was reported as a "slug collision". Here the reason comes first, then the
 * END of stderr.
 */
export const STDERR_TAIL = 600;
const min = (ms) => (ms / 60_000).toFixed(1);

export function describeChildFailure(e, { step, elapsedMs, limitMs, stuckMs = 0 }) {
  let kind;
  let why;
  if (e?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    kind = "output";
    why = "stopped: it wrote more output than the service accepts";
  } else if (e?.killed && stuckMs) {
    kind = "time-limit";
    why = `killed by the time limit: nothing had moved for ${min(stuckMs)} min (after ${min(elapsedMs)} min, signal ${e.signal || "unknown"})`;
  } else if (e?.killed) {
    kind = "time-limit";
    why = `killed by the time limit after ${min(elapsedMs)} min (limit ${min(limitMs)} min, signal ${e.signal || "unknown"})`;
  } else if (e?.signal) {
    kind = "signal";
    why = `killed by signal ${e.signal} after ${min(elapsedMs)} min (not by the time limit of ${min(limitMs)} min)`;
  } else if (typeof e?.code === "number") {
    kind = "exit";
    why = `ended with exit code ${e.code} after ${min(elapsedMs)} min`;
  } else {
    kind = "start";
    why = `did not run: ${e?.code || ""} ${e?.message || e}`.replace(/\s+/g, " ").slice(0, 300);
  }
  const tail = String(e?.stderr || "").trim().slice(-STDERR_TAIL);
  return {
    kind, step, signal: e?.signal || null, code: e?.code ?? null,
    elapsed_min: Number(min(elapsedMs)), limit_min: Number(min(limitMs)),
    text: `${step} ${why}${tail ? `; end of its error output: ${tail}` : ""}`,
  };
}

/** The error a failed step throws: message = the whole text, `failure` = its parts (status, notice), `stderr` = the child's. */
export function childError(e, ctx) {
  const failure = describeChildFailure(e, ctx);
  return Object.assign(new Error(failure.text), { failure, stderr: String(e?.stderr || ""), stdout: String(e?.stdout || "") });
}
