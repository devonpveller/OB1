/**
 * run-child - one compile step as a child process, and in words why it ended (rw-wiki-compile-portions).
 *
 * onMessage gets the child's reports one after the other. They come over node's message channel, not over the printed output:
 * entity names are printed there. runChild returns only when the child is GONE, its channel is read to the end and every
 * report is dealt with - so a page whose report was the child's last act is not blamed. When onMessage throws (the state cannot
 * be saved), the child is killed, waited for, and the error is thrown: nobody writes on behind a compile that has ended. When
 * onMessage returns false the channel is closed, and the child ends itself (generate-wiki.mjs), as it does when this process
 * dies.
 *
 * The service used to report the FIRST 1000 characters of stderr, where the oldest warning stands: five compiles in a row were
 * killed by the time limit and each was reported as a "slug collision". Here the reason comes first, then the END of stderr.
 */
import { spawn } from "node:child_process";

const KEEP = 64 * 1024; // characters of output kept, from the end
export const STDERR_TAIL = 600;

export async function runChild(args, { env, limitMs, stuckMs = 0, onMessage = null }) {
  const t0 = Date.now();
  const r = { code: null, signal: null, stdout: "", stderr: "", ms: 0, ended: null, spawnError: null };
  const p = spawn("node", args, { env, stdio: ["ignore", "pipe", "pipe", ...(onMessage ? ["ipc"] : [])] });
  let quiet = null;
  let thrown = null;
  let chain = Promise.resolve();
  const end = (why) => { r.ended ??= why; p.kill(); };
  const alive = () => { clearTimeout(quiet); if (stuckMs) quiet = setTimeout(() => end("stuck"), stuckMs); };
  const limit = setTimeout(() => end("limit"), limitMs);
  alive();
  for (const s of ["stdout", "stderr"]) p[s].setEncoding("utf8").on("data", (d) => { alive(); r[s] = (r[s] + d).slice(-KEEP); });
  // the process has exited, its output is read to the end, and so is its channel. (Not "close": node never emits it once this
  // side has closed the channel.)
  const failed = new Promise((res) => { p.on("error", (e) => { if (p.pid === undefined) { r.spawnError = e; res(); } }); });
  const gone = [
    new Promise((res) => { p.on("exit", (code, signal) => { r.code = code; r.signal = signal; res(); }); }),
    ...[p.stdout, p.stderr].map((s) => new Promise((res) => { s.on("close", res); })),
  ];
  if (onMessage) {
    gone.push(new Promise((res) => { p.on("disconnect", res); }));
    p.on("message", (m) => {
      alive();
      chain = chain.then(async () => { if (!thrown && await onMessage(m) === false && p.connected) p.disconnect(); })
        .catch((e) => { thrown = e; p.kill("SIGKILL"); });
    });
  }
  await Promise.race([Promise.all(gone), failed]);
  clearTimeout(quiet);
  clearTimeout(limit);
  await chain;
  if (thrown) throw thrown;
  r.ms = Date.now() - t0;
  return r;
}

const min = (ms) => (ms / 60_000).toFixed(1);
/** The error of a step that did not end by itself: message = the reason and the end of stderr, `failure` = its parts. */
export function childError(r, { step, limitMs, stuckMs = 0 }) {
  const [kind, why] = r.spawnError ? ["start", `did not run: ${r.spawnError.message}`]
    : r.ended === "stuck" ? ["time-limit", `killed by the time limit: nothing had moved for ${min(stuckMs)} min (after ${min(r.ms)} min, signal ${r.signal})`]
    : r.ended === "limit" ? ["time-limit", `killed by the time limit after ${min(r.ms)} min (limit ${min(limitMs)} min, signal ${r.signal})`]
    : r.signal ? ["signal", `killed by signal ${r.signal} after ${min(r.ms)} min (not by the time limit)`]
    : ["exit", `ended with exit code ${r.code} after ${min(r.ms)} min`];
  const tail = r.stderr.trim().slice(-STDERR_TAIL);
  return Object.assign(new Error(`${step} ${why}${tail ? `; end of its error output: ${tail}` : ""}`), {
    failure: { kind, step, signal: r.signal, code: r.code, elapsed_min: Number(min(r.ms)), limit_min: Number(min(limitMs)) }, stderr: r.stderr,
  });
}
