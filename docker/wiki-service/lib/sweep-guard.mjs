/**
 * sweep-guard - the one place that decides every BULK clean-up of the compile: PROVEN, ORDINARY or HELD (rw-wiki-sweep-guard).
 *
 * The fault it removes: a clean-up deletes the pages that are not in a list the database gave. An answer that is empty, or
 * short, is not an error to the code that asks, so the list of pages to keep was empty or short and every page missing from it
 * was deleted - and the compile said ok. A clean-up now hands this gate the pages it is about to delete (`candidates`), how many
 * pages of that kind exist (`total`), whether the list it keeps by is empty (`basisEmpty`), and `prove(names)`, which returns
 * those of the names that are PROVEN dead (sweep-proof.mjs: the source they name is gone, shown by a lookup with control rows).
 *   - PROVEN pages are removed at once, with no limit, not counted, never held (their text must not stay readable);
 *   - pages the person RELEASED (their names are in .sweep-release.json, see below) are removed, not counted; the steps that run
 *     after a used release in the same compile are not limited by number (what it takes with it is part of what was approved);
 *   - the ORDINARY rest is held, whole, when the list is empty while pages exist, or when it plus what this step removed in the
 *     last 24 hours is more than max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES = 250)); else it is removed and counted.
 * NOTICES go through ONE outbox (.sweep-outbox.json): a notice is written there first and stays until the database took it
 * (deliver(), at the start of the service and in every compile; the only call of notify). State, in the content folder:
 *   .sweep-held.json     per step: how many, of how many, why, the page names, whether a notice was queued
 *   .sweep-release.json  the person's one step: a copy of the held file. The next compile removes those of its names that are
 *                        still candidates (younger than 7 days), once.
 *   .sweep-spent.json    per step: [time, count] of what the ordinary clean-up removed in the last 24 hours (future times are
 *                        ignored). Missing or corrupt = nothing spent: one compile's limit at most.
 * Privacy withdrawals of HIDDEN sources do not use this module.
 */
import { readFile, writeFile, rename, rm } from "node:fs/promises";

export const HELD_FILE = ".sweep-held.json";
export const RELEASE_FILE = ".sweep-release.json";
export const SPENT_FILE = ".sweep-spent.json";
export const OUTBOX_FILE = ".sweep-outbox.json";
export const SHARE = 0.1; // of the pages of one kind (fixed)
export const FLOOR = 50; // a kind this small may always lose this many (fixed)
export const DEFAULT_MAX_PAGES = 250; // the one setting: WIKI_SWEEP_MAX_PAGES
export const WINDOW_MS = 24 * 3600_000;
export const RELEASE_MAX_AGE_MS = 7 * 24 * 3600_000;
const LATE_MS = 3600_000; // a notice that waited longer than this says when the event was

export function maxPagesOf(setting) {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PAGES;
}
export const limitOf = (total, maxPages) => Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)));

// The verdict alone (pure). count: ordinary pages this compile would delete; spent: removed by this step in the last 24 hours.
export function judge({ count, spent = 0, total, basisEmpty, maxPages, unlimited = false }) {
  if (!count) return { hold: false };
  if (basisEmpty) return { hold: true, why: "empty" };
  const limit = limitOf(total, maxPages);
  if (!unlimited && count + spent > limit) return { hold: true, why: "many", limit };
  return { hold: false };
}

async function readJson(file) {
  try { const j = JSON.parse(await readFile(file, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
async function writeJson(file, obj) {
  if (!Object.keys(obj).length) { await rm(file, { force: true }); return; }
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(obj) + "\n");
  await rename(tmp, file);
}

export function createSweepGuard({ dir, notify, forget, maxPages, log = console.error, now = Date.now }) {
  const file = (n) => `${dir}/${n}`;
  const subject = (label) => `wiki clean-up held back: ${label}`;
  let waive = false; // a release was used in this compile: the steps after it are not limited by number

  async function spentIn(step) {
    const s = (await readJson(file(SPENT_FILE)))[step];
    const t = now();
    return (Array.isArray(s) ? s : []).filter((e) => Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[0] <= t && t - e[0] < WINDOW_MS && e[1] > 0);
  }
  async function spend(step, count) {
    const all = await readJson(file(SPENT_FILE));
    all[step] = [...(await spentIn(step)), [now(), count]];
    try { await writeJson(file(SPENT_FILE), all); } catch (e) { log(`[sweep-guard] ${SPENT_FILE} not written: ${e?.message || e}`); }
  }
  async function queue(key, subj, error) { // into the outbox; an event already waiting keeps its own numbers
    const box = await readJson(file(OUTBOX_FILE));
    if (key in box) return;
    box[key] = { subject: subj, error, at: new Date(now()).toISOString() };
    try { await writeJson(file(OUTBOX_FILE), box); } catch (e) { log(`[sweep-guard] ${OUTBOX_FILE} not written: ${e?.message || e}`); }
  }
  async function clear(step) {
    const h = await readJson(file(HELD_FILE));
    if (step in h) { delete h[step]; try { await writeJson(file(HELD_FILE), h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not updated: ${e?.message || e}`); } }
  }
  async function dropRelease(step) {
    const r = await readJson(file(RELEASE_FILE));
    if (step in r) { delete r[step]; try { await writeJson(file(RELEASE_FILE), r); } catch { /* an unused release harms nobody */ } }
  }

  return {
    beginCompile() { waive = false; },
    /**
     * -> { remove: [names to delete now], held?: { step, label, count, total, reason, empty }, proven: n, released: bool }
     * `alwaysHold`: nothing is deleted whatever the verdict (pages that name a source nobody could prove gone).
     */
    async check({ step, label, candidates, total, basisEmpty, reason, prove, alwaysHold = false }) {
      if (!candidates.length) { await clear(step); await dropRelease(step); return { remove: [], proven: 0, released: false }; }
      const rel = (await readJson(file(RELEASE_FILE)))[step];
      const fresh = rel && Array.isArray(rel.slugs) && now() - Date.parse(rel.at) < RELEASE_MAX_AGE_MS;
      const listed = new Set(fresh ? rel.slugs : []);
      const released = alwaysHold ? [] : candidates.filter((n) => listed.has(n));
      let rest = alwaysHold ? candidates : candidates.filter((n) => !listed.has(n));
      const spent = waive ? 0 : (await spentIn(step)).reduce((a, e) => a + e[1], 0);
      const verdict = () => judge({ count: rest.length, spent, total, basisEmpty, maxPages, unlimited: waive });
      let v = verdict();
      let proven = [];
      if ((v.hold || alwaysHold) && prove) {
        const p = await prove(rest);
        proven = rest.filter((n) => p.has(n));
        rest = rest.filter((n) => !p.has(n));
        v = verdict();
      }
      if (released.length) waive = true;
      const removeNow = [...released, ...proven];
      if (!rest.length || (!v.hold && !alwaysHold)) {
        if (rest.length && !waive) await spend(step, rest.length);
        await clear(step);
        return { remove: [...removeNow, ...(alwaysHold ? [] : rest)], proven: proven.length, released: released.length > 0 };
      }
      const why = alwaysHold ? reason : v.why === "empty" ? reason : `that is more than the limit of ${v.limit} in 24 hours`;
      const h = await readJson(file(HELD_FILE));
      const entry = { label, count: rest.length, total, reason: why, slugs: rest, at: new Date(now()).toISOString(), notified: !!h[step]?.notified };
      if (!entry.notified) {
        await queue(`held:${step}`, subject(label),
          `The wiki did not remove ${rest.length} of ${total} ${label}: ${why}. ${removeNow.length ? "Nothing more" : "Nothing"} was deleted. ${alwaysHold ? "Check the database; they are removed once their sources are shown to be gone." : `If removing them is right, copy ${HELD_FILE} to ${RELEASE_FILE} in the wiki folder; the next compile removes them.`}`);
        entry.notified = true; // queued: the outbox keeps it until the database took it
      }
      h[step] = entry;
      try { await writeJson(file(HELD_FILE), h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not written: ${e?.message || e}`); }
      log(`[sweep-guard] HELD BACK: ${rest.length} of ${total} ${label} (${why}); ${removeNow.length} proven or released removed`);
      return { remove: removeNow, proven: proven.length, released: released.length > 0, held: { step, label, count: rest.length, total, reason: why, empty: v.why === "empty" } };
    },
    // after a release was used (the pages are gone): it is used up, whatever remains
    async finish(step) { await dropRelease(step); },
    // pages really removed on PROOF in this compile: more than the limit = one notice (a restored database looks exactly like this)
    async noteProven(count) {
      if (!(count > maxPagesOf(maxPages))) return false;
      await queue(`proven:${new Date(now()).toISOString()}`, "wiki pages removed: sources gone",
        `The wiki removed ${count} pages because their sources are no longer in the database. If you did not erase that many sources, check the database before the next backup is overwritten.`);
      return true;
    },
    // The only call of notify: every waiting notice, until the database says yes. A refusal keeps it for the next compile.
    async deliver() {
      const box = await readJson(file(OUTBOX_FILE));
      let changed = false;
      for (const [key, n] of Object.entries(box)) {
        const subj = { cls: "structural", subject: n.subject };
        let took = false;
        try {
          forget(subj); // notify answers "already posted" to a key it has seen
          const late = now() - Date.parse(n.at) > LATE_MS ? ` (event of ${String(n.at).slice(0, 10)})` : "";
          took = (await notify({ ...subj, latest: true, outDir: dir, error: n.error + late })) === true; // only the database's yes
        } catch (e) { log(`[sweep-guard] notice FAILED: ${e?.message || e}`); }
        if (took) { delete box[key]; changed = true; } else { try { forget(subj); } catch { /* best effort */ } }
      }
      if (changed) { try { await writeJson(file(OUTBOX_FILE), box); } catch (e) { log(`[sweep-guard] ${OUTBOX_FILE} not written: ${e?.message || e}`); } }
    },
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (heldList) =>
  (heldList || []).filter(Boolean).map((h) => `a clean-up was held back, ${h.count} of ${h.total} ${h.label} not removed (${h.reason}); see ${HELD_FILE}`);
