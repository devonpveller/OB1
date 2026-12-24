// rw-app-gate-under-load: how the image gate judges a finished vitest run.
//
// vitest 3.2.4 sends every test update from a worker to the main process with a call that has a fixed 60 s limit (birpc DEFAULT_TIMEOUT in
// vitest/dist/chunks/index.B521nVV-.js, used by createRuntimeRpc in chunks/rpc.-pEldfrD.js; vitest passes no other value and has no setting for it).
// On a computer that is busy (the main process or the worker not getting the processor for a minute) the reply is late, the worker throws
// `[vitest-worker]: Timeout calling "onTaskUpdate"` and vitest counts it as an unhandled error: exit code 1 although every test passed. The main process
// has already recorded the update by then (Vitest's updated() calls state.updateTasks(update) before it replies), so no result is lost.
//
// The tolerance is exactly this: that one error (name Error, that message), and only when every file has reported all of its results and none failed.
// Any other unhandled error, any failed test, any file or test with no result keeps vitest's own exit code. Never the global "ignore unhandled errors".
export const TOLERATED_MESSAGE = '[vitest-worker]: Timeout calling "onTaskUpdate"';

const isTolerated = (e) => !!e && typeof e === "object" && (e.name === undefined || e.name === "Error") && e.message === TOLERATED_MESSAGE;

// every test and suite of the file has a result that is a pass, a skip or a todo (none failed, none still running or never reported)
function complete(task) {
  const state = task?.result?.state;
  if (state !== "pass" && state !== "skip" && state !== "todo") return false;
  if (Array.isArray(task.tasks)) return task.tasks.every(complete);
  return true;
}

/** files: vitest's File tasks (state.getFiles()); errors: state.getUnhandledErrors(); failedTests: state.getCountOfFailedTests().
 *  vitestExitCode: the exit code vitest itself would give. Returns { code, note }: `note` is the line to print when the tolerance was used. */
export function judge({ files, errors, failedTests, vitestExitCode }) {
  const unhandled = Array.isArray(errors) ? errors : [];
  if (vitestExitCode === 0 || unhandled.length === 0) return { code: vitestExitCode ?? 0, note: null };
  if (!unhandled.every(isTolerated)) return { code: vitestExitCode, note: null };
  if (failedTests > 0) return { code: vitestExitCode, note: null };
  if (!Array.isArray(files) || files.length === 0 || !files.every(complete)) return { code: vitestExitCode, note: null };
  return {
    code: 0,
    note: `gate: ${unhandled.length} unhandled "${TOLERATED_MESSAGE}" error(s) ignored: vitest's worker-to-main call timed out (60 s, fixed) on a busy computer, but all ${files.length} files reported all their results and none failed. Any other error still fails the build.`,
  };
}
