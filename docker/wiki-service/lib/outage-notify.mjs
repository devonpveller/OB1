/**
 * outage-notify - the wiki-service's notification for a compile that could
 * not run because the DATABASE was unavailable (rw-p1a-render attempt 4,
 * tester NA3-3: such a compile failed loudly in the log, held its watermark,
 * and put NOTHING in the research notification sink).
 *
 * One `transient` notification (the class of the outage row write,
 * "row write failed: database unavailable") per OUTAGE: compiles that keep
 * failing during the same outage are logged, not notified again; a compile
 * that completes ends the outage, so the next one is notified. A failure the
 * compile's own recipe already notified as transient (its stderr carries a
 * "[notify] transient:" line) is not notified twice. The watermark is the
 * caller's: compile()'s failure path never persists state.
 *
 * rw-wiki-compile-portions: a compile step stopped by the time limit or a
 * signal is a notice of its own with its own reason (STOPPED). Its
 * stderr may hold an old "timeout" warning, which used to read as an outage.
 *
 * PURE apart from the injected notify/forget (compile-notify.mjs) and the
 * classifier (wiki-pages.mjs isDatabaseUnavailableError), so the build gate
 * tests it without /recipes.
 */
export const OUTAGE_SUBJECT = "compile failed: database unavailable (wiki-service)";

// One subject per KIND of stop: the database keeps one row per subject for good, with its first error
// (post_research_notification), so one subject for all told a reader about the time limit "killed by signal SIGKILL". `latest`
// makes the row show the newest reason of its kind (compile-notify.mjs).
export const STOPPED = {
  "time-limit": "part of a compile stopped: time limit (wiki-service)",
  signal: "part of a compile stopped: killed from outside (wiki-service)",
  output: "part of a compile stopped: too much output (wiki-service)",
};

export function createOutageNotifier({ isUnavailable, notify, forget, outDir, log = console.error }) {
  let open = false;
  const stopped = new Set(); // kinds notified since the last compile without a failure
  return {
    // failure: child-failure.mjs's parts, when a compile step's process ended the compile
    async onFailed(message, childStderr = "", failure = null) {
      const msg = String(message ?? "");
      if (failure && STOPPED[failure.kind]) {
        if (stopped.has(failure.kind)) return { notified: false, reason: "this kind of stop is already notified" };
        stopped.add(failure.kind);
        try {
          await notify({ cls: "transient", subject: STOPPED[failure.kind], error: msg, outDir, latest: true });
          return { notified: true, reason: failure.kind };
        } catch (e) {
          log(`[wiki-service] notification of the stopped compile FAILED: ${e?.message || e}`);
          return { notified: false, reason: `notification failed: ${e?.message || e}` };
        }
      }
      if (!isUnavailable(msg)) return { notified: false, reason: "not a database outage" };
      if (/\[notify\] transient:/.test(String(childStderr ?? ""))) {
        open = true;
        return { notified: false, reason: "the compile already notified this outage" };
      }
      if (open) return { notified: false, reason: "the same outage is already notified" };
      open = true;
      try {
        await notify({ cls: "transient", subject: OUTAGE_SUBJECT, error: msg.slice(0, 300), outDir, latest: true });
        log(`[wiki-service] database outage: one transient notification sent (${OUTAGE_SUBJECT}); the watermark is held`);
        return { notified: true, reason: "database outage" };
      } catch (e) {
        log(`[wiki-service] database outage notification FAILED: ${e?.message || e}`);
        return { notified: false, reason: `notification failed: ${e?.message || e}` };
      }
    },
    onCompleted() {
      for (const kind of stopped) {
        try { forget({ cls: "transient", subject: STOPPED[kind] }); } catch { /* best effort */ }
      }
      stopped.clear();
      if (!open) return;
      open = false;
      try { forget({ cls: "transient", subject: OUTAGE_SUBJECT }); } catch { /* best effort */ }
    },
  };
}
