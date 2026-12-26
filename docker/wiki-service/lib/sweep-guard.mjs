/**
 * sweep-guard - the one place that decides every BULK clean-up of the compile: PROVEN, ORDINARY or HELD (rw-wiki-sweep-guard).
 *
 * The fault it removes: a clean-up deletes the pages that are not in a list the database gave. An answer that is empty, or
 * short, is not an error to the code that asks, so the list of pages to keep was empty or short and every page missing from it
 * was deleted - and the compile said ok. A clean-up now hands this gate the pages it is about to delete (`candidates`), how many
 * pages of that kind exist (`total`), whether the list it keeps by is empty (`basisEmpty`), and `prove(names)`, which returns
 * those of the names that are PROVEN dead (sweep-proof.mjs: the source they name is gone, shown by a lookup with control rows).
 *   - PROVEN pages are removed at once, with no limit, not counted, never held (their text must not stay readable);
 *   - pages the person RELEASED are removed, not counted. A release covers exactly the pages it names, of its own step;
 *   - the ORDINARY rest is held, whole, when the list is empty while pages exist, or when it plus what this step removed in the
 *     last 24 hours is more than max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES = 250)); else it is removed and counted.
 * ONE state file, ONE atomic write (.sweep-state.json): the holds, the notices that wait, the removals still to be told, the
 * 24-hour counts. NO RECORD, NO DELETE: everything a decision must leave behind is written first, in one write; when that write
 * fails, check() returns nothing to delete (and failed() says so: the compile ends unfinished and tries again). A notice leaves the
 * file only when the database said yes (deliver); a hold that has not been confirmed told has a notice waiting, every compile.
 * A damaged file: bad entries are skipped, good ones kept; one that cannot be parsed counts as empty (and is logged).
 * The person's one step: copy .sweep-state.json to .sweep-release.json (younger than 7 days; used once, whatever remains).
 * Privacy withdrawals of HIDDEN sources do not use this module.
 */
import { readFile, writeFile, rename, rm } from "node:fs/promises";

export const STATE_FILE = ".sweep-state.json";
export const RELEASE_FILE = ".sweep-release.json";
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
export function judge({ count, spent = 0, total, basisEmpty, maxPages }) {
  if (!count) return { hold: false };
  if (basisEmpty) return { hold: true, why: "empty" };
  const limit = limitOf(total, maxPages);
  if (count + spent > limit) return { hold: true, why: "many", limit };
  return { hold: false };
}

const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isStr = (x) => typeof x === "string";
// bad entries are skipped, good ones kept
function clean(raw) {
  const s = { held: {}, pending: {}, removals: {}, spent: {} };
  if (!isObj(raw)) return s;
  for (const [k, v] of Object.entries(isObj(raw.held) ? raw.held : {})) if (isObj(v) && isStr(v.label) && Array.isArray(v.slugs)) s.held[k] = { ...v, slugs: v.slugs.filter(isStr) };
  for (const [k, v] of Object.entries(isObj(raw.pending) ? raw.pending : {})) if (isObj(v) && isStr(v.subject) && isStr(v.error) && isStr(v.at)) s.pending[k] = v;
  for (const [k, v] of Object.entries(isObj(raw.removals) ? raw.removals : {})) if (isObj(v) && Number.isFinite(v.n) && v.n > 0) s.removals[k] = { n: v.n, at: String(v.at) };
  for (const [k, v] of Object.entries(isObj(raw.spent) ? raw.spent : {})) if (Array.isArray(v)) s.spent[k] = v.filter((e) => Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[1] > 0);
  return s;
}

export function createSweepGuard({ dir, notify, forget, maxPages, log = console.error, now = Date.now }) {
  const file = (n) => `${dir}/${n}`;
  const subject = (label) => `wiki clean-up held back: ${label}`;
  let run = null; // this compile's name: its removals are told when it ends (or, if it never does, at the next start)
  let failures = 0;
  let flight = null;

  async function load() {
    try { return clean(JSON.parse(await readFile(file(STATE_FILE), "utf8"))); } catch (e) {
      if (e?.code !== "ENOENT") log(`[sweep-guard] ${STATE_FILE} unreadable, counted as empty: ${e?.message || e}`);
      return clean(null);
    }
  }
  async function save(s) { // one atomic write; false when it fails
    try {
      if (Object.values(s).every((o) => !Object.keys(o).length)) { await rm(file(STATE_FILE), { force: true }); return true; }
      const tmp = `${file(STATE_FILE)}.tmp-${process.pid}`;
      await writeFile(tmp, JSON.stringify(s) + "\n");
      await rename(tmp, file(STATE_FILE));
      return true;
    } catch (e) { log(`[sweep-guard] ${STATE_FILE} not written: ${e?.message || e}`); return false; }
  }
  const spentIn = (s, step) => (s.spent[step] || []).filter((e) => e[0] <= now() && now() - e[0] < WINDOW_MS);
  const queue = (s, key, subj, error) => { if (!(key in s.pending)) s.pending[key] = { subject: subj, error, at: new Date(now()).toISOString() }; };
  const provenText = (n) => `The wiki removed ${n} pages because their sources are no longer in the database. If you did not erase that many sources, check the database before the next backup is overwritten.`;
  async function direct(subj, error) { // the file cannot be written: tell now, and again in the next compile
    try { forget({ cls: "structural", subject: subj }); await notify({ cls: "structural", subject: subj, latest: true, outDir: dir, error }); } catch { /* the next compile tries again */ }
  }
  async function release(step) { // the person's file: a copy of the state file; this step's entry, if it is fresh
    try {
      const e = JSON.parse(await readFile(file(RELEASE_FILE), "utf8"))?.held?.[step];
      return isObj(e) && Array.isArray(e.slugs) && now() - Date.parse(e.at) < RELEASE_MAX_AGE_MS ? new Set(e.slugs.filter(isStr)) : new Set();
    } catch { return new Set(); }
  }

  async function finish(step) { // after a release was used: it is used up, whatever remains
    try {
      const raw = JSON.parse(await readFile(file(RELEASE_FILE), "utf8"));
      if (isObj(raw?.held)) delete raw.held[step];
      if (isObj(raw?.held) && Object.keys(raw.held).length) await writeFile(file(RELEASE_FILE), JSON.stringify(raw) + "\n"); else await rm(file(RELEASE_FILE), { force: true });
    } catch { /* an unused release harms nobody */ }
  }

  return {
    beginCompile() { run = new Date(now()).toISOString(); failures = 0; },
    failed: () => failures,
    /**
     * -> { remove: [names to delete now], held?: { step, label, count, total, reason, empty }, proven: n, released: bool, failed?: true }
     * `alwaysHold`: nothing is deleted whatever the verdict (pages that name a source nobody could prove gone).
     */
    async check({ step, label, candidates, total, basisEmpty, reason, prove, alwaysHold = false }) {
      const s = await load();
      const before = JSON.stringify(s);
      const none = { remove: [], proven: 0, released: false };
      if (!candidates.length) { delete s.held[step]; if (JSON.stringify(s) !== before) await save(s); await finish(step); return none; }
      const listed = alwaysHold ? new Set() : await release(step);
      const released = candidates.filter((n) => listed.has(n));
      let rest = candidates.filter((n) => !listed.has(n));
      const spent = spentIn(s, step).reduce((a, e) => a + e[1], 0);
      const verdict = () => judge({ count: rest.length, spent, total, basisEmpty, maxPages });
      let v = verdict();
      let proven = [];
      if ((v.hold || alwaysHold) && prove) {
        const p = await prove(rest);
        proven = rest.filter((n) => p.has(n));
        rest = rest.filter((n) => !p.has(n));
        v = verdict();
      }
      const holding = rest.length > 0 && (v.hold || alwaysHold);
      const ordinary = holding ? [] : rest;
      let held;
      if (ordinary.length) s.spent[step] = [...spentIn(s, step), [now(), ordinary.length]];
      if (proven.length) { const k = run || "start"; s.removals[k] = { n: (s.removals[k]?.n || 0) + proven.length, at: new Date(now()).toISOString() }; }
      let text = "";
      if (holding) {
        const why = alwaysHold ? reason : v.why === "empty" ? reason : `that is more than the limit of ${v.limit} in 24 hours`;
        const entry = { ...(s.held[step] || {}), label, count: rest.length, total, reason: why, slugs: rest, at: new Date(now()).toISOString() };
        s.held[step] = entry;
        held = { step, label, count: rest.length, total, reason: why, empty: v.why === "empty" };
        text = `The wiki did not remove ${rest.length} of ${total} ${label}: ${why}. ${released.length + proven.length ? "Nothing more" : "Nothing"} was deleted. ${alwaysHold ? "Check the database; they are removed once their sources are shown to be gone." : `If removing them is right, copy ${STATE_FILE} to ${RELEASE_FILE} in the wiki folder; the next compile removes them (if more is held back after that, do the same again).`}`;
        // "told" is set only by a delivery the database confirmed: until then a notice waits, in every compile
        if (!entry.told) queue(s, `held:${step}`, subject(label), text);
        log(`[sweep-guard] HELD BACK: ${rest.length} of ${total} ${label} (${why}); ${released.length + proven.length} proven or released removed`);
      } else delete s.held[step];
      // NO RECORD, NO DELETE: what must be told about this decision is on disk before anything is deleted
      if (!(await save(s))) {
        failures++;
        if (holding) await direct(subject(label), text);
        return { ...none, held, failed: true };
      }
      return { remove: [...released, ...proven, ...ordinary], proven: proven.length, released: released.length > 0, ...(held ? { held } : {}) };
    },
    // the standing check withdraws pages on proof itself: its record first (false = do not withdraw them)
    async record(n) {
      const s = await load();
      const k = run || "start";
      s.removals[k] = { n: (s.removals[k]?.n || 0) + n, at: new Date(now()).toISOString() };
      if (await save(s)) return true;
      failures++;
      return false;
    },
    finish,
    // The person's notice for a large removal comes from the records, never from a number in memory: at the start and the end of
    // every compile and at the start of the service. final: this compile's own records too (its end, or the start of the service).
    async tell({ final = false } = {}) {
      const s = await load();
      for (const [k, r] of Object.entries(s.removals)) {
        if (!final && k === run) continue;
        if (r.n > maxPagesOf(maxPages)) queue(s, `proven:${k}`, "wiki pages removed: sources gone", provenText(r.n));
        delete s.removals[k];
      }
      await save(s);
      return this.deliver();
    },
    // The only call of notify: every waiting notice, until the database says yes. A refusal keeps it for the next compile.
    deliver() {
      return (flight ??= (async () => {
        const taken = [];
        for (const [key, n] of Object.entries((await load()).pending)) {
          try {
            forget({ cls: "structural", subject: n.subject }); // notify answers "already posted" to a key it has seen
            const late = now() - Date.parse(n.at) > LATE_MS ? ` (event of ${n.at.slice(0, 10)})` : "";
            if ((await notify({ cls: "structural", subject: n.subject, latest: true, outDir: dir, error: n.error + late })) === true) taken.push(key); // only the database's yes
          } catch (e) { log(`[sweep-guard] notice FAILED: ${e?.message || e}`); }
          try { forget({ cls: "structural", subject: n.subject }); } catch { /* best effort */ }
        }
        if (!taken.length) return;
        const s = await load(); // what a compile wrote while the notices went out is kept
        for (const k of taken) { delete s.pending[k]; if (k.startsWith("held:") && s.held[k.slice(5)]) s.held[k.slice(5)].told = new Date(now()).toISOString(); }
        await save(s);
      })().finally(() => { flight = null; }));
    },
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (heldList) =>
  (heldList || []).filter(Boolean).map((h) => `a clean-up was held back, ${h.count} of ${h.total} ${h.label} not removed (${h.reason}); see ${STATE_FILE}`);
