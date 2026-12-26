/**
 * catch-up - how a compile works through the changed entities (rw-wiki-compile-portions). Every decision is here; the effects
 * come in as `io` (wiki-service.mjs wires them, catch-up.test.mjs plays them).
 *
 * THE STATE (one file, every change in one save):
 *   last_compile_iso  the MARK: every change before it is dealt with
 *   done     { id: stamp }  pages finished since the mark, with the stamp from a list read BEFORE their child started
 *   failed   { id: { n, next, why } }  THE RECORD of the pages that did not work: tried again when `next` has come
 *   urgent   [ids]  pages withdrawn for a hidden source, or whose source is shown again: written first
 * An entity is DUE when its stamp is at or after the mark, is not the one in `done`, and it is not on the record.
 *
 * THE RULES
 *   1. A child gets a list and a time budget, looks at the clock before each page and ends by itself. The parent ends only a
 *      child that is silent for too long.
 *   2. A page is finished when the child says so: `end` with ok, once its rows have landed or stand on the retry record, or
 *      when there is nothing to write (no evidence, the entity is gone).
 *   3. A child that dies blames the one page it had started and not ended.
 *   4. A page that did not work, for whatever reason, goes on the record: n + 1, next in 1, 2, 4 ... 24 hours. Nothing is given
 *      up. A change neither resets n nor shortens the wait, and the mark may pass: the record holds the page. It leaves the
 *      record when it ends well or becomes urgent. At n = 5 it is named in one notice.
 *   5. "Away" is asked by the child, not guessed: the database, the model or the disk does not do the simplest thing either.
 *      The writing ends; the page it was at steps back one hour with n unchanged, so it cannot stand in front for ever.
 *   6. Three pages in a row that did not work, none finished between: the writing ends for this compile. A page that has been
 *      written, and only lacks a source page that cannot be read, goes on the record but does not count here.
 * Whatever ends the writing, the once-per-compile steps run. Only a failed withdrawal, list or save ends the compile.
 */
export const EPOCH = "1970-01-01T00:00:00.000Z";
export const OVERLAP_MS = 10 * 60_000;
export const LIST_MAX = 1000;  // ids per child: one command argument holds 128 KB
export const IN_A_ROW = 3;
export const NOTICE_AT = 5;
const DAY = 24 * 3600_000;
const iso = (ms) => new Date(ms).toISOString();

/**
 * One page of the list, keyset-paged on (updated_at, id). With an offset, a row that changes between two pages shifts the
 * others up by one and one of them is never read - and the mark would then pass it.
 */
export function changedQuery(markIso, after = null, limit = 5000) {
  const e = encodeURIComponent;
  const where = after
    ? `or=(updated_at.gt.${e(after.updated_at)},and(updated_at.eq.${e(after.updated_at)},id.gt.${after.id}))`
    : `updated_at=gte.${e(markIso || EPOCH)}`;
  return `entities?select=id,updated_at&${where}&order=updated_at.asc,id.asc&limit=${limit}`;
}

/** Every entity changed at or after the mark, oldest change first. Reads until an EMPTY page (a server row cap shortens pages). */
export async function readChanged(fetchRows, markIso, { pageSize = 5000 } = {}) {
  const out = [];
  for (let after = null; ;) {
    const rows = await fetchRows(changedQuery(markIso, after, pageSize));
    if (!Array.isArray(rows)) throw new Error("the list of changed entities could not be read (no rows in the answer)");
    if (!rows.length) return out;
    out.push(...rows);
    after = rows[rows.length - 1];
  }
}

export const dueRows = (rows, st) => rows.filter((r) => st.done?.[r.id] !== r.updated_at && !(r.id in (st.failed || {})));

/**
 * The mark moves up to the oldest due entity, but never closer to the present than OVERLAP_MS: a row stamped before it was
 * saved can appear behind entities already done. `done` keeps what is at or after the mark, so nothing there is repeated.
 */
export function advance(st, rows, readAtMs) {
  const oldest = dueRows(rows, st)[0];
  const limit = readAtMs - OVERLAP_MS;
  let mark = oldest && Date.parse(oldest.updated_at) < limit ? oldest.updated_at : iso(limit);
  if (st.last_compile_iso && Date.parse(mark) < Date.parse(st.last_compile_iso)) mark = st.last_compile_iso; // never backwards
  const from = Date.parse(mark);
  const done = {};
  for (const r of rows) if (st.done?.[r.id] === r.updated_at && Date.parse(r.updated_at) >= from) done[r.id] = r.updated_at;
  return { last_compile_iso: mark, done };
}

// ── the record ──────────────────────────────────────────────────────────────
export const waitMs = (n, { waitMs: base, waitMaxMs: max }) => Math.min(max, base * 2 ** Math.max(0, n - 1));
/** Pages of the record whose time has come, longest due first. A `next` beyond any wait was saved by a clock that ran ahead. */
export function recordDue(failed, nowMs, { waitMaxMs = DAY } = {}) {
  return Object.entries(failed || {}).map(([id, f]) => ({ id: Number(id), next: Date.parse(f.next) }))
    .filter((x) => !(x.next > nowMs) || x.next > nowMs + waitMaxMs).sort((a, b) => a.next - b.next).map((x) => x.id);
}
const without = (o, ids) => Object.fromEntries(Object.entries(o || {}).filter(([id]) => !ids.includes(Number(id))));
/** Pages whose INPUT changed though their entity did not: written first, and off the record. */
export const makeUrgent = (st, ids) => ({ urgent: [...new Set([...(st.urgent || []), ...ids])], failed: without(st.failed, ids) });
/** away: the page is not to blame, it only steps back for the first wait. */
export function putOnRecord(st, id, { why, nowMs, cfg, away = false }) {
  const n = (st.failed?.[id]?.n || 0) + (away ? 0 : 1);
  return { urgent: (st.urgent || []).filter((x) => x !== id), failed: { ...st.failed, [id]: { n, next: iso(nowMs + waitMs(away ? 1 : n, cfg)), why: String(why).slice(0, 300) } } };
}

/**
 * The state of an earlier version: its ledger of failed pages enters the record, its mark loses the overlap once. Pages on the
 * structural ledger (an earlier version, or a run by hand) enter the record whenever there are any.
 */
export function takeOver(state, { failedIds = [], structuralIds = [] }, nowMs) {
  const st = { ...state };
  const taken = Object.fromEntries([...(state.failed ? [] : failedIds), ...structuralIds].map((id) => [id, { n: 0, next: iso(nowMs), why: "it failed before" }]));
  st.failed = { ...taken, ...state.failed };
  if (!st.watch_iso && Date.parse(st.last_compile_iso) > nowMs - OVERLAP_MS && Date.parse(st.last_compile_iso) <= nowMs + 60_000) st.last_compile_iso = iso(nowMs - OVERLAP_MS);
  return soberState(st, nowMs) || st;
}

/**
 * A clock that ran ahead and was set back leaves marks closer to the present than they ever are. How far ahead it was is
 * unknown, so the work goes back one day. null = nothing to correct.
 */
export function soberState(st, nowMs) {
  const back = {};
  if (Date.parse(st.last_compile_iso) > nowMs - OVERLAP_MS + 60_000) back.last_compile_iso = iso(nowMs - DAY);
  if (Date.parse(st.watch_iso) > nowMs + 60_000) back.watch_iso = iso(nowMs - DAY);
  return Object.keys(back).length ? { ...st, ...back } : null;
}

const SEC_PER_PAGE = 22.5; // 160 pages an hour (2026-12-24); only for the display until this compile has written some
export const hoursLeft = (pages, sec = SEC_PER_PAGE) => Math.round((pages * sec) / 360) / 10;

/**
 * io: save(state), withdraw(state) -> { hidden_seen, urgent: [ids] }, list(mark) -> rows: throw when they cannot, and that ends
 *     the compile; retryRows(), planned() -> ids without a page, notice(id, entry): never throw;
 *     write(ids, what, onMessage) -> null or the error of a child that did not end by itself. It returns only when the child is
 *     gone and every message is dealt with; onMessage returning false ends the child; what onMessage throws, it throws.
 *     log, error, progress, sleep.
 */
export async function runCatchUp({ state, io, cfg, now = Date.now }) {
  let st = { ...state };
  let savedAt = 0;
  const set = (patch) => { st = { ...st, ...patch }; };
  const save = async () => { await io.save(st); savedAt = now(); };
  const start = now();
  const over = () => now() - start >= cfg.roundMs;
  const finished = new Set(); // of this compile; the backfill does not write them again
  const failures = [];        // what ended a child or the writing
  let bad = 0;                // pages in a row that did not work
  let onRecord = 0;
  let stop = false;
  const slow = { n: 0, ms: 0 };
  const speed = () => (slow.n ? slow.ms / slow.n / 1000 : SEC_PER_PAGE);

  // Before EVERY child: withdraw what became hidden, send rows that are due, read the list the child is started with.
  const before = async () => {
    const w = await io.withdraw(st);
    set({ hidden_seen: w.hidden_seen, ...makeUrgent(st, w.urgent), unfinished: true });
    await save();
    await io.retryRows();
    const at = now();
    const rows = await io.list(st.last_compile_iso);
    const due = dueRows(rows, st); // before the mark moves: `done` keeps nothing older than the mark
    set(advance(st, rows, at));
    return { at, due, stamps: new Map(rows.map((r) => [r.id, r.updated_at])) };
  };
  const didNotWork = async (id, page, why, written = false) => {
    set(putOnRecord(st, id, { why: page ? `${page}: ${why}` : why, nowMs: now(), cfg }));
    const f = st.failed[id];
    onRecord++;
    io.error(`entity ${id} did not work (${f.n}): ${f.why}; tried again after ${f.next}`);
    if (f.n === NOTICE_AT) await io.notice(id, f);
    if (!written && ++bad === IN_A_ROW) {
      stop = true;
      failures.push(new Error(`${bad} pages in a row did not work, the last one ${f.why}; no more pages in this compile`));
    }
  };
  const child = async (ids, what, stamps) => {
    io.log(`${what}: ${ids.length} page(s) at hand`);
    let at = null; // the page started and not ended
    let said = false;
    let n = 0;
    const err = await io.write(ids, what, async (m) => {
      if (m.start !== undefined) { at = { id: m.start, ms: now(), page: null }; said = true; return true; }
      if (m.page) { at.page = m.page; return true; }
      const { id, page, ms } = at;
      at = null;
      if (m.away) {
        stop = true;
        set(putOnRecord(st, id, { why: m.away, nowMs: now(), cfg, away: true }));
        failures.push(new Error(`${what}: ${m.away}`));
      } else if (m.ok) {
        bad = 0; n++;
        finished.add(id);
        // hidden sources the page was written without: known from now on, so that one shown again a moment later is noticed
        const leftOut = Object.fromEntries((m.without || []).map((x) => [x, "left out"]));
        set({ hidden_seen: { ...leftOut, ...st.hidden_seen }, urgent: st.urgent.filter((x) => x !== id), failed: without(st.failed, [id]), ...(stamps.has(id) ? { done: { ...st.done, [id]: stamps.get(id) } } : {}) });
        if (now() - ms >= 1000) { slow.n++; slow.ms += now() - ms; }
      } else await didNotWork(id, page, m.why, m.written);
      if (now() - savedAt >= 1000) await save();
      return !stop;
    });
    if (err && !stop) {
      failures.push(err);
      io.error(err.message);
      if (at) await didNotWork(at.id, at.page, err.message);
    }
    if (!said) { stop = true; if (!err) failures.push(new Error(`${what}: the child wrote nothing and said nothing`)); }
    await save();
    io.log(`${what} ended: ${n} page(s) finished`);
  };

  // ── the changed entities, urgent first, then oldest change first ──────────
  const firstRun = !st.last_compile_iso;
  let pending = 0;
  let waited = false;
  for (let n = 1; ; n++) {
    const { at, due, stamps } = await before();
    pending = new Set([...st.urgent, ...due.map((r) => r.id)]).size;
    io.progress({ pages_waiting: pending, pages_done_this_compile: finished.size, pages_on_record: Object.keys(st.failed).length, hours_left: hoursLeft(pending, speed()), mark: st.last_compile_iso, at: iso(at) });
    if (n === 1) {
      io.log(firstRun ? `no progress mark: a FULL compile of every entity (${pending}; one without evidence gets no page), oldest change first, about ${hoursLeft(pending)} h`
        : `incremental compile (${pending} changed entities since ${state.last_compile_iso}), oldest change first, about ${hoursLeft(pending)} h`);
    }
    if (!pending || stop || over()) break;
    // The entity worker stamps an entity FIRST and links the evidence after it: left alone for the first moments.
    const age = (r) => at - Date.parse(r.updated_at);
    const settled = due.filter((r) => age(r) < 0 || age(r) >= cfg.settleMs);
    if (!settled.length && !st.urgent.length) {
      if (waited) break;
      waited = true;
      await io.sleep(due.reduce((ms, r) => Math.max(ms, cfg.settleMs - age(r)), 0) + 50);
      continue;
    }
    await child([...new Set([...st.urgent, ...settled.map((r) => r.id)])].slice(0, LIST_MAX), `portion ${n}`, stamps);
  }

  // ── the record: each page in a child of its own, longest due first; at least one budget's time, else until the round is over
  const recordStart = now();
  while (!stop && (!over() || now() - recordStart < cfg.portionMs) && recordDue(st.failed, now(), cfg).length) {
    const { stamps } = await before();
    const id = recordDue(st.failed, now(), cfg)[0];
    if (id !== undefined) await child([id], `entity ${id} again`, stamps);
  }

  // ── the backfill: entities that never had a page, in the time that is left ──
  const open = (ids) => ids.filter((id) => !finished.has(id) && !(id in st.failed));
  let queue = stop || cfg.backfill <= 0 ? [] : open(await io.planned()).slice(0, cfg.backfill);
  const asked = queue.length;
  while (queue.length && !stop && !over()) {
    const { stamps } = await before();
    await child(queue.slice(0, LIST_MAX), "backfill", stamps);
    queue = open(queue);
  }
  await save();
  return { state: st, pending: Math.max(pending, st.urgent.length), pagesDone: finished.size, onRecord, failures, backfillAdded: asked - queue.length, backfillLeft: queue.length > 0, firstRun };
}

/** What the end of a compile saves: is there work left, and how many compiles in a row had trouble. */
export const closing = ({ state, pending, failures }) => ({ unfinished: pending > 0, fail_streak: failures.length ? (state.fail_streak || 0) + 1 : 0 });

/** When the next compile follows by itself (ms; 0 = it does not). After trouble it waits longer and longer. */
export function continueIn({ pending, failures, streak, backfillAdded, backfillLeft, plannedRemaining }, { continueMs, backfillContinueMs, retryBaseMs, retryCapMs }) {
  if (pending > 0) return failures.length ? Math.min(retryCapMs, retryBaseMs * 2 ** Math.max(0, streak - 1)) : continueMs;
  return (backfillAdded > 0 || backfillLeft) && plannedRemaining > 0 ? backfillContinueMs : 0;
}

/** Work the change watch takes up though nothing is new: a stopped catch-up (unless a compile is scheduled), a page whose time has come. */
export const owedWork = (st, { threw, scheduled, nowMs, waitMaxMs }) =>
  (!scheduled && (st?.unfinished || threw) ? 1 : 0) + recordDue(st?.failed, nowMs, { waitMaxMs }).length;
