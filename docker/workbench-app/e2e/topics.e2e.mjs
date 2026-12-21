// Headless-Chromium e2e for the Topics tab (rwr-doc-topics), driven over CDP. Run by run-topics-e2e.ps1 inside an
// --internal lab network with the stub in topics.stub.mjs (the documents back end is docs-fake.mjs, which copies the
// server's file / history / research / reference routes). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is
// axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
// "A second tab" is the driver writing the same file straight at the stub (the same route and the same if_match rule).
import { readFileSync } from "node:fs";
import { uid } from "./docs-fake.mjs";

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

const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const has = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const typeInto = async (sel, s) => { await ev(`document.querySelector(${JSON.stringify(sel)}).focus()`); await send("Input.insertText", { text: s }); };
const axeBoth = async (label) => { for (const s of ["light", "dark"]) { await scheme(s); await axe(`${s} ${label}`); } await scheme("light"); };
const asApp = async (path, method = "GET", body) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)}, headers:${body ? '{"content-type":"application/json"}' : "{}"}, body:${body ? JSON.stringify(JSON.stringify(body)) : "undefined"}, cache:"no-store"}).then(async r=>({status:r.status, body: await r.text()}))`);
const MARK = "PRIVATE-TOPIC-MARKER-5512";
const BRAVO = "documents/k-b/bravo.md";
const items = (sel) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].map(l=>l.innerText)`);
const overflowing = () => ev(`(()=>{const m=document.querySelector('main'); const bad=[]; for(const e of m.querySelectorAll('*')){ if(e.closest('.cm-editor')) continue; const cs=getComputedStyle(e); if(cs.display==='none'||cs.visibility==='hidden') continue; if(e.scrollWidth>e.clientWidth+1) bad.push(e.tagName+'.'+String(e.className).slice(0,40)+' '+e.scrollWidth+'>'+e.clientWidth); } if(m.scrollWidth>m.clientWidth+1) bad.push('main '+m.scrollWidth+'>'+m.clientWidth); if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1) bad.push('page '+document.documentElement.scrollWidth+'>'+document.documentElement.clientWidth); return bad.slice(0,8)})()`);
const gapWrites = async (mode) => (await stub("/__log")).filter((x) => x.mode === mode && x.method !== "GET" && x.url.startsWith("/workbench/contract/gaps"));
const topicsReady = `!!document.querySelector('[data-testid=tpc-panel]') && document.querySelectorAll('[data-testid=tpc-panel] [role=status]').length===0 && !!document.querySelector('[data-testid=tpc-between],[data-testid=tpc-between-none]')`;
const openTopics = async (p = CPU) => { const o = await openDoc(p); await click("[data-testid=dtab-topics]"); return o && await until(topicsReady); };

await stub("/__reset", "POST");
await scheme("light");
await setMode("alice");

// ---- 1. the three lists
ok(await openTopics(), "alice's document opens on the Topics tab");
const hubs = await items("[data-testid=tpc-hub]");
ok(hubs.length === 4 && /thin/.test(hubs[0]) && /contested/.test(hubs[1]), `four topics, with their thin / contested marks: ${hubs.length}`);
ok(/ZETA Lone Source Title/.test(hubs[2]) && /Reached through:\s*ZETA Fan Curve Study/.test(hubs[3]), "a lone cited source is titled by its reference, a page link to a source leaf page by the source title");
ok(/Reached through:[\s\S]*ZETA Heatsink Handbook[\s\S]*ZETA Fan Curve Study/.test(hubs[0]), "a topic names the references it was reached through");
ok(!/c0de0000|d0000000/.test(await ev("document.querySelector('main').innerText")), "no bare id on the page");
const near = await items("[data-testid=tpc-near]");
ok(near.some((t) => /Thermal Paste/.test(t)) && !near.some((t) => /Acoustics/.test(t)), "nearby topics hold what the document does not touch");
const between = await items("[data-testid=tpc-gap]");
ok(between.length === 2 && !between.some((t) => /closed interhub/.test(t)), `two open gaps between topics (the closed one is not shown): ${between.length}`);
ok(!/see the gaps on the map/i.test(await ev("document.querySelector('main').innerText")), "See the gaps on the map is not offered while this document is not the locked one (rwr-lib-fordoc review 1, B1)");
ok(!(await has("select, datalist, [role=listbox], [role=combobox]")), "no select, datalist or listbox on the page");
ok((await gapWrites("alice")).length === 0, "opening the tab wrote nothing");

// ---- 2. add as a gap, and the second try shows the existing one
await click("[data-testid=tpc-add]");
ok(await until(`!!document.querySelector('[data-testid=tpc-on-list]')`), "Add as a gap: that row now says it is on the list");
const w = await gapWrites("alice");
ok(w.length === 1 && JSON.parse(w[0].body).origin === "topic", "ONE write, origin topic");
await click("[data-testid=dtab-coverage]");
ok(await until(`document.querySelector('[data-testid=dtab-coverage]').textContent==='Coverage 1 open'`), "Coverage counts it");
await click("[data-testid=dtab-topics]");
await until(`!!document.querySelector('[data-testid=tpc-on-list]')`);
ok(/on your list/i.test(await text("[data-testid=tpc-on-list]")), "back on Topics the same pair says it is on your list");
ok((await gapWrites("alice")).length === 1, "and nothing more was sent");
await reload();
await click("[data-testid=dtab-topics]");
await until(topicsReady);
await until(`!!document.querySelector('[data-testid=tpc-on-list]')`);
ok((await items("[data-testid=tpc-add]")).length === 1 && (await gapWrites("alice")).length === 1, "after a reload the pair is still shown as on the list, one Add button left for the other");

// ---- 3. bob: his own topic only
await setMode("bob");
ok(await openTopics(BRAVO), "bob's document opens on Topics");
const bt = await ev("document.querySelector('main').innerText");
ok(/BRAVO Brakes/.test(bt) && /BRAVO a/.test(bt) && !new RegExp(`${MARK}|ZETA|ALPHA|Heat pipes`).test(bt), "bob sees only his own topic and gap");
const foreign = await ev(`fetch('/workbench/contract/documents/coverage?path=${encodeURIComponent(CPU)}',{cache:'no-store'}).then(async r=>r.status+' '+await r.text())`);
const missing = await ev(`fetch('/workbench/contract/documents/coverage?path=${encodeURIComponent("documents/k-z/none.md")}',{cache:'no-store'}).then(async r=>r.status+' '+await r.text())`);
ok(foreign === missing && /^404/.test(foreign) && !new RegExp(`${MARK}|ZETA`).test(foreign), `alice's document read by bob is the same refusal as a missing one: ${foreign}`);
const cards = await ev(`fetch('/workbench/contract/sessions?state=running',{cache:'no-store'}).then(r=>r.text())`);
ok(!/Heat pipes|ALPHA/.test(cards), "alice's session card carries no text for bob");
await setMode("alice");

// ---- 4. nothing kept in the browser
await stub("/__reset", "POST");
await openTopics();
await click("[data-testid=tpc-add]");
await until(`!!document.querySelector('[data-testid=tpc-on-list]')`);
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,title:document.title,all:JSON.stringify(localStorage)+JSON.stringify(sessionStorage)}))()`));
ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && !/ZETA|PRIVATE-TOPIC|Heat pipes/.test(keep.title + keep.all), `storage, cookies, caches, IndexedDB hold nothing; title "${keep.title}"`);
ok(events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker)).length === 0, "no /workbench/ read was answered from the browser's cache");
ok(problems().length === 0, "no console error or warning" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

// ---- 5. widths and accessibility
for (const wd of [1440, 800, 400]) {
  await viewport(wd, 900);
  await stub("/__reset", "POST"); await setMode("alice");
  await openTopics();
  const o = await overflowing();
  ok(o.length === 0, `at ${wd}px nothing overflows inside main (topics with long titles, the long pair)` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`Topics tab at ${wd}px`);
}
await viewport(1440, 900);

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
