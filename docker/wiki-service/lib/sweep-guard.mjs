/**
 * sweep-guard - the one place that decides every bulk clean-up of the compile (rw-wiki-sweep-guard): PROVEN, ORDINARY or HELD.
 * A clean-up hands in the pages it would delete (`candidates`), how many pages of that kind exist (`total`), `distrust` (why the list
 * it keeps by cannot be right: it is empty; else null) and `prove(names)` (sweep-proof.mjs: the pages whose source is gone).
 *   - PROVEN pages go at once, with no limit: their text must not stay readable. More than the setting in 24 hours is told.
 *   - the rest is HELD, whole, when the list is distrusted, or when it plus what this step removed in the last 24 hours is more than
 *     max(50, min(10% of the kind, WIKI_SWEEP_MAX_PAGES)); else it is ORDINARY: it goes and is counted.
 * A HOLD has its own id and the names of its pages, and one NOTICE, written once, in the past tense, that carries the id. The person's
 * command (release.mjs) names the id; the next compile then removes, once, the pages of THAT hold that are still candidates. A page
 * any later answer has listed again has left the hold. A hold is over when nothing of it is held any more, when it was released, or
 * when a larger one replaced it; its id is then dead. A distrusted list releases nothing.
 * MEMORY IS THE TRUTH, the file is its backup for the next start: read once, written after every change, never read back to decide. A
 * failed save is tried again at every later step and makes the run not ok (failed()). Pages go ONLY AFTER A GOOD SAVE of the decision.
 */
import { readFile, writeFile, rename } from "node:fs/promises";
import { randomBytes } from "node:crypto";

export const STATE_FILE = ".sweep-state.json";
export const COMMAND = "docker exec openbrain-wiki node lib/release.mjs"; // + an id; no absolute path: Git Bash rewrites those
export const DEFAULT_MAX_PAGES = 250; // the one setting: WIKI_SWEEP_MAX_PAGES
const SHARE = 0.1; // of the pages of one kind
const FLOOR = 50; // a kind this small may always lose this many
const DAY_MS = 24 * 3600_000;
const EMPTY = '{"holds":{},"notices":[],"spent":{}}\n';
const PROVEN = "proven"; // the count of removals on proof, beside those of the steps

export function maxPagesOf(setting) {
  const n = Number(setting);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_MAX_PAGES;
}
export const limitOf = (total, maxPages) => Math.max(FLOOR, Math.min(Math.floor(total * SHARE), maxPagesOf(maxPages)));

export function createSweepGuard({ dir, notify, forget, maxPages, log = console.error, now = Date.now }) {
  const file = `${dir}/${STATE_FILE}`;
  let state = JSON.parse(EMPTY);
  let saved = null; // the text of the last good save; null = the file is not known to hold the state
  let loaded = false;
  let judged = false; // an answer was judged before the file could be read
  let failures = 0;
  let stopped = -Infinity; // when the person was last told that the file cannot be read or written: at most once a day
  let turn = Promise.resolve();
  const inTurn = (fn) => (...a) => { const p = turn.then(load).then(() => fn(...a)); turn = p.catch(() => {}); return p; }; // one at a time

  const day = (ms) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" });
  const newId = () => `${new Date(now()).toISOString().slice(5, 10).replace("-", "")}-${randomBytes(3).toString("hex")}`; // the random part: a lost state must not repeat an id
  const notice = (what, text, id = newId()) => state.notices.push({ subject: `${what} (${id})`, error: text });
  const recent = (key) => (state.spent[key] || []).filter(([at]) => at <= now() && now() - at < DAY_MS);
  const sum = (key) => recent(key).reduce((a, [, n]) => a + n, 0);
  const count = (key, n) => { if (n) state.spent[key] = [...recent(key), [now(), n]]; };

  async function load() { // before every step, until it was read once
    if (loaded) return;
    let text = null;
    try { text = await readFile(file, "utf8"); } catch (e) { if (e?.code !== "ENOENT") { log(`[sweep-guard] ${STATE_FILE}: ${e?.message || e}`); return; } }
    loaded = true;
    try {
      text ??= EMPTY;
      const s = JSON.parse(text);
      if (!Object.values(s.holds).every((h) => h.id && Array.isArray(h.names)) || !s.notices.every((n) => n.subject && n.error) || !Object.values(s.spent).every((l) => l.every(Array.isArray))) throw new Error("not a state");
      state = { holds: judged ? state.holds : s.holds, notices: [...s.notices, ...state.notices], spent: s.spent };
      saved = text;
    } catch (e) { log(`[sweep-guard] ${STATE_FILE} is damaged, counted as empty: ${e.message}`); }
  }
  async function save() {
    const text = JSON.stringify(state) + "\n";
    if (text === saved) return true;
    saved = null;
    try {
      if (!loaded) throw new Error("not read yet");
      const tmp = `${file}.tmp-${process.pid}`;
      await writeFile(tmp, text, { flush: true });
      await rename(tmp, file);
      saved = text;
      return true;
    } catch (e) { failures++; log(`[sweep-guard] ${STATE_FILE}: ${e?.message || e}`); return false; }
  }
  // count and forget what goes, save, and only then hand it out; a failed save takes it back
  async function take(names, note) {
    if (!names.length) return names;
    const before = structuredClone(state);
    note();
    if (await save()) return names;
    state = before;
    return [];
  }

  // Every waiting notice, oldest first, until the database shows it. The first refusal ends the round: the door is down.
  const tell = inTurn(async () => {
    const n = sum(PROVEN);
    if (n > maxPagesOf(maxPages)) { // removals on proof are never held; many are told, from the count that was saved before they went
      notice("wiki pages removed", `In the 24 hours up to ${day(now())} the wiki removed up to ${n} pages by itself: a source they name is no longer in the database, or, for pages made from thoughts only, the database no longer lists them. If you know of no such change, something may be wrong with the database: look at it before the next backup replaces the last good one.`);
      delete state.spent[PROVEN];
    }
    await save();
    if (failures && now() - stopped >= DAY_MS) {
      stopped = now();
      notice("wiki clean-up stopped", `On ${day(now())} the wiki could not read or write the file in which it notes its clean-ups. As long as that lasts, its clean-ups remove no pages. The usual cause is a full disk. It tries again at every run. Pages of hidden sources are removed all the same.`);
    }
    for (const x of [...state.notices]) {
      const key = { cls: "structural", subject: x.subject };
      forget(key); // notify sends a key once per process; this one is sent until it is shown
      if ((await notify({ ...key, error: x.error, outDir: dir })) !== true) break;
      state.notices = state.notices.filter((y) => y !== x);
    }
    await save();
  });

  return {
    begin: () => { failures = 0; return tell(); },
    failed: () => failures,
    tell,
    /** -> { remove: [names to delete now], held?: the words of /status } */
    check: inTurn(async ({ step, label, candidates, total, distrust = null, prove }) => {
      judged = true;
      const limit = limitOf(total, maxPages);
      const spent = sum(step);
      const key = distrust ? `${step}?` : step; // a distrusted list says nothing about the hold for a number
      if (!distrust) delete state.holds[`${step}?`];
      const have = new Set(candidates);
      const names = (state.holds[key]?.names || []).filter((n) => have.has(n)); // what was listed again has left the hold
      if (names.length) state.holds[key].names = names; else delete state.holds[key];
      const free = new Set(state.holds[key]?.released ? names : []);
      let rest = candidates.filter((n) => !free.has(n));
      let gone = [];
      const holding = () => rest.length > 0 && (!!distrust || rest.length + spent > limit);
      if (holding() && prove) {
        const p = await prove(rest);
        gone = rest.filter((n) => p.has(n));
        rest = rest.filter((n) => !p.has(n));
      }
      const hold = holding();
      const remove = await take([...free, ...gone, ...(hold ? [] : rest)], () => {
        count(PROVEN, gone.length);
        if (!hold) count(step, rest.length);
        if (!hold || free.size) delete state.holds[key];
      });
      const held = hold && `${rest.length} of ${total} ${label}: ${distrust || `that is more than the ${limit} it removes by itself in 24 hours${spent ? `, of which ${spent} were already used` : ""}`}`;
      const known = new Set(state.holds[key]?.names);
      const told = rest.filter((n) => known.has(n)).length;
      if (hold && !state.holds[key]?.released && !(told && rest.length - told <= limit)) { // not the same hold (a release that could not be saved waits)
        const id = newId();
        state.holds[key] = { id, names: rest };
        notice(`wiki clean-up held back: ${label}`, `On ${day(now())} the wiki held back a clean-up. It would have removed ${held}. ${distrust
          ? "That looks like a fault, so nothing of it was removed, and there is no command to remove it. You need not do anything: the wiki looks again at every run and decides when it gets an answer it can use."
          : `If you did not cause such a large change, the database probably gave a wrong answer: then do nothing. If you are sure these pages should go, run this on the computer that runs the wiki: ${COMMAND} ${id} - at a later run, which comes when something changes in the wiki, the wiki then removes, once, those of these pages that it has not needed since. If the database is still wrong at that moment, good pages go too. If this clean-up is over by then, or another took its place, the command changes nothing.`}`, id);
        log(`[sweep-guard] HELD BACK (${id}): ${held}`);
      }
      await save();
      return { remove, ...(held ? { held } : {}) };
    }),
    // the standing check withdraws pages on proof itself: its count first (false = do not withdraw them)
    record: inTurn(async (n) => (await take([n], () => count(PROVEN, n))).length > 0),
    // the person's command -> the words of the reply
    release: inTurn(async (id) => {
      const hold = Object.entries(state.holds).find(([step, h]) => h.id === id && !step.endsWith("?"))?.[1];
      if (hold && (await take([id], () => { hold.released = true; })).length) return `Noted. A later run, normally the next one, removes, once, those pages of clean-up ${id} that the wiki has not needed since.`;
      if (hold || !loaded) return "Nothing was changed: the wiki cannot read or write the file in which it notes its clean-ups, so it removes no pages now. Try again when that is repaired.";
      return `Nothing was changed: no clean-up "${id}" is waiting for this command. It is over, or a newer notice took its place, or the id is not complete.`;
    }),
  };
}

// The words of the compile result for what was held back (empty when nothing was).
export const heldMessages = (list) => list.filter(Boolean).map((h) => `a clean-up was held back and not done, ${h}`);
