// The lab of rwr-doc-find-tool on a LOCAL build: the stub of find.stub.mjs (the refs fake plus planted search answers), the real serve.mjs, local Chrome over CDP, and the
// canvas artboard (project/Document.dc.html) served from a folder and measured in the same Chrome. No image, no container.
// From docker/workbench-app:  npx vite build --outDir <dist> --emptyOutDir
//   CHROME=<chrome.exe> DIST=<dist> CANVAS=<folder holding Document.dc.html and support.js> AXE=<axe.min.js> OUT=<dir for screenshots and tables> node e2e/find-check.mjs
// It starts, on 127.0.0.1, the stub (BASE, default 19400), serve.mjs (BASE+1), a static server for the canvas (BASE+3) and one Chrome (CDP BASE+5), and stops exactly
// those processes at the end by the PIDs it recorded. Every check prints PASS / FAIL; exit 1 on any FAIL. The fidelity table (expected values are the CANVAS's, measured
// live, never the build's) goes to OUT/fidelity-1440.json and fidelity-1440.txt.
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { spawn } from "node:child_process";
import http from "node:http";
import { uid } from "./docs-fake.mjs";
import { CPU } from "./refs-fake.mjs";

const APP = process.cwd(), DIST = process.env.DIST, OUT = process.env.OUT, CHROME = process.env.CHROME, CANVAS = process.env.CANVAS, AXE = readFileSync(process.env.AXE, "utf8");
const BASE = Number(process.env.BASE || 19400);
mkdirSync(OUT, { recursive: true });
const KEY = "lab" + Math.random().toString(16).slice(2, 10);
const pids = [];
const run = (cmd, args, env) => { const p = spawn(cmd, args, { cwd: APP, env: { ...process.env, ...env }, stdio: "ignore" }); pids.push(p.pid); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

const STUB = `http://127.0.0.1:${BASE}`, NEW = `http://127.0.0.1:${BASE + 1}`, CAN = `http://127.0.0.1:${BASE + 3}`;
run("node", ["e2e/find.stub.mjs"], { STUB_PORT: String(BASE), LAB_KEY: KEY });
run("node", ["serve.mjs"], { PORT: String(BASE + 1), WORKBENCH_APP_DIST: DIST, WORKBENCH_URL: STUB, WORKBENCH_KEY: KEY });
const MIME = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css" };
const canvasServer = http.createServer((req, res) => {
  const f = join(CANVAS, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\.\./g, ""));
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": MIME[extname(f)] || "application/octet-stream" }); res.end(readFileSync(f));
}).listen(BASE + 3, "127.0.0.1");
const post = (p, b) => fetch(STUB + p, { method: "POST", body: JSON.stringify(b ?? {}) }).then((r) => r.json());
const get = (p) => fetch(STUB + p).then((r) => r.json());
for (let i = 0; i < 60; i++) { try { await fetch(NEW + "/__health"); break; } catch { await sleep(300); } }
const CDP = BASE + 5;
run(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${join(OUT, "profile")}`, "--no-first-run", "--disable-gpu", "--no-sandbox", "about:blank"], {});
let tgt;
for (let i = 0; i < 60; i++) { try { tgt = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" })).json(); break; } catch { await sleep(500); } }
const ws = new WebSocket(tgt.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
const cancelled = []; const urls = new Map();
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
  if (d.method === "Network.requestWillBeSent") urls.set(d.params.requestId, d.params.request.url);
  if (d.method === "Network.loadingFailed" && d.params.canceled) cancelled.push(urls.get(d.params.requestId) ?? ""); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const until = async (x, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(x)) return true; await sleep(100); } return false; };
const T = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const TA = (tid) => `[...document.querySelectorAll('[data-testid="${tid}"]')]`;
const exists = (tid) => ev(`!!${T(tid)}`);
const text = (tid) => ev(`${T(tid)}?.textContent ?? null`);
const click = (tid) => ev(`${T(tid)}.click()`);
const KEYS = { Enter: 13 };
const enter = async () => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); };
const typeIn = async (tid, v) => { await ev(`(() => { const e = ${T(tid)}; e.focus(); e.select?.(); })()`); await send("Input.insertText", { text: v }); };
const shotClip = async (name, clip) => { await sleep(200); const r = await send("Page.captureScreenshot", clip ? { format: "png", clip: { ...clip, scale: 1 } } : { format: "png" }); writeFileSync(join(OUT, name + ".png"), Buffer.from(r.result.data, "base64")); };
const open = async (base, path) => { await send("Page.navigate", { url: base + path }); await sleep(500); };
const axe = async (label) => {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.slice(0,3).map(n=>n.target.join(' '))})))`);
  ok(Array.isArray(r) && r.length === 0, `axe ${label}: ${r?.length} violations ${JSON.stringify(r)}`);
};
// nothing in main (or anywhere) is wider than the window, inside elements too
const overflow = () => ev(`(() => { const w = document.documentElement.clientWidth; const bad = []; for (const el of document.querySelectorAll('main *')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > w + 1 || r.left < -1)) bad.push(el.tagName + '.' + el.className); } for (const el of document.querySelectorAll('main *')) { if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'visible' && el.children.length === 0 && el.clientWidth > 0) bad.push('inner:' + el.tagName + '.' + el.className); } return document.documentElement.scrollWidth - w <= 0 && bad.length === 0 ? 'ok' : JSON.stringify(bad.slice(0, 6)); })()`);
await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] }); // the canvas is drawn light

const cand = (n, title, kind = "source") => ({ kind, id: `b8000000-0000-4000-8000-${String(n).padStart(12, "0")}`, title: title ?? `Find source ${n}`, snippet: "", state: "active", lifecycle: "active", insert: `[[source:${n}]]`, tags: [] });
const VRM = [cand(1, "X299 VRM thermals under all-core load"), cand(2, "VRM design basics")];
const plant = (lists, hubs = []) => Promise.all([post("/__cands", { lists }), post("/__hubs", { titles: hubs })]);
const DOC = "/documents/d/" + uid(CPU);
const toolFind = async () => { await ev(`${T("dtab-find")}.click()`); await until(`!!${T("find-q")}`); };
const openDoc = async () => { await open(NEW, DOC); await until(`!!${T("doc-editor")} && !!${T("dtab-find")}`, 30000); await sleep(300); await toolFind(); };
const search = async (q, rowsExpected) => { await typeIn("find-q", q); await enter(); if (rowsExpected !== undefined) await until(`!!${T("find-count")} && ${TA("find-row").length ? "true" : "true"}`); await until(`!${T("find-busy")} && (!!${T("find-count")} || !!${T("find-failed")})`); await sleep(250); };

// ---------------------------------------------------------------- the canvas, measured live
await send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false });
await open(CAN, "/Document.dc.html");
await until(`document.body.innerText.includes('Find sources')`, 30000);
await sleep(800);
await ev(`[...document.querySelectorAll('button.tool')].find((b) => b.textContent.trim() === 'Find sources')?.click()`);
await sleep(800);
const CANVAS_MEASURE = `(() => {
  const aside = document.querySelector('aside[aria-label="Document tools"]');
  const col = aside.children[1];
  const head = col.children[0], body = col.children[1];
  const P = ['padding-top','padding-right','padding-bottom','padding-left','row-gap','column-gap','border-top-width','border-top-color','border-top-left-radius','background-color','color','font-family','font-size','font-weight','line-height','letter-spacing','text-transform','white-space','display','flex-direction','flex-wrap','align-items','text-decoration-line'];
  const A = aside.getBoundingClientRect();
  const m = (e) => { if (!e) return null; const s = getComputedStyle(e), r = e.getBoundingClientRect(); return Object.assign({ box: [r.left - A.left, r.top - A.top, r.width, r.height].map((x) => Math.round(x * 10) / 10), text: (e.textContent || '').trim().slice(0, 60) }, Object.fromEntries(P.map((p) => [p, s.getPropertyValue(p)]))); };
  const items = [...body.querySelectorAll('.item')];
  const labs = [...body.querySelectorAll('.lab')];
  const first = items[0];
  const out = {
    aside: m(aside), head: m(head), title: m(head.children[0].children[0]), tag: m(head.children[0].children[1]), blurb: m(head.children[1]),
    box: m(head.querySelector('input')), search: m(head.querySelector('input').nextElementSibling), library: m(head.querySelector('a.btn')),
    body: m(body), lab: m(labs[0]), note: m(labs[0]?.nextElementSibling), row: m(first),
    rowTitle: m(first.querySelector('a > span')), rowMeta: m(first.querySelector('a > .meta')), rowAdd: m(first.querySelectorAll('a.btn')[0]), rowStar: m(first.querySelectorAll('a.btn')[1]), rowSave: m(first.querySelectorAll('a.btn')[2]),
    rowCount: items.length, headBox: head.getBoundingClientRect().height, asideRect: [A.left, A.top, A.width, A.height],
  };
  return JSON.stringify(out);
})()`;
const canvas = JSON.parse(await ev(CANVAS_MEASURE));
const cr = canvas.asideRect;
await shotClip("canvas-find-1440", { x: cr[0], y: cr[1], width: cr[2], height: Math.min(cr[3], 600) });
writeFileSync(join(OUT, "canvas-measure.json"), JSON.stringify(canvas, null, 1));
ok(canvas.rowCount >= 2 && canvas.library.text.includes("Open in the Library"), "the canvas artboard rendered with its Find sources tool open (" + canvas.rowCount + " rows)");

// ---------------------------------------------------------------- the build, same viewport
const APP_MEASURE = `(() => {
  const aside = document.querySelector('[data-testid=in-this-doc]');
  const head = ${T("dhead")}.parentElement; // header
  const P = ['padding-top','padding-right','padding-bottom','padding-left','row-gap','column-gap','border-top-width','border-top-color','border-top-left-radius','background-color','color','font-family','font-size','font-weight','line-height','letter-spacing','text-transform','white-space','display','flex-direction','flex-wrap','align-items','text-decoration-line'];
  const A = aside.getBoundingClientRect();
  const m = (e) => { if (!e) return null; const s = getComputedStyle(e), r = e.getBoundingClientRect(); return Object.assign({ box: [r.left - A.left, r.top - A.top, r.width, r.height].map((x) => Math.round(x * 10) / 10), text: (e.textContent || '').trim().slice(0, 60) }, Object.fromEntries(P.map((p) => [p, s.getPropertyValue(p)]))); };
  const rows = [...document.querySelectorAll('[data-testid=find-row]')];
  const first = rows[0];
  const lab = document.querySelector('[data-testid=find-count]');
  const btns = first.querySelectorAll('button.btn');
  const out = {
    aside: m(aside), head: m(${T("dhead")}), title: m(${T("dhead")}.querySelector('h2')), tag: m(${T("dhead")}.querySelector('.doc-tool-tag')), blurb: m(${T("dhead-blurb")}),
    box: m(${T("find-q")}), search: m(${T("find-go")}), library: m(${T("find-library")}),
    body: m(${T("dpanel-find")}), lab: m(lab), note: m(lab.nextElementSibling), row: m(first),
    rowTitle: m(first.querySelector('.fs-title')), rowMeta: m(first.querySelector('[data-testid^=find-meta-]')), rowAdd: m(btns[0]), rowStar: m(btns[1]), rowSave: m(btns[2]),
    rowCount: rows.length, headBox: ${T("dhead")}.parentElement.getBoundingClientRect().height,
  };
  return JSON.stringify(out);
})()`;
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await post("/__reset"); await plant({ "vrm thermals": VRM });
await openDoc();
await typeIn("find-q", "vrm thermals"); await enter();
await until(`!!${T("find-count")} && ${TA("find-row")}.length >= 2`, 15000);
await sleep(400);
// the lock: the Library button is drawn on the locked document only; lock it for the table
const lockedAtBuild = await exists("find-library");
if (!lockedAtBuild) { await ev(`document.querySelector('[data-testid=doc-lock]')?.click()`); await sleep(800); }
const libOk = await exists("find-library");
ok(libOk || lockedAtBuild, "the Library button is drawn once the document is locked");
const b2 = JSON.parse(await ev(APP_MEASURE));
const ar = await ev(`(() => { const r = document.querySelector('[data-testid=in-this-doc]').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
await shotClip("app-find-1440", { x: ar[0], y: ar[1], width: ar[2], height: Math.min(ar[3], 600) });
// the table: every visible property of what is built, canvas value beside it. Expected is the canvas's.
const PROPS = ['padding-top','padding-right','padding-bottom','padding-left','row-gap','border-top-width','border-top-left-radius','background-color','color','font-size','font-weight','line-height','letter-spacing','text-transform','white-space'];
const norm = (k, v) => (k === 'font-family' ? String(v).replace(/['"]/g, "").replace(/\s+/g, "").toLowerCase() : v);
// below the header the build draws its note line(s) the canvas does not (named difference), so boxes under it are compared from the "N results" label down, and the
// buttons of a row from the row's vertical centre (the rows differ in height by their meta words, named)
const rel = (d) => { const o = JSON.parse(JSON.stringify(d)); const L = o.lab.box[1]; for (const r of ["lab", "row"]) o[r].box[1] -= L; for (const r of ["rowTitle", "rowMeta"]) o[r].box[1] -= L + (0); const mid = (r) => o.row.box[1] + o.row.box[3] / 2 + L; for (const r of ["rowAdd", "rowStar", "rowSave"]) o[r].box[1] = o[r].box[1] + o[r].box[3] / 2 - mid(r); return o; };
const cRel = rel(canvas), bRel = rel(b2);
const lines = []; let diffs = 0;
const diff = [];
for (const region of ["head", "title", "blurb", "box", "search", "library", "lab", "row", "rowTitle", "rowMeta", "rowAdd", "rowStar", "rowSave"]) {
  const c = cRel[region], a = bRel[region];
  if (!c || !a) { lines.push(`${region}: canvas ${c ? "present" : "missing"}, build ${a ? "present" : "missing"}`); diffs++; diff.push(region + " missing"); continue; }
  const bad = [];
  const dx = (i) => Math.abs(c.box[i] - a.box[i]);
  // widths of TEXT may differ by the font: the canvas page loads IBM Plex from the web, the app ships no font file (both are 'IBM Plex Sans, system-ui'): 4 % is allowed on a width
  const wTol = Math.max(1.5, c.box[2] * 0.05);
  if (dx(0) > 1.5 || dx(1) > 1.5 || dx(2) > wTol || dx(3) > 1.5) bad.push(`box canvas ${JSON.stringify(c.box)} build ${JSON.stringify(a.box)}`);
  for (const p of PROPS) if (norm(p, c[p]) !== norm(p, a[p])) bad.push(`${p}: canvas ${c[p]} build ${a[p]}`);
  lines.push(`${region}: ${bad.length ? "DIFF " + bad.join(" | ") : "same"}   [${a.text}]`);
  if (bad.length) { diffs++; diff.push(region + ": " + bad.join(" | ")); }
}
writeFileSync(join(OUT, "fidelity-1440.json"), JSON.stringify({ canvas, build: b2 }, null, 1));
writeFileSync(join(OUT, "fidelity-1440.txt"), lines.join("\n"));
console.log(lines.join("\n"));
// the NAMED differences, exactly: the typed words are the page ink, not the canvas's default black (box color); the amber of Search and Add to references is 8 % darker for contrast
// (background-color); a row's height, and the wrapping of its title and meta, follow its meta words (row, rowTitle, rowMeta)
const NAMED = { box: ["color:"], search: ["background-color:"], rowAdd: ["background-color:"], row: ["box "], rowTitle: ["box "], rowMeta: ["box "] };
const unnamed = diff.filter((d) => { const region = d.split(":")[0].split(" ")[0]; const parts = d.slice(region.length + 2).split(" | "); return parts.some((x) => !(NAMED[region] ?? []).some((n) => x.startsWith(n))); });
ok(unnamed.length === 0, "fidelity table: every difference from the canvas at 1440 is a named one (" + diff.length + " region(s) differ, all named; unnamed: " + JSON.stringify(unnamed) + ")");
await axe("1440: kept query and 2 results");

// ---------------------------------------------------------------- persistence, per document
await open(NEW, DOC); await until(`!!${T("dtab-find")}`, 30000); await sleep(300); await toolFind();
ok(await until(`${T("find-q")}.value === 'vrm thermals'`, 8000), "reload: the box holds the kept query");
ok(await until(`${TA("find-row")}.length >= 2`, 8000), "reload: its results are searched again");
ok((await get("/__log")).some((r) => r.method === "PUT" && /ui\.kept_query\.find/.test(r.url) && /documents\/k-a\/Hardware\/cpu\.md/.test(r.body)), "the query was written to ui.kept_query.find under this document's slot");

// ---------------------------------------------------------------- sizes at both widths
for (const w of [1440, 400]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  const q0 = [];
  for (const n of [0, 1, 8, 200]) {
    await post("/__reset"); await plant({ many: Array.from({ length: n }, (_, i) => cand(i + 1, i === 0 ? "A-very-long-unbroken-title-" + "x".repeat(70) : `Find source ${i + 1}`)) });
    await openDoc(); await typeIn("find-q", "many"); await enter();
    ok(await until(`${T("find-count")}?.textContent === '${n} ${n === 1 ? "result" : "results"}'`, 15000), `${w}: ${n} results: the count says so`);
    ok((await ev(`${TA("find-row")}.length`)) === n, `${w}: ${n} rows drawn`);
    q0.push(await ev(`JSON.stringify(${T("find-q")}.getBoundingClientRect())`));
    const ov = await overflow(); ok(ov === "ok", `${w}: ${n} results: nothing in main overflows, inside elements too ${ov}`);
    if (n === 200) {
      const sc = await ev(`(() => { const e = ${T("find-scroll")}; return [e.scrollHeight, e.clientHeight, getComputedStyle(e).overflowY]; })()`);
      ok(sc[0] > sc[1] && sc[2] === "auto", `${w}: 200 rows scroll inside their own area (${sc[0]} in ${sc[1]})`);
      await ev(`${T("find-scroll")}.scrollTop = 99999`); await sleep(100);
      const after = await ev(`JSON.stringify(${T("find-q")}.getBoundingClientRect())`);
      ok(after === q0[q0.length - 1], `${w}: the box stays where it is while the list scrolls`);
      await axe(`${w}: 200 results`);
    }
    if (n === 0) { ok(await exists("find-none"), `${w}: 0 results says so`); await axe(`${w}: 0 results`); }
    if (n === 8) { await shotClip(`app-8-${w}`); await axe(`${w}: 8 results`); }
  }
}

// ---------------------------------------------------------------- empty box, busy, failure, said, no key
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await post("/__reset"); await openDoc(); await shotClip("app-empty-1440"); await axe("1440: empty box");
await post("/__searchfail", { on: true }); await typeIn("find-q", "ALPHA"); await enter();
ok(await until(`!!${T("find-failure-card")}`, 15000), "a failing search draws the shared failure card");
await axe("1440: search failure card"); await post("/__searchfail", { on: false });
// concurrency: 5 topics + the typed words with a slow server: at most 3 in flight, 6 reads, a new search cancels the old
await post("/__reset"); await plant({ ALPHA: VRM, T1: [], T2: [], T3: [], T4: [], T5: [], T6: [] }, ["T1", "T2", "T3", "T4", "T5", "T6"]); await post("/__delay", { ms: 400 });
await openDoc(); await typeIn("find-q", "ALPHA"); await enter();
ok(await until(`!!${T("find-count")}`, 20000), "a search with 6 topics answered");
const st = await get("/__stats"); console.log("stats", JSON.stringify(st));
ok(st.searches === 6 && st.maxInFlight <= 3, `a search with 6 topics made ${st.searches} reads of the search route (1 + 5), at most ${st.maxInFlight} at once`);
await post("/__reset"); await plant({ ALPHA: VRM }, ["T1", "T2", "T3", "T4", "T5"]); await post("/__delay", { ms: 300 });
await openDoc(); await typeIn("find-q", "ALPHA"); await enter(); await sleep(150); await typeIn("find-q", "ALPHA"); await enter();
await until(`!!${T("find-count")}`, 20000); await sleep(1500);
{ const c = cancelled.filter((u) => /documents\/candidates/.test(u)).length; ok(c > 0, `a second search while the first runs cancels it: ${c} search requests were aborted by the page`); }
await post("/__delay", { ms: 0 });
// Add: the line under the box, the row leaves
await post("/__reset"); await plant({ vrm: [{ ...VRM[0], id: "b6000000-0000-4000-8000-0000000000a6" }, VRM[1]] });
await openDoc(); await typeIn("find-q", "vrm"); await enter(); await until(`${TA("find-row")}.length === 2`);
await ev(`document.querySelector('[data-testid="find-add-b6000000-0000-4000-8000-0000000000a6"]').click()`);
ok(await until(`!!${T("find-said")} && ${TA("find-row")}.length === 1`, 10000), "Add: the row leaves and the line under the box says where it went");
ok(await until(`document.activeElement === ${T("find-said")}`, 3000), "Add: the keyboard is on that line");
await shotClip("app-said-1440"); await axe("1440: line under the box after an add");
// the database without the key yet
await post("/__reset"); await post("/__nokey", { on: true }); await plant({ vrm: VRM });
await openDoc(); await typeIn("find-q", "vrm"); await enter(); await until(`${TA("find-row")}.length === 2`);
ok(!(await ev(`!!document.querySelector('[role=alert]')`)) && (await ev(`${T("find-q")}.value`)) === "vrm", "no key in the database: the search works, nothing is shown about it");
await post("/__nokey", { on: false });
// no private title in the page title or in the browser's storage
ok(!/X299|vrm/i.test(await ev(`document.title + JSON.stringify({ ...localStorage, ...sessionStorage })`)), "no result title or query in the page title or the storage");

// ---------------------------------------------------------------- done
for (const p of pids) { try { process.kill(p); } catch { /* gone */ } }
canvasServer.close();
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
