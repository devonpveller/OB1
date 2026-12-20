// Headless-Chromium e2e for Library > For my document (rwr-lib-fordoc), driven over CDP. Run by run-fordoc-e2e.ps1 inside an
// --internal lab network with the stub in fordoc.stub.mjs (documents, hub context / neighbours / gaps and the account are the shared
// fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core. Every check prints PASS/FAIL;
// exit 1 on any failure.
import { readFileSync } from "node:fs";
import { overflowExpr } from "./overflow.mjs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
  events.push(d);
  // the page warns before it is closed or reloaded with text that was not written (beforeunload): the driver says yes
  if (d.method === "Page.javascriptDialogOpening") ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Network.setCacheDisabled", { cacheDisabled: false });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37, End: 35, Home: 36, a: 65, s: 83, r: 82 };
const key = async (k, modifiers = 0, commands) => {
  const vk = KEYS[k] ?? k.toUpperCase().charCodeAt(0);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k.length === 1 ? "Key" + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers, ...(commands ? { commands } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k.length === 1 ? "Key" + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers });
};
const CTRL = 2, ALT = 1, SHIFT = 8;
const until = async (x, n = 60) => { for (let i = 0; i < n; i++) { if (await ev(x)) return true; await sleep(150); } return false; };
const settled = `!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && document.querySelectorAll('main [role=status]').length===0`;
const go = async (path) => { events.length = 0; await send("Page.navigate", { url: origin + path }); await until(settled); await sleep(200); };
const reload = async () => { events.length = 0; await send("Page.reload", { ignoreCache: false }); await sleep(300); await until(settled); await sleep(200); };
const click = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`);
const mouse = async (sel) => {
  const r = JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'null'; const b=e.getBoundingClientRect(); return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`) || "null");
  if (!r) return false;
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  return true;
};
const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const db = () => stub("/__db");
const axeBoth = async (label) => { for (const s of ["light", "dark"]) { await scheme(s); await axe(`${s} ${label}`); } await scheme("light"); };
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const HOW_FAR = "library.how_far_out";
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const has = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const plant = (person, k, value) => fetch(`http://stub:9000/__plant/${person}/${encodeURIComponent(k)}`, { method: "POST", body: JSON.stringify({ value }) });
const ready = `!!document.querySelector('[data-testid=fd][data-ready=true]') || !!document.querySelector('[data-testid=fd-lock]') || !!document.querySelector('[data-testid=fd-err]')`;
const openTab = async () => { await go("/library/for-document"); return until(ready); };
const hops = () => ev(`[...document.querySelectorAll('[data-testid=fd-node]')].map(n=>Number(n.dataset.hop))`);
const kinds = (k) => count(`[data-testid=fd-node][data-kind=${k}]`);
const inner = async (label) => {
  const bad = await ev(overflowExpr({ scroll: "any", edge: "right", skip: ".cm-editor" }));
  const w = await ev("window.innerWidth");
  ok(bad.length === 0, `nothing inside main overflows at ${w} px (${label}): ${bad.length ? bad.join("; ") : "ok"}`);
};
const view = async (w) => { await viewport(w, 900); await sleep(250); };
const pickGap = (t) => ev(`(()=>{const b=[...document.querySelectorAll('[data-testid=fd-gap]')].find(x=>x.textContent.includes(${JSON.stringify(t)})); if(!b) return false; b.click(); return true;})()`);
const posts = async () => (await stub("/__log")).filter((x) => x.method === "POST" && x.url === "/workbench/contract/gaps");

await stub("/__reset", "POST");
await scheme("light");
await setMode("alice");

// ---- 1. no locked document: a lock prompt, no graph, no read of the document
ok(await openTab(), "the tab opens");
ok(await has("[data-testid=fd-lock]") && !(await has("[data-testid=fd-graph]")), "no locked document: a lock prompt and no graph");
ok(!(await has("[data-testid=panel-coming]")), "the tab no longer says it is not built yet");
ok((await stub("/__log")).filter((x) => /documents\/coverage|neighbours|\/gaps/.test(x.url)).length === 0, "nothing about a document was asked for");
await axeBoth("no locked document");

// ---- 2. lock the document, 1 step: only hop 1, no neighbour read
await plant("alice", "ui.locked_document", CPU);
await plant("alice", HOW_FAR, 1);
ok(await openTab() && await has("[data-testid=fd][data-ready=true]"), "locked at 1 step: the graph is drawn");
const h1 = await hops();
ok(h1.length > 0 && Math.max(...h1) === 1, `1 step: nothing beyond one hop is drawn (hops ${[...new Set(h1)].join(",")})`);
ok((await kinds("near")) === 0 && !/Thermal Paste|Fins Far Away/.test(await ev("document.body.innerText")), "1 step: no neighbouring page is drawn or named");
ok((await stub("/__log")).filter((x) => /neighbours/.test(x.url)).length === 0, "1 step: no neighbour read at all");
ok(await ev(`document.querySelector('[data-testid=fd-hop-1]').getAttribute('aria-pressed')`) === "true", "the setting (1) is where the view starts");
ok(await ev(`[...document.querySelectorAll('[data-testid=fd-node][data-cited=true]')].length`) === 3, "three cited items carry the amber mark");
ok(await count("[data-testid=fd-node][data-kind=topic][data-cited=true]") === 0, "a topic is not marked cited");
ok(!/c0de0000|d0000000/.test(await ev("document.querySelector('main').innerText")), "no bare id on the page");

// ---- 3. 2 steps: hop 2 is drawn, hop 3 never
await click("[data-testid=fd-hop-2]");
ok(await until(`document.querySelectorAll('[data-testid=fd-node][data-kind=near]').length>0`), "2 steps: the pages next to its topics are drawn");
const h2 = await hops();
ok(Math.max(...h2) === 2, `2 steps: nothing beyond two hops (hops ${[...new Set(h2)].join(",")})`);
ok(!/Fins Far Away/.test(await ev("document.body.innerText")), "the page a third step away is never drawn");
ok((await stub("/__log")).filter((x) => /neighbours/.test(x.url)).every((x) => /depth=1(&|$)/.test(x.url)), "every neighbour read asked for depth 1");
ok(await has("[data-testid=fd-further]"), "'Go further in Discover' is offered");

// ---- 4. the setting changes the default only
await plant("alice", HOW_FAR, 2);
await sleep(1500);
ok(await ev(`document.querySelector('[data-testid=fd-hop-2]').getAttribute('aria-pressed')`) === "true", "(view is at 2 by its own choice) a stored change did not re-render it");
await click("[data-testid=fd-hop-1]");
await plant("alice", HOW_FAR, 1);
await ev(`window.dispatchEvent(new Event('focus'))`); await sleep(800);
ok(await ev(`document.querySelector('[data-testid=fd-hop-1]').getAttribute('aria-pressed')`) === "true" && await kinds("near") === 0, "the setting changed while the tab was open: the view did not move");
await plant("alice", HOW_FAR, 2);
await openTab();
ok(await ev(`document.querySelector('[data-testid=fd-hop-2]').getAttribute('aria-pressed')`) === "true", "the next open uses the new default (2 steps)");

// ---- 5. gaps: listed, one dashed line, Add to Coverage once, Research is a link
const rows = await ev(`[...document.querySelectorAll('[data-testid=fd-gap]')].map(b=>b.textContent)`);
ok(rows.length === 2 && !rows.some((t) => /closed interhub|BRAVO/.test(t)), `two open gaps between topics (the closed one is not shown): ${rows.length}`);
ok(await count("[data-testid=fd-gap-line]") === 1, "one dashed amber line, between the two topics a gap names");
ok(await count("[data-testid=fd-gap-chip]") === 1 && /^unclear: ZETA Cooling/.test(await text("[data-testid=fd-gap-chip]")), "the gap line carries the canvas's labelled chip ('unclear: ...')");
await click("body"); await ev(`document.querySelector('[data-testid=fd-gap-chip]').dispatchEvent(new MouseEvent("click",{bubbles:true}))`);
ok(await until(`!!document.querySelector('[data-testid=fd-side-a]')`), "a click on the chip opens that gap's detail");
ok(await pickGap("ZETA Cooling"), "a gap opens its detail");
ok(/ZETA Cooling/.test(await text("[data-testid=fd-side-a]")) && /ZETA Acoustics/.test(await text("[data-testid=fd-side-b]")), "the detail says what each side holds");
const rhref = await ev(`document.querySelector('[data-testid=fd-research]')?.getAttribute('href')`);
ok(/^\/research\/start\?document=[0-9a-f-]{36}$/.test(rhref || ""), `Research this gap is a link to the Start research dialog for this document (${rhref})`);
await click("[data-testid=fd-add]");
ok(await until(`!!document.querySelector('[data-testid=fd-on-list]')`), "Add to my document's Coverage: 'On your list'");
const w1 = await posts();
ok(w1.length === 1 && JSON.parse(w1[0].body).origin === "topic" && JSON.parse(w1[0].body).path === CPU, `one gap was created (origin topic, this document): ${w1.length}`);
ok(!(await has("[data-testid=fd-add]")), "no second Add button for the same gap");
await reload();
await until(ready); await pickGap("ZETA Cooling");
ok(/Already on your list/.test(await text("[data-testid=fd-on-list]") || ""), "after a reload the gap is already on the list: nothing to add twice");
ok((await db()).gaps.filter((g) => g.owner_sub).length === 1, "the store holds one gap");
// a gap another tab added after this page read the list: the server's 409 is the backstop
await pickGap("Heat pipes");
await fetch("http://stub:9000/__gap/alice", { method: "POST", body: JSON.stringify({ path: CPU, text: rows.find((t) => /Heat pipes/.test(t)) }) });
await click("[data-testid=fd-add]");
ok(await until(`/Already a gap/.test(document.querySelector('[data-testid=fd-note]')?.textContent||'')`), "a stale list: the server's 409 says 'Already a gap'");
ok((await db()).gaps.length === 2, "still one gap per text");

// ---- 6. nothing is sent to a model, nothing is kept, no native select
const log = await stub("/__log");
ok(!log.some((x) => /gaps\/research|research\/(preview|start)|completions|episode/.test(x.url) && x.method !== "GET"), "no research run, model or podcast request was made");
ok(log.every((x) => x.keyOk), "every request carried the door key");
ok(!(await has("select, datalist, [role=listbox], [role=combobox]")), "no select, datalist or listbox on the page");
const kept = await ev(`JSON.stringify({l:{...localStorage}, s:{...sessionStorage}, t:document.title, c:document.cookie})`);
ok(!/ZETA|ALPHA|Cooling|Heat pipes/.test(kept), "the page title and the browser's storage hold no title");

// ---- 7. layout at 1440 / 760 / 400, inner overflow too, and axe in both schemes
await go("/library/for-document"); await until(ready);
await pickGap("Heat pipes");
for (const w of [1440, 760, 400]) { await view(w); await inner(`the tab with a gap open`); }
await view(1440);
await axeBoth("For my document");
ok(problems().length === 0, `no console error or warning: ${JSON.stringify(problems()).slice(0, 200)}`);

// ---- 8. two identities: bob sees only his own, and none of alice's
await setMode("bob");
await plant("bob", "ui.locked_document", BRAVO);
await openTab();
await until(`document.querySelectorAll('[data-testid=fd-gap]').length>0`);
const bobText = await ev("document.querySelector('main').innerText");
ok(/BRAVO/.test(bobText) && !/ZETA|ALPHA|Heat pipes|Cooling/.test(bobText), "bob sees his own document's topics and gaps and none of alice's");
ok((await stub("/__log")).filter((x) => x.mode === "bob" && /k-a|cpu/.test(decodeURIComponent(x.url))).length === 0, "bob asked for nothing of alice's");
await setMode("alice");

// ---- 9. rwr-fordoc-refocus: the picture follows the data (0, 1, 3, 7, 12, 15 topics), a click re-focuses, typed lines, the artboard shots
const shot = async (name) => { try { const r = await send("Page.captureScreenshot", { format: "png" }); if (r.result?.data) await fetch(`http://stub:9000/__shot/${name}`, { method: "POST", body: r.result.data }); } catch { /* the lab has no shot folder */ } };
// an SVG <g> has no .click(): a real click event on it, as a pointer would send
const clickSvg = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})); return true;})()`);
// the tester's ranges: 0-20 topics, cited 0-12 and near 0-9 per topic, varying by topic
const shapeOf = (n) => Array.from({ length: n }, (_, i) => ({ cited: (i * 5 + 3) % 13, near: (i * 4 + 1) % 10 }));
const geometry = () => ev(`(()=>{ const rs=e=>{const b=e.getBoundingClientRect();return {x0:b.left,y0:b.top,x1:b.right,y1:b.bottom,k:(e.closest('[data-key]')||{dataset:{}}).dataset.key||'doc'}};
  const hit=(a,b)=>a.x0<b.x1&&b.x0<a.x1&&a.y0<b.y1&&b.y0<a.y1;
  const labels=[...document.querySelectorAll('[data-testid=fd-label]')].map(rs);
  const dots=[...document.querySelectorAll('[data-testid=fd-node] .fd-shape')].map(rs);
  const bad=[];
  const dr=document.querySelector('[data-testid=fd-doc] rect'); const docb=dr?(b=>({x0:b.left,y0:b.top,x1:b.right,y1:b.bottom,k:'doc'}))(dr.getBoundingClientRect()):null;
  if(docb){ labels.forEach(l=>{ if(hit(l,docb)) bad.push(l.k+' name on the document box'); }); dots.forEach(d=>{ if(hit(d,docb)) bad.push(d.k+' dot on the document box'); }); }
  labels.forEach((l,i)=>{ dots.forEach(d=>{ if(hit(l,d)) bad.push(l.k+' name on '+d.k); }); labels.forEach((m,j)=>{ if(j>i&&hit(l,m)) bad.push(l.k+' name on '+m.k); }); });
  dots.forEach((a,i)=>dots.forEach((b,j)=>{ if(j>i){ const ra=(a.x1-a.x0)/2, rb=(b.x1-b.x0)/2; if(Math.hypot((a.x0+ra)-(b.x0+rb),(a.y0+ra)-(b.y0+rb))<ra+rb-1) bad.push(a.k+' dot on '+b.k); } }));
  const svg=document.querySelector('[data-testid=fd-graph]'), sb=svg.getBoundingClientRect(), vb=svg.viewBox.baseVal;
  const scale=sb.width/vb.width, lab=document.querySelector('[data-testid=fd-label]'), cit=document.querySelector('[data-kind=cited] .fd-sh-dot')||document.querySelector('[data-kind=cited] .fd-shape'), top=document.querySelector('[data-kind=topic] .fd-shape');
  return {bad:bad.slice(0,6), nbad:bad.length, scale, board:svg.dataset.board, labels:labels.length, topics:document.querySelectorAll('[data-kind=topic]').length,
    font: lab? parseFloat(getComputedStyle(lab).fontSize)*scale : null, cited: cit? cit.getBoundingClientRect().width : null, topicDot: top? top.getBoundingClientRect().width : null, w: sb.width, top: sb.top+scrollY};})()`);
const plantShape = (topics) => fetch("http://stub:9000/__shape", { method: "POST", body: JSON.stringify({ topics }) });
const settledFd = `!!document.querySelector('[data-testid=fd][data-ready=true]') && !document.querySelector('[data-testid=fd-near-loading]') && !document.querySelector('[data-testid=fd-reading]')`;
await setMode("alice"); await plant("alice", "ui.locked_document", CPU); await plant("alice", HOW_FAR, 2);
await view(1440);
await plantShape([]);
await openTab(); await until(`!!document.querySelector('[data-testid=fd-empty]')`);
ok(await has("[data-testid=fd-empty]") && !(await has("[data-testid=fd-graph]")), "0 topics: the empty sentence and no picture");
await shot("fordoc-0");
for (const n of [1, 3, 7, 12, 15, 20]) {
  const sh = shapeOf(n);
  await plantShape(sh);
  await openTab(); await until(settledFd);
  const drawn = sh.slice(0, 12).map((t) => ({ ...t, cited: Math.min(t.cited, 10) }));
  const wantNear = sh.slice(0, 6).reduce((a, t) => a + Math.min(t.near, 8), 0);
  ok(await kinds("topic") === Math.min(n, 12) && await kinds("cited") === drawn.reduce((a, t) => a + t.cited, 0) && await kinds("near") === wantNear,
    `${n} topics: ${Math.min(n, 12)} topic nodes, ${drawn.reduce((a, t) => a + t.cited, 0)} cited, ${wantNear} next-to pages, as the data says`);
  ok((await count("[data-testid=fd-edge][data-edge=cites]")) === (await kinds("cited")) && (await count("[data-testid=fd-edge][data-edge=belongs]")) === (await kinds("cited")), `${n} topics: one amber line per cited item from the document and one grey 'belongs to' line from its topic`);
  const outside = await ev(`[...document.querySelectorAll('[data-testid=fd-node]')].filter(n=>{const b=n.getBoundingClientRect(),s=document.querySelector('[data-testid=fd-graph]').getBoundingClientRect(); return b.left<s.left-1||b.right>s.right+1||b.top<s.top-1||b.bottom>s.bottom+1}).length`);
  ok(outside === 0, `${n} topics: every node is inside the picture (${outside} outside)`);
  await ev(`document.querySelector('[data-testid=fd-graph]').scrollIntoView({block:"center"})`); await shot(`fordoc-${n}`);
  if ([3, 7, 12, 20].includes(n)) {
    const q = await geometry();
    ok(q.board === "wide" && Math.abs(q.w - 820) < 1 && Math.abs(q.font - 12) < 0.6 && Math.abs(q.cited - 16) < 0.6 && Math.abs(q.topicDot - 30) < 0.6, `${n} topics at 1440: the board is 1:1 with the canvas (width ${q.w}, names ${q.font && q.font.toFixed(1)} px, cited dot ${q.cited}, topic dot ${q.topicDot})`);
    ok(q.nbad === 0 && q.labels === q.topics, `${n} topics at 1440: no name on a dot or another name, no two dots overlap, every topic named ${q.nbad ? JSON.stringify(q.bad) : ""}`);
  }
  if ([3, 7, 12, 20].includes(n)) { await view(400); await inner(`${n} topics`); await sleep(300); const q4 = await geometry();
    ok(q4.board === "narrow" && q4.font >= 10, `${n} topics at 400: the narrow board, names ${q4.font && q4.font.toFixed(1)} px (>= 10)`);
    ok(q4.nbad === 0, `${n} topics at 400: no name on a dot or another name, no two dots overlap ${q4.nbad ? JSON.stringify(q4.bad) : ""} (${q4.labels} of ${q4.topics} names placed)`); await ev(`document.querySelector('[data-testid=fd-graph]').scrollIntoView()`); await shot(`fordoc-${n}-400`); await view(1440); await ev(`document.querySelector('[data-testid=fd-graph]').scrollIntoView({block:"center"})`); }
  if (n === 7) {
    // a click re-focuses: the topic and what it is connected to stay bright, the rest dim, the panel lists the connections
    const top0 = (await geometry()).top;
    await clickSvg("[data-testid=fd-node][data-kind=topic][data-key='topic:pages/s3']");
    ok(Math.abs((await geometry()).top - top0) < 1, "the first click does not move the picture (the trail row's space is reserved)");
    const lit = await count("[data-testid=fd-node][data-dim=false]");
    const c3 = Math.min(sh[3].cited, 10), n3 = Math.min(sh[3].near, 8);
    ok(lit === 1 + c3 + n3, `a click on a topic keeps it, its ${c3} cited and ${n3} next-to pages bright and dims the other ${(await count("[data-testid=fd-node]")) - lit}`);
    ok(await count("[data-testid=fd-nbrs] [data-testid=fd-nbr]") === c3 + n3, "the panel lists exactly those connections");
    ok(await has("[data-testid=fd-trail]"), "the trail shows where you are");
    await shot("fordoc-7-focus-topic");
    await click("[data-testid=fd-nbr]");
    ok((await count("[data-testid=fd-trail-step]")) === 2 && (await count("[data-testid=fd-node][data-dim=false]")) === 2, "a row re-focuses on that item: two steps in the trail, it and its topic bright");
    await shot("fordoc-7-focus-item");
    await axeBoth("For my document, 7 topics, focused");
    for (const w of [760, 400]) { await view(w); await inner(`7 topics focused`); }
    await shot("fordoc-7-focus-400");
    await view(1440);
    await click("[data-testid=fd-trail-home]");
    ok((await count("[data-testid=fd-node][data-dim=true]")) === 0 && !(await has("[data-testid=fd-trail]")), "'Your document' clears the focus");
  }
}
// a typed line: three cited sources on one claim (states, contradicts, corroborates), drawn only when one of them is picked
await plantShape([{ cited: 3, near: 0 }]);
await fetch("http://stub:9000/__claims", { method: "POST", body: JSON.stringify({ edges: [[0, "states"], [1, "contradicts"], [2, "corroborates"]] }) });
await openTab(); await until(settledFd);
ok(await count("[data-testid=fd-edge][data-edge=contradicts]") === 0, "no typed line before anything is picked");
await clickSvg("[data-testid=fd-node][data-kind=cited]");
ok(await until(`document.querySelectorAll('[data-testid=fd-edge][data-edge=contradicts]').length===1`) && await count("[data-testid=fd-edge][data-edge=same]") === 1, "picking a cited source draws its typed lines: one red (contradicts), one purple (same claim)");
await shot("fordoc-typed");
await axeBoth("For my document, typed lines");
ok(problems().length === 0, `no console error or warning: ${JSON.stringify(problems()).slice(0, 200)}`);

// ---- 10. the artboard (canvas v95 project/Library.dc.html, served read-only by static.mjs) at 1440 x 900, next to the built screen at the same step setting
if (process.env.CANVAS) {
  await view(1440);
  await send("Page.navigate", { url: process.env.CANVAS + "/Library.dc.html" });
  await until(`document.querySelectorAll('button.node').length>0`, 120);
  await sleep(500);
  await shot("canvas-doc-1step");
  const cn1 = await count("button.node");
  await ev(`[...document.querySelectorAll('button.ptab')].find(b=>/2 steps/.test(b.textContent))?.click()`); await sleep(400);
  await shot("canvas-doc-2steps");
  const cn2 = await count("button.node");
  await ev(`document.querySelector('button.node[aria-label*="Local inference"]')?.click() || document.querySelectorAll('button.node')[8]?.click()`); await sleep(400);
  await shot("canvas-doc-focus");
  await view(400); await sleep(400); await shot("canvas-doc-400"); await view(1440);
  console.log(`INFO canvas For my document: ${cn1} nodes at 1 step, ${cn2} at 2 steps (hand-placed example data)`);
}

console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
