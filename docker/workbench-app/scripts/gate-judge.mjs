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

// What vitest 3.2.4 really leaves in state.getFiles() (read from a real run, see test/gate-wrapper.test.ts and the findings of round 6):
//   a test that ran            mode "run"  result.state "pass" | "fail"
//   it.skip, it.todo, .only's others, the children of a skipped suite or of a skipIf suite: mode "skip" or "todo" and NO result at all
//   a skipped suite            mode "skip" result.state "skip"; ctx.skip() inside a test: mode "skip" result.state "skip"
//   an empty suite, a failing beforeAll, a file with no suite: result.state "fail" (the children of a failed suite: mode "skip", result "skip")
//   a test or file that was queued but never reported: mode "run" and NO result: this is the one that must stay incomplete
// A task is complete when it was never meant to run (mode skip or todo) and nothing of it failed, or when it ran and passed (or skipped itself); its children are always checked.
function complete(task) {
  if (!task || typeof task !== "object") return false;
  const state = task.result?.state;
  if (state === "fail" || state === "run" || state === "queued") return false;
  const neverMeant = task.mode === "skip" || task.mode === "todo";
  if (!neverMeant && state !== "pass" && state !== "skip" && state !== "todo") return false; // meant to run and has no verdict
  if (Array.isArray(task.tasks)) return task.tasks.every(complete);
  return true;
}

/** how many files do not count as complete (for the summary line and for tests) */
export const incompleteFiles = (files) => (Array.isArray(files) ? files.filter((f) => !complete(f)).length : 0);
const countTests = (t) => (Array.isArray(t.tasks) ? t.tasks.reduce((n, c) => n + countTests(c), 0) : t.type === "test" || t.type === undefined ? 1 : 0);
/** the line `GATE_SUMMARY=1` asks the wrapper to print: how many files and tests were seen and how many files are incomplete */
export const summary = (files) => `gate: ${files.length} files, ${files.reduce((n, f) => n + countTests(f), 0)} tests seen, ${incompleteFiles(files)} incomplete files`;

/** expectedFiles: how many test files the config selects (ctx.globTestSpecifications()), so that a file missing from the state is noticed. files: vitest's File tasks (state.getFiles()); errors: state.getUnhandledErrors(); failedTests: state.getCountOfFailedTests().
 *  vitestExitCode: the exit code vitest itself would give. Returns { code, note }: `note` is the line to print when the tolerance was used. */
export function judge({ files, errors, failedTests, vitestExitCode, expectedFiles }) {
  const unhandled = Array.isArray(errors) ? errors : [];
  if (vitestExitCode === 0 || unhandled.length === 0) return { code: vitestExitCode ?? 0, note: null };
  if (!unhandled.every(isTolerated)) return { code: vitestExitCode, note: null };
  if (failedTests > 0) return { code: vitestExitCode, note: null };
  if (!Array.isArray(files) || files.length === 0 || !files.every(complete)) return { code: vitestExitCode, note: null };
  if (typeof expectedFiles === "number" && files.length !== expectedFiles) return { code: vitestExitCode, note: null }; // a file that never even started is not in vitest's state at all (read from a real bail run): count them against the files the config selects
  return {
    code: 0,
    note: `gate: ${unhandled.length} unhandled "${TOLERATED_MESSAGE}" error(s) ignored: vitest's worker-to-main call timed out (60 s, fixed) on a busy computer, but all ${files.length} files reported all their results and none failed. Any other error still fails the build.`,
  };
}
