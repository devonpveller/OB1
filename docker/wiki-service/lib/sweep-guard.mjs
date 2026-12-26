/**
 * sweep-guard - the one gate every BULK clean-up of the compile goes through (rw-wiki-sweep-guard).
 *
 * The fault it removes: a clean-up deletes the pages that are not in a list the database gave. An answer that is empty, or
 * short, is not an error to the code that asks, so the list of pages to keep was empty or short and every page missing from it
 * was deleted - and the compile said ok. (Found by the review of rw-wiki-compile-portions; the pages come back about 100 per
 * compile.) A clean-up now asks this gate first, with the pages it is about to delete (`candidates`), how many pages of that
 * kind exist (`total`), and whether the list it keeps by is empty (`basisEmpty`). The gate holds it back when
 *   - the list is empty while pages exist (the answer is not trusted, however few pages there are), or
 *   - it would delete more than max(FLOOR, min(10% of that kind, maxPages)) pages: at most `maxPages` (WIKI_SWEEP_MAX_PAGES, 250),
 *     and a small kind may always lose FLOOR (50).
 * A held clean-up deletes NOTHING (all or none), says so in the compile result (the caller), and puts ONE notice out until the
 * hold ends. Both facts live in two small files in the wiki's content folder, so a restart changes nothing:
 *   .sweep-held.json     what is held now, per step: how many, of how many, why, a fingerprint of the pages, and whether the
 *                        person was told
 *   .sweep-release.json  the person's one step: this file, with the same entry for that step (copy .sweep-held.json to it).
 *                        It lets through only the clean-up whose fingerprint it carries, once; a different, later one is held.
 * Privacy withdrawals (pages that name a hidden or erased source) do not call this module at all.
 *
 * Fails closed: a state file that cannot be read or written never lets a clean-up through.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile, rename, rm } from "node:fs/promises";

export const HELD_FILE = ".sweep-held.json";
export const RELEASE_FILE = ".sweep-release.json";
export const SHARE = 0.1; // of the pages of one kind, per compile (fixed)
export const DEFAULT_MAX_PAGES = 250; // the one setting: the most pages one clean-up may delete in one compile (see the README: live figures)
export const FLOOR = 50; // a wiki this small can always delete this many

export function maxPagesOf(setting) {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PAGES;
}
export const limitOf = (total, maxPages) => Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)));

export const fingerprintOf = (names) => createHash("sha256").update([...names].sort().join("\n")).digest("hex").slice(0, 16);

// The verdict alone (pure). candidates: how many pages the clean-up would delete.
export function judge({ count, total, basisEmpty, maxPages }) {
  if (!count) return { hold: false };
  if (basisEmpty) return { hold: true, why: "empty" };
  const limit = limitOf(total, maxPages);
  if (count > limit) return { hold: true, why: "many", limit };
  return { hold: false };
}

async function readJson(file) {
  try { const j = JSON.parse(await readFile(file, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
async function writeJson(file, obj) {
  if (!Object.keys(obj).length) { await rm(file, { force: true }); return; }
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(obj, null, 1) + "\n");
  await rename(tmp, file);
}

export function createSweepGuard({ dir, notify, forget, maxPages, log = console.error }) {
  const heldFile = `${dir}/${HELD_FILE}`;
  const releaseFile = `${dir}/${RELEASE_FILE}`;
  const subject = (label) => `wiki clean-up held back: ${label}`;

  async function clear(step, label) {
    const h = await readJson(heldFile);
    if (step in h) {
      const was = h[step];
      delete h[step];
      try { await writeJson(heldFile, h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not updated: ${e?.message || e}`); return; }
      try { forget({ cls: "structural", subject: subject(was.label || label) }); } catch { /* best effort */ }
    }
    const r = await readJson(releaseFile);
    if (step in r) { delete r[step]; try { await writeJson(releaseFile, r); } catch { /* an unused release harms nobody */ } }
  }

  return {
    // -> { allow: true, released?: true } | { allow: false, held: { step, label, count, total, reason, fingerprint } }
    async check({ step, label, candidates, total, basisEmpty, reason }) {
      const count = candidates.length;
      const v = judge({ count, total, basisEmpty, maxPages });
      if (!v.hold) { await clear(step, label); return { allow: true }; }
      const fingerprint = fingerprintOf(candidates);
      const rel = (await readJson(releaseFile))[step];
      if (rel && rel.fingerprint === fingerprint) return { allow: true, released: true };
      const why = v.why === "empty" ? reason : `that is more than the limit of ${v.limit}`;
      const h = await readJson(heldFile);
      const was = h[step];
      const entry = { label, count, total, reason: why, fingerprint, at: new Date().toISOString(), notified: !!was?.notified };
      if (!entry.notified) {
        try {
          await notify({
            cls: "structural", subject: subject(label), latest: true,
            error: `The wiki did not remove ${count} of ${total} ${label}: ${why}. Nothing was deleted. If removing them is right, copy ${HELD_FILE} to ${RELEASE_FILE} in the wiki folder; the next compile removes them.`,
          });
          entry.notified = true;
        } catch (e) { log(`[sweep-guard] notice FAILED (tried again at the next compile): ${e?.message || e}`); }
      }
      h[step] = entry;
      try { await writeJson(heldFile, h); } catch (e) { log(`[sweep-guard] ${HELD_FILE} not written: ${e?.message || e}`); }
      log(`[sweep-guard] HELD BACK: ${count} of ${total} ${label} (${why}); nothing deleted`);
      return { allow: false, held: { step, label, count, total, reason: why, fingerprint, empty: v.why === "empty" } };
    },
    // after a released clean-up ran: the release is used up
    async finish(step, label) { await clear(step, label); },
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (heldList) =>
  (heldList || []).filter(Boolean).map((h) => `a clean-up was held back, ${h.count} of ${h.total} ${h.label} not removed (${h.reason}); see ${HELD_FILE}`);
