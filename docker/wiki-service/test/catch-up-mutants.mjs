// rw-wiki-compile-portions: the mutants. One change each, in a COPY of the tree; the named test must go red.
//   node catch-up-mutants.mjs [id ...]     every unit mutant, or these (the baseline runs first and must be green)
//   node catch-up-mutants.mjs make <id> <dir>   write the tree of one LAB mutant to <dir>; prints the case that must go red
//                                               (real-lab.sh mutants uses it: the wiring in wiki-service.mjs, with the real schema)
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OB1 = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const L = "docker/wiki-service/lib/";
const S = "docker/wiki-service/wiki-service.mjs";
const C = `${L}catch-up.mjs`;
const P = `${L}run-child.mjs`;
const R = "recipes/_shared/";
const G = "recipes/entity-wiki/generate-wiki.mjs";
const T = { locks: `${L}staged-sweep.test.mjs`, loop: `${L}catch-up.test.mjs`, child: `${L}run-child.test.mjs`, hidden: `${L}hidden-leaves.test.mjs`, page: "recipes/entity-wiki/generate-wiki.child.test.mjs", rows: `${R}wiki-pages.held-and-old.test.mjs` };
const UNIT = [
  // the list and the mark
  ["U1 finished pages not kept", C, "done[r.id] = r.updated_at;\n  return", ";\n  return", T.loop],
  ["U2 the newest first", C, "&order=updated_at.asc,id.asc", "&order=updated_at.desc,id.asc", T.loop],
  ["U3 the mark passes the time of a due entity", C, "updated_at=gte.${e(markIso", "updated_at=gt.${e(markIso", T.loop],
  ["U4 an entity dropped at a page's edge (equal times)", C, "or=(updated_at.gt.${e(after.updated_at)},and(updated_at.eq.${e(after.updated_at)},id.gt.${after.id}))", "updated_at=gt.${e(after.updated_at)}", T.loop],
  ["U5 no overlap with the present", C, "const limit = readAtMs - OVERLAP_MS;", "const limit = readAtMs;", T.loop],
  ["U6 a short page ends the list", C, "if (!rows.length) return out;\n    out.push(...rows);", "out.push(...rows);\n    if (rows.length < pageSize) return out;", T.loop],
  ["U7 the mark goes backwards", C, "if (st.last_compile_iso && Date.parse(mark) < Date.parse(st.last_compile_iso)) mark = st.last_compile_iso;", "", T.loop],
  ["U8 E1: a change after the page was written counts as done", C, "st.done?.[r.id] !== r.updated_at && !(r.id in", "!st.done?.[r.id] && !(r.id in", T.loop],
  ["U9 a page counts with the stamp of a later list", C, "done: { ...st.done, [id]: stamps.get(id) }", "done: { ...st.done, [id]: iso(now()) }", T.loop],
  ["U10 the due list is made after the mark moved", C, "    const due = dueRows(rows, st); // before the mark moves: `done` keeps nothing older than the mark\n    set(advance(st, rows, at));\n    return { at, due,", "    set(advance(st, rows, at));\n    return { at, due: dueRows(rows, st),", T.loop],
  // before every child
  ["U11 hidden sources withdrawn once per compile", C, "    const w = await io.withdraw(st);", "    const w = savedAt ? { hidden_seen: st.hidden_seen, urgent: [] } : await io.withdraw(st);", T.loop],
  ["U12 no withdrawal before the children of the record", C, "    const { stamps } = await before();\n    const id = recordDue", "    const stamps = new Map();\n    const id = recordDue", T.loop],
  ["U13 no withdrawal before the backfill's children", C, "    const { stamps } = await before();\n    await child(queue", "    const stamps = new Map();\n    await child(queue", T.loop],
  ["U14 a failed withdrawal is only a failure", C, "await io.withdraw(st);", "await io.withdraw(st).catch(() => ({ hidden_seen: st.hidden_seen, urgent: [] }));", T.loop],
  ["U15 withdrawn pages not saved before the child", C, "unfinished: true });\n    await save();", "unfinished: true });", T.loop],
  ["U16 due rows never written", C, "    await io.retryRows();\n", "", T.loop],
  // rules 2 and 3
  ["U17 a dead child blames nobody", C, "if (at) await didNotWork(at.id", "if (false) await didNotWork(at.id", T.loop],
  ["U18 a dead child blames a page it had finished", C, "      at = null;\n", "      at = { id, page, ms };\n", T.loop],
  ["U19 a child that says nothing does not end the writing", C, "if (!said) { stop = true;", "if (!said) {", T.loop],
  ["U20 the state is not saved at the end of a child", C, "    await save();\n    io.log(`${what} ended", "    io.log(`${what} ended", T.loop],
  ["U21 the state is saved after every report", C, "if (now() - savedAt >= 1000) await save();", "await save();", T.loop],
  ["U87 a source hidden and shown again while a child runs", C, "{ ...leftOut, ...st.hidden_seen }", "st.hidden_seen", T.loop],
  ["U88 a known hide is taken for a new one", C, "{ ...leftOut, ...st.hidden_seen }", "{ ...st.hidden_seen, ...leftOut }", T.loop],
  ["U89 the page does not say what it was written without", G, "...(run.without.size ? { without: [...run.without] } : {})", "", T.page],
  // rule 4
  ["U22 given up after five", C, "  return Object.entries(failed || {}).map", "  return Object.entries(failed || {}).filter(([, f]) => f.n < 5).map", T.loop],
  ["U23 the wait does not grow", C, "base * 2 ** Math.max(0, n - 1)", "base", T.loop],
  ["U24 the wait has no top", C, "Math.min(max, base *", "Math.max(0, base *", T.loop],
  ["U25 a change makes a page of the record due", C, " && !(r.id in (st.failed || {})));", ");", T.loop],
  ["U26 a page that ended well stays on the record", C, "failed: without(st.failed, [id]), ...(stamps", "...(stamps", T.loop],
  ["U27 urgent does not take a page off the record", C, "...ids])], failed: without(st.failed, ids) });", "...ids])] });", T.loop],
  ["U28 an urgent page that fails stays in front", C, "return { urgent: (st.urgent || []).filter((x) => x !== id), failed", "return { urgent: st.urgent || [], failed", T.loop],
  ["U29 a notice at every failure", C, "f.n === NOTICE_AT", "f.n", T.loop],
  ["U30 no notice", C, "f.n === NOTICE_AT", "false", T.loop],
  ["U31 the record has no time of its own when the changes fill the round", C, "(!over() || now() - recordStart < cfg.portionMs)", "!over()", T.loop],
  ["U32 the record has no order", C, ".sort((a, b) => a.next - b.next)", ".sort((a, b) => b.next - a.next)", T.loop],
  // rules 5 and 6
  ["U33 away blames the page", C, "(away ? 0 : 1)", "1", T.loop],
  ["U34 away: the page does not step back", C, "        set(putOnRecord(st, id, { why: m.away, nowMs: now(), cfg, away: true }));\n", "", T.loop],
  ["U35 away does not end the writing", C, "      if (m.away) {\n        stop = true;", "      if (m.away) {", T.loop],
  ["U36 three in a row do not end the writing", C, "if (!written && ++bad === IN_A_ROW) {", "if (!written && ++bad < 0) {", T.loop],
  ["U37 any three end the writing, also with finished pages between", C, "bad = 0; n++;", "n++;", T.loop],
  // time
  ["U38 the round never ends", C, "now() - start >= cfg.roundMs", "false", T.loop],
  ["U39 an entity is written the moment it is stamped", C, "age(r) < 0 || age(r) >= cfg.settleMs", "true", T.loop],
  ["U40 one that is stamped all the time holds the compile", C, "if (waited) break;", "", T.loop],
  ["U41 the backfill writes this compile's pages again", C, "!finished.has(id) && !(id in st.failed)", "!(id in st.failed)", T.loop],
  ["U42 the backfill tries the pages of the record", C, "!finished.has(id) && !(id in st.failed)", "!finished.has(id)", T.loop],
  // the end, the watch, taking over
  ["U43 unfinished never saved", C, "unfinished: pending > 0,", "unfinished: false,", T.loop],
  ["U44 no continuation of a catch-up", C, "if (pending > 0) return failures.length", "if (pending < 0) return failures.length", T.loop],
  ["U45 the watch forgets the work left", C, "(st?.unfinished || threw)", "(threw)", T.loop],
  ["U46 the watch does not wake for the record", C, " + recordDue(st?.failed, nowMs, { waitMaxMs }).length;", ";", T.loop],
  ["U47 a mark in the future stays", C, "return Object.keys(back).length ? { ...st, ...back } : null;", "return null;", T.loop],
  ["U48 the old ledger is forgotten", C, "...(state.failed ? [] : failedIds)", "", T.loop],
  ["U49 the old mark keeps its missing overlap", C, "if (!st.watch_iso && Date", "if (false && Date", T.loop],
  ["U50 a `next` from a clock that ran ahead holds the page", C, " || x.next > nowMs + waitMaxMs)", ")", T.loop],
  // the child process and its reports
  ["U51 the reports are dealt with side by side", P, "chain = chain.then(async () =>", "chain = Promise.resolve().then(async () =>", T.child],
  ["U52 returns before the last report", P, "  await chain;\n", "", T.child],
  ["U53 a failed save leaves the child running", P, 'thrown = e; p.kill("SIGKILL");', "thrown = e;", T.child],
  ["U54 a child that is silent is never ended", P, "if (stuckMs) quiet =", "if (false) quiet =", T.child],
  ["U55 the reason from the start of stderr", P, ".slice(-STDERR_TAIL)", ".slice(0, STDERR_TAIL)", T.child],
  ["U56 a signal reported as something else", P, ": r.signal ? [", ": false ? [", T.child],
  ["U57 the time limit not named", P, ': r.ended === "limit" ?', ": false ?", T.child],
  ["U58 a stopped compile reported as a database outage", `${L}outage-notify.mjs`, "if (failure && STOPPED[failure.kind])", "if (false)", T.child],
  ["U59 one notice for every kind of stop", `${L}outage-notify.mjs`, "if (stopped.has(failure.kind)) return", "if (stopped.size) return", T.child],
  // the page writer
  ["U60 the clock does not end the run", G, "if (args.budgetMs && Date", "if (false && Date", T.page],
  ["U61 E3: one unreadable source fails the page's other sources", G, "    if (ids.length === 1) { note(ids[0], err); return []; }", "    throw err;", T.page],
  ["U62 an unreadable source is passed over", G, "          if (bad.length) throw", "          if (false) throw", T.page],
  ["U63 `end` before the source pages' rows", G, "          await land(outDir);\n          if (bad", "          if (bad", T.page],
  ["U64 an away database blames the page", G, "if (err?.db) { const e = await databaseAway(sb);", "if (err?.db) { const e = null;", T.page],
  ["U65 an away model blames the page", G, "    const e = await askModel(", "    const e = null && await askModel(", T.page],
  ["U66 every failed call is away", G, "    return e && `the model does not", "    return `the model does not", T.page],
  ["U67 a full disk blames the page", G, "ENOSPC|EDQUOT", "EDQUOT", T.page],
  ["U68 the child writes on without its parent", G, 'if (process.send) process.on("disconnect", () => process.exit(1));', "", T.page],
  ["U69 a row on no record counts", G, "if (lost.length && process.send) throw", "if (false) throw", T.page],
  ["U70 run by hand: the failed pages are forgotten", G, "if (!report) recordFailedEntityIds", "if (false) recordFailedEntityIds", T.page],
  ["U71 a read waits for ever", G, "signal: AbortSignal.timeout(Math.max(1000, Number(env.WIKI_READ_TIMEOUT_MS", "nosignal: (() => 0)(Math.max(1000, Number(env.WIKI_READ_TIMEOUT_MS", T.page],
  ["U72 the copy for the way back after the state", S, "  if (s.failed) writeIfChanged(FAILED_LEDGER, JSON.stringify(Object.keys(s.failed).map(Number)) + \"\\n\");\n  await writeStateFile(STATE_FILE, s);", "  await writeStateFile(STATE_FILE, s);\n  if (s.failed) writeIfChanged(FAILED_LEDGER, JSON.stringify(Object.keys(s.failed).map(Number)) + \"\\n\");", T.hidden],
  ["U90 a git lock another process holds is removed", `${L}staged-sweep.mjs`, "> olderMs)) continue", "> -1)) continue", T.locks],
  ["U91 a row whose answer came too late is not read back", `${R}wiki-pages.mjs`, "left.length && Date.now() < until;", "false;", T.rows],
  ["U92 no answer in time is reported as a failure", `${R}wiki-pages.mjs`, "const open = u.filter((x) => isUnanswered(x.error));", "const open = [];", T.rows],
  ["U93 a silent database holds the notebook step", "recipes/wiki-synthesis/scripts/synthesize-notebooks.mjs", "signal: AbortSignal.timeout(", "nosignal: (() => 0)(", T.page],
  ["U94 F1: a written page counts towards three in a row", C, "if (!written && ++bad", "if (++bad", T.loop],
  ["U95 F1: the page writer does not say that the page is written", G, "Object.assign(err, { written: true })", "err", T.page],
  ["U96 R21: the page's own row does not land before its source pages", G, "        await land(outDir);\n        try {", "        try {", T.page],
  // rows, the viewer's health, hidden sources (unchanged since attempt 2)
  ["U73 withheld rows stay on the record", `${R}wiki-pages.mjs`, "...heldSlugs, ...knownHeld]) if (same", "...heldSlugs]) if (same", T.rows],
  ["U74 withheld rows not counted", `${R}wiki-pages.mjs`, "heldSlugs.length + knownHeld.length", "heldSlugs.length", T.rows],
  ["U75 a saved row stays older than its file", `${R}wiki-pages.mjs`, "fs.statSync(abs).mtimeMs > ms)", "false)", T.rows],
  ["U76 the file takes the row's time although it is older", `${R}wiki-pages.mjs`, "fs.statSync(abs).mtimeMs > ms)", "true)", T.rows],
  ["U77 a drifted row sent while its request may still run", `${R}wiki-pages.mjs`, "nextAt: Math.round(mtimeMs) + backoffMs(1)", "nextAt: 0", T.rows],
  ["U78 one failed row write reported by every later run", `${R}wiki-pages.mjs`, "for (const slug of _handedOver) _unsynced.delete(slug);", "", T.rows],
  ["U79 an old drift is not a fault", `${R}reconcile-wiki-pages.mjs`, "<= HEAL_MS)", "<= Infinity)", T.rows],
  ["U80 any number of rows is a small drift", `${R}reconcile-wiki-pages.mjs`, "young.length <= HEAL_MAX", "true", T.rows],
  ["U81 a person's note counts as healing", `${R}reconcile-wiki-pages.mjs`, "compileOwns(s) && !future", "!future", T.rows],
  ["U82 the age of the file decides", `${R}reconcile-wiki-pages.mjs`, "Math.min(prev?.[s] ?? Infinity, ", "Math.min(", T.rows],
  ["U83 hides are found by their time", `${L}hidden-leaves.mjs`, "rows.filter((r) => seen[r.id] !== r.retraction_committed_at)", "rows.filter((r) => !(r.id in seen))", T.hidden],
  ["U84 a source shown again is forgotten", `${L}hidden-leaves.mjs`, "restored: Object.keys(seen).filter((id) => !(id in now))", "restored: []", T.hidden],
  ["U85 only the files are checked for what stands", `${L}hidden-leaves.mjs`, "for (const m of [files, rows])", "for (const m of [files])", T.hidden],
  ["U86 an erased source may stand", `${L}hidden-leaves.mjs`, "if (hidden === false) continue;", "if (!hidden) continue;", T.hidden],
];
// name, file, from, to, the case of real/directed.mjs that must go red
const LAB = {
  W1: ["what stands on the pages is not acted on", S, "      if (j.withdraw.length) {", "      if (false) {", "standing"],
  W2: ["a refused row delete is swallowed", S, "if (!(await deleteWikiPages(slugs))) throw", "if (!(await deleteWikiPages(slugs)) && false) throw", "rowdelete"],
  W3: ["a hub keeps none of its source pages", S, "leaves: visible(slug) }", "leaves: [] }", "hub"],
  W4: ["the notice keeps the first reason", "recipes/_shared/compile-notify.mjs", "if (latest && err) await", "if (false) await", "notice"],
  W5: ["an entity is written the moment it is stamped", S, "settleMs: SETTLE_MS", "settleMs: 0", "worker"],
  W6: ["the pages of the state's record are not kept over a compile", S, "    let st = takeOver(state, {", "    let st = takeOver({ ...state, failed: undefined }, {", "five"],
  W7: ["a child that is stuck waits for its limit", S, "limitMs: COMPILE_TIMEOUT_MS, stuckMs: STUCK_LIMIT_MS, onMessage }", "limitMs: COMPILE_TIMEOUT_MS, onMessage }", "hang"],
  W8: ["newly hidden sources are not withdrawn, only what stands", S, "d.fresh.length ? await runHiddenPrelude(\"listed\", d.fresh) : []", "[]", "rowdelete"],
  W9: ["the watch does not compare the hidden list", S, "      n += d.fresh.length + d.restored.length;\n", "", "longhide"],
  W10: ["the child gets no time budget", S, "\"--budget-ms\", String(PORTION_MS),", "", "fastslow"],
  W11: ["the watch does not know the record", S, "failedCount: owed +", "failedCount: 0 * owed +", "quiet"],
  W12: ["a child whose service is dead writes on", G, 'if (process.send) process.on("disconnect", () => process.exit(1));', "", "orphan"],
  W13: ["the state cannot be saved, the child writes on", P, 'thrown = e; p.kill("SIGKILL");', "thrown = e;", "disk"],
  W15: ["a git lock left behind stays", S, "await sweepGitLocks(WIKI_GIT_DIR,", "await (async () => [])(WIKI_GIT_DIR,", "gitlock"],
  W16: ["a retired type is written", S, "&entity_type=not.in.(${[...RETIRED_TYPES]})", "", "topic"],
  W17: ["F1: a written page counts towards three in a row", C, "if (!written && ++bad", "if (++bad", "cluster"],
  W18: ["a half-made repository is not made again", S, 'const freshRepo = !["HEAD", "objects", "refs"].every((f) => existsSync(`${WIKI_GIT_DIR}/.git/${f}`));', "const freshRepo = !existsSync(`${WIKI_GIT_DIR}/.git`);", "halfgit"],
  W19: ["M5: /status always says that nobody is on the record", S, "pages_on_record: Object.keys(st.failed || {}).length", "pages_on_record: 0", "cluster"],
  W14: ["a source hidden and shown again while a child runs is forgotten", G, "...(run.without.size ? { without: [...run.without] } : {})", "", "blink"],
};

function tree(dir) {
  for (const p of ["docker/wiki-service", "recipes/_shared", "recipes/entity-wiki", "recipes/wiki-synthesis"]) cpSync(join(OB1, p), join(dir, p), { recursive: true });
}
function change(dir, file, from, to) {
  const p = join(dir, file);
  const s = readFileSync(p, "utf8").replace(/\r\n/g, "\n");
  if (s.split(from).length !== 2) throw new Error(`${file}: the text to change stands there ${s.split(from).length - 1} times: ${from.slice(0, 80)}`);
  writeFileSync(p, s.replace(from, () => to));
}
const runTest = (dir, t) => spawnSync(process.execPath, ["--test", "--test-timeout=100000", join(dir, t)], { encoding: "utf8", timeout: 180_000 });

if (process.argv[2] === "make") {
  const [, , , id, dir] = process.argv;
  mkdirSync(dir, { recursive: true });
  tree(dir);
  if (id !== "none") change(dir, ...LAB[id].slice(1, 4));
  console.log(id === "none" ? "unchanged" : `${LAB[id].at(-1)} ${LAB[id][0]}`);
} else {
  const dir = mkdtempSync(join(tmpdir(), "wcp-mut-"));
  let bad = 0;
  const chosen = UNIT.filter(([name]) => process.argv.length < 3 || process.argv.slice(2).includes(name.split(" ")[0]));
  try {
    tree(dir);
    for (const t of Object.values(T)) {
      const r = runTest(dir, t);
      if (r.status !== 0) { console.log(`BASELINE RED ${t}\n${r.stdout.slice(-1500)}`); process.exitCode = 2; bad++; }
    }
    if (!bad) {
      for (const [name, file, from, to, t] of chosen) {
        const p = join(dir, file);
        const keep = readFileSync(p);
        change(dir, file, from, to);
        const r = runTest(dir, t);
        writeFileSync(p, keep);
        const named = (/^not ok \d+ - (.*)$/m.exec(r.stdout) || [])[1];
        const killed = r.status === 1 && !!named && !/SyntaxError|test timed out/.test(r.stdout);
        if (!killed) bad++;
        console.log(`${killed ? "killed  " : "SURVIVED"} ${name}${named ? ` <- ${named.slice(0, 90)}` : ""}`);
      }
      console.log(`MUTANTS: ${chosen.length - bad} of ${chosen.length} killed`);
      process.exitCode = bad ? 1 : 0;
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
