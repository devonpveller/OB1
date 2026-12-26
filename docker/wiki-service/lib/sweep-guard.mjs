/**
 * sweep-guard - the one place that decides every bulk clean-up of the compile (rw-wiki-sweep-guard): PROVEN, ORDINARY or HELD.
 * A clean-up hands in the pages it would delete (`candidates`), how many pages of that kind exist (`total`), `distrust` (why the list
 * it keeps by cannot be right: it is empty; else null) and `prove(names)` (sweep-proof.mjs: the pages whose source is gone).
 *   - PROVEN pages go at once, with no limit, uncounted: their text must not stay readable.
 *   - the rest is HELD, whole, when the list is distrusted, or when it plus what this step removed in the last 24 hours is more than
 *     max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES)); else it is ORDINARY: it goes and is counted.
 * A HOLD has its own id and the names of its pages, and one NOTICE, written once, in the past tense, that carries the id: a notice
 * is never changed or taken back. The person's command (release.mjs) notes the id; the next compile then removes, once, the pages of
 * THAT hold that are still candidates. A page any later answer has listed again has left the hold. A hold is over when nothing of it
 * is held any more, when it was released, or when a larger one replaced it; its id is then dead. A distrusted list releases nothing.
 * ONE state file, ONE atomic write per decision, before anything is deleted: cannot read or write it = nothing is deleted and
 * failed() says so. A notice leaves the file only when the database shows it. An unparsable file counts as empty.
 */
import { readFile, writeFile, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";

export const STATE_FILE = ".sweep-state.json";
export const RELEASE_FILE = ".sweep-release"; // the ids a person released, one per line; ids never come back, so it is never cleared
export const COMMAND = "docker exec openbrain-wiki node lib/release.mjs"; // + an id; no absolute path: Git Bash rewrites those
export const DEFAULT_MAX_PAGES = 250; // the one setting: WIKI_SWEEP_MAX_PAGES
const SHARE = 0.1; // of the pages of one kind
const FLOOR = 50; // a kind this small may always lose this many
const DAY_MS = 24 * 3600_000;

export function maxPagesOf(setting) {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PAGES;
}
export const limitOf = (total, maxPages) => Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)));

export function createSweepGuard({ dir, notify, forget, maxPages, log = console.error, now = Date.now }) {
  const file = (n) => `${dir}/${n}`;
  let run = 0; // when this compile began: its removals on proof are counted together
  let failures = 0;
  let stopped = -Infinity; // when the person was last told that the state cannot be read or written: at most once a day
  let unsaved = []; // that notice waits here, in memory
  let turn = Promise.resolve();
  const inTurn = (fn) => (...a) => { const p = turn.then(() => fn(...a)); turn = p.catch(() => {}); return p; }; // one at a time

  const day = (ms) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
  const newId = () => `${new Date(now()).toISOString().slice(5, 10).replace("-", "")}-${randomBytes(3).toString("hex")}`; // the random part: a lost state must not repeat an id
  const notice = (what, text, id = newId()) => ({ subject: `${what} (${id})`, error: text });

  async function load() {
    let text;
    try { text = await readFile(file(STATE_FILE), "utf8"); } catch (e) { if (e?.code !== "ENOENT") throw e; }
    try {
      const s = JSON.parse(text);
      if (Object.values(s.holds).every((h) => h.id && Array.isArray(h.names)) && s.notices.every((n) => n.subject && n.error) && Object.values(s.spent).every((l) => l.every(Array.isArray))) return s;
    } catch { /* not a state */ }
    if (text !== undefined) log(`[sweep-guard] ${STATE_FILE} is damaged, counted as empty`);
    return { holds: {}, notices: [], spent: {}, removed: null };
  }
  // load, change, save in one atomic write; false = the disk refused and nothing is changed
  async function change(fn) {
    try {
      const s = await load();
      const before = JSON.stringify(s);
      await fn(s);
      if (JSON.stringify(s) === before) return true;
      const tmp = `${file(STATE_FILE)}.tmp-${process.pid}`;
      await writeFile(tmp, JSON.stringify(s) + "\n", { flush: true });
      await rename(tmp, file(STATE_FILE));
      return true;
    } catch (e) { log(`[sweep-guard] ${STATE_FILE}: ${e?.message || e}`); return false; }
  }
  // the same for a decision to delete: when it cannot be written, nothing may be deleted, and the person hears of it
  async function decide(fn) {
    if (await change(fn)) return true;
    failures++;
    if (now() - stopped >= DAY_MS) {
      stopped = now();
      unsaved.push(notice("wiki clean-up stopped", `On ${day(now())} the wiki could not read or write the file in which it notes its clean-ups, so it left out a clean-up. The usual cause is a full disk. It tries again at every run. Pages of hidden sources are removed all the same.`));
    }
    return false;
  }
  async function released(hold) {
    if (!hold) return false;
    try { return (await readFile(file(RELEASE_FILE), "utf8")).split(/\s+/).includes(hold.id); } catch { return false; }
  }
  // removals on proof are never held; many in one compile are told, from the record that was written before they went
  function tellRemoved(s) {
    if (s.removed?.n > maxPagesOf(maxPages)) s.notices.push(notice("wiki pages removed", `On ${day(s.removed.run)} the wiki began a run in which it decided to remove ${s.removed.n} pages at once: a source they name is no longer in the database, or, for pages made from thoughts only, the database no longer lists them. If you know of no such change, something may be wrong with the database: look at it before the next backup replaces the last good one.`));
    s.removed = null;
  }
  function countRemoved(s, n) {
    if (s.removed && s.removed.run !== run) tellRemoved(s);
    s.removed = { run, n: (s.removed?.n || 0) + n };
  }

  // Every waiting notice, oldest first, until the database shows it. The first refusal ends the round: the door is down.
  const tell = inTurn(async () => {
    let saved = [];
    if (!(await change((s) => { tellRemoved(s); saved = s.notices; }))) saved = [];
    const shown = new Set();
    for (const n of [...unsaved, ...saved]) {
      const key = { cls: "structural", subject: n.subject };
      forget(key); // notify sends a key once per process; this one is sent until it is shown
      if ((await notify({ ...key, error: n.error, outDir: dir })) !== true) break;
      shown.add(n.subject);
    }
    const left = (list) => list.filter((n) => !shown.has(n.subject));
    unsaved = left(unsaved);
    if (shown.size) await change((s) => { s.notices = left(s.notices); });
  });

  return {
    begin: () => { run = now(); failures = 0; return tell(); },
    failed: () => failures,
    tell,
    /** -> { remove: [names to delete now], held?: the words of /status } */
    check: inTurn(async ({ step, label, candidates, total, distrust = null, prove }) => {
      let remove = [];
      let held;
      const ok = await (candidates.length ? decide : change)(async (s) => { // nothing to delete: a refusing disk leaves nothing out
        const limit = limitOf(total, maxPages);
        const recent = (s.spent[step] || []).filter(([at]) => at <= now() && now() - at < DAY_MS);
        const spent = recent.reduce((a, [, n]) => a + n, 0);
        const used = !distrust && (await released(s.holds[step]));
        const free = new Set(used ? s.holds[step].names : []);
        const go = candidates.filter((n) => free.has(n));
        let rest = candidates.filter((n) => !free.has(n));
        const holding = () => rest.length > 0 && (!!distrust || rest.length + spent > limit);
        if (holding() && prove) {
          const p = await prove(rest);
          const gone = rest.filter((n) => p.has(n));
          rest = rest.filter((n) => !p.has(n));
          if (gone.length) countRemoved(s, gone.length);
          go.push(...gone);
        }
        const key = distrust ? `${step}?` : step; // a distrusted list says nothing about the hold for a number
        if (!distrust) delete s.holds[`${step}?`];
        if (!holding()) {
          delete s.holds[key];
          if (rest.length) s.spent[step] = [...recent, [now(), rest.length]];
          remove = [...go, ...rest];
          return;
        }
        remove = go;
        const why = distrust || `that is more than the ${limit} it removes by itself in 24 hours${spent ? `, of which ${spent} were already used` : ""}`;
        held = `${rest.length} of ${total} ${label}: ${why}`;
        const named = new Set(s.holds[key]?.names); // a used hold: its pages have just gone, nothing of it is still held
        const still = rest.filter((n) => named.has(n));
        if (still.length && rest.length - still.length <= limit) { s.holds[key].names = still; return; } // the same hold; what was listed since has left it
        const id = newId();
        s.holds[key] = { id, names: rest };
        s.notices.push(notice(`wiki clean-up held back: ${label}`, `On ${day(now())} the wiki held back a clean-up. It would have removed ${held}. ${distrust
          ? "That looks like a fault, so nothing of it was removed, and there is no command to remove it. You need not do anything: the wiki looks again at every run and decides when it gets an answer it can use."
          : `If you did not cause such a large change, the database probably gave a wrong answer: then do nothing. If you are sure these pages should go, run this on the computer that runs the wiki: ${COMMAND} ${id} - at a later run, which comes when something changes in the wiki, the wiki then removes, once, those of these pages that it has not needed since. If the database is still wrong at that moment, good pages go too. If this clean-up is over by then, or another took its place, the command changes nothing.`}`, id));
        log(`[sweep-guard] HELD BACK (${id}): ${held}`);
      });
      return { remove: ok ? remove : [], ...(held ? { held } : {}) };
    }),
    // the standing check withdraws pages on proof itself: its record first (false = do not withdraw them)
    record: inTurn((n) => decide((s) => countRemoved(s, n))),
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (list) => list.filter(Boolean).map((h) => `a clean-up was held back and not done, ${h}`);
