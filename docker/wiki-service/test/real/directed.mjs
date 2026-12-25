// Directed cases with the real schema and the real child (rw-wiki-compile-portions). node directed.mjs [case ...]; none = all.
// Times are scaled: a child writes for 6 s, a round is 6 s, a silent child is ended after 4.2 s, a page that did not work waits
// 2.4, 4.8, 9 s. Each check prints ok or FAIL; the exit code is 1 when one failed. Part of the cases are the testers'.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import * as L from "./lib.mjs";
const { sql, get, sleep, llm, net, svc } = L;
const say = (...a) => console.log(...a);
let pass = 0, fail = 0;
const ok = (name, cond, more = "") => { if (cond) pass++; else fail++; say(`${cond ? "ok  " : "FAIL"} ${name}${cond ? "" : ` ${more}`}`); if (!cond) say(svc.all.split("\n").filter((l) => /compile (start|ok|FAILED)|portion|backfill|again|withdrew|did not work|notify|in a row/.test(l)).slice(-25).map((l) => "     | " + l.slice(0, 260)).join("\n")); };
const ago = (m) => L.TS(Date.now() - m * 60000);
const MARK = () => ({ last_compile_iso: new Date(Date.now() - 6 * 3600e3).toISOString() });
const calm = () => { Object.assign(net, { down: false, silent: false, late: 0, slow: 0, lose: 0, only: null, log: null, gate: null, fail: null, failText: null }); Object.assign(llm, { failAll: false, onCall: null, ask: null, longFail: false }); llm.failNames.clear(); llm.hang.clear(); };
async function fresh(n, { env = {}, state = MARK(), before = async () => {}, settle = true, start = true } = {}) {
  await L.kill(); calm(); llm.delay = 10; llm.calls = []; llm.asked = 0; svc.all = "";
  await L.reset(); L.wipe();
  for (let i = 1; i <= n; i++) await L.addEntity(i, 1, ago(300 - i));
  await before();
  if (state) L.setState(state);
  if (start) { L.start(env); await L.idle(); if (settle) await L.settle(); }
}
const title = (i) => `LABSOURCE${i} title`;
async function stands(i) {
  const f = L.allFiles().filter((p) => fs.readFileSync(p, "utf8").includes(title(i))).map((p) => p.slice(14));
  const r = (await get(`SELECT slug FROM wiki_pages WHERE body LIKE '%${title(i)}%' OR slug='content/source/${L.uuid(i)}'`)).map((x) => x.slug);
  return [...f, ...r].join(" ");
}
const HIDE = (i) => `UPDATE sources SET retraction_committed_at=now(), retracted_at=now() WHERE id='${L.uuid(i)}'`;
const SHOW = (i) => `UPDATE sources SET retraction_committed_at=NULL, retracted_at=NULL WHERE id='${L.uuid(i)}'`;
const leaf = (i) => fs.existsSync(`/wiki/content/source/${L.uuid(i)}.md`);
const current = (i, v) => new RegExp(`version=${v}\\.`).test(L.file(i) || "");
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const n_ = (i) => L.record()[10000 + i]?.n;
const callsFor = (i) => llm.calls.filter((c) => c.i === i).length;
const notices = (w = "slug IS NULL AND entity IS NULL AND class='transient'") => get(`SELECT subject, slug, entity, error, count FROM research_notifications WHERE ${w} ORDER BY subject`);
const stampOf = async (i) => (await get(`SELECT retraction_committed_at AS t FROM sources WHERE id='${L.uuid(i)}'`))[0].t;

const D = {
  // ── hidden sources ──
  async hide() {
    for (const s of [0.6, 9]) {
      await fresh(40, { before: () => L.second(40) });
      ok(`hide ${s} s: the title is there before`, /person-lab-40/.test(await stands(540)));
      llm.delay = 300; for (const i of range(1, 36)) await L.change(i, 2); svc.all = "";
      let tx = null;
      net.gate = async (w) => { if (!tx && /GET .*sources\?select=id,url,title,content/.test(w)) tx = L.slowly(HIDE(540), s); };
      await L.compile(); await L.until(() => tx, 20000, "transaction"); await tx; net.gate = null;
      await L.settle();
      ok(`hide ${s} s: gone from every file and row`, !(await stands(540)), await stands(540));
      ok(`hide ${s} s: the page itself is back, with its other source`, (L.file(40) || "").includes(title(40)));
    }
  },
  async unhide() {
    await fresh(6, { before: () => L.second(3) });
    for (let k = 0; k < 2; k++) {
      await sql(HIDE(503)); await L.settle();
      ok(`round ${k + 1}: hidden: gone`, !(await stands(503)), await stands(503));
      await sql(SHOW(503)); await L.settle();
      ok(`round ${k + 1}: shown again: on the page, with its own page`, (L.file(3) || "").includes(title(503)) && leaf(503));
    }
    const n = llm.calls.length; await L.compile();
    ok("and then nothing is written any more", llm.calls.length === n);
  },
  async blink() { // hidden and shown again while one child runs: no check in between ever sees the hide
    await fresh(6, { before: () => L.second(3), env: { WIKI_PORTION_MIN: "1" } }); llm.delay = 700; for (const i of range(1, 6)) await L.change(i, 2); await sleep(900);
    let hid = false; llm.onCall = (i) => { if (i === 2) sql(HIDE(503)).then(() => { hid = true; }); if (i === 4) sql(SHOW(503)); };
    await L.compile(); llm.onCall = null; await L.settle(); const ps = (svc.all.match(/portion \d+: 6 page/g) || []).length;
    ok("hidden and shown again within one child: the page has its source again", hid && ps >= 1 && (L.file(3) || "").includes(title(503)) && leaf(503), `${hid} ${ps}`);
  },
  async standing() {
    await fresh(8, { before: async () => { for (const i of [2, 4, 6]) await L.second(i); } });
    await L.kill();
    await sql(HIDE(502)); await sql(HIDE(506));
    await sql(`DELETE FROM source_entities WHERE source_id='${L.uuid(504)}'; DELETE FROM source_extraction_queue WHERE source_id='${L.uuid(504)}'; DELETE FROM sources WHERE id='${L.uuid(504)}'`);
    const clean = L.file(6).split("\n").filter((l) => !l.includes(L.uuid(506)) && !l.includes(title(506))).join("\n");
    fs.writeFileSync("/wiki/content/person/person-lab-6.md", clean); // only the ROW still names it
    L.setState({ ...L.state(), hidden_seen: { [L.uuid(502)]: await stampOf(502), [L.uuid(506)]: await stampOf(506) } }); // "dealt with"
    svc.all = ""; llm.calls = []; L.start(); await L.idle(); await L.settle();
    for (const i of [502, 504, 506]) ok(`source ${i} no longer stands anywhere`, !(await stands(i)), await stands(i));
    ok("the three pages are back without it, each written once", [2, 4, 6].every((i) => (L.file(i) || "").includes(title(i))) && llm.calls.length === 3, String(llm.calls.length));
  },
  // a hide whose transaction is open for a whole compile, nothing else happening: the watch notices it by itself
  async longhide() {
    await fresh(5, { before: () => L.second(3) });
    const tx = L.slowly(HIDE(503), 6); await sleep(300); await L.compile(); await tx; svc.all = "";
    const t = Date.now(); const gone = await L.until(async () => !(await stands(503)), 240000, "the watch");
    ok("a hide open for a whole compile is found by the change watch alone", gone, `${Date.now() - t} ms`);
  },
  async rowdelete() {
    await fresh(12, { before: () => L.second(9) });
    for (const i of range(1, 5)) await L.change(i, 2);
    await sleep(900); await sql(HIDE(509)); llm.calls = []; net.fail = (w) => /^DELETE .*wiki_pages/.test(w);
    const a = await L.compile(); net.fail = null;
    ok("refused row delete: the compile fails before a page is written", a.s.last.ok === false && a.calls === 0, JSON.stringify(a.s.last).slice(0, 300));
    await L.settle();
    ok("afterwards: gone, and the changes are written", !(await stands(509)) && range(1, 5).every((i) => current(i, 2)));
    await sql("DELETE FROM source_entities WHERE entity_id=10007; DELETE FROM entities WHERE id=10007"); net.fail = (w) => /^DELETE .*wiki_pages/.test(w);
    await L.compile(); net.fail = null; await L.compile();
    ok("a swept page's row whose delete was refused goes with the next compile", (await L.row(7)) === null);
  },
  // a hide while the pages of the record are being tried: each has its own child, and the withdrawal comes before each
  async hiderecord() {
    await fresh(12, { before: () => L.second(12), env: { WIKI_ROUND_MIN: "0.5" } });
    for (const i of range(1, 6)) { llm.failNames.add(i); } for (const i of [1, 3, 5]) await L.change(i, 2); await sleep(900); await L.compile();
    for (const i of [2, 4, 6]) await L.change(i, 2); await sleep(900); await L.compile(); llm.failNames.clear(); llm.delay = 900;
    await sleep(5000); const p = L.compile(); await L.until(() => /entity \d+ again: 1/.test(svc.all.slice(-3000)), 15000, "record child"); const t = Date.now(); await sql(HIDE(512));
    await L.until(async () => !(await stands(512)), 20000, "gone"); const ms = Date.now() - t; const running = (await L.http_("/status")).running; await p;
    ok("hidden while the record is being tried: gone before the compile ends", ms < 5000 && running, `${ms} ms, running ${running}`);
  },
  // a hub withdrawn while the model is away keeps the pages of its other sources
  async hub() {
    await fresh(3, { before: async () => { await sql(`INSERT INTO threads(id,name,slug,status) VALUES ('00000000-0000-4000-8000-0000000000a1','Lab Book','lab-book','active'); ${[901, 902, 903].map((i) => `INSERT INTO sources(id,url,title,content,content_type) VALUES ('${L.uuid(i)}','https://lab.example/${i}','${title(i)}','Hub text ${i}.','web_article'); INSERT INTO thread_sources(thread_id,source_id,link_type,status) VALUES ('00000000-0000-4000-8000-0000000000a1','${L.uuid(i)}','automatic','confirmed');`).join("")}`); } });
    const hub = () => fs.existsSync("/wiki/content/notebooks/lab-book/lab-book.md"); const had = hub() && [901, 902, 903].every(leaf);
    await L.kill(); await sql(HIDE(901)); L.setState({ ...L.state(), hidden_seen: { [L.uuid(901)]: await stampOf(901) } }); llm.failAll = true; L.start(); await L.idle(); for (let k = 0; k < 3; k++) await L.compile();
    ok("model away: the hub is withdrawn, the pages of its visible sources stay", had && !hub() && !leaf(901) && leaf(902) && leaf(903), `${had} ${hub()} ${[901, 902, 903].map(leaf)}`);
    llm.failAll = false; await L.settle(); ok("model back: the hub is back without the hidden one", hub() && !(await stands(901)));
    await sql("DELETE FROM thread_sources; DELETE FROM threads");
  },
  // ── pages that do not work ──
  async crash() {
    await fresh(12, { settle: false, before: () => { llm.onCall = (i) => { if (i === 5) L.killChild("SIGKILL"); }; } });
    ok("a new page that kills its process: the other eleven are written in the first compile", range(1, 12).every((i) => i === 5 || L.file(i)) && n_(5) >= 1, JSON.stringify(L.record()));
    const s = await L.http_("/status"); ok("/status counts the page on the record and says what ended the child", s.catch_up.pages_on_record === 1 && s.last.failure?.kind === "signal" && s.last.failure.signal === "SIGKILL", JSON.stringify(s).slice(0, 600));
    await sql("DELETE FROM source_entities WHERE entity_id=10007; DELETE FROM entities WHERE id=10007"); await L.change(8, 2); await sleep(900);
    const r = await L.compile();
    ok("the once-only steps run: the deleted entity's page is gone, the change is written", !L.file(7) && current(8, 2) && !L.state().unfinished, JSON.stringify(r.s.last).slice(0, 300));
    ok("the record holds the reason", /content\/person\/person-lab-5: .*killed by signal SIGKILL/.test(L.record()[10005]?.why), JSON.stringify(L.record()));
    llm.onCall = null; const n = callsFor(5); for (let k = 0; k < 10 && n_(5) !== undefined; k++) { await sleep(Math.max(0, Date.parse(L.record()[10005].next) - Date.now()) + 20); await L.compile(); }
    ok("/status shows the record as the compile left it", (await L.http_("/status")).catch_up.pages_on_record === 0);
    await L.settle(); ok("the cause is gone, nothing changed: written at its next time, off the record", current(5, 1) && n_(5) === undefined && callsFor(5) === n + 1);
  },
  async hang() {
    // a round of 18 s has room for the 4.2 s of silence; the first pass answers every request 250 ms late until the first model call (a start about 2 s slower)
    for (const slow of [250, 0]) {
      await fresh(6, { settle: false, env: { WIKI_COMPILE_TIMEOUT_MIN: "240", WIKI_ROUND_MIN: "0.3" }, before: () => { llm.hang.add(2); net.slow = slow; llm.onCall = () => { net.slow = 0; }; } });
      ok(`a page that hangs${slow ? ", after a slow start" : ""}: the other five are written in the first compile`, [1, 3, 4, 5, 6].every((i) => L.file(i)) && !L.file(2) && (svc.all.match(/compile start/g) || []).length === 1);
    }
    ok("the log and the record say that nothing had moved", /killed by the time limit: nothing had moved for 0\.1 min/.test(svc.all) && /nothing had moved/.test(L.record()[10002]?.why));
    await L.settle(6, { wait: false }); await L.change(2, 2); llm.hang.clear(); await L.settle(); ok("it changed meanwhile and hangs no more: written with the change", current(2, 2));
  },
  async crowd() { // test plan 8: eight dying pages in front of thirty good ones
    await fresh(38, { start: false }); let on = true; llm.onCall = (i) => { if (on && i <= 8) L.killChild("SIGKILL"); };
    const good = () => range(9, 38).filter((i) => L.file(i)).length; const seen = [];
    L.start({ WIKI_FAILED_WAIT_MIN: "10", WIKI_FAILED_WAIT_MAX_MIN: "20" }); await L.idle(); seen.push(good());
    const s = await L.http_("/status"); ok("/status after the first compile: 35 waiting, 3 on the record, the hours left, the mark", s.catch_up.pages_waiting === 35 && s.last.pages_waiting === 35 && s.catch_up.pages_on_record === 3 && s.catch_up.hours_left === 0.2 && s.catch_up.mark === L.state().last_compile_iso, JSON.stringify(s).slice(0, 700));
    await L.compile(); seen.push(good()); await L.compile(); seen.push(good());
    ok("three in a row end the writing: 0, 0, and all thirty in the third compile", seen.join() === "0,0,30" && Object.keys(L.record()).length === 8, seen.join());
    ok("the once-only steps ran each time", (svc.all.match(/planned manifest:/g) || []).length === 3); on = false;
  },
  async five() { // the notice at five, once, and no end to the trying
    await fresh(3); llm.failNames.add(2); await L.change(2, 2); await sleep(900);
    for (let k = 0; k < 40 && !(n_(2) >= 6); k++) { await L.compile(); await sleep(Math.max(0, Date.parse(L.record()[10002]?.next || 0) - Date.now()) + 30); }
    const n = await notices("slug IS NOT NULL OR entity IS NOT NULL");
    ok("named in one notice, once, with its slug", n.length === 1 && n[0].count === 1 && n[0].slug === "content/person/person-lab-2" && n_(2) >= 6, `${n_(2)} ${JSON.stringify(n)}`);
    llm.failNames.clear(); await L.settle(); ok("and written when it works again", current(2, 2));
  },
  async unreadable() { // E3: a source that can never be read, cited by three pages
    await fresh(20, { start: false, before: () => sql(`INSERT INTO source_entities(source_id,entity_id,confidence) VALUES ('${L.uuid(1)}',10002,0.8),('${L.uuid(1)}',10003,0.8)`) });
    net.fail = (w) => /sources\?select=id,url,title,content/.test(w) && w.includes(L.uuid(1)); net.failText = "canceling statement due to statement timeout";
    L.start(); await L.idle(); await L.compile(); await L.compile();
    ok("all twenty pages are current, those that cite it too; only its own page is missing", range(1, 20).every((i) => current(i, 1)) && !leaf(1) && range(2, 20).every(leaf), range(1, 20).filter((i) => !current(i, 1)).join());
    ok("the three stand on the record for it", [1, 2, 3].every((i) => /not every page it cites/.test(L.record()[10000 + i]?.why)), JSON.stringify(L.record()));
    net.fail = null; net.failText = null; await L.settle(); ok("readable again: its page is there", leaf(1) && !Object.keys(L.record()).length);
  },
  async cluster() { // test 3, F1: one source that can never be read, cited by twenty pages that stand in front of twenty good ones
    const cite = `INSERT INTO sources(id,url,title,content,content_type) VALUES ('${L.uuid(900)}','https://lab.example/900','${title(900)}','Shared text.','web_article'); INSERT INTO source_entities(source_id,entity_id,confidence) SELECT '${L.uuid(900)}', 10000+i, 0.8 FROM generate_series(1,20) i`;
    await fresh(40, { start: false, before: () => sql(cite) }); net.fail = (w) => /sources\?select=id,url,title,content/.test(w) && w.includes(L.uuid(900)); net.failText = "canceling statement due to statement timeout";
    L.start({ WIKI_PORTION_MIN: "1", WIKI_ROUND_MIN: "1", WIKI_FAILED_WAIT_MIN: "10", WIKI_FAILED_WAIT_MAX_MIN: "20" }); await L.idle(90000);
    ok("pages that have been written do not end the writing: all forty are current after the first compile", range(1, 40).every((i) => current(i, 1)) && !/in a row/.test(svc.all) && !L.state().unfinished, `old ${range(1, 40).filter((i) => !current(i, 1)).join()}`);
    ok("each of the twenty stands on the record once, for its source page", range(1, 20).every((i) => n_(i) === 1) && !leaf(900) && Object.keys(L.record()).length === 20, JSON.stringify(L.record()).slice(0, 200));
    const s = (await L.http_("/status")).catch_up; ok("/status counts them: 20 on the record, 20 finished", s.pages_on_record === 20 && s.pages_done_this_compile === 20, JSON.stringify(s));
  },
  async change() { // E1, E4 and the objections A2, A3: a page changes at every kind of moment and failure
    for (const how of ["kill", "database", "model"]) {
      await fresh(24, { start: false, env: {} }); llm.delay = 40; let changed = false, hit = false;
      llm.onCall = (i, v) => {
        if (i === 6 && !changed) { changed = true; for (const x of [1, 2, 3]) L.change(x, 2); }
        if (i === 1 && v === 2 && !hit) { hit = true; if (how === "kill") L.killChild("SIGKILL"); else if (how === "database") { net.down = true; setTimeout(() => { net.down = false; }, 1500); } else llm.failNames.add(1); }
      };
      L.start({ WIKI_ROUND_MIN: "1" }); await L.idle(90000); llm.onCall = null; llm.failNames.clear(); await sleep(2000); await L.settle();
      ok(`${how}: pages written once, changed, then in a child that fails: all current`, hit && range(1, 24).every((i) => current(i, i <= 3 ? 2 : 1)), `hit ${hit} old ${range(1, 24).filter((i) => !current(i, i <= 3 ? 2 : 1))}`);
    }
    await fresh(4); llm.hang.add(2); await L.change(2, 2); await sleep(900); let k = 0; llm.onCall = (i) => { if (i === 2 && ++k === 2) L.change(2, 3).then(() => llm.hang.delete(2)); }; await L.settle();
    ok("a page that changes while it hangs is written with the change", current(2, 3), JSON.stringify(L.record()));
  },
  async nolist() { // pages that are on no list: urgent, backfill, taken over
    await fresh(6, { before: () => L.second(3) }); llm.onCall = (i) => { if (i === 3) L.killChild("SIGKILL"); };
    await sql(HIDE(503)); await L.compile(); await L.change(3, 2); await L.compile(); llm.onCall = null; await L.settle();
    ok("urgent, dies, changes, dies: written with the change, without the hidden source", current(3, 2) && !(await stands(503)));
    await L.kill(); const st = L.state(); fs.writeFileSync("/wiki/content/.failed-entity-ids.json", "[10004]"); L.setState({ last_compile_iso: st.last_compile_iso, last_commit: st.last_commit, mode: "incremental" }); const n = callsFor(4);
    L.start(); await L.idle(); ok("an id of the old ledger is tried", callsFor(4) === n + 1 && n_(4) === undefined);
    await L.kill(); await L.addEntity(7, 1, ago(6000)); L.setState({ ...L.state() }); llm.onCall = (i) => { if (i === 7) L.killChild("SIGKILL"); }; L.start(); await L.idle(); await L.compile(); const on = n_(7) >= 1; llm.onCall = null; await L.settle();
    ok("the backfill's page dies, stands on the record, and is written later", on && current(7, 1), JSON.stringify(L.record()));
  },
  // ── away ──
  async away() {
    const cases = { "database away": () => { net.down = true; }, "database that never answers": () => { net.silent = true; }, "refused key": () => { llm.failAll = true; llm.ask = 401; }, "full queue": () => { llm.failAll = true; llm.ask = 0; }, "dead model": () => { llm.failAll = true; } };
    for (const [name, off] of Object.entries(cases)) {
      await fresh(12, { env: { WIKI_STUCK_MIN: "0.3" } }); for (const i of range(1, 12)) await L.change(i, 2); await sleep(900); llm.calls = []; llm.delay = 150; llm.onCall = (i) => { if (llm.calls.length === 3) { llm.onCall = null; off(); } };
      await L.compile(120000); await L.compile(120000); const rec = L.record();
      ok(`${name}: nobody is blamed (n = 0), at most one page steps back in each compile`, Object.values(rec).every((f) => f.n === 0) && Object.keys(rec).length <= 2, JSON.stringify(rec));
      calm(); await L.settle(40); ok(`${name}: afterwards all current`, range(1, 12).every((i) => current(i, 2)), range(1, 12).filter((i) => !current(i, 2)).join());
    }
    await fresh(12); for (const i of range(1, 12)) await L.change(i, 2); await sleep(900); llm.calls = []; llm.longFail = true; await L.compile();
    ok("short questions answered, long prompts not: three pages, then the writing ends", Object.keys(L.record()).length === 3 && /3 pages in a row/.test(svc.all), JSON.stringify(L.record()));
    llm.longFail = false; await L.settle(); ok("afterwards all current", range(1, 12).every((i) => current(i, 2)));
  },
  async disk() { // the state cannot be saved while the child waits for the model: the child is gone before the compile ends
    await fresh(12); for (const i of range(1, 12)) await L.change(i, 2); await sleep(900); llm.delay = 1200; const p = L.compile(60000);
    await L.until(() => llm.calls.some((c) => c.v === 2), 10000); fs.mkdirSync("/wiki/hold"); const st = "/wiki/.wikistate.json"; fs.renameSync(st, "/wiki/hold/s"); fs.mkdirSync(st); // the rename onto it fails
    const r = await p; const alive = L.children(); const n = llm.calls.length; await sleep(1800);
    ok("the compile has failed, its child is gone, and nothing is written behind it", r.s.last.ok === false && alive === 0 && llm.calls.length === n && llm.calls.filter((c) => c.v === 2).length <= 3, `${JSON.stringify(r.s.last).slice(0, 200)} children ${alive} calls ${n} -> ${llm.calls.length}`);
    fs.rmdirSync(st); fs.renameSync("/wiki/hold/s", st); llm.delay = 10; await L.settle(); ok("space again: all current", range(1, 12).every((i) => current(i, 2)));
  },
  async orphan() { // the parent alone is killed: the child must not write on
    await fresh(8); for (const i of range(1, 8)) await L.change(i, 2); await sleep(900); llm.delay = 1500; llm.calls = []; await L.http_("/recompile", "POST"); await L.until(() => llm.calls.length === 1, 10000);
    process.kill(svc.p.pid, "SIGKILL"); await svc.p.exited; await sleep(300); const n = L.children(); await sleep(2500);
    ok("the service is dead, its child is gone at once, no page is written", n === 0 && llm.calls.length === 1 && !current(1, 2), `children ${n} calls ${llm.calls.length}`);
    svc.p = null; llm.delay = 10; L.start(); await L.idle(); await L.settle(); ok("started again: all current", range(1, 8).every((i) => current(i, 2)));
  },
  // SIGKILL of the service and its child at each step of one page
  async steps() {
    const S = [["before the text", /entity_id=eq\.10002/], ["the page's row", /^POST .*wiki_pages/], ["the source pages", /sources\?select=id,url,title,content/], ["the hidden list", /sources\?select=id,retraction_committed_at&retraction/], ["the list", /entities\?select=id,updated_at/]];
    for (const [name, re] of S) for (const nth of [1, 2]) {
      await fresh(5); for (const i of range(1, 5)) await L.change(i, 2); await sleep(900); llm.calls = []; let k = 0; net.gate = async (w) => { if (re.test(w) && ++k === nth) await L.kill(); };
      await L.http_("/recompile", "POST"); await L.until(() => k >= nth, 15000, name); await sleep(100); net.gate = null; await L.kill(); L.start(); await L.idle(); await L.settle();
      ok(`killed at ${name} (${nth}): all current, every source page, twice only the page in progress and what one second finished`, range(1, 5).every((i) => current(i, 2) && leaf(i)) && llm.calls.length <= 5 + nth, `calls ${llm.calls.length} old ${range(1, 5).filter((i) => !current(i, 2))}`);
    }
  },
  // E2 with the real child: many entities without evidence, then slow pages; scaled 1:32 (a page 0.7 s, a child 0.3 min, the 30 minutes a portion of attempt 2 had 0.94)
  async fastslow() {
    for (const F of [850]) {
      const N = 110; await fresh(0, { start: false }); llm.delay = 700;
      await sql(`INSERT INTO entities(id,canonical_name,normalized_name,entity_type,metadata,updated_at) SELECT 10000+i,'Lab '||i,'lab '||i,'person',jsonb_build_object('wiki_slug','person-lab-'||i), now()-interval '3 hours' + i*interval '1 second' FROM generate_series(1,${F + N}) i; INSERT INTO sources(id,url,title,content,content_type) SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'https://lab.example/'||i,'LABSOURCE'||i||' title','Lab '||i||' is at version=1.','web_article' FROM generate_series(${F + 1},${F + N}) i; INSERT INTO source_entities(source_id,entity_id,confidence) SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,10000+i,0.9 FROM generate_series(${F + 1},${F + N}) i;`);
      L.setState(MARK()); const t = Date.now(); L.start({ WIKI_PORTION_MIN: "0.3", WIKI_ROUND_MIN: "2", WIKI_STUCK_MIN: "0.5", WIKI_COMPILE_TIMEOUT_MIN: "0.94" }); await L.idle(400000); let k = 1; while (L.state().unfinished && k < 8) { await L.compile(400000); k++; }
      ok(`${F} without evidence, then ${N} slow pages: each asked for once, nothing killed (${((Date.now() - t) / 1000).toFixed(0)} s, ${k} compiles)`, llm.calls.length === N && range(F + 1, F + N).every((i) => current(i, 1)) && !/killed/.test(svc.all), `calls ${llm.calls.length}`);
    }
  },
  // ── the watch, the notice, the rest ──
  async quiet() { // the watch wakes the service when a page's time has come, and not before
    await fresh(3, { env: { WIKI_FAILED_WAIT_MIN: "2.5", WIKI_RETRY_BASE_MIN: "0.01", WIKI_RETRY_MAX_MIN: "0.01" } }); llm.failNames.add(2); await L.change(2, 2); await sleep(900); await L.compile(); llm.failNames.clear(); const due = Date.parse(L.record()[10002].next); svc.all = "";
    await L.until(() => current(2, 2), 330000, "the watch"); const at = Date.now();
    ok("written by the watch alone, after its time", at >= due && current(2, 2), `${at - due} ms`);
    ok("no compile before that", (svc.all.match(/compile start/g) || []).length === 1, String((svc.all.match(/compile start/g) || []).length));
  },
  async notice() {
    await fresh(4);
    const stop = async (sig) => { await L.change(1, 10 + Math.floor(Math.random() * 1e6)); await sleep(900); llm.onCall = () => { llm.onCall = null; L.killChild(sig); }; await L.compile(); llm.onCall = null; };
    await stop("SIGKILL"); let n = await notices();
    ok("a kill is noticed", n.some((x) => /killed by a signal/.test(x.subject) && /SIGKILL/.test(x.error)), JSON.stringify(n));
    await L.settle(); await L.compile(); await stop("SIGABRT"); n = await notices();
    ok("a process that dies by itself: the notice shows it, and claims nothing about outside", n.some((x) => /killed by a signal/.test(x.subject) && /SIGABRT/.test(x.error) && x.count === 2) && !/outside/.test(JSON.stringify(n)), JSON.stringify(n));
    await L.settle(); await L.compile(); await L.change(2, 7); await sleep(900); llm.hang.add(2); await L.compile(); llm.hang.clear(); n = await notices();
    ok("a time limit is a notice of its own", n.some((x) => /time limit \(wiki-service\)/.test(x.subject) && /killed by the time limit/.test(x.error)), JSON.stringify(n));
    ok("no key in log or notices", !svc.all.includes("SECRETLLMKEY") && !svc.all.includes(L.TOKEN) && !JSON.stringify(n).includes("SECRETLLMKEY"));
  },
  async backfill() {
    await fresh(0); for (const i of range(1, 60)) await L.addEntity(i, 1, ago(300 - i));
    llm.delay = 150; llm.calls = []; await L.settle();
    ok("60 new entities: 60 model calls, over several rounds", llm.calls.length === 60 && (svc.all.match(/compile ok/g) || []).length > 2, String(llm.calls.length));
  },
  async worker() {
    await fresh(3, { env: { WIKI_SETTLE_S: "4" } }); await sql(`INSERT INTO sources(id,url,title,content,content_type) VALUES ('${L.uuid(77)}','https://lab.example/77','${title(77)}','Extra text.','web_article')`);
    await sql("UPDATE entities SET updated_at=clock_timestamp() WHERE id=10001"); const p = L.compile(); await sleep(2500);
    await sql(`INSERT INTO source_entities(source_id,entity_id,confidence) VALUES ('${L.uuid(77)}',10001,0.9)`); await p; await L.settle();
    ok("evidence linked 2.5 s after the stamp (left alone for 4 s) is on the page", (L.file(1) || "").includes(title(77)));
  },
  async clock() {
    await fresh(6, { before: () => L.second(3) }); await L.kill(); const st = L.state(); const f = (m) => new Date(Date.now() + m * 60000).toISOString();
    L.setState({ ...st, last_compile_iso: f(20), watch_iso: f(30), done: {} }); await L.change(1, 2); await sql(HIDE(503)); L.start(); await L.idle(); await L.settle();
    ok("the clock was 30 minutes ahead: the change and the hide are seen, the marks are sober again", current(1, 2) && !(await stands(503)) && Date.parse(L.state().last_compile_iso) <= Date.now() && Date.parse(L.state().watch_iso) <= Date.now());
  },
  async topic() { // a retired type: its folder is swept in every compile, so no page is written for it
    await fresh(3, { before: () => sql("UPDATE entities SET entity_type='topic' WHERE id=10002") }); await L.change(2, 2); await L.change(3, 2); const r = await L.settle();
    ok("an entity of a retired type costs no model call, and the mark passes it", callsFor(2) === 0 && callsFor(1) === 1 && current(3, 2) && r.k < 10 && !L.state().unfinished, `${callsFor(2)} ${callsFor(1)}`);
  },
  async late() { // the database saves the rows but answers after the time limit, as in the live run of 2026-12-25
    await fresh(6, { env: { WIKI_PORTION_MIN: "1", WIKI_ROUND_MIN: "1" } }); for (const i of range(1, 6)) await L.change(i, 2); await sleep(900); net.late = 2200; svc.all = ""; llm.calls = [];
    const r = await L.compile(120000); net.late = 0;
    ok("written, answered too late: the compile is ok, all current, nobody on the record, each page once", r.s.last.ok === true && range(1, 6).every((i) => current(i, 2)) && !Object.keys(L.record()).length && llm.calls.length === 6 && !/UNSYNCED/.test(svc.all), `${JSON.stringify(r.s.last).slice(0, 300)} calls ${llm.calls.length}`);
    await L.settle(); ok("and nothing is written again", llm.calls.length === 6);
  },
  async gitlock() { // the service was killed while git held its lock
    await fresh(3); await L.kill(); fs.writeFileSync("/wiki/.git/index.lock", ""); await L.change(1, 2); await sleep(3500); L.start(); await L.idle(); const r = await L.compile();
    ok("a lock left by a killed git: the next compile commits again", r.s.last.ok === true && current(1, 2) && !fs.existsSync("/wiki/.git/index.lock"), JSON.stringify(r.s.last).slice(0, 300));
  },
  // the service was killed while it made the repository of an empty vault (seed 991025). Every state a killed `git init` leaves (config, refs, HEAD, objects; git 2.56)
  async halfgit() {
    const G = "/wiki/.git", git = (...a) => { try { return execFileSync("git", ["-C", "/wiki", ...a], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim(); } catch (e) { return `ERR ${e.stderr}`; } };
    const rm = (p) => fs.rmSync(`${G}/${p}`, { recursive: true, force: true }), put = (p) => fs.writeFileSync(`${G}/${p}`, "");
    const S = {
      "an empty .git": () => { fs.mkdirSync(G); }, "no HEAD": () => { git("init", "-q"); rm("HEAD"); }, "HEAD without objects": () => { git("init", "-q"); rm("objects"); }, "HEAD without refs": () => { git("init", "-q"); rm("refs"); },
      "config.lock only": () => { fs.mkdirSync(G); put("config.lock"); }, "HEAD.lock, no HEAD": () => { git("init", "-q"); rm("HEAD"); rm("objects"); put("HEAD.lock"); }, "complete, with config.lock": () => { git("init", "-q"); put("config.lock"); },
      "complete, half an identity": () => { git("init", "-q"); git("config", "user.email", "wiki@openbrain.local"); },
      "complete, no identity, no first commit": () => { git("init", "-q"); }, "complete, identity, no first commit": () => { git("init", "-q"); git("config", "user.email", "wiki@openbrain.local"); git("config", "user.name", "openbrain-wiki"); },
    };
    for (const [name, make] of Object.entries(S)) {
      await fresh(3, { start: false }); fs.mkdirSync("/wiki/notes/notebooks/x", { recursive: true }); fs.writeFileSync("/wiki/notes/notebooks/x/mine.md", "a person's note\n"); make(); await sleep(3500); // the lock is older than the lab's limit
      L.start(); await L.idle(); const s = (await L.http_("/status")).last, files = git("ls-files"), log = git("log", "--format=%an %s").split("\n");
      ok(`${name}: the first compile writes and commits the pages`, s.ok === true && [1, 2, 3].every((i) => L.file(i) && files.includes(`content/person/person-lab-${i}.md`)) && log.every((l) => l.startsWith("openbrain-wiki ")), JSON.stringify([s.error, log]).slice(0, 300));
      ok(`${name}: the first commit is made up for, with the ignore file and what was there`, log.at(-1) === "openbrain-wiki wiki: initial repo" && files.includes(".gitignore") && files.includes("notes/notebooks/x/mine.md") && git("fsck", "--no-dangling") === "", JSON.stringify(log));
    }
    // a complete repository is left as it is
    const look = () => JSON.stringify([git("rev-parse", "HEAD"), ...["HEAD", "config"].map((f) => fs.readFileSync(`${G}/${f}`, "utf8")), git("for-each-ref"), git("log", "--format=%H %s"), git("count-objects", "-v")]);
    const a = look(); svc.all = ""; await L.kill(); L.start(); await L.idle(); ok("a complete repository is unchanged by a start: HEAD, config, refs, commits, objects", look() === a && !/initialized git repo/.test(svc.all), `${a}\n${look()}`);
  },
  async readme() {
    await L.kill(); calm(); await L.reset(); L.wipe(); svc.all = ""; await L.addEntity(1, 1, ago(10)); L.setState(MARK());
    let n = 0; net.fail = (w) => /^POST .*wiki_pages/.test(w) && ++n <= 2; L.start(); await L.idle(); net.fail = null; const a = await L.compile(); const b = await L.compile();
    ok("one failed write of notes/README: later compiles are ok", b.s.last.ok === true, JSON.stringify([a.s.last.error, b.s.last.error]).slice(0, 300));
  },
  // ── taking over ──
  async oldstate() {
    await fresh(8, { before: () => L.second(5) }); await L.kill(); await sql(HIDE(505));
    L.setState({ last_compile_iso: new Date(Date.now() + 1000).toISOString(), last_commit: null, mode: "incremental" }); // its mark is newer than the hide
    llm.calls = []; L.start(); await L.idle(); await L.settle();
    ok("the old service's state: the hide it did not see is found, the other pages are not written again", !(await stands(505)) && llm.calls.every((c) => c.i === 5), await stands(505));
    await L.kill(); L.setState({ ...L.state(), failed: undefined, sec_per_page: 0.1, portion_cap: 3, suspects: [10002], strikes: { 10002: 1 }, pending: 4 }); fs.writeFileSync("/wiki/content/.failed-entity-ids.json", "[10002]"); llm.calls = []; L.start(); await L.idle(); await L.settle();
    ok("attempt 2's state: taken over", llm.calls.map((c) => c.i).join() === "2" && !("suspects" in L.record()));
  },
  async switch() { // interim run in the middle and at its end, forward, back, forward: needs the base tree at /appb
    if (!fs.existsSync("/appb/wiki-service.mjs")) return say("     skipped: LAB_BASE is not set");
    const B = "/appb/wiki-service.mjs", IE = { WIKI_BATCH_LIMIT: "8000", WIKI_COMPILE_TIMEOUT_MIN: "2160" }; const old = (n, v) => range(1, n).filter((i) => !current(i, v)).join();
    await fresh(30, { start: false }); llm.delay = 200; L.start(IE, B); await L.until(() => llm.calls.length > 12, 30000); await L.kill(); llm.delay = 10; L.start(); await L.idle(); await L.settle(); ok("the interim run stopped in the middle, then the new service: all current", !old(30, 1), old(30, 1));
    await fresh(30, { start: false, before: () => L.second(30) }); L.start(IE, B); await L.idle(90000); await L.kill(); llm.calls = []; L.start(); await L.idle(); await L.settle(); ok("the interim run ended, then the new service: no page twice", llm.calls.length === 0, String(llm.calls.length));
    llm.delay = 200; llm.failNames.add(9); for (const i of range(1, 25)) await L.change(i, 2); await sleep(900); await L.http_("/recompile", "POST"); await L.until(() => n_(9) >= 1, 40000, "9 on the record"); await L.kill();
    llm.failNames.clear(); llm.delay = 10; L.start({}, B); await L.idle(); await L.compile(); await L.compile(); ok("back to the old service in the middle, with a page on the record: all current", !old(25, 2), old(25, 2));
    await L.change(3, 3); await sql(HIDE(530)); await L.kill(); L.start(); await L.idle(); await L.settle(); ok("forward again", current(3, 3) && !(await stands(530)) && range(1, 25).every((i) => i === 3 || current(i, 2)));
  },
};
const want = process.argv.slice(2);
for (const w of want.length ? want : Object.keys(D)) { say(`== ${w}`); const t = Date.now(); try { await D[w](); } catch (e) { ok(`${w} ran`, false, e.stack); } say(`     (${((Date.now() - t) / 1000).toFixed(0)} s)`); await L.kill(); }
say(`REAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
