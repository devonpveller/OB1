// Directed cases with the real schema (rw-wiki-compile-portions). node directed.mjs [case ...]; no name = all.
// Each check prints ok or FAIL; the exit code is 1 when one failed.
import fs from "node:fs";
import * as L from "./lib.mjs";
const { sql, get, sleep, llm, net, svc } = L;
const say = (...a) => console.log(...a);
let pass = 0, fail = 0;
const ok = (name, cond, more = "") => { if (cond) pass++; else fail++; say(`${cond ? "ok  " : "FAIL"} ${name}${cond ? "" : ` ${more}`}`); if (!cond) say(svc.all.split("\n").filter((l) => /compile (start|ok|FAILED)|portion|backfill|retry|withdrew|aside|notify|UNFINISHED/.test(l)).slice(-25).map((l) => "     | " + l.slice(0, 260)).join("\n")); };
const ago = (m) => L.TS(Date.now() - m * 60000);
async function fresh(n, { env = {}, state = { last_compile_iso: new Date(Date.now() - 6 * 3600e3).toISOString(), sec_per_page: 1 }, before = async () => {} } = {}) {
  await L.kill();
  Object.assign(net, { down: false, slow: 0, lose: 0, only: null, log: null, gate: null, fail: null });
  llm.failAll = false; llm.failNames.clear(); llm.hang.clear(); llm.onCall = null; llm.delay = 10; llm.calls = []; svc.all = "";
  await L.reset(); L.wipe();
  for (let i = 1; i <= n; i++) await L.addEntity(i, 1, ago(300 - i));
  await before();
  if (state) L.setState(state);
  L.start(env); await L.idle(); await L.settle();
}
const title = (i) => `LABSOURCE${i} title`;
async function stands(i) {
  const f = L.allFiles().filter((p) => fs.readFileSync(p, "utf8").includes(title(i))).map((p) => p.slice(14));
  const r = (await get(`SELECT slug FROM wiki_pages WHERE body LIKE '%${title(i)}%' OR slug='content/source/${L.uuid(i)}'`)).map((x) => x.slug);
  return [...f, ...r].join(" ");
}
const HIDE = (i) => `UPDATE sources SET retraction_committed_at=now(), retracted_at=now() WHERE id='${L.uuid(i)}'`;
const leaf = (i) => fs.existsSync(`/wiki/content/source/${L.uuid(i)}.md`);
const current = (i, v) => new RegExp(`version=${v}\\.`).test(L.file(i) || "");
const notices = () => get("SELECT subject, error, count FROM research_notifications WHERE class='transient' AND slug IS NULL AND entity IS NULL ORDER BY subject");

const D = {
  // D1: the hide's transaction is open while portions start
  async hide() {
    for (const s of [0.6, 9]) {
      await fresh(40, { before: () => L.second(40) });
      ok(`hide ${s} s: the title is there before`, /person-lab-40/.test(await stands(540)));
      llm.delay = 300; for (let i = 1; i <= 36; i++) await L.change(i, 2); svc.all = "";
      let tx = null;
      net.gate = async (w) => { if (!tx && /GET .*sources\?select=id,url,title,content/.test(w)) tx = L.slowly(HIDE(540), s); };
      await L.compile(); await L.until(() => tx, 20000, "transaction"); await tx; net.gate = null;
      await L.settle();
      ok(`hide ${s} s: gone from every file and row`, !(await stands(540)), await stands(540));
      ok(`hide ${s} s: the page itself is back, with its other source`, (L.file(40) || "").includes(title(40)));
    }
  },
  // shown again: back on the page, though nothing stamped its entity; hidden again: gone again
  async unhide() {
    await fresh(6, { before: () => L.second(3) });
    for (let k = 0; k < 2; k++) {
      await sql(HIDE(503)); await L.settle();
      ok(`round ${k + 1}: hidden: gone`, !(await stands(503)), await stands(503));
      await sql(`UPDATE sources SET retraction_committed_at=NULL, retracted_at=NULL WHERE id='${L.uuid(503)}'`); await L.settle();
      ok(`round ${k + 1}: shown again: on the page, with its own page`, (L.file(3) || "").includes(title(503)) && leaf(503));
    }
    const n = llm.calls.length; await L.compile();
    ok("and then nothing is written any more", llm.calls.length === n);
  },
  // the check of what stands: a page nobody reported (an old version missed the hide; an erased source; a row saved late)
  async standing() {
    await fresh(8, { before: async () => { await L.second(2); await L.second(4); await L.second(6); } });
    await L.kill();
    await sql(HIDE(502));
    const st = L.state(); const [h] = await get(`SELECT retraction_committed_at AS t FROM sources WHERE id='${L.uuid(502)}'`);
    L.setState({ ...st, hidden_seen: { [L.uuid(502)]: h.t } }); // "dealt with", but the page still names it
    await sql(`DELETE FROM source_entities WHERE source_id='${L.uuid(504)}'; DELETE FROM source_extraction_queue WHERE source_id='${L.uuid(504)}'; DELETE FROM sources WHERE id='${L.uuid(504)}'`);
    await sql(HIDE(506)); L.setState({ ...L.state(), hidden_seen: { ...L.state().hidden_seen, [L.uuid(506)]: (await get(`SELECT retraction_committed_at AS t FROM sources WHERE id='${L.uuid(506)}'`))[0].t } });
    const clean = L.file(6).split("\n").filter((l) => !l.includes(L.uuid(506)) && !l.includes(title(506))).join("\n");
    fs.writeFileSync("/wiki/content/person/person-lab-6.md", clean); // only the ROW still names it
    const seen = (await get(`SELECT retraction_committed_at AS t FROM sources WHERE id='${L.uuid(502)}'`))[0].t;
    L.setState({ ...L.state(), hidden_seen: { [L.uuid(502)]: seen, [L.uuid(506)]: L.state().hidden_seen[L.uuid(506)] } });
    svc.all = ""; llm.calls = []; L.start(); await L.idle(); await L.settle();
    for (const i of [502, 504, 506]) ok(`source ${i} no longer stands anywhere`, !(await stands(i)), await stands(i));
    ok("the three pages are back without it", [2, 4, 6].every((i) => (L.file(i) || "").includes(title(i))));
    ok("each was written once", llm.calls.length === 3, String(llm.calls.length));
  },
  // the rows of withdrawn pages cannot be deleted: no page is written, and the withdrawal is done afterwards
  async rowdelete() {
    await fresh(12, { before: () => L.second(9) });
    for (let i = 1; i <= 5; i++) await L.change(i, 2);
    await sql(HIDE(509)); llm.calls = []; net.fail = (w) => /^DELETE .*wiki_pages/.test(w);
    const a = await L.compile(); net.fail = null;
    ok("refused row delete: the compile fails before a page is written", a.s.last.ok === false && a.calls === 0, JSON.stringify(a.s.last).slice(0, 300));
    await L.settle();
    ok("afterwards: gone, and the changes are written", !(await stands(509)) && [1, 2, 3, 4, 5].every((i) => current(i, 2)));
    await sql("DELETE FROM source_entities WHERE entity_id=10007; DELETE FROM entities WHERE id=10007"); net.fail = (w) => /^DELETE .*wiki_pages/.test(w);
    await L.compile(); net.fail = null; await L.compile();
    ok("a swept page's row whose delete was refused goes with the next compile", (await L.row(7)) === null);
  },
  // D2: a NEW page that ends its process
  async crash() {
    await fresh(12, { before: () => { llm.onCall = (i) => { if (i === 5) L.killChild("SIGKILL"); }; } });
    ok("the other eleven pages are written", [...Array(12)].every((_, i) => i === 4 || L.file(i + 1)));
    await sql("DELETE FROM source_entities WHERE entity_id=10007; DELETE FROM entities WHERE id=10007"); await L.change(8, 2);
    let last; for (let k = 0; k < 6; k++) last = await L.compile();
    ok("later compiles run to their end: ok, the deleted entity's page is gone, the change is written", last.s.last.ok === true && !L.file(7) && current(8, 2) && L.state().unfinished === false, JSON.stringify(last.s.last).slice(0, 300));
    const n = llm.calls.filter((c) => c.i === 5).length; ok("it was tried three times and never again", n === 3, String(n));
    const open = JSON.parse(fs.readFileSync("/wiki/content/.structural-failures.json", "utf8")).failures["entity:10005"];
    ok("it is on record with the reason", /killed by signal SIGKILL/.test(open?.error || ""), JSON.stringify(open));
    llm.onCall = null; await L.change(5, 2); await L.settle(); ok("it changed: written", current(5, 2));
  },
  async hang() {
    const t0 = Date.now();
    await fresh(6, { env: { WIKI_STUCK_MIN: "0.1", WIKI_COMPILE_TIMEOUT_MIN: "240" }, before: () => { llm.hang.add(2); } });
    ok("a hanging page: the other five are written, it is set aside after three times 6 s", [1, 3, 4, 5, 6].every((i) => L.file(i)) && !L.file(2) && Date.now() - t0 < 120000, `${Date.now() - t0} ms`);
    const t = Date.now(); const r = await L.compile(); ok("a later compile is quick and ok", r.s.last.ok && Date.now() - t < 15000);
    ok("the log says that nothing had moved", /killed by the time limit: nothing had moved for 0\.1 min/.test(svc.all));
  },
  // D3: the notice, with the real function
  async notice() {
    await fresh(4);
    const stop = async (sig) => { await L.change(1, 10 + Math.floor(Math.random() * 1e6)); llm.onCall = () => { llm.onCall = null; L.killChild(sig); }; await L.compile(); llm.onCall = null; };
    await stop("SIGKILL"); let n = await notices();
    ok("a kill is noticed", n.some((x) => /killed from outside/.test(x.subject) && /SIGKILL/.test(x.error)), JSON.stringify(n));
    await L.settle(); await L.compile(); await stop("SIGTERM"); n = await notices();
    ok("a later kill with another signal: the notice shows the later one", n.some((x) => /killed from outside/.test(x.subject) && /SIGTERM/.test(x.error) && !/SIGKILL/.test(x.error) && x.count === 2), JSON.stringify(n));
    await L.settle(); await L.kill(); L.start({ WIKI_STUCK_MIN: "0.05" }); await L.idle(); await L.change(2, 7); llm.hang.add(2); await L.compile(); llm.hang.clear(); n = await notices();
    ok("a time limit is a notice of its own", n.some((x) => /time limit \(wiki-service\)/.test(x.subject) && /killed by the time limit/.test(x.error)), JSON.stringify(n));
    ok("no key in log or notices", !svc.all.includes("SECRETLLMKEY") && !svc.all.includes(L.TOKEN) && !JSON.stringify(n).includes("SECRETLLMKEY"));
  },
  // D4: new entities, nothing else: one model call each, whatever the round's end cuts
  async backfill() {
    await fresh(0); for (let i = 1; i <= 60; i++) await L.addEntity(i, 1, ago(300 - i));
    llm.delay = 150; llm.calls = []; await L.settle();
    ok("60 new entities: 60 model calls", llm.calls.length === 60, String(llm.calls.length));
    ok("the round ended in between", (svc.all.match(/compile ok/g) || []).length > 2);
  },
  // D5: the database is away while a portion's source pages are written
  async leaves() {
    for (const long of [false, true]) {
      await fresh(6); for (let i = 7; i <= 9; i++) await L.addEntity(i, 1, "clock_timestamp()");
      let n = 0; net.fail = (w) => /GET .*sources\?select=id,url,title,content/.test(w) && (long || ++n <= 1);
      const a = await L.compile(); if (long) ok("away for long: the compile says so", a.s.last.ok === false && /source pages/.test(String(a.s.last.error)), String(a.s.last.error).slice(0, 200));
      net.fail = null; await L.settle();
      ok(`the source pages are there (${long ? "away for long" : "one refused read"})`, [7, 8, 9].every(leaf));
      ok("no page was set aside for it", !fs.existsSync("/wiki/content/.structural-failures.json") || !/entity:/.test(fs.readFileSync("/wiki/content/.structural-failures.json", "utf8")));
    }
    await fresh(3); await L.change(2, 2); let hit = 0; net.fail = (w) => /source_entities\?.*entity_id=eq\.10002.*sources!inner\(id,url/.test(w) && ++hit <= 1; await L.compile(); net.fail = null; await L.settle();
    ok("an entity's sources could not be read: its page is written with them later, not without them", hit > 0 && current(2, 2), `hits ${hit}`);
  },
  // D7: the worker's order (stamp, then link), a clock that was set back, one failed write of the service's own row
  async worker() {
    await fresh(3, { env: { WIKI_SETTLE_S: "4" } }); await sql(`INSERT INTO sources(id,url,title,content,content_type) VALUES ('${L.uuid(77)}','https://lab.example/77','${title(77)}','Extra text.','web_article')`);
    await sql("UPDATE entities SET updated_at=clock_timestamp() WHERE id=10001"); const p = L.compile(); await sleep(2500);
    await sql(`INSERT INTO source_entities(source_id,entity_id,confidence) VALUES ('${L.uuid(77)}',10001,0.9)`); await p; await L.settle();
    ok("evidence linked 2.5 s after the stamp (left alone for 4 s) is on the page", (L.file(1) || "").includes(title(77)));
  },
  async clock() {
    await fresh(6, { before: () => L.second(3) }); await L.kill(); const st = L.state(); const f = (m) => new Date(Date.now() + m * 60000).toISOString();
    L.setState({ ...st, last_compile_iso: f(20), watch_iso: f(30), done: {} }); await L.change(1, 2); await sql(HIDE(503)); L.start(); await L.idle(); await L.settle();
    ok("the clock was 30 minutes ahead: the change and the hide are seen", current(1, 2) && !(await stands(503)));
    ok("the marks are sober again", Date.parse(L.state().last_compile_iso) <= Date.now() && Date.parse(L.state().watch_iso) <= Date.now());
  },
  async readme() {
    await L.kill(); await L.reset(); L.wipe(); svc.all = ""; await L.addEntity(1, 1, ago(10)); L.setState({ last_compile_iso: new Date(Date.now() - 6 * 3600e3).toISOString() });
    let n = 0; net.fail = (w) => /^POST .*wiki_pages/.test(w) && ++n <= 2; L.start(); await L.idle(); net.fail = null; const a = await L.compile(); const b = await L.compile();
    ok("one failed write of notes/README: later compiles are ok", b.s.last.ok === true, JSON.stringify([a.s.last.error, b.s.last.error]).slice(0, 300));
  },
  // the service before this item left its state: nothing is lost, and what it missed is found
  async oldstate() {
    await fresh(8, { before: () => L.second(5) }); await L.kill(); await sql(HIDE(505));
    L.setState({ last_compile_iso: new Date(Date.now() + 1000).toISOString(), last_commit: null, mode: "incremental" }); // its mark is newer than the hide
    llm.calls = []; L.start(); await L.idle(); await L.settle();
    ok("the old service's state: the hide it did not see is found", !(await stands(505)), await stands(505));
    ok("and the other pages are not written again", llm.calls.filter((c) => c.i !== 5).length === 0, String(llm.calls.length));
  },
};
const want = process.argv.slice(2);
for (const w of want.length ? want : Object.keys(D)) { say(`== ${w}`); const t = Date.now(); try { await D[w](); } catch (e) { ok(`${w} ran`, false, e.stack); } say(`     (${((Date.now() - t) / 1000).toFixed(0)} s)`); await L.kill(); }
say(`REAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
