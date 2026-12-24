/**
 * catch-up - how the compile works through the changed entities in portions (rw-wiki-compile-portions).
 *
 * The state file holds two things about the entities:
 *   last_compile_iso  the MARK: every change before it is done. An entity is due when its updated_at is at or after it ...
 *   done              ... unless done[id] is exactly that updated_at: the pages finished since the mark, each with the
 *                     change that was read before the page was written.
 * Due entities are taken oldest change first. After a portion its pages go into `done` and the mark moves up to the oldest
 * entity still due, so a stop at any point (a kill, a dead database, a restart) costs at most the portion that was running.
 *   - an entity that changes again gets a new updated_at: done[id] no longer matches, and it is due again;
 *   - equal timestamps at a portion's edge: the mark stays AT that time and `done` tells the finished ones from the rest,
 *     however many share it (a migration stamps thousands of rows with one time);
 *   - a row stamped before it was committed (the worker stamps by its own clock) can appear behind entities already done,
 *     so the mark never comes closer to the present than OVERLAP_MS. Nothing in that window is done twice: `done` knows it.
 * No mark at all = every entity is due, through the same portions.
 * Pure, apart from the reader handed in.
 */
export const EPOCH = "1970-01-01T00:00:00.000Z";
export const OVERLAP_MS = 10 * 60_000;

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

export const stillDue = (rows, done = {}) => rows.filter((r) => done[r.id] !== r.updated_at);

/** The next portion: the urgent ids (their pages were withdrawn for a hidden source) first, then the oldest changes. */
export function nextPortion({ urgent = [], due, size }) {
  return [...new Set([...urgent, ...due.map((r) => r.id)])].slice(0, size);
}

/** Mark and done map after a portion. rows = the list read BEFORE it ran, at readAtMs; ids = the pages it finished. */
export function advance({ mark, done = {}, rows, ids = [], readAtMs }) {
  const finished = new Set(ids);
  const all = { ...done };
  for (const r of rows) if (finished.has(r.id)) all[r.id] = r.updated_at;
  const oldest = stillDue(rows, all)[0];
  const limit = readAtMs - OVERLAP_MS;
  let next = oldest && Date.parse(oldest.updated_at) < limit ? oldest.updated_at : new Date(limit).toISOString();
  if (mark && Date.parse(next) < Date.parse(mark)) next = mark; // never backwards
  const from = Date.parse(next);
  const kept = {};
  for (const r of rows) if (all[r.id] === r.updated_at && Date.parse(r.updated_at) >= from) kept[r.id] = r.updated_at;
  return { mark: next, done: kept };
}

// ── portion size ────────────────────────────────────────────────────────────
export const DEFAULT_SEC_PER_PAGE = 22.5; // 160 pages an hour (measured 2026-12-24)
export const MAX_PORTION = 100; // at 22.5 s that is 38 minutes; a model 6 times slower still ends inside 240 minutes

/** As many pages as fit into targetMs (never more than a quarter of the time limit) at the measured speed; `cap` = the smaller size after a failed portion. */
export function portionSize({ secPerPage = DEFAULT_SEC_PER_PAGE, targetMs, limitMs, cap = null }) {
  const n = Math.floor(Math.min(targetMs, limitMs / 4) / 1000 / Math.max(0.001, secPerPage || DEFAULT_SEC_PER_PAGE));
  return Math.max(1, Math.min(n, MAX_PORTION, cap || MAX_PORTION));
}

/**
 * The time limits of one portion's child: the whole portion gets six times what it needs at the measured speed, between
 * PORTION_FLOOR and the configured limit; and a child that prints nothing for STUCK_MS is stuck (each page prints a line, and
 * so does every failed try of the model call, which has its own limit of 10 minutes).
 */
export const PORTION_FLOOR_MS = 30 * 60_000;
export const STUCK_MS = 15 * 60_000;
export function portionLimit({ pages, secPerPage, limitMs }) {
  return Math.min(limitMs, Math.max(PORTION_FLOOR_MS, 6000 * pages * (secPerPage || DEFAULT_SEC_PER_PAGE)));
}

/** The running speed: half old, half new. A portion under 5 pages is mostly start-up time: it can only show that pages are FASTER. */
export function learnSpeed(prev, pages, elapsedMs) {
  const now = elapsedMs / 1000 / pages;
  if (pages < 5 && now >= (prev || DEFAULT_SEC_PER_PAGE)) return prev || DEFAULT_SEC_PER_PAGE;
  return Math.round((prev ? (prev + now) / 2 : now) * 1000) / 1000;
}

export const capAfterFailure = (size) => Math.max(1, Math.floor(size / 2));
export const capAfterSuccess = (cap) => (cap && cap * 2 < MAX_PORTION ? cap * 2 : null);

/** One slice of the failed-page ledger per compile, starting behind the last one, so the same failures never block the others. */
export function retrySlice(failed, after, size) {
  const list = [...new Set((Array.isArray(failed) ? failed : []).filter((n) => Number.isInteger(n)))].sort((a, b) => a - b);
  const i = list.findIndex((id) => id > (after ?? -1));
  const from = i < 0 ? 0 : i;
  return [...list.slice(from), ...list.slice(0, from)].slice(0, size);
}

/**
 * May the pages of a finished child count as done? Each one landed, or stands on a record that retries it. Returns the reason
 * when they may not: a record could not be written, or EVERY page of a portion of OUTAGE_PAGES or more failed (the model is
 * down: the whole backlog would move into the failed-page ledger). allowAll: a retry of pages that failed before.
 */
export const OUTAGE_PAGES = 5;
export function portionProblem({ ids, failedLedger, stdout = "", stderr = "", allowAll = false }) {
  const led = new Set(Array.isArray(failedLedger) ? failedLedger : []);
  const failed = ids.filter((id) => led.has(id)).length;
  const said = Number(/(\d+) transient failure\(s\) \(ledgered\)/.exec(stdout)?.[1] || 0);
  if (said > failed) return `${said} page(s) failed but the failed-page ledger holds ${failed} of them`;
  if (/recording the unsynced rows for retry FAILED/.test(stderr)) return "rows did not land and could not be recorded for the retry";
  if (!allowAll && ids.length >= OUTAGE_PAGES && failed === ids.length) return `every one of the ${ids.length} pages of the portion failed (the model or the database did not answer)`;
  return null;
}

export const hoursLeft = (pages, secPerPage) => Math.round((pages * (secPerPage || DEFAULT_SEC_PER_PAGE)) / 360) / 10;
