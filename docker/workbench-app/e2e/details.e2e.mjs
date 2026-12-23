// Headless-Chromium e2e for the Details tool (rwr-doc-details-fid), driven over CDP. Same lab and stub as editor.e2e.mjs (run-details-e2e.ps1).
// Was: Headless-Chromium e2e for the writing surface (rwr-doc-editor), driven over CDP. Run by run-editor-e2e.ps1 inside an
// --internal lab network with the stub in docs.stub.mjs (the documents back end is docs-fake.mjs, which copies the
// server's file / history / research / reference routes). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is
// axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
// "A second tab" is the driver writing the same file straight at the stub (the same route and the same if_match rule).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { uid } from "./docs-fake.mjs";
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
const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36, a: 65, s: 83, r: 82 };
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
// a document's address is its opaque id (the fake keeps it through every move: the SEEDED path names it)
const H = (p) => "/documents/d/" + uid(p);
const CPU = "documents/k-a/Hardware/cpu.md";
const SEL_TEXT = `(document.querySelector('[data-testid=doc-editor] .cm-content')?.innerText||'')`;
const version = () => ev(`document.querySelector('[data-testid=doc-version]')?.textContent||''`);
const typeIn = async (text) => { await ev(`document.querySelector('[data-testid=doc-editor] .cm-content').focus()`); await send("Input.insertText", { text }); await sleep(120); };
const typeAtEnd = async (text) => { await ev(`(()=>{const c=document.querySelector('[data-testid=doc-editor] .cm-content'); c.focus(); const s=getSelection(); s.selectAllChildren(c); s.collapseToEnd();})()`); await sleep(60); await typeIn(text); };
const fileOf = async (p = CPU) => (await (await fetch(`http://stub:9000/workbench/documents/file?path=${encodeURIComponent(p)}`)).json());
const putOther = async (p, content, ifMatch) => (await fetch(`http://stub:9000/workbench/documents/file?path=${encodeURIComponent(p)}&commit=1`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content, if_match: ifMatch }) })).status;
const REF_A = "a1000000-0000-4000-8000-0000000000a1";
const openDoc = async (p = CPU) => { await go(H(p)); return until(`!!document.querySelector('[data-testid=doc-editor] .cm-content') && /^v\\d/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`); };


// ================================================================================================================================
// rwr-doc-details-fid: the Details tool (canvas project/Document.dc.html, tool 'det'). The stub's /__fx plants runs, the idea and the topics and
// breaks any one of the eight reads (docs.stub.mjs); /__plant/<queued>/<gaps>/<changes> plants the numbers on the tool list.
// ================================================================================================================================
const SHOTS = existsSync("/shots") ? "/shots" : null;
const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const fx = (o) => fetch("http://stub:9000/__fx", { method: "POST", body: JSON.stringify(o) }).then((r) => r.json());
const MARK = "PRIVATE-DETAILS-MARKER-7743";
const detailsUp = (q = 3, g = 4, c = 2) => stub(`/__plant/${q}/${g}/${c}`, "POST");
const openDetails = async () => { await go(H(CPU) + "?tool=details"); return until(`!!document.querySelector('[data-testid=details]')`, 80); };
const quiet = (n = 120) => until(`!document.querySelector('[data-testid=details] [data-testid$=-loading]')`, n);
const text = (id) => ev(`document.querySelector('[data-testid=${id}]')?.textContent ?? null`);
const exists = (id) => ev(`!!document.querySelector('[data-testid=${id}]')`);
// a raw navigation: go() waits for the page to settle, and a loading line is a status (that wait would hide the very thing these cases look at)
const nav = async (path) => { events.length = 0; await send("Page.navigate", { url: origin + path }); };
const reset = async () => { await stub("/__reset", "POST"); await setMode("alice"); };
const SECTIONS = `JSON.stringify([...document.querySelectorAll('[data-testid=details] h3')].map(h=>h.textContent))`;
await scheme("light");

// ---- D1. the fidelity bar: the canvas's own fixture (3 queued, 2 changes, 4 gaps, one running run, an idea, two topics and one nearby), 1440 px
await reset();
await detailsUp(3, 4, 2);
const planted = await fx({ runs: [{ state: "running", branches: 2, question: "Which LGA2066 CPUs fit a 7820X board?" }], idea: { title: "Plan the CPU upgrade" }, topics: ["Workstation hardware", "Local inference performance"], near: ["Cooling and thermals"] });
const RUN1 = planted.ids[0];
await viewport(1440, 900);
ok(await openDetails(), "D1: the Details tool opens");
ok(await quiet(), "D1: every read has answered");
await sleep(300);
{
  const heads = JSON.parse(await ev(SECTIONS));
  ok(JSON.stringify(heads) === JSON.stringify(["Status: active", "Status: pending", "Content", "Topics, from its sources", "Links"]), `D1: the five sections of the canvas, in its order: ${JSON.stringify(heads)}`);
  // THE DETAILS BAR (canvas v116, project/Document.dc.html lines 214-228 and the .item / .pill / .lab / .meta rules, lines 36-60), measured in Chrome on the canvas
  // itself (the real fonts: IBM Plex; the lab's Chrome has the fallback, so a box that depends on the face is a range, a box that does not is exact).
  const PX = (n) => `${n}px`, P4 = (t, r, b, l) => ({ paddingTop: PX(t), paddingRight: PX(r), paddingBottom: PX(b), paddingLeft: PX(l) });
  const MUTED = "rgb(91, 102, 112)", FG = "rgb(29, 35, 39)";
  const B1 = (c) => ({ borderTopWidth: "1px", borderRightWidth: "1px", borderBottomWidth: "1px", borderLeftWidth: "1px", borderTopColor: c, borderTopStyle: "solid" });
  const R = (n) => ({ borderTopLeftRadius: PX(n), borderTopRightRadius: PX(n), borderBottomLeftRadius: PX(n), borderBottomRightRadius: PX(n) });
  const PILL = (bg, bd, fg) => ({ fontFamily: /IBM Plex Mono/, fontSize: "10px", ...P4(2, 6, 2, 6), ...B1(bd), ...R(999), backgroundColor: bg, color: fg, height: [20.3, 20.7], lineHeight: [14.4, 14.6], whiteSpace: "nowrap", letterSpacing: "normal", textTransform: "none", fontWeight: "400" });
  const SEC = (id) => `[data-testid=dtl-sec-${id}]`;
  const BAR = [
    ["panel body", "[role=tabpanel]", { display: "flex", flexDirection: "column", rowGap: "7px", ...P4(12, 16, 12, 16), backgroundColor: "rgba(0, 0, 0, 0)" }],
    ["heading row", `${SEC("active")} .dtl-sec-head`, { display: "flex", flexDirection: "row", alignItems: "baseline", columnGap: "8px", ...P4(4, 0, 0, 0), height: [21.3, 22.1] }], // 21.94 with the real Plex faces (baseline of the 11 px mono label against the 12 px meta), 21.39 with the lab's fallback face
    ["heading label", "#dtl-h-active", { fontFamily: /IBM Plex Mono/, fontSize: "11px", fontWeight: "400", letterSpacing: "0.88px", textTransform: "uppercase", color: MUTED, lineHeight: [15.9, 16.0], marginTop: "0px", marginBottom: "0px" }],
    ["heading note", `${SEC("active")} .dtl-sec-head .meta`, { fontFamily: /IBM Plex Sans/, fontSize: "12px", fontWeight: "400", color: MUTED, lineHeight: [17.35, 17.45], letterSpacing: "normal", textTransform: "none" }],
    ["item (changes to review)", "[data-testid=dtl-pending-changes]", { display: "flex", flexDirection: "row", flexWrap: "wrap", alignItems: "center", rowGap: "8px", columnGap: "8px", ...P4(8, 10, 8, 10), ...B1("rgb(236, 233, 225)"), ...R(8), backgroundColor: "rgb(255, 255, 255)", fontFamily: /IBM Plex Sans/, fontSize: "14px", fontWeight: "400", lineHeight: [20.2, 20.4], color: FG, height: [55.5, 55.9], letterSpacing: "normal" }],
    ["item link", "[data-testid=dtl-pending-changes-go]", { display: "block", flexGrow: "1", flexShrink: "1", flexBasis: "0%", color: FG, textDecorationLine: "none", fontWeight: "400", fontSize: "14px" }],
    ["item first line", "[data-testid=dtl-pending-changes-go] .dtl-a", { display: "inline", fontWeight: "500", fontSize: "14px", color: FG, lineHeight: [20.2, 20.4] }],
    ["item second line", "[data-testid=dtl-pending-changes-go] .dtl-b", { display: "block", fontSize: "12px", fontWeight: "400", color: MUTED, lineHeight: [17.35, 17.45], fontFamily: /IBM Plex Sans/ }],
    ["review pill", "[data-testid=dtl-pending-changes-badge]", PILL("rgb(251, 241, 223)", "rgb(230, 201, 146)", "rgb(110, 65, 0)")],
    ["place pill", "[data-testid=dtl-pending-refs-badge]", PILL("rgb(251, 241, 223)", "rgb(230, 201, 146)", "rgb(110, 65, 0)")],
    ["running pill", `[data-testid=dtl-active-run-${RUN1}-badge]`, PILL("rgb(227, 241, 240)", "rgb(169, 211, 207)", "rgb(11, 85, 85)")],
    ["item (gaps: one-line meta)", "[data-testid=dtl-gaps]", { ...P4(8, 10, 8, 10), ...B1("rgb(236, 233, 225)"), ...R(8), backgroundColor: "rgb(255, 255, 255)", height: [55.5, 55.9], alignItems: "center" }],
  ];
  const props = [...new Set(BAR.flatMap((b) => Object.keys(b[2])))];
  const bar = JSON.parse(await ev(`(()=>{const out={};for(const [n,s] of ${JSON.stringify(BAR.map((b) => [b[0], b[1]]))}){const e=document.querySelector(s);if(!e){out[n]=null;continue;}const cs=getComputedStyle(e),r=e.getBoundingClientRect(),o={width:r.width,height:r.height};for(const k of ${JSON.stringify(props)})o[k]=k in o?o[k]:cs[k];out[n]=o;}
    const d=document.querySelector('[data-testid=details]'),kids=[...d.querySelectorAll('.dtl-sec > *')].map(e=>e.getBoundingClientRect()),gaps=kids.slice(1).map((r,i)=>Math.round((r.top-kids[i].bottom)*10)/10);
    const tp=document.querySelector('[role=tabpanel]').getBoundingClientRect(),secs=[...d.querySelectorAll('.dtl-sec')];
    out.__gaps=gaps; out.__firstTop=kids[0].top-tp.top; out.__secGap=secs.slice(1).map((s,i)=>Math.round((s.getBoundingClientRect().top-secs[i].getBoundingClientRect().bottom)*10)/10);
    out.__order=[...d.querySelectorAll('.dtl-sec-head, .dtl-item')].map(e=>e.getAttribute('data-testid')||e.textContent.slice(0,20));
    return JSON.stringify(out);})()`));
  const bad = [];
  for (const [n, , want] of BAR) {
    const got = bar[n];
    if (!got) { bad.push(`${n}: not found`); continue; }
    for (const [k, w] of Object.entries(want)) {
      const g0 = got[k], g = typeof g0 === "string" && Array.isArray(w) && /px$/.test(g0) ? parseFloat(g0) : g0;
      const good = Array.isArray(w) ? g >= w[0] && g <= w[1] : w instanceof RegExp ? w.test(String(g)) : String(g) === w;
      if (!good) bad.push(`${n}.${k}: ${g} (canvas ${Array.isArray(w) ? w.join("-") : w})`);
    }
  }
  // inside a section, a heading row and its lines are 7 px apart; the heading row of the next section is 7 px from the last line (its own 4 px is padding, as on the canvas)
  if (!bar.__gaps.every((g) => g === 7)) bad.push(`gap between heading rows and lines inside a section: ${bar.__gaps} (canvas 7 each)`);
  if (!bar.__secGap.every((g) => g === 7)) bad.push(`gap between sections: ${bar.__secGap} (canvas 7)`);
  if (Math.abs(bar.__firstTop - 12) > 0.6) bad.push(`the first heading starts ${bar.__firstTop} px below the body's top (canvas 12)`);
  ok(bad.length === 0, `D1 fidelity bar (Details): ${BAR.length} elements, ${BAR.reduce((a, b) => a + Object.keys(b[2]).length, 0)} property checks, every gap and the first offset equal canvas v116` + (bad.length ? ": " + bad.join(" | ") : ""));
  // the words of the lines whose text the canvas fixes (the fixture is the canvas's own numbers)
  const first = (id) => ev(`document.querySelector('[data-testid=${id}] .dtl-a')?.textContent ?? null`);
  const second = (id) => ev(`document.querySelector('[data-testid=${id}] .dtl-b')?.textContent ?? null`);
  const WORDS = [["dtl-pending-changes", "2 changes to review", "opens History › Changes, then Review"], ["dtl-pending-refs", "3 references queued", "opens References › To place"], ["dtl-gaps", "4 gaps open in Coverage", null], ["dtl-changes", "2 changes open", "opens History › Changes"]];
  const wrong = [];
  for (const [id, a, b] of WORDS) { const ga = await first(id), gb = await second(id); if (ga !== a) wrong.push(`${id} "${ga}" (canvas "${a}")`); if (b && gb !== b) wrong.push(`${id} second line "${gb}" (canvas "${b}")`); }
  ok(wrong.length === 0, "D1 the lines the canvas words are worded as the canvas words them" + (wrong.length ? ": " + wrong.join(" | ") : ""));
  // the Links box is ONE box with the canvas's words (D10): the idea, then "folder Hardware · move it from Documents"
  ok((await text("dtl-idea")) === "Idea: Plan the CPU upgrade" && (await text("dtl-folder")) === "folder Hardware · move it from Documents" && (await ev(`document.querySelectorAll('[data-testid=dtl-sec-links] .dtl-item').length`)) === 1, `D1 Links is one box worded as the canvas words it: "${await text("dtl-idea")}" / "${await text("dtl-folder")}"`);
  ok(/^1 research run · 2 branches so far/.test((await first("dtl-active-run-" + RUN1)) ?? ""), `D1 the run line starts as the canvas's does ("1 research run · ..."): ${await first("dtl-active-run-" + RUN1)}`);
  ok(!/opens Library/.test((await text("dtl-topics")) ?? "") && (await second("dtl-topics")) === "and nearby: Cooling and thermals", `D1 the topics line has no added words: "${await text("dtl-topics")}"`);
  const order = JSON.stringify(bar.__order);
  ok(/dtl-active-run.*dtl-pending-changes.*dtl-pending-refs.*dtl-cites.*dtl-gaps.*dtl-changes.*dtl-runs.*dtl-text.*dtl-topics.*dtl-links/.test(order), `D1 the lines come in the canvas's order: ${order}`);
}
// operator amend 2026-12-22: no podcast line, no empty row where it was, no podcast read
ok(!/podcast/i.test(await text("details")) && !(await exists("dtl-active-podcasts")) && !(await exists("dtl-podcasts")) && !(await ev(`!!document.querySelector('[data-testid=details] a[href="/podcasts"]')`)), "D1 no podcast line anywhere in Details (Status: active and Content)");
ok((await ev(`document.querySelector('[data-testid=dtl-sec-active]').children.length`)) === 2 && (await stub("/__log")).every((x) => !/podcast/.test(x.url)), "D1 Status: active holds its heading and the run line only (no gap), and no podcast route was read");
await shot("details-1440");
await axe("1440 px Details (the canvas's fixture)");
await scheme("dark"); await sleep(200); await axe("dark Details (the canvas's fixture)"); await shot("details-1440-dark"); await scheme("light");

// ---- D2. every line goes to its place; the addresses hold only opaque ids; the tool opens
{
  const hrefs = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=details] a')].map(a=>a.getAttribute('href')))`));
  const okAddr = hrefs.every((h) => /^\/(research|library|ideas|documents)(\?(run|idea)=[0-9a-f-]{36})?$|^\/documents\/d\/[0-9a-f-]+\?tool=(history|references|coverage|topics)$/.test(h));
  ok(okAddr && hrefs.length >= 11, `D2: ${hrefs.length} links, every address is a place plus at most an opaque id: ${JSON.stringify([...new Set(hrefs)])}`);
  ok(!/Hardware|cpu|ALPHA|Plan the|LGA2066/i.test(hrefs.join(" ")), "D2: no title, path or folder name in any address");
  for (const [id, tool] of [["dtl-pending-changes-go", "history"], ["dtl-pending-refs-go", "references"], ["dtl-gaps-go", "coverage"], ["dtl-cites-go", "references"], ["dtl-text-go", "history"], ["dtl-changes-go", "history"]]) {
    await click(`[data-testid=${id}]`); await sleep(250);
    const sel = await ev(`document.querySelector('[data-testid=dtab-${tool}]')?.getAttribute('aria-selected')`);
    ok(sel === "true" && (await ev("location.search")) === (tool === "references" ? "" : `?tool=${tool}`), `D2: ${id} opens ${tool} (address ${await ev("location.search")})`);
    await click("[data-testid=dtab-details]"); await sleep(250); await quiet();
  }
  for (const [id, want] of [["dtl-active-run-" + RUN1 + "-go", `/research?run=${RUN1}`], ["dtl-idea-go", /^\/ideas\?idea=[0-9a-f-]{36}$/], ["dtl-topics-go", "/library"], ["dtl-folder-go", "/documents"]] ) {
    const h = await ev(`document.querySelector('[data-testid=${id}]')?.getAttribute('href')`);
    ok(want instanceof RegExp ? want.test(h) : h === want, `D2: ${id} goes to ${want} (${h})`);
  }
  await click("[data-testid=dtl-folder-go]"); await sleep(600);
  ok((await ev("location.pathname")) === "/documents", `D2: the folder line opens Documents (${await ev("location.pathname")})`);
}

// ---- D3. sizes: 0, 1, a typical count, a large count; the lines and their numbers, overflow at 1440 and 400 px, axe on every state
const SIZE = [
  ["none", { runs: [], idea: null, topics: [], near: [] }, [0, 0, 0]],
  ["one", { runs: [{ state: "running", branches: 1 }], idea: { title: "One idea" }, topics: ["Only topic"], near: [] }, [1, 1, 1]],
  ["typical", { runs: [{ state: "running", branches: 2 }, { state: "done" }], idea: { title: "Plan the CPU upgrade" }, topics: ["Workstation hardware", "Local inference performance", "Cooling", "Power", "Memory", "Storage"], near: ["Cooling and thermals"] }, [6, 4, 2]],
  ["large", { runs: Array.from({ length: 40 }, (_, i) => ({ state: i < 12 ? "running" : i < 14 ? "queued" : "done", branches: i % 5, question: i === 0 ? "A very long question without a break " + "Q".repeat(200) : undefined })), idea: { title: "An idea with a long title " + "T".repeat(150) }, topics: Array.from({ length: 80 }, (_, i) => `Topic number ${i} with a longer name`), near: ["Nearby a", "Nearby b", "Nearby c", "Nearby d"] }, [100, 100, 100]],
];
for (const [name, body, [q, g, c]] of SIZE) {
  for (const w of [1440, 400]) {
    await viewport(w, 900);
    await reset(); await detailsUp(q, g, c); await fx(body);
    await openDetails(); await quiet(); await sleep(300);
    const runsN = body.runs.length, running = body.runs.filter((r) => r.state === "running").length, waiting = body.runs.filter((r) => r.state === "queued").length, out = running + waiting;
    const t = { runs: await text("dtl-runs"), none: await exists("dtl-active-none"), more: await text("dtl-active-runs-more"), listed: await ev(`document.querySelectorAll('[data-testid^=dtl-active-run-][data-testid$=-badge]').length`), tmore: await text("dtl-topics-more"), idea: await exists("dtl-idea"), cites: await text("dtl-cites"), pc: await text("dtl-pending-changes"), gaps: await text("dtl-gaps") };
    const want = [];
    if (!(runsN === 0 ? /^No current research runs/.test(t.runs ?? "") : (t.runs ?? "").includes(`${runsN} research run${runsN === 1 ? "" : "s"} · ${running} running${waiting ? ` · ${waiting} waiting` : ""}`))) want.push(`runs line ${JSON.stringify(t.runs)} for ${runsN}/${out}`);
    if (out === 0 && !t.none) want.push("no 'nothing is running' line");
    if (out > 0 && t.none) want.push("'nothing is running' with runs out");
    if (t.listed !== Math.min(out, 3)) want.push(`listed ${t.listed}, want ${Math.min(out, 3)}`);
    if (out > 3 && !(t.more ?? "").includes(`${out - 3} more research run`)) want.push(`more line ${t.more}`);
    const tn = body.topics.length;
    if (tn === 0 ? !(await exists("dtl-topics-none")) : tn > 6 ? !(t.tmore ?? "").includes(`${tn - 6} more topics`) : t.tmore !== null) want.push(`topics ${tn}: ${t.tmore}`);
    if (!!body.idea !== t.idea) want.push("idea line");
    if (!(t.gaps ?? "").includes(`${g === 1 ? "1 gap" : g + " gaps"} open`) || !(t.cites ?? "").includes(`${q} queued`) || !(c === 0 ? t.pc === null : (t.pc ?? "").includes(`${c} change`))) want.push(`numbers: ${t.gaps} | ${t.cites} | ${t.pc}`);
    ok(want.length === 0, `D3 ${name} at ${w} px: runs ${runsN} (${out} out), topics ${tn}, queued ${q}, gaps ${g}, changes ${c}` + (want.length ? ": " + want.join(" | ") : ""));
    const o = await ev(overflowExpr({ root: "main", scroll: "any", edge: "right" }));
    ok(o.length === 0, `D3 ${name} at ${w} px: nothing in main overflows` + (o.length ? " " + JSON.stringify(o) : ""));
    await axe(`D3 ${name} at ${w} px`);
    await shot(`details-${name}-${w}`);
  }
}
await viewport(1440, 900);

// ---- D3b. 50 runs read out of a list that holds 50 is said as a cut, not as a failure; a run shown from an old answer says so (attempt 4: G3, G4)
for (const w of [1440, 400]) {
  await viewport(w, 900);
  await reset(); await detailsUp(3, 4, 2);
  await fx({ runs: Array.from({ length: 60 }, (_, i) => ({ state: i === 0 ? "running" : "done", from: "this", branches: 1 })), idea: { title: "Plan the CPU upgrade" }, topics: ["Workstation hardware"], near: [] });
  await openDetails(); await quiet(); await sleep(300);
  const c = { cut: await text("dtl-runs-cut-doc"), incomplete: await exists("dtl-runs-incomplete"), tryAgain: /Try again/.test((await text("dtl-sec-active")) ?? "") };
  ok(c.cut === "Showing the newest 50 runs." && !c.incomplete && !c.tryAgain, `D3b 50 runs at ${w} px: said as a cut ("Showing the newest 50 runs."), no failure sentence, no Try again: ${JSON.stringify(c)}`);
  ok((await ev(overflowExpr({ root: "main", scroll: "any", edge: "right" }))).length === 0, `D3b 50 runs at ${w} px: nothing in main overflows`);
  await axe(`D3b 50 runs at ${w} px`);
  await shot(`details-fifty-${w}`);
}
for (const w of [1440, 400]) {
  await viewport(w, 900);
  await reset(); await detailsUp(3, 4, 2);
  await fx({ runs: [{ state: "running", from: "dialog", branches: 2, question: "Does the new cooler fit?" }], idea: { title: "Plan the CPU upgrade" }, topics: ["Workstation hardware"], near: [] });
  await openDetails(); await quiet(); await sleep(300);
  await fx({ fault: { runs: "500" } }); // the next read of the runs list fails: the run is still shown, from the last answer, and says so
  ok(await until(`!!document.querySelector('[data-testid=dtl-runs-stale]')`, 200), `D3b old run at ${w} px: the run said to be from the last read appears after the next read fails`);
  const s = { note: await text("dtl-runs-stale"), run: await ev(`!!document.querySelector('[data-testid^=dtl-active-run-]')`), none: await exists("dtl-active-none") };
  ok(/as of the last read/.test(s.note ?? "") && s.run && !s.none, `D3b old run at ${w} px: the run stays, never 'none', and the note says 'as of the last read': ${JSON.stringify(s)}`);
  ok((await ev(overflowExpr({ root: "main", scroll: "any", edge: "right" }))).length === 0, `D3b old run at ${w} px: nothing in main overflows`);
  await axe(`D3b old run at ${w} px`);
  await shot(`details-oldrun-${w}`);
}
await viewport(1440, 900);

// ---- D4. counts agree with the badges on the tool list
for (const [q, g, c] of [[0, 0, 0], [1, 1, 1], [6, 4, 2], [99, 99, 99], [100, 100, 100]]) {
  await reset(); await detailsUp(q, g, c);
  await openDetails(); await quiet(); await sleep(300);
  const b = JSON.parse(await ev(`JSON.stringify({q:document.querySelector('[data-testid=dbadge-references]')?.textContent,g:document.querySelector('[data-testid=dbadge-coverage]')?.textContent,c:document.querySelector('[data-testid=dbadge-history]')?.textContent})`));
  const n = (s) => (s === "99+" ? 100 : Number(s));
  const l = { pend: await text("dtl-pending-refs"), cites: await text("dtl-cites"), gaps: await text("dtl-gaps"), ch: await text("dtl-changes"), pc: await text("dtl-pending-changes") };
  const good = (l.cites ?? "").includes(`${n(b.q)} queued`) && (l.gaps ?? "").includes(`${n(b.g)} gap`) && (l.ch ?? "").includes(`${n(b.c)} change`)
    && (n(b.q) === 0 ? l.pend === null : (l.pend ?? "").includes(`${n(b.q)} reference`)) && (n(b.c) === 0 ? l.pc === null : (l.pc ?? "").includes(`${n(b.c)} change`));
  ok(good, `D4 ${q}/${g}/${c}: Details says ${JSON.stringify(l)} and the tool list says ${JSON.stringify(b)}`);
}

// ---- D5. reads that fail, never answer or answer slowly: what the person sees, for each read alone and in combinations
const READS = ["refs", "versions", "snaps", "runs", "state", "idea", "hubs", "near"];
const OWNER = { refs: "sources", versions: "versions", snaps: "snaps", runs: "runs", state: "idea", idea: "idea", hubs: "topics", near: null };
const CARDS = ["sources", "versions", "snaps", "runs", "topics", "idea"];
const plantAll = async (fault) => { await reset(); await detailsUp(3, 4, 2); await fx({ runs: [{ state: "running", branches: 2 }], idea: { title: "Plan the CPU upgrade" }, topics: ["Workstation hardware", "Local inference performance"], near: ["Cooling and thermals"], fault }); };
const seeCards = () => ev(`JSON.stringify(Object.fromEntries(${JSON.stringify(CARDS)}.map(c=>[c,document.querySelector('[data-testid=dtl-'+c+'-failed]')?.getAttribute('data-class')??(document.querySelector('[data-testid=dtl-'+c+'-loading]')?'loading':null)])))`).then(JSON.parse);
for (const r of READS) {
  for (const mode of ["500", "404", "401", "drop"]) {
    if (r === "idea" && mode === "404") continue; // the idea's own 404 is "not available": named without a title (D5b)
    await plantAll({ [r]: mode });
    await openDetails();
    await quiet(200);
    await sleep(300);
    const cards = await seeCards();
    const own = OWNER[r];
    // a connection the stub drops reaches the page as the app server's own 502 ("server"); "dropped" (no answer at all) is the unit test's case
    const cls = { 500: "server", 404: "gone", 401: "auth", drop: "server" }[mode];
    const bad = [];
    for (const c of CARDS) { const want = c === own ? cls : null; if (cards[c] !== want) bad.push(`${c}: ${cards[c]} (want ${want})`); }
    if (r === "near" && !/nearby topics could not be read/.test((await text("dtl-topics")) ?? "")) bad.push("near: no 'could not be read' words");
    if (!(await text("dtl-gaps"))?.includes("4 gaps open") || !(await text("dtl-pending-changes"))?.includes("2 changes")) bad.push("the numbers from the tool list moved");
    if (/STUB-SERVER-BODY-MARKER/.test(await ev("document.body.textContent"))) bad.push("the server's text reached the page");
    ok(bad.length === 0, `D5 ${r} answers ${mode}: only ${own ? `the ${own} lines say so (${cls})` : "the nearby words change"}` + (bad.length ? ": " + bad.join(" | ") : ""));
  }
}
{ // the card's wording (R4), and Retry
  await plantAll({ runs: "500", refs: "401" });
  await openDetails(); await quiet(200); await sleep(300);
  const t = await text("dtl-runs-failed"), t2 = await text("dtl-sources-failed");
  ok(/What happened:.*could not be read.*Can you fix it\?.*No\..*What happens next:.*Retry/s.test(t ?? "") && /Can you fix it\? Yes, by signing in again/.test(t2 ?? ""), `D5 R4: what happened, whether the person can fix it, what happens next: ${(t ?? "").slice(0, 300)} | ${(t2 ?? "").slice(0, 200)}`);
  ok(/Show details/.test(t ?? "") && /Retry/.test(t ?? ""), "D5 R4: Retry and Show details are there");
  await axe("D5 R4 cards (runs 500, citations 401)");
  await fx({ fault: {} });
  await ev(`[...document.querySelectorAll('[data-testid=dtl-runs-failed] button')].find(b=>/Retry/.test(b.textContent)).click()`);
  ok(await until(`!document.querySelector('[data-testid=dtl-runs-failed]') && !!document.querySelector('[data-testid^=dtl-active-run-]')`, 60), "D5 Retry: the run line is there and the card is gone");
}
{ // slow answers: loading is shown, the others are on screen at once, and the answers land
  await plantAll({ runs: "slow:4000", state: "slow:3000" }); // reads only the Details tool makes (the citations route is also read by the References tool, which would take the slow answer first)
  const t0 = Date.now();
  await nav(H(CPU) + "?tool=details");
  await until(`!!document.querySelector('[data-testid=dtl-cites]')`, 100);
  const early = { loadingRuns: await exists("dtl-runs-loading"), loadingIdea: await exists("dtl-idea-loading"), text: await text("dtl-text"), gaps: await text("dtl-gaps") };
  ok(early.loadingRuns && early.loadingIdea && (early.gaps ?? "").includes("4 gaps open") && /words/.test(early.text ?? ""), `D5 slow: while the runs and the idea are slow their lines say they are being read and the rest is on screen (${Date.now() - t0} ms): ${JSON.stringify(early).slice(0, 200)}`);
  ok(await quiet(160), "D5 slow: the reading words go");
  const late = { run: await ev(`!!document.querySelector('[data-testid^=dtl-active-run-]')`), idea: await exists("dtl-idea"), cites: await text("dtl-cites"), failed: await ev(`!!document.querySelector('[data-testid$=-failed]')`) };
  ok(late.run && late.idea && /2 citations|\d+ citations?/.test(late.cites ?? "") && !late.failed, `D5 slow: the slow answers all landed and no card was shown: ${JSON.stringify(late)}`);
}
{ // never answers: loading, then 'no answer' after the deadline; nothing spins for ever; the rest is fine the whole time
  await plantAll({ runs: "hang" });
  const t0 = Date.now();
  await nav(H(CPU) + "?tool=details");
  await until(`!!document.querySelector('[data-testid=dtl-cites]')`, 100);
  ok((await exists("dtl-runs-loading")) && !(await exists("dtl-runs-failed")), `D5 hang: loading at first (${Date.now() - t0} ms)`);
  ok(await until(`document.querySelector('[data-testid=dtl-runs-failed]')?.getAttribute('data-class')==='noanswer'`, 140), "D5 hang: after the deadline the card says there was no answer");
  const waited = Date.now() - t0;
  ok(waited >= 11000 && waited <= 22000, `D5 hang: the deadline is about 12 s, not for ever (${waited} ms)`);
  ok(!(await exists("dtl-runs-loading")) && (await text("dtl-runs-failed"))?.includes("did not answer in time") && (await text("dtl-gaps"))?.includes("4 gaps open"), "D5 hang: no spinner left, the words say the server did not answer, the other lines are untouched");
}
{ // everything at once: every read fails / none answers. The numbers from the tool list and the text counts stay.
  await plantAll(Object.fromEntries(READS.map((r) => [r, "500"])));
  await openDetails(); await quiet(200); await sleep(300);
  const cards = await seeCards();
  ok(Object.values(cards).every((v) => v === "server"), `D5 all eight reads answer 500: six cards, each its own: ${JSON.stringify(cards)}`);
  ok((await text("dtl-gaps"))?.includes("4 gaps open") && (await text("dtl-pending-refs"))?.includes("3 references queued") && /\d+ words/.test((await text("dtl-text")) ?? ""), "D5 all failed: the numbers that come from the tool list and the text stay");
  ok(!/\b0 (citations|research runs|versions|snapshots)\b/.test((await text("details")) ?? ""), "D5 all failed: no zero stands in for an answer that did not come");
  await axe("D5 all eight reads failed");
  await shot("details-all-failed");
  await plantAll(Object.fromEntries(READS.map((r) => [r, "hang"])));
  const t0 = Date.now();
  await nav(H(CPU) + "?tool=details");
  // the rule (not a measured number): at most 3 reads out at once, first come first served; the 12 s limit counts from the moment a read is SENT, so cards
  // come in waves of 3; a section whose read has not been sent says "Reading ..." and never "did not answer"; nothing is left reading after the last wave
  let early = 0, over = 0, blamedWaiting = 0, nCards = 0;
  for (let k = 0; k < 160 && nCards < 6; k++) {
    await sleep(250);
    const waited = Date.now() - t0;
    const st = await ev(`(() => { const f = [...document.querySelectorAll('[data-testid$=-failed]')]; const l = document.querySelectorAll('[data-testid=details] [data-testid$=-loading]').length; return { n: f.length, noanswer: f.filter(e => e.getAttribute('data-class') === 'noanswer').length, loading: l }; })()`);
    nCards = st.n;
    if (waited < 11000 && st.n > 0) early++;
    if (st.n > 3 * Math.ceil(waited / 12000)) over++;
    if (st.n !== st.noanswer) blamedWaiting++;
  }
  ok(early === 0, "D5 none answers (eight hangs): no card before the first request's 12 s limit, so a read that waits is not blamed");
  ok(over === 0, "D5 none answers: cards come at most 3 per 12 s (the reads go out 3 at a time)");
  ok(blamedWaiting === 0, "D5 none answers: every card says 'no answer'");
  ok(nCards === 6, "D5 none answers: in the end six 'no answer' cards");
  ok(await quiet(20), "D5 none answers: no spinner or 'Reading ...' left");
  await axe("D5 nothing answers");
}
{ // a mix: citations 500, versions slow, runs hang, topics 404, state dropped
  await plantAll({ refs: "500", versions: "slow:2000", runs: "hang", hubs: "404", state: "drop" });
  const t0 = Date.now();
  await nav(H(CPU) + "?tool=details");
  ok(await until(`document.querySelector('[data-testid=dtl-runs-failed]')?.getAttribute('data-class')==='noanswer'`, 160), "D5 mix: runs run out of time");
  const c = await seeCards();
  ok(c.sources === "server" && c.topics === "gone" && c.idea === "server" && c.runs === "noanswer" && c.versions === null && c.snaps === null, `D5 mix: ${JSON.stringify(c)} (${Date.now() - t0} ms)`);
  ok(/\d+ versions?/.test((await text("dtl-text")) ?? ""), `D5 mix: the slow versions landed: ${await text("dtl-text")}`);
}
{ // the idea's own 404 (it was removed): the line names the idea without a title
  await plantAll({ idea: "404" });
  await openDetails(); await quiet(200);
  ok((await text("dtl-idea"))?.includes("The idea this document came from") && !(await exists("dtl-idea-failed")), `D5b: the idea's own 404 is named without a title: ${await text("dtl-idea")}`);
}

// ---- D6. active things change while the panel is open: the runs are read again at the app's pace (a run started elsewhere must be noticed), only while the tool is open and the page visible
{
  await reset(); await detailsUp(3, 4, 2);
  const r0 = await fx({ runs: [{ state: "running", branches: 2 }] });
  await openDetails(); await quiet();
  const runReads = async () => (await stub("/__log")).filter((x) => /\/research\/runs(\?|$)/.test(x.url) && x.method === "GET").length;
  const n0 = await runReads();
  await sleep(45000);
  const n1 = await runReads();
  ok(n1 - n0 >= 1 && n1 - n0 <= 3, `D6: a run is out: ${n1 - n0} read(s) of the runs in 45 s (every 20 s, never a tight loop)`);
  await fx({ finish: r0.ids });
  ok(await until(`!document.querySelector('[data-testid^=dtl-active-run-]') && !!document.querySelector('[data-testid=dtl-active-none]')`, 220), "D6: the run that finished leaves 'Status: active' by itself, within a poll");
  const n2 = await runReads();
  await sleep(26000);
  const n3 = await runReads();
  ok(n3 - n2 >= 1 && n3 - n2 <= 2, `D6: nothing is out: still one read per 20 s, never a tight loop (${n2} -> ${n3} in 26 s)`);
  await reset(); await detailsUp(3, 4, 2);
  await fx({ runs: [{ state: "running", branches: 2 }] });
  await openDetails(); await quiet();
  await click("[data-testid=dtab-references]"); await sleep(500);
  const m0 = await runReads();
  await sleep(26000);
  const m1 = await runReads();
  ok(m1 === m0, `D6: the tool is closed: the runs are not read any more (${m0} -> ${m1})`);
}

// ---- D7. another person starts from nothing; nothing private reaches the title or the browser's storage
{
  await reset(); await detailsUp(3, 4, 2);
  await fx({ runs: [{ state: "running", branches: 2, question: MARK + " question" }], idea: { title: MARK + " idea" }, topics: [MARK + " topic"] });
  await openDetails(); await quiet(); await sleep(300);
  ok((await ev("document.body.textContent")).includes(MARK), "D7: the owner sees their own private words");
  const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,title:document.title,all:JSON.stringify([localStorage,sessionStorage])}))()`));
  ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && !keep.title.includes(MARK) && !keep.all.includes(MARK) && !(await ev("location.href")).includes(MARK), `D7: the page title, the address, storage, cookies, caches and IndexedDB hold none of it (title "${keep.title}")`);
  await setMode("bob");
  await go(H(CPU) + "?tool=details"); await sleep(1200);
  ok(!(await ev("document.body.textContent")).includes(MARK) && !(await exists("details")), "D7: another person reaching the same address sees none of it (and no Details of a document that is not theirs)");
  await setMode("alice");
}

// ---- D9. what the real server lists (attempt 1, D1/D5/D6): a run made by "Research this" has document null in the list and is found through the sessions;
// a queued run is not "running"; two references to one source are one source; a run started elsewhere is noticed; "Research this" here is noticed at once
{
  await reset(); await detailsUp(3, 4, 2);
  await fx({ runs: [{ state: "running", from: "this", question: "Selected text run" }, { state: "queued", from: "dialog", question: "Waits" }], records: [{ source: "s1" }, { source: "s1" }, { source: "s2", origin: "added" }] });
  await openDetails(); await quiet(); await sleep(300);
  const runsLine = (await text("dtl-runs")) ?? "";
  ok(/Selected text run/.test((await text("dtl-sec-active")) ?? "") && /2 research runs · 1 running · 1 waiting/.test(runsLine), `D9 a Research-this run (document null in the list) is found, a queued run is 'waiting' not 'running': ${runsLine}`);
  const cites = (await text("dtl-cites")) ?? "";
  ok(/^2 citations, 3 queued/.test(cites) && /2 sources \(1 attached without a citation\)/.test(cites), `D9 two references to one source are two citations from one source: ${cites}`);
  // the run list the page reads says document null for the Research-this run (the lab's server model is the server's own rule)
  const listed = await (await fetch("http://stub:9000/workbench/contract/research/runs?view=all&limit=1000")).json();
  ok(listed.runs.some((r) => r.document === null && /Selected text run/.test(r.question)), "D9 the stub lists the Research-this run with document null (as the real server does)");
}
{ // a run started elsewhere, with none out: noticed at the app's pace while the tool is open
  await reset(); await detailsUp(3, 4, 2); await fx({ runs: [] });
  await openDetails(); await quiet(); await sleep(300);
  ok(await exists("dtl-active-none"), "D9 nothing out: the 'none' line");
  await fx({ addRuns: [{ state: "running", from: "this", question: "Started in another tab" }] });
  ok(await until(`/Started in another tab/.test(document.querySelector('[data-testid=dtl-sec-active]')?.textContent||'')`, 190), "D9 a run started elsewhere is noticed within a poll (20 s) while the tool is open");
}
{ // "Research this" on this page: noticed at once
  await reset(); await detailsUp(3, 4, 2); await fx({ runs: [] });
  await openDetails(); await quiet(); await sleep(300);
  await ev(`(()=>{const c=document.querySelector('[data-testid=doc-editor] .cm-content'); c.focus(); const s=getSelection(); s.selectAllChildren(c.querySelector('.cm-line'));})()`); await sleep(300);
  await click("[data-testid=research-this]");
  ok(await until(`!document.querySelector('[data-testid=dtl-active-none]') && !!document.querySelector('[data-testid^=dtl-active-run-]')`, 40), "D9 'Research this' on this page: the run is on Details within seconds, without waiting for a poll");
}

// ---- D10. typing and saving with Details open (attempt 1, D3): words follow the text, versions follow the Save
{
  await reset(); await detailsUp(0, 0, 0);
  await openDetails(); await quiet(); await sleep(300);
  const before = (await text("dtl-text")) ?? "";
  await typeAtEnd(" one two three four five six seven eight nine ten");
  await click("[data-testid=doc-save]");
  ok(await until(`document.querySelector('[data-testid=doc-version]')?.dataset.save==='saved'`, 60), "D10 saved");
  const nWords = (t) => Number(/^(\d+) words/.exec(t)[1]), nVers = (t) => Number(/ (\d+) versions?/.exec(t)[1]);
  ok(await until(`/^18 words/.test(document.querySelector('[data-testid=dtl-text]')?.textContent||'')`, 40), `D10 the words follow the text: "${before.slice(0, 40)}" then "${(await text("dtl-text"))?.slice(0, 60)}"`);
  const after = (await text("dtl-text")) ?? "";
  ok(await until(`/2 versions/.test(document.querySelector('[data-testid=dtl-text]')?.textContent||'')`, 60) && nWords(after) > nWords(before), `D10 the versions follow the Save without Read again: "${before.slice(0, 80)}" then "${(await text("dtl-text"))?.slice(0, 90)}"`);
}

// ---- D11. reads that hang cannot hold saving back (attempt 1, D4): the limit aborts the request, so the connections come back
{
  await plantAll(Object.fromEntries(READS.map((r) => [r, "hang"])));
  await nav(H(CPU) + "?tool=details");
  ok(await until(`[...document.querySelectorAll('[data-testid$=-failed]')].length>=5`, 170), "D11 eight reads hang: the 'no answer' cards are up after the limit");
  await until(`!!document.querySelector('[data-testid=doc-editor] .cm-content')`, 40);
  await typeAtEnd(" saved while the reads hang");
  const t0 = Date.now();
  await click("[data-testid=doc-save]");
  const saved = await until(`document.querySelector('[data-testid=doc-version]')?.dataset.save==='saved'`, 100);
  ok(saved && Date.now() - t0 < 15000, `D11 Save works with the reads' cards up (${Date.now() - t0} ms; attempt 1: not within 31 s)`);
  await fx({ fault: {} });
}

// a real Enter key press: the browser makes a click of it only when the key carries its character (the shared key() sends a raw key, which does not)
const pressEnter = async () => { await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r", unmodifiedText: "\r" }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); };
// ---- D12. focus after Retry (attempt 1, D7): keyboard focus goes to the section heading, never to the page
{
  await plantAll({ snaps: "500" });
  await openDetails(); await quiet(200); await sleep(300);
  await ev(`[...document.querySelectorAll('[data-testid=dtl-snaps-failed] button')].find(b=>/Retry/.test(b.textContent)).focus()`);
  await fx({ fault: {} });
  await pressEnter();
  ok(await until(`!document.querySelector('[data-testid=dtl-snaps-failed]')`, 40), "D12 Enter on Retry made the read again and the card went");
  await sleep(600);
  const f = await ev(`(()=>{const a=document.activeElement;return JSON.stringify({tag:a?.tagName,id:a?.id||'',inDetails:!!document.querySelector('[data-testid=details]')?.contains(a)})})()`);
  ok(JSON.parse(f).inDetails && !!JSON.parse(f).id, `D12 Enter on Retry: focus stays in the panel, on the section heading: ${f}`);
  await plantAll({ snaps: "500" });
  await openDetails(); await quiet(200); await sleep(300);
  await ev(`[...document.querySelectorAll('[data-testid=dtl-snaps-failed] button')].find(b=>/Retry/.test(b.textContent)).focus()`);
  await pressEnter(); await sleep(2000); // fails again
  const g = await ev(`(()=>{const a=document.activeElement;return JSON.stringify({tag:a?.tagName,inDetails:!!document.querySelector('[data-testid=details]')?.contains(a)})})()`);
  ok(JSON.parse(g).inDetails, `D12 a Retry that fails again keeps the focus in the panel: ${g}`);
}

// ---- D8. no native select or datalist; nothing on the console but the lab's own noise
await openDetails(); await quiet();
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "D8: no native select or datalist on the page");
const loud = problems().filter((e) => !/Failed to load resource|net::ERR|the server responded with a status of (4|5)\d\d/.test(JSON.stringify(e.params)));
ok(loud.length === 0, `D8: no script error or warning on the console (${loud.length}): ${JSON.stringify(loud.slice(0, 2)).slice(0, 300)}`);

await viewport(1440, 900);
ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
