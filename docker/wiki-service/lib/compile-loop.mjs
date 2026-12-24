/**
 * compile-loop - the decisions of a compile (rw-wiki-compile-portions): what is written next, when a round is over, what
 * happens when a portion fails, what is set aside, and whether and when a stopped catch-up is taken up again.
 *
 * The effects come in as `io` (wiki-service.mjs wires them; compile-loop.test.mjs plays them):
 *   save(state)              write the state file; throws when it cannot
 *   withdraw(state)       -> { changed fields } after withdrawing what became hidden; throws when it cannot (fail closed)
 *   retryRows()              write rows whose retry is due; never throws
 *   list(mark)            -> every entity changed at or after the mark, oldest first
 *   write(ids, what)      -> { ms } when each page landed or stands on a record; else throws:
 *                              e.failure  the child process ended (child-failure.mjs)
 *                              e.away     the database or the model did not answer: says nothing about the pages
 *   failed()              -> the failed-page ledger
 *   setAside(id, reason)  -> true when the page is on record as set aside
 *   planned()             -> ids of entities that have no page (the backfill), best first
 *   sleep(ms), log(text), error(text), progress(object)
 *
 * WHAT STOPS WHAT. A failed withdrawal, an unreadable list or an unwritable state ends the compile (it throws). A failed
 * PORTION never does: it ends the writing of pages for this compile, and the once-per-compile steps still run.
 */
import {
  stillDue, nextPortion, advance, portionSize, learnSpeed, capAfterFailure, capAfterSuccess, retrySlice, hoursLeft, OVERLAP_MS,
} from "./catch-up.mjs";

export const MAX_DEATHS = 3; // child processes that may end badly before a compile stops writing pages
export const STRIKES = 2;    // times a page alone in its portion may end the process before it is set aside
const DAY = 24 * 3600_000;

/** The page a dead child was working on: the last "[wiki] #<id>" it printed, when it is one of its ids. */
export function lastStarted(stdout, ids) {
  const all = [...String(stdout || "").matchAll(/^\[wiki\] #(\d+) /gm)];
  const id = Number(all.at(-1)?.[1]);
  return ids.includes(id) ? id : null;
}

/**
 * A clock that ran ahead and was set back leaves marks in the future, and changes would be passed over until the real time
 * has caught up. A mark is never closer to the present than OVERLAP_MS, so one that is was saved by such a clock: how far
 * ahead is unknown, so the work goes back one day. `done` keeps what is not needed again.
 */
export function soberState(st, nowMs) {
  const out = { ...st };
  let changed = false;
  const mark = Date.parse(st.last_compile_iso);
  if (mark > nowMs + 60_000 || (st.watch_iso && mark > nowMs - OVERLAP_MS + 60_000)) { out.last_compile_iso = new Date(nowMs - DAY).toISOString(); changed = true; }
  // the service before this item saved the start of its last compile as the mark: take the overlap off once
  else if (!st.watch_iso && mark > nowMs - OVERLAP_MS) { out.last_compile_iso = new Date(nowMs - OVERLAP_MS).toISOString(); changed = true; }
  if (Date.parse(st.watch_iso) > nowMs + 60_000) { out.watch_iso = new Date(nowMs - DAY).toISOString(); changed = true; }
  return changed ? out : null;
}

const without = (list, ids) => (list || []).filter((x) => !ids.includes(x));

export async function runCatchUp({ state, io, cfg, now = Date.now }) {
  let st = { ...state };
  const save = async (patch) => { st = { ...st, ...patch }; await io.save(st); };
  const mark = (rows, ids, readAtMs) => { const a = advance({ mark: st.last_compile_iso, done: st.done, rows, ids, readAtMs }); return { last_compile_iso: a.mark, done: a.done }; };
  const size = (cap) => portionSize({ secPerPage: st.sec_per_page, targetMs: cfg.portionMs, limitMs: cfg.limitMs, cap });
  const withdraw = async () => { const p = await io.withdraw(st); await save({ ...p, unfinished: true }); };
  const firstRun = !st.last_compile_iso;
  const written = new Set(); // this compile's pages: the backfill never writes one of them again
  const failures = [];
  let deaths = 0;
  let pagesDone = 0;
  const start = now();
  const over = () => now() - start >= cfg.roundMs;

  // Run some pages. Returns { ms }, or null when they do not count: what follows from that is on record then.
  const run = async (ids, what, capKey) => {
    io.log(`${what}: ${ids.length} page(s)`);
    try {
      const r = await io.write(ids, what);
      pagesDone += ids.length;
      for (const id of ids) written.add(id);
      const strikes = { ...(st.strikes || {}) };
      for (const id of ids) delete strikes[id];
      st = { ...st, suspects: without(st.suspects, ids), strikes, [capKey]: capAfterSuccess(st[capKey]) };
      return r;
    } catch (e) {
      if (!e.failure && !e.away) throw e;
      failures.push(e);
      io.error(`${e.message}`);
      const patch = { [capKey]: capAfterFailure(ids.length) };
      if (e.failure && !e.away) {
        deaths++;
        if (ids.length > 1) {
          // the page it was at goes alone next time; if it was not that page, the smaller size finds it
          const s = lastStarted(e.stdout, ids);
          if (s !== null) patch.suspects = [...new Set([...(st.suspects || []), s])];
        } else {
          const id = ids[0];
          const n = (st.strikes?.[id] || 0) + 1;
          if (n >= STRIKES && await io.setAside(id, e.message)) {
            io.error(`entity ${id} set aside: its page ended the process ${n} times; not tried again until it changes`);
            const strikes = { ...st.strikes };
            delete strikes[id];
            Object.assign(patch, { strikes, suspects: without(st.suspects, ids), urgent: without(st.urgent, ids) });
            patch.asideNow = id;
          } else {
            Object.assign(patch, { strikes: { ...(st.strikes || {}), [id]: n }, suspects: [...new Set([...(st.suspects || []), id])] });
          }
        }
      }
      const { asideNow, ...keep } = patch;
      st = { ...st, ...keep };
      if (asideNow) written.add(asideNow);
      return null;
    }
  };

  // ── the changed entities, oldest change first ─────────────────────────────
  let pending = 0;
  let waited = false;
  for (let n = 1; ; n++) {
    await withdraw();
    await io.retryRows();
    const readAtMs = now();
    const rows = await io.list(st.last_compile_iso);
    const due = stillDue(rows, st.done);
    pending = new Set([...(st.suspects || []), ...(st.urgent || []), ...due.map((r) => r.id)]).size;
    io.progress({ pages_waiting: pending, pages_done_this_compile: pagesDone, seconds_per_page: st.sec_per_page || null, hours_left: hoursLeft(pending, st.sec_per_page), mark: st.last_compile_iso || null, at: new Date(readAtMs).toISOString() });
    if (n === 1) {
      io.log(firstRun
        ? `no progress mark: a FULL compile of every entity (${pending}; one without evidence gets no page), oldest change first, about ${hoursLeft(pending, st.sec_per_page)} h`
        : `incremental compile (${pending} changed entities since ${st.last_compile_iso}), oldest change first, about ${hoursLeft(pending, st.sec_per_page)} h`);
    }
    const stop = over() || deaths >= MAX_DEATHS || failures.some((e) => e.away);
    if (!pending || stop) { await save({ ...mark(rows, [], readAtMs), pending }); break; }
    // The entity worker stamps an entity FIRST and links the evidence after it. A page written between the two would lack the
    // new evidence and count as done with the same stamp, so an entity is left alone for the first moments after its stamp.
    const age = (r) => readAtMs - Date.parse(r.updated_at);
    const settled = due.filter((r) => age(r) < 0 || age(r) >= cfg.settleMs);
    if (!settled.length && !st.urgent?.length && !st.suspects?.length) {
      if (waited) { await save({ ...mark(rows, [], readAtMs), pending }); break; }
      waited = true;
      await io.sleep(due.reduce((ms, r) => Math.max(ms, cfg.settleMs - age(r)), 0) + 50);
      continue;
    }
    const ids = st.suspects?.length ? [st.suspects[0]] : nextPortion({ urgent: st.urgent, due: settled, size: size(st.portion_cap) });
    const r = await run(ids, `portion ${n}`, "portion_cap");
    if (!r) {
      // set aside: done as far as the mark goes; anything else is due again
      await save({ ...mark(rows, ids.filter((id) => written.has(id)), readAtMs), pending });
      continue;
    }
    await save({
      ...mark(rows, ids, readAtMs), urgent: without(st.urgent, ids), sec_per_page: learnSpeed(st.sec_per_page, ids.length, r.ms), pending: Math.max(0, pending - ids.length),
    });
    io.log(`portion ${n} done: ${ids.length} page(s) in ${(r.ms / 60000).toFixed(1)} min; ${st.pending} waiting, about ${hoursLeft(st.pending, st.sec_per_page)} h; mark ${st.last_compile_iso}`);
  }

  // ── one slice of the failed pages ─────────────────────────────────────────
  // After the changed ones, once per compile, starting behind the last slice: the place is saved BEFORE it runs.
  const away = () => failures.some((e) => e.away);
  const slice = retrySlice((await io.failed()).filter((id) => !written.has(id) && !st.suspects?.includes(id)), st.retry_after, size(st.retry_cap));
  if (slice.length && !away() && deaths < MAX_DEATHS) {
    io.log(`retrying ${slice.length} failed entity id(s) from an earlier compile: ${slice.slice(0, 10).join(",")}`);
    await save({ retry_after: slice.at(-1) });
    await run(slice, "retry of failed pages", "retry_cap");
    await save({});
  }

  // ── the backfill: entities that never had a page, when no change is waiting ─
  let backfillAdded = 0;
  let backfillLeft = false; // the round was over first
  if (!pending && !failures.length && cfg.backfill > 0) {
    const failed = new Set(await io.failed()); // the ledger's slice retries those
    const queue = (await io.planned()).filter((id) => !written.has(id) && !failed.has(id)).slice(0, cfg.backfill);
    if (queue.length) io.log(`backfill: +${queue.length} queued page(s) this compile`);
    while (queue.length && !failures.length && !over()) {
      const ids = queue.splice(0, size(st.portion_cap));
      await withdraw();
      if (await run(ids, "backfill", "portion_cap")) backfillAdded += ids.length;
      await save({});
    }
    backfillLeft = queue.length > 0 && !failures.length;
  }
  if (st.suspects?.length || st.urgent?.length) pending = Math.max(pending, new Set([...(st.suspects || []), ...(st.urgent || [])]).size);
  return { state: st, pending, pagesDone, failures, backfillAdded, backfillLeft, firstRun };
}

/** What the end of a compile saves: is there work left, and how many compiles in a row had a failed portion. */
export function closing({ state, pending, failures }) {
  return { unfinished: pending > 0, pending, fail_streak: failures.length ? (state.fail_streak || 0) + 1 : 0 };
}

/** When the next compile follows by itself (ms; 0 = it does not). After a failure it waits longer and longer. */
export function continueIn({ pending, failures, streak, backfillAdded, backfillLeft, plannedRemaining }, { continueMs, backfillContinueMs, retryBaseMs, retryCapMs }) {
  if (pending > 0) return failures.length ? Math.min(retryCapMs, retryBaseMs * 2 ** Math.max(0, streak - 1)) : continueMs;
  return (backfillAdded > 0 || backfillLeft) && plannedRemaining > 0 ? backfillContinueMs : 0;
}

/** Is a stopped catch-up to be taken up by the change watch? (not while a compile is already scheduled) */
export const owedWork = (st, { threw, scheduled }) => (!scheduled && (st?.unfinished || threw) ? 1 : 0);

/** The supervisor's count: pages waiting in the catch-up. */
export const waitingPages = (st) => (st?.unfinished ? Math.max(1, st.pending || 0) : 0);

/** The backfill's candidates out of the planned list: without a file by now, and not on record as a structural failure. */
export function backfillCandidates(ids, { hasPage, open, codeChanged }) {
  return ids.filter((id) => !hasPage(id) && (codeChanged || !open.has(id)));
}
