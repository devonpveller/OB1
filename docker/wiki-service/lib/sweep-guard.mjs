/**
 * sweep-guard - the one place that decides every BULK clean-up of the compile: PROVEN, ORDINARY or HELD (rw-wiki-sweep-guard).
 *
 * The fault it removes: a clean-up deletes the pages that are not in a list the database gave. An answer that is empty, or
 * short, is not an error to the code that asks, so the list of pages to keep was empty or short and every page missing from it
 * was deleted - and the compile said ok. A clean-up now hands this gate the pages it is about to delete (`candidates`), how many
 * pages of that kind exist (`total`), whether the list it keeps by is empty (`basisEmpty`), and `prove(names)`, which returns
 * those of the names that are PROVEN dead (sweep-proof.mjs: the source or thought they name is gone, shown by a lookup with
 * control rows). Then
 *   - PROVEN pages are removed at once, with no limit, not counted, never held (their text must not stay readable);
 *   - pages the person RELEASED (their names are in .sweep-release.json, see below) are removed, not counted;
 *   - the ORDINARY rest is held, whole, when the list is empty while pages exist, or when it plus what this step removed in the
 *     last 24 hours is more than max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES = 250)); else it is removed and counted.
 * A held rest deletes nothing, is named in the compile result (the caller), and puts ONE notice out until the hold ends.
 * State, in the content folder, survives a restart:
 *   .sweep-held.json     per step: how many, of how many, why, the page names, whether the person was told
 *   .sweep-release.json  the person's one step: this file with the entry of the step (copy .sweep-held.json to it). The next
 *                        compile removes those of its names that are still candidates (younger than 7 days), once.
 *   .sweep-spent.json    per step: [time, count] of what the ordinary clean-up removed in the last 24 hours. Missing or
 *                        corrupt = nothing spent: one compile's limit at most.
 * Privacy withdrawals of HIDDEN sources do not use this module.
 */
import { readFile, writeFile, rename, rm } from "node:fs/promises";

export const HELD_FILE = ".sweep-held.json";
export const RELEASE_FILE = ".sweep-release.json";
export const SPENT_FILE = ".sweep-spent.json";
export const SHARE = 0.1; // of the pages of one kind (fixed)
export const FLOOR = 50; // a kind this small may always lose this many (fixed)
export const DEFAULT_MAX_PAGES = 250; // the one setting: WIKI_SWEEP_MAX_PAGES
export const WINDOW_MS = 24 * 3600_000;
export const RELEASE_MAX_AGE_MS = 7 * 24 * 3600_000;

export function maxPagesOf(setting) {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PAGES;
}
export const limitOf = (total, maxPages) => Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)));

// The verdict alone (pure). count: ordinary pages this compile would delete; spent: removed by this step in the last 24 hours.
export function judge({ count, spent = 0, total, basisEmpty, maxPages }) {
  if (!count) return { hold: false };
  if (basisEmpty) return { hold: true, why: "empty" };
  const limit = limitOf(total, maxPages);
  if (count + spent > limit) return { hold: true, why: "many", limit };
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
  const PROVEN_SUBJECT = "wiki pages removed: sources gone";

  async function spentIn(step) {
    const s = (await readJson(file(SPENT_FILE)))[step];
    const t = now();
    return (Array.isArray(s) ? s : []).filter((e) => Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && t - e[0] < WINDOW_MS && e[1] > 0);
  }
  async function spend(step, count) {
    const all = await readJson(file(SPENT_FILE));
    all[step] = [...(await spentIn(step)), [now(), count]];
    try { await writeJson(file(SPENT_FILE), all); } catch (e) { log(`[sweep-guard] ${SPENT_FILE} not written: ${e?.message || e}`); }
  }
  async function clear(step, label) {
    const h = await readJson(file(HELD_FILE));
    if (step in h) {
      const was = h[step];
      delete h[step];
      try { await writeJson(file(HELD_FILE), h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not updated: ${e?.message || e}`); return; }
      try { forget({ cls: "structural", subject: subject(was.label || label) }); } catch { /* best effort */ }
    }
  }
  async function dropRelease(step) {
    const r = await readJson(file(RELEASE_FILE));
    if (step in r) { delete r[step]; try { await writeJson(file(RELEASE_FILE), r); } catch { /* an unused release harms nobody */ } }
  }

  return {
    /**
     * -> { remove: [names to delete now], held?: { step, label, count, total, reason, empty }, proven: n, released: bool }
     * `hold: true` (alwaysHold) = nothing is deleted whatever the verdict (pages that name a source nobody could prove gone).
     */
    async check({ step, label, candidates, total, basisEmpty, reason, prove, alwaysHold = false }) {
      if (!candidates.length) { await clear(step, label); await dropRelease(step); return { remove: [], proven: 0, released: false }; }
      const rel = (await readJson(file(RELEASE_FILE)))[step];
      const fresh = rel && Array.isArray(rel.slugs) && now() - Date.parse(rel.at) < RELEASE_MAX_AGE_MS;
      const listed = new Set(fresh ? rel.slugs : []);
      const released = alwaysHold ? [] : candidates.filter((n) => listed.has(n));
      let rest = alwaysHold ? candidates : candidates.filter((n) => !listed.has(n));
      const spent = (await spentIn(step)).reduce((a, e) => a + e[1], 0);
      let v = judge({ count: rest.length, spent, total, basisEmpty, maxPages });
      let proven = [];
      if ((v.hold || alwaysHold) && prove) {
        const p = await prove(rest);
        proven = rest.filter((n) => p.has(n));
        rest = rest.filter((n) => !p.has(n));
        v = judge({ count: rest.length, spent, total, basisEmpty, maxPages });
      }
      const removeNow = [...released, ...proven];
      if (!rest.length || (!v.hold && !alwaysHold)) {
        if (rest.length) await spend(step, rest.length);
        await clear(step, label);
        return { remove: [...removeNow, ...(alwaysHold ? [] : rest)], proven: proven.length, released: released.length > 0 };
      }
      const why = alwaysHold ? reason : v.why === "empty" ? reason : `that is more than the limit of ${v.limit} in 24 hours`;
      const h = await readJson(file(HELD_FILE));
      const entry = { label, count: rest.length, total, reason: why, slugs: rest, at: new Date(now()).toISOString(), notified: !!h[step]?.notified };
      if (!entry.notified) {
        const key = { cls: "structural", subject: subject(label) };
        let took = false;
        try {
          took = (await notify({
            ...key, latest: true, outDir: dir,
            error: `The wiki did not remove ${rest.length} of ${total} ${label}: ${why}. ${removeNow.length ? "Nothing more" : "Nothing"} was deleted. ${alwaysHold ? "Check the database; they are removed once their sources are shown to be gone." : `If removing them is right, copy ${HELD_FILE} to ${RELEASE_FILE} in the wiki folder; the next compile removes them.`}`,
          })) === true; // only the database taking the notice counts; the ledger file or a refusal is tried again next compile
        } catch (e) { log(`[sweep-guard] notice FAILED: ${e?.message || e}`); }
        entry.notified = took;
        if (!took) { try { forget(key); } catch { /* best effort */ } }
      }
      h[step] = entry;
      try { await writeJson(file(HELD_FILE), h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not written: ${e?.message || e}`); }
      log(`[sweep-guard] HELD BACK: ${rest.length} of ${total} ${label} (${why}); ${removeNow.length} proven or released removed`);
      return { remove: removeNow, proven: proven.length, released: released.length > 0, held: { step, label, count: rest.length, total, reason: why, empty: v.why === "empty" } };
    },
    // after a release was used (the pages are gone): it is used up, whatever remains
    async finish(step) { await dropRelease(step); },
    // one notice for a compile that removed more pages on PROOF than the limit (a restored database looks exactly like this)
    async noteProven(count) {
      if (count <= maxPagesOf(maxPages)) return false;
      const key = { cls: "structural", subject: PROVEN_SUBJECT };
      try { forget(key); } catch { /* best effort */ }
      try {
        await notify({ ...key, latest: true, outDir: dir, error: `The wiki removed ${count} pages because their sources are no longer in the database. If you did not erase that many sources, check the database before the next backup is overwritten.` });
      } catch (e) { log(`[sweep-guard] notice FAILED: ${e?.message || e}`); }
      return true;
    },
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (heldList) =>
  (heldList || []).filter(Boolean).map((h) => `a clean-up was held back, ${h.count} of ${h.total} ${h.label} not removed (${h.reason}); see ${HELD_FILE}`);
