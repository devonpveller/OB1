// Headless-Chromium e2e for the kept search boxes (rwr-r3-memory), driven over CDP: the Podcasts search and the Ctrl K box. Run by run-kept-e2e.ps1
// inside an --internal lab network with the stub in kept.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Network.setCacheDisabled", { cacheDisabled: false });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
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
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const waitFor = async (expr, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=podcasts]') && !document.querySelector('[data-testid=podcasts-loading],[data-testid=podcasts-waiting]')`)) break;
  }
  await sleep(250);
};
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
// a trusted click (a real mouse event): playing audio needs a user gesture
async function realClick(sel) {
  const r = JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`));
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
}
const clickText = (sel, text) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
const tab = async (k) => { await click(`[data-testid=tab-${k}]`); await sleep(250); };

const setText = (sel, value) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const val = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.value`);
const titles = () => read("[data-testid=episode] .pc-title");
const settings = (who) => stub(`/__settings/${who}`);
const kept = async (who, key) => (await settings(who))[`ui.kept_query.${key}`]?.value?.slots?.general;
const overflow = async (label) => {
  const o = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const mr=m.getBoundingClientRect();const bad=[];
    for(const e of m.querySelectorAll('*')){const b=e.getBoundingClientRect();if(b.width===0&&b.height===0)continue;
      if(b.right>mr.right+1&&getComputedStyle(e).position!=='fixed')bad.push((e.getAttribute('data-testid')||e.className||e.tagName)+':'+Math.round(b.right-mr.right));
      else if(e.scrollWidth>e.clientWidth+1&&e.clientWidth>0&&e.tagName!=='INPUT'&&e.tagName!=='TEXTAREA'&&e.tagName!=='AUDIO')bad.push('inner:'+(e.getAttribute('data-testid')||e.className||e.tagName)+':'+(e.scrollWidth-e.clientWidth));}
    return JSON.stringify({main:m.scrollWidth-m.clientWidth,doc:document.documentElement.scrollWidth-document.documentElement.clientWidth,bad:bad.slice(0,6)})})()`));
  ok(o.main <= 0 && o.doc <= 0 && o.bad.length === 0, `${label}: nothing overflows inside main at ${await ev("innerWidth")} px ${JSON.stringify(o)}`);
};
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); console.log("SHOT " + name + " " + r.result.data); };
const REST = 1300; // the box keeps a query 700 ms after it stops changing

// ---- 1. alice searches the titles; the query is kept on the server
await scheme("light"); await setMode("alice"); await go("/podcasts");
const all0 = (await titles()).length;
await setText("[data-testid=search]", "private");
await sleep(REST);
const k1 = await kept("alice", "podcasts");
ok(k1 && k1.q === "private" && JSON.stringify(k1.recent) === JSON.stringify(["private"]), `the search is kept on the server: ${JSON.stringify(k1)}`);
const narrowed = await titles();
ok(narrowed.length > 0 && narrowed.length < all0 && narrowed.every((t) => /private/i.test(t)), `the list is narrowed to the search (${narrowed.length} of ${all0})`);

// ---- 2. a reload (and a second browser: this one with every browser store emptied) shows the same query and results
await go("/podcasts");
ok((await val("[data-testid=search]")) === "private", "after a reload the same query is in the box");
ok(JSON.stringify(await titles()) === JSON.stringify(narrowed), "after a reload the same results are shown");
await send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
await go("/podcasts");
ok((await val("[data-testid=search]")) === "private" && JSON.stringify(await titles()) === JSON.stringify(narrowed), "a second browser (every browser store emptied) shows the same query and results: it comes from the server");

// ---- 3. the x clears the box and keeps the chips; a chip brings the results back
await click("[data-testid=pc-kept-x]"); await sleep(400);
ok((await val("[data-testid=search]")) === "" && (await titles()).length === all0, "the x empties the box and the whole list is back");
ok(JSON.stringify(await read("[data-testid=pc-kept-chip]")) === JSON.stringify(["private"]), "the recent search is offered as a chip once the box is cleared");
ok((await kept("alice", "podcasts")).q === "" && JSON.stringify((await kept("alice", "podcasts")).recent) === JSON.stringify(["private"]), "the server holds the cleared box with its chip");
await go("/podcasts");
ok((await val("[data-testid=search]")) === "" && JSON.stringify(await read("[data-testid=pc-kept-chip]")) === JSON.stringify(["private"]), "a reload keeps the box cleared and the chip");
await click("[data-testid=pc-kept-chip]"); await sleep(400);
ok((await val("[data-testid=search]")) === "private" && JSON.stringify(await titles()) === JSON.stringify(narrowed), "a chip brings the query and its results back");

// ---- 4. Ctrl K keeps its own box, shown the moment it opens
const ctrlK = () => ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`);
await ctrlK(); await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
await setText("[data-testid=picker-q]", "x299 vrm thermals"); await sleep(REST);
const k2 = await kept("alice", "ctrl_k");
ok(k2 && k2.q === "x299 vrm thermals", `Ctrl K keeps its search on the server: ${JSON.stringify(k2)}`);
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(300);
await ctrlK(); await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
ok((await val("[data-testid=picker-q]")) === "x299 vrm thermals", "Ctrl K opened again shows the kept search at once");
ok(/Kept from last time for no locked document/.test(await ev(`document.querySelector('[data-testid=search-kept-line]')?.textContent`)), "and says what is kept (the canvas's line)");
await shot("ctrl-k-normal-last-query-kept");
await go("/podcasts"); await ctrlK(); await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
ok((await val("[data-testid=picker-q]")) === "x299 vrm thermals", "after a reload Ctrl K shows the same search");
await click("[data-testid=search-kept-x]"); await sleep(400);
ok((await val("[data-testid=picker-q]")) === "" && JSON.stringify(await read("[data-testid=search-kept-chip]")) === JSON.stringify(["x299 vrm thermals"]), "the x empties the Ctrl K box and offers the recent search as a chip");
ok(/^Cleared\./.test(await ev(`document.querySelector('[data-testid=search-kept-line]')?.textContent`)), "the cleared line is the canvas's");
await shot("ctrl-k-cleared-recent-searches");
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`); await sleep(300);

// ---- 5. nothing in the browser: a storage dump holds only workbench.theme
const dump = JSON.parse(await ev(`(async()=>JSON.stringify({local:Object.keys(localStorage),session:Object.keys(sessionStorage),cookie:document.cookie,idb:(await indexedDB.databases()).map(d=>d.name),localText:Object.keys(localStorage).map(k=>localStorage.getItem(k)).join('|')+Object.keys(sessionStorage).map(k=>sessionStorage.getItem(k)).join('|')}))()`));
ok(dump.local.every((k) => k === "workbench.theme") && dump.session.length === 0 && dump.cookie === "" && dump.idb.length === 0 && !/private|x299/.test(dump.localText), `a storage dump holds only workbench.theme ${JSON.stringify(dump)}`);

// ---- 6. another person on the page sees none of it
await setMode("bob"); await go("/podcasts");
ok((await val("[data-testid=search]")) === "" && (await read("[data-testid=pc-kept-chip]")).length === 0, "bob's Podcasts box is empty: no query, no chip");
await ctrlK(); await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
ok((await val("[data-testid=picker-q]")) === "" && !/x299/.test(await ev(`document.documentElement.outerHTML`)), "bob's Ctrl K box is empty and nothing of alice's search is in the page");
await ev(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
ok(Object.keys(await settings("bob")).length === 0, "nothing was written for bob");
await setMode("alice");

// ---- 7. a narrow screen: nothing inside main overflows, with a long unbroken query and its chip
await viewport(400, 800);
await go("/podcasts");
await setText("[data-testid=search]", "u".repeat(80)); await sleep(REST);
await overflow("Podcasts with an 80 character unbroken query");
await click("[data-testid=pc-kept-x]"); await sleep(400);
await overflow("Podcasts cleared, with the long chip");
await viewport(1440, 900);

// ---- 8. the door and the console
const writes = (await stub("/__log")).filter((r) => r.method === "PUT");
ok(writes.length > 0 && writes.every((r) => /^\/workbench\/settings\/ui\.kept_query\.[a-z_]+$/.test(r.url) && r.keyOk && r.status === 200), `every write was a kept-query key through the door (${writes.length}, all 200)`);
ok(!JSON.stringify(await stub("/__log")).match(/results|"count"/) , "no request carried results or a count");
ok(problems().length === 0, `no console errors or warnings (${problems().length})`);
console.log(fails ? `FAILED: ${fails}` : "ALL PASSED");
process.exit(fails ? 1 : 0);
