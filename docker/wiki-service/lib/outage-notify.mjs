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
 * signal is a notice of its own with its own reason (STOPPED_SUBJECT). Its
 * stderr may hold an old "timeout" warning, which used to read as an outage.
 *
 * PURE apart from the injected notify/forget (compile-notify.mjs) and the
 * classifier (wiki-pages.mjs isDatabaseUnavailableError), so the build gate
 * tests it without /recipes.
 */
export const OUTAGE_SUBJECT = "compile failed: database unavailable (wiki-service)";

export const STOPPED_SUBJECT = "compile stopped before it was done (wiki-service)";
const STOPPED = new Set(["time-limit", "signal", "output"]);

export function createOutageNotifier({ isUnavailable, notify, forget, outDir, log = console.error }) {
  let open = false;
  let stopped = false;
  return {
    // failure: child-failure.mjs's parts, when a compile step's process ended the compile
    async onFailed(message, childStderr = "", failure = null) {
      const msg = String(message ?? "");
      if (failure && STOPPED.has(failure.kind)) {
        if (stopped) return { notified: false, reason: "this stop is already notified" };
        stopped = true;
        try {
          await notify({ cls: "transient", subject: STOPPED_SUBJECT, error: msg, outDir });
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
        await notify({ cls: "transient", subject: OUTAGE_SUBJECT, error: msg.slice(0, 300), outDir });
        log(`[wiki-service] database outage: one transient notification sent (${OUTAGE_SUBJECT}); the watermark is held`);
        return { notified: true, reason: "database outage" };
      } catch (e) {
        log(`[wiki-service] database outage notification FAILED: ${e?.message || e}`);
        return { notified: false, reason: `notification failed: ${e?.message || e}` };
      }
    },
    onCompleted() {
      if (stopped) {
        stopped = false;
        try { forget({ cls: "transient", subject: STOPPED_SUBJECT }); } catch { /* best effort */ }
      }
      if (!open) return;
      open = false;
      try { forget({ cls: "transient", subject: OUTAGE_SUBJECT }); } catch { /* best effort */ }
    },
  };
}
