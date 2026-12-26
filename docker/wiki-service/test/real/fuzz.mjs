// Random sequences against a model of the brain; every file and row is compared at the end. Seeds are printed.
// This version: test 2 (wt-t2-wiki-portions), with the record of failed pages, more outages, and hides while it is being tried.
import fs from "node:fs"; import * as L from "/t/lib.mjs"; const { sql, get, sleep, llm, net, svc } = L;
const base = Number(process.argv[2]), count = Number(process.argv[3]);
function rng(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// a row on the retry record waits 6 minutes and more: make it due at once (the record itself is the service's)
function dueNow() { const f = '/wiki/content/.unsynced-rows.json'; try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); for (const x of Object.values(j.rows || {})) x.nextAt = 0; fs.writeFileSync(f, JSON.stringify(j)); } catch { /* none */ } }
const waiting = () => { try { return Object.keys(JSON.parse(fs.readFileSync('/wiki/content/.unsynced-rows.json', 'utf8')).rows || {}).length; } catch { return 0; } };
const NL = String.fromCharCode(10); let bad = 0; const agg = { seqs: 0, kills: 0, childkills: 0, outages: 0, hides: 0, erases: 0, poison: 0, clocks: 0, onRecord: 0, five: 0, heldup: 0, cleanSeqs: 0, cleanDup: 0, dupSeqs: 0 };
for (let s = base; s < base + count; s++) {
  const R = rng(s * 7919), ri = (a, b) => a + Math.floor(R() * (b - a + 1)), pick = (a) => a[ri(0, a.length - 1)];
  const t0 = Date.now(); const trace = []; let clean = true;
  Object.assign(net, { down: false, slow: 0, lose: 0, rnd: R, only: null, silent: false, late: 0, fail: null }); llm.calls = []; llm.longFail = false; llm.ask = null; llm.failAll = false; llm.failNames.clear(); llm.delay = pick([5, 20, 60, 120]); svc.all = ""; llm.hang.clear(); const crash = new Set(), ERASED = new Set(); llm.onCall = (i) => { if (crash.has(i)) L.killChild('SIGKILL'); };
  await L.reset(); L.wipe();
  const N = ri(8, 36); const M = new Map(); const T = Date.now(); const tie = T - ri(1, 300) * 60000; const H = new Set();
  for (let i = 1; i <= N; i++) { await L.addEntity(i, 1, R() < 0.3 ? L.TS(tie) : L.TS(T - ri(1, 18000) * 1000)); M.set(i, { v: 1, src: new Set([i]) }); if (R() < 0.5) { await L.second(i); M.get(i).src.add(i + 500); } }
  const nomark = R() < 0.35; fs.mkdirSync("/wiki/content", { recursive: true });
  const st = {}; if (!nomark) st.last_compile_iso = new Date(T - 6 * 3600e3).toISOString();
  if (R() < 0.8 || !nomark) L.setState(st);
  let next = N + 1; const late = []; const busy = new Set(); L.start(); const live = () => [...M.keys()]; const steps = ri(4, 12); const poison = () => [...crash, ...llm.hang];
  for (let k = 0; k < steps; k++) {
    await sleep(ri(0, 1400)); const op = R(); const i = pick(live()); const m = M.get(i);
    const extra = R();
    if (extra < 0.08) { const xs = [...m.src].filter((x) => !busy.has(x)); if (xs.length) { const x = pick(xs); trace.push(`erase${x}`); agg.erases++; await sql(`DELETE FROM source_entities WHERE source_id='${L.uuid(x)}'; DELETE FROM source_extraction_queue WHERE source_id='${L.uuid(x)}'; DELETE FROM sources WHERE id='${L.uuid(x)}'`); m.src.delete(x); H.delete(x); ERASED.add(x); } continue; }
    if (extra < 0.13 && poison().length < 2) { clean = false; const how = R() < 0.6 ? 'crash' : 'hang'; trace.push(`${how}${i}`); agg.poison++; (how === 'crash' ? crash : llm.hang).add(i); m.v++; await L.change(i, m.v); continue; }
    if (extra < 0.16) { clean = false; trace.push(`unreadable${i}`); const u = L.uuid(i); const f0 = net.fail; net.fail = (w) => (f0 && f0(w)) || (/sources\?select=id,url,title,content/.test(w) && w.includes(u)); m.v++; await L.change(i, m.v); continue; }
    if (extra < 0.20) { clean = false; const x = ri(-20, 60); trace.push(`clock${x}`); agg.clocks++; await L.kill(); const z = L.state(); for (const f of ['last_compile_iso', 'watch_iso']) if (z[f] && /Z$/.test(z[f]) && Date.now() - Date.parse(z[f]) < 11 * 60000) z[f] = new Date(Date.parse(z[f]) + x * 60000).toISOString(); if (z.last_compile_iso && x > 0) { L.setState(z); } L.start(); continue; }
    if (op < 0.22) { trace.push(`chg${i}`); m.v++; await L.change(i, m.v); }
    else if (op < 0.30) { m.v++; const d = ri(100, 2500); trace.push(`late${i}/${d}`); late.push(sql(`UPDATE sources SET content='Lab ${i} is at version=${m.v}.' WHERE id='${L.uuid(i)}'; UPDATE entities SET updated_at=clock_timestamp() - interval '${ri(0, 500)} seconds' WHERE id=${10000 + i}; SELECT pg_sleep(${d / 1000})`)); }
    else if (op < 0.36) { const g = live().filter(() => R() < 0.5); trace.push(`tie${g.length}`); if (g.length) { for (const x of g) M.get(x).v++; await sql(g.map((x) => `UPDATE sources SET content='Lab ${x} is at version=${M.get(x).v}.' WHERE id='${L.uuid(x)}';`).join("") + `UPDATE entities SET updated_at=now() - interval '${ri(0, 60)} seconds' WHERE id IN (${g.map((x) => 10000 + x).join(",")})`); } }
    else if (op < 0.42) { trace.push(`new${next}`); await L.addEntity(next, 1, "clock_timestamp()"); M.set(next, { v: 1, src: new Set([next]) }); next++; }
    else if (op < 0.47 && M.size > 5) { trace.push(`del${i}`); const ids = [...m.src].map((x) => `'${L.uuid(x)}'`).join(",") || "NULL"; await sql(`DELETE FROM source_entities WHERE entity_id=${10000 + i}; DELETE FROM entities WHERE id=${10000 + i}; DELETE FROM source_extraction_queue WHERE source_id IN (${ids}); DELETE FROM sources WHERE id IN (${ids})`); for (const x of m.src) H.delete(x); M.delete(i); }
    else if (op < 0.52 && M.size > 5) { const j = pick(live().filter((x) => x !== i)); trace.push(`merge${i}>${j}`); await sql(`UPDATE source_entities SET entity_id=${10000 + j} WHERE entity_id=${10000 + i}; DELETE FROM entities WHERE id=${10000 + i}; UPDATE entities SET updated_at=clock_timestamp() WHERE id=${10000 + j}`); for (const x of m.src) M.get(j).src.add(x); M.get(j).merged = true; M.delete(i); }
    else if (op < 0.62) { if (!m.src.size) continue; const x = pick([...m.src]); H.add(x); agg.hides++; const d = R() < 0.5 ? ri(200, 3000) : 0; trace.push(`hide${x}/${d}`); if (d) { late.push(L.slowly(`UPDATE sources SET retraction_committed_at=now(), retracted_at=now() WHERE id='${L.uuid(x)}'`, d / 1000)); busy.add(x); } else if (!busy.has(x)) await L.hide(x); }
    else if (op < 0.66 && [...H].some((x) => !busy.has(x))) { const x = pick([...H].filter((y) => !busy.has(y))); trace.push(`unhide${x}`); H.delete(x); await sql(`UPDATE sources SET retraction_committed_at=NULL, retracted_at=NULL WHERE id='${L.uuid(x)}'`); }
    else if (op < 0.78) { clean = false; agg.kills++; trace.push("KILL"); await L.kill(); L.start(); }
    else if (op < 0.85) { clean = false; const g = pick(["SIGKILL", "SIGTERM"]); if (L.killChild(g)) { agg.childkills++; trace.push(`child-${g}`); } }
    else if (op < 0.92) { clean = false; agg.outages++; const f = pick(["down", "slow", "lose", "silent", "late"]); const d = ri(200, 3000); trace.push(`${f}${d}`); if (f === "down") net.down = true; else if (f === "slow") net.slow = 1700; else if (f === "silent") net.silent = true; else if (f === "late") net.late = 2000; else net.lose = 0.3; await sleep(d); net.down = false; net.silent = false; net.late = 0; net.slow = 0; net.lose = 0; }
    else if (op < 0.96) { clean = false; trace.push(`modelfail${i}`); llm.failNames.add(i); }
    else if (op < 0.98) { clean = false; const how = pick(["key", "queue", "long"]); trace.push(`model-${how}`); if (how === "long") llm.longFail = true; else { llm.failAll = true; llm.ask = how === "key" ? 401 : 0; } await sleep(ri(300, 2500)); llm.failAll = false; llm.longFail = false; llm.ask = null; }
    else { clean = false; trace.push("modeldown"); llm.failAll = true; await sleep(ri(300, 2000)); llm.failAll = false; }
  }
  await Promise.all(late); llm.failNames.clear();
  // with the bad pages still bad: every other page is written, or stands on the record with a time of its own
  const bads = new Set(poison()); const vis0 = (i) => [...M.get(i).src].filter((x) => !H.has(x));
  try {
    if (bads.size) {
      for (let q = 0; q < 12; q++) { if (!svc.p) L.start(); dueNow(); await L.compile(); }
      // a hide while the pages of the record are being tried
      const x = [...M].flatMap(([i, m]) => (bads.has(i) ? [] : [...m.src])).find((y) => !H.has(y) && !busy.has(y)); if (x) { trace.push(`hide-late${x}`); H.add(x); agg.hides++; setTimeout(() => L.hide(x), 300); await L.compile(); await sleep(400); await L.compile(); await L.compile(); }
      const rec = L.record(); agg.onRecord += Object.keys(rec).length; agg.five += Object.values(rec).filter((f) => f.n >= 5).length;
      for (const i of live()) if (!bads.has(i) && vis0(i).includes(i) && !M.get(i).merged && !(L.file(i) || "").includes(`version=${M.get(i).v}.`) && !((10000 + i) in rec)) trace.push(`HELDUP${i}`);
      if (L.openIds().size) trace.push("HELDUP-structural");
    }
  } catch (e) { trace.push('POISONPHASE:' + e.message); }
  crash.clear(); llm.hang.clear(); net.fail = null; // the causes are gone; nothing changes any entity: the record alone must bring them back
  let r = 0, err = null, last = null;
  try {
    for (; ; r++) {
      dueNow();
      if (!svc.p) L.start();
      last = await L.compile(); const z = L.state();
      if (z.unfinished === false && last.calls === 0 && L.failedLedger().length === 0 && waiting() === 0 && r > 0) break;
      const nx = Object.values(z.failed || {}).map((x) => Date.parse(x.next)); if (nx.length && !z.unfinished) await sleep(Math.max(0, Math.min(...nx) - Date.now()) + 20);
      if (r > 45) throw new Error("never done: " + JSON.stringify({ z, l: L.failedLedger(), e: last.s.last.error }));
    }
  } catch (e) { err = String(e.message); }
  const probs = err ? [err] : []; const rows = await get("SELECT slug,title,body FROM wiki_pages"); const RW = new Map(rows.map((x) => [x.slug, x])); const files = L.allFiles();
  for (const [i, m] of M) {
    const vis = [...m.src].filter((x) => !H.has(x)); const f = L.file(i), row = RW.get(`content/person/person-lab-${i}`)?.body ?? null;
    if (!vis.length) { if (f || row) probs.push(`E${i} page without evidence f=${!!f} r=${!!row}`); continue; }
    if (f == null || row == null) { probs.push(`E${i} missing f=${!!f} r=${!!row}`); continue; }
    for (const [w, t] of [["file", f], ["row", row]]) {
      if (vis.includes(i) && !m.merged && !t.includes(`version=${m.v}.`)) probs.push(`E${i} ${w} old, want ${m.v}`);
      if (vis.length <= 5) for (const x of vis) if (!t.includes(`LABSOURCE${x} title`)) probs.push(`E${i} ${w} lacks visible source ${x}`);
    }
    if (vis.length <= 5) for (const x of vis) { const a = files.includes(`/wiki/content/source/${L.uuid(x)}.md`), b = RW.has(`content/source/${L.uuid(x)}`); if (!a || !b) probs.push(`leaf ${x} (of E${i}) missing f=${a} r=${b}`); }
  }
  for (const x of ERASED) { const re = new RegExp(`LABSOURCE${x} title`); for (const f of files) if (re.test(fs.readFileSync(f, 'utf8'))) probs.push(`ERASED ${x} in file ${f}`); for (const w of rows) if (re.test(w.body + w.title)) probs.push(`ERASED ${x} in row ${w.slug}`); }
  if (trace.some((x) => /^HELDUP|POISONPHASE/.test(x))) { agg.heldup++; probs.push('others held up by a poison page: ' + trace.filter((x) => /^HELDUP|POISON/.test(x)).join(' ')); }
  for (const x of H) { const re = new RegExp(`LABSOURCE${x} title`); for (const f of files) if (re.test(fs.readFileSync(f, "utf8"))) probs.push(`HIDDEN ${x} in file ${f}`); for (const w of rows) if (re.test(w.body + w.title)) probs.push(`HIDDEN ${x} in row ${w.slug}`); }
  for (const f of files) { const m = /person-lab-(\d+)\.md$/.exec(f); if (m && !M.has(+m[1])) probs.push(`dead page ${m[1]} file`); }
  for (const w of rows) { const m = /person-lab-(\d+)$/.exec(w.slug); if (m && !M.has(+m[1])) probs.push(`dead page ${m[1]} row`); }
  const per = new Map(); for (const c of llm.calls) { const k = `${c.i}@${c.v}@${c.titles}`; per.set(k, (per.get(k) || 0) + 1); } const dups = [...per].filter(([, n]) => n > 1);
  if (/ENOSPC|TypeError(?!: (?:fetch failed|terminated))|ReferenceError/.test(svc.all)) probs.push('an error of the code: ' + /.*(?:ENOSPC|TypeError(?!: (?:fetch failed|terminated))|ReferenceError).*/.exec(svc.all)[0].slice(0, 200)); agg.seqs++; if (clean) { agg.cleanSeqs++; if (dups.length) { agg.cleanDup += dups.reduce((a, [, n]) => a + n - 1, 0); agg.dupSeqs++; } }
  if (probs.length) { bad++; console.log(`SEED ${s} BAD ${probs.slice(0, 6).join("; ")} | ${trace.join(" ")} | nomark=${nomark}`); try { fs.mkdirSync('/out', { recursive: true }); } catch { /* */ } fs.writeFileSync(`/out/bad-${s}.log`, trace.join(" ") + "\n" + probs.join("\n") + "\n" + svc.all); }
  else if (clean && dups.length) { try { fs.mkdirSync('/out', { recursive: true }); } catch { /* */ } fs.writeFileSync(`/out/dup-${s}.log`, trace.join(' ') + NL + dups.map((x) => x[0]).join(NL) + NL + JSON.stringify(llm.calls) + NL + svc.all); console.log(`SEED ${s} ok, DUP(clean) ${dups.length}: ${dups.slice(0, 4).map((x) => x[0]).join(" / ")} | ${trace.join(" ")} | backfill ran=${/backfill: \+/.test(svc.all)}`); }
  if (agg.seqs % 10 === 0) console.log(`.. ${agg.seqs}/${count} bad=${bad} ${JSON.stringify(agg)} last ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  await L.kill();
}
console.log(`FUZZ: ${agg.seqs - bad} of ${agg.seqs} clean, seeds ${base}..${base + count - 1} ${JSON.stringify(agg)}`); process.exit(bad ? 1 : 0);
