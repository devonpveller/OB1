/**
 * sweep-guard - the one place that decides every bulk clean-up of the compile (rw-wiki-sweep-guard): PROVEN, ORDINARY or HELD.
 * A clean-up hands in the pages it would delete (`candidates`), how many pages of that kind exist (`total`), whether the list it
 * keeps by is empty (`basisEmpty`) and `prove(names)` (sweep-proof.mjs: the pages whose source is shown to be gone).
 *   - PROVEN pages go at once, with no limit, uncounted: their text must not stay readable.
 *   - RELEASED pages go, uncounted: those the person was told of and released (below).
 *   - the ORDINARY rest is held, whole, when the list is empty, or when it plus what this step removed in the last 24 hours is more
 *     than max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES)); else it goes and is counted.
 * ONE state file, ONE atomic write (.sweep-state.json): holds, notices that wait, removals still to be told, 24-hour counts.
 * NO RECORD, NO DELETE: a decision writes what must be told first; if that fails, check() returns nothing to delete and failed()
 * says so. A notice leaves the file only when the database said yes. A damaged file: bad entries are skipped, an unparsable one
 * counts as empty.
 * "TOLD" CARRIES WHAT WAS TOLD: the names, reason and number of the hold whose notice the database confirmed (held[step].told).
 * The person's command copies the state file to .sweep-release.json; a page is released only if it is in the copy AND in the told
 * set AND the copy carries the same told notice (a copy older than the newest notice releases nothing). Any other page is judged by
 * the normal rules. A new notice is queued when nothing was told, the reason changed, the untold part is larger than the limit, or
 * something is held in the compile that used a release; never once per compile for the same hold.
 */
import { readFile, writeFile, rename, rm } from "node:fs/promises";

export const STATE_FILE = ".sweep-state.json";
export const RELEASE_FILE = ".sweep-release.json";
export const SHARE = 0.1; // of the pages of one kind
export const FLOOR = 50; // a kind this small may always lose this many
export const DEFAULT_MAX_PAGES = 250; // the one setting: WIKI_SWEEP_MAX_PAGES
export const WINDOW_MS = 24 * 3600_000;
// the one command, in the notice and at the top of the README (the container name is docker-compose.yml's)
export const COMMAND = `docker exec openbrain-wiki cp /wiki/content/${STATE_FILE} /wiki/content/${RELEASE_FILE}`;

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
const names = (a) => (Array.isArray(a) ? a.filter(isStr) : []);
// bad entries are skipped, good ones kept
function clean(raw) {
  const s = { held: {}, pending: {}, removals: {}, spent: {} };
  if (!isObj(raw)) return s;
  const each = (o, fn) => { for (const [k, v] of Object.entries(isObj(o) ? o : {})) fn(k, v); };
  each(raw.held, (k, v) => { if (isObj(v) && isStr(v.label) && Array.isArray(v.slugs)) s.held[k] = { ...v, slugs: names(v.slugs), told: isObj(v.told) && isStr(v.told.at) ? { ...v.told, slugs: names(v.told.slugs) } : undefined }; });
  each(raw.pending, (k, v) => { if (isObj(v) && isStr(v.subject) && isStr(v.error) && isStr(v.at)) s.pending[k] = { ...v, slugs: names(v.slugs) }; });
  each(raw.removals, (k, v) => { if (isObj(v) && Number.isFinite(v.n) && v.n > 0) s.removals[k] = { n: v.n, at: String(v.at) }; });
  each(raw.spent, (k, v) => { if (Array.isArray(v)) s.spent[k] = v.filter((e) => Array.isArray(e) && Number.isFinite(e[0]) && Number.isFinite(e[1]) && e[1] > 0); });
  return s;
}

// Plain sentences, each true in the state it is sent in. n of total pages are held; spent were removed in the last 24 hours.
function heldText({ n, total, label, v, spent, alwaysHold, removed, reason }) {
  if (alwaysHold) return `The wiki found ${n} pages that name sources it cannot find in the database, and it could not tell whether those sources were erased. It keeps the pages for now and removes them as soon as it can tell. Nothing needs doing.`;
  const head = v.why === "empty"
    ? `The wiki is holding back ${n} of ${total} ${label}: ${reason}. That looks like a wrong answer.`
    : `The wiki is holding back ${n} of ${total} ${label}: ${spent ? `together with the ${spent} it already removed in the last 24 hours, ` : ""}that is more than the ${v.limit} it removes in one day.`;
  return `${head} ${removed ? "Nothing more" : "Nothing"} was deleted. You can wait: nothing is lost while it waits. If you are sure these pages should go, run this on the computer that runs the wiki: ${COMMAND} - the wiki removes them at its next run, which comes when something changes in the wiki; if more is held back after that, run it again.`;
}
const provenText = (n) => `The wiki removed ${n} pages because the sources they name are no longer in the database. If you did not erase sources, something is wrong with the database: look at it before the next backup replaces the last good one.`;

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
  async function save(s) { // one atomic write (flushed to the disk before the rename); false when it fails
    try {
      if (Object.values(s).every((o) => !Object.keys(o).length)) { await rm(file(STATE_FILE), { force: true }); return true; }
      const tmp = `${file(STATE_FILE)}.tmp-${process.pid}`;
      await writeFile(tmp, JSON.stringify(s) + "\n", { flush: true });
      await rename(tmp, file(STATE_FILE));
      return true;
    } catch (e) { log(`[sweep-guard] ${STATE_FILE} not written: ${e?.message || e}`); return false; }
  }
  const spentIn = (s, step) => (s.spent[step] || []).filter((e) => e[0] <= now() && now() - e[0] < WINDOW_MS);
  const iso = () => new Date(now()).toISOString();
  const removed = (s, n) => { const k = run || "start"; s.removals[k] = { n: (s.removals[k]?.n || 0) + n, at: iso() }; }; // a removal on proof, to be told
  async function direct(subj, error) { // the file cannot be written: tell now, and again in the next compile
    try { forget({ cls: "structural", subject: subj }); await notify({ cls: "structural", subject: subj, latest: true, outDir: dir, error }); } catch { /* the next compile tries again */ }
  }
  // the pages of this step the person may release: in the copy they made AND in what they were told, and the copy carries that notice
  async function release(step, told) {
    try {
      const e = JSON.parse(await readFile(file(RELEASE_FILE), "utf8"))?.held?.[step];
      if (!told || !isObj(e) || e.told?.at !== told.at) return new Set();
      const mine = new Set(told.slugs);
      return new Set(names(e.slugs).filter((n) => mine.has(n)));
    } catch { return new Set(); }
  }

  return {
    beginCompile() { run = iso(); failures = 0; },
    failed: () => failures,
    /** -> { remove: [names to delete now], held?: { step, label, count, total, reason, empty }, released: bool, failed?: true }
     *  `alwaysHold`: nothing is deleted whatever the verdict (pages that name a source nobody could prove gone). */
    async check({ step, label, candidates, total, basisEmpty, reason, prove, alwaysHold = false }) {
      const s = await load();
      const had = s.held[step];
      if (!candidates.length) { if (had) { delete s.held[step]; await save(s); } return { remove: [], released: false }; }
      const listed = alwaysHold ? new Set() : await release(step, had?.told);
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
      let held; let text = "";
      if (ordinary.length) s.spent[step] = [...spentIn(s, step), [now(), ordinary.length]];
      if (proven.length) removed(s, proven.length);
      if (holding) {
        const why = alwaysHold ? "standing" : v.why;
        const told = had?.told && released.length ? { ...had.told, slugs: had.told.slugs.filter((n) => !listed.has(n)) } : had?.told; // a release is used once
        s.held[step] = { label, count: rest.length, total, reason: v.why === "many" ? `more than the limit of ${v.limit} in 24 hours` : reason, slugs: rest, at: iso(), ...(told ? { told } : {}) };
        held = { ...s.held[step], step, empty: v.why === "empty" };
        text = heldText({ n: rest.length, total, label, v, spent, alwaysHold, removed: released.length + proven.length, reason });
        // told again: nothing told yet, another reason, an untold part larger than the limit, or held in the compile that used a release
        const said = s.pending[`held:${step}`] || told;
        const known = new Set(said?.slugs);
        if (!said || said.why !== why || rest.filter((n) => !known.has(n)).length > limitOf(total, maxPages) || released.length) {
          s.pending[`held:${step}`] = { subject: subject(label), error: text, at: iso(), why, count: rest.length, slugs: rest };
        }
        log(`[sweep-guard] HELD BACK: ${rest.length} of ${total} ${label} (${s.held[step].reason}); ${released.length + proven.length} proven or released removed`);
      } else delete s.held[step];
      // NO RECORD, NO DELETE: what must be told about this decision is on disk before anything is deleted
      if (!(await save(s))) {
        failures++;
        if (holding) await direct(subject(label), text);
        return { remove: [], released: false, held, failed: true };
      }
      return { remove: [...released, ...proven, ...ordinary], proven: proven.length, released: released.length > 0, ...(held ? { held } : {}) };
    },
    // the standing check withdraws pages on proof itself: its record first (false = do not withdraw them)
    async record(n) {
      const s = await load();
      removed(s, n);
      if (await save(s)) return true;
      failures++;
      return false;
    },
    // The notice for a large removal comes from the records, never from a number in memory: at the start and end of every compile
    // and at the start of the service. final: this compile's own records too.
    async tell({ final = false } = {}) {
      const s = await load();
      for (const [k, r] of Object.entries(s.removals)) {
        if (!final && k === run) continue;
        if (r.n > maxPagesOf(maxPages)) s.pending[`proven:${k}`] = { subject: "wiki pages removed: sources gone", error: provenText(r.n), at: iso(), slugs: [] };
        delete s.removals[k];
      }
      await save(s);
      return this.deliver();
    },
    // The only call of notify (besides direct): every waiting notice, until the database says yes. A refusal keeps it.
    deliver() {
      return (flight ??= (async () => {
        const taken = new Map();
        for (const [key, n] of Object.entries((await load()).pending)) {
          try {
            forget({ cls: "structural", subject: n.subject }); // notify answers "already posted" to a key it has seen
            if ((await notify({ cls: "structural", subject: n.subject, latest: true, outDir: dir, error: n.error })) === true) taken.set(key, n); // only the database's yes
          } catch (e) { log(`[sweep-guard] notice FAILED: ${e?.message || e}`); }
        }
        if (!taken.size) return;
        const s = await load(); // what a compile wrote while the notices went out is kept
        for (const [k, n] of taken) {
          if (s.pending[k]?.at === n.at) delete s.pending[k]; // a newer notice that came meanwhile stays
          const h = k.startsWith("held:") && s.held[k.slice(5)];
          if (h) h.told = { at: iso(), why: n.why, count: n.count, slugs: n.slugs }; // what the person now knows
        }
        await save(s);
      })().finally(() => { flight = null; }));
    },
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (heldList) =>
  (heldList || []).filter(Boolean).map((h) => `a clean-up was held back, ${h.count} of ${h.total} ${h.label} not removed (${h.reason}); see ${STATE_FILE}`);
