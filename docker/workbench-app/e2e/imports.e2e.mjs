// Headless-Chromium e2e for the Imports screen (rwr-imports), driven over CDP. Run by run-imports-e2e.ps1 inside an
// --internal lab network with the stub in imports.stub.mjs (which answers with the same fake of the real intake routes
// as the vitest suite). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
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
const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 60; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=imports]') && !document.querySelector('[data-testid=imp-loading]') && !!document.querySelector('[data-testid=avatar]')`)) break;
  }
  await sleep(200);
};
const waitFor = async (expr, ms = 8000) => { for (let t = 0; t < ms; t += 150) { if (await ev(expr)) return true; await sleep(150); } return false; };
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const clickText = (sel, text) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.includes(${JSON.stringify(text)})).click()`);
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
const axeBoth = async (label) => { for (const s of ["light", "dark"]) { await scheme(s); await axe(`${s} ${label}`); } await scheme("light"); };
const titles = () => ev(`JSON.stringify([...document.querySelectorAll('[data-testid=imp-title]')].map(e=>e.textContent))`).then(JSON.parse);
const txt = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent||''`);
const pickRow = (t) => clickText("[data-testid=imp-row]", t);
const SHOTS = process.env.SHOTS === "1";
const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); (await import("node:fs")).writeFileSync(`/shots/${name}.png`, Buffer.from(r.result.data, "base64")); };
const overflow = () => ev(`JSON.stringify({sw:document.querySelector('main').scrollWidth,cw:document.querySelector('main').clientWidth,doc:document.documentElement.scrollWidth,vw:innerWidth})`).then(JSON.parse);

// ---- 1. alice: the list, counts, filters
await scheme("light"); await setMode("alice"); await go("/imports");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Imports" && (await ev(`document.title`)).startsWith("Imports"), "the heading and the page title say Imports");
const t1 = await titles();
ok(t1.length === 5 && t1[0] === "https://alpha.example/chat-link" && t1[1] === "https://alpha.example/refused" && t1[4].startsWith("https://alpha.example/aaaa"), `alice's five imports, newest first: ${JSON.stringify(t1.map((x) => x.slice(0, 40)))}`);
const wk = JSON.parse(await ev(`JSON.stringify(Object.fromEntries(['came','landed','running','failed','cancelled'].map(k=>[k,document.querySelector('[data-testid=week-'+k+']')?.textContent])))`));
ok(JSON.stringify(wk) === JSON.stringify({ came: "4", landed: "1", running: "1", failed: "2", cancelled: "0" }), `This week counts the last seven days only: ${JSON.stringify(wk)}`);
const fc = JSON.parse(await ev(`JSON.stringify(Object.fromEntries(['all','run','fail','mine'].map(k=>[k,document.querySelector('[data-testid=filter-'+k+']').textContent.replace(/\\D+/g,'')])))`));
ok(JSON.stringify(fc) === JSON.stringify({ all: "5", run: "1", fail: "2", mine: "4" }), `filter counts: ${JSON.stringify(fc)}`);
await click("[data-testid=filter-fail]");
ok(JSON.stringify((await titles()).map((x) => x.slice(0, 30))) === JSON.stringify(["https://alpha.example/refused", "ALPHA-notes.pdf"]), "Needs a look lists the two failed ones");
await click("[data-testid=filter-mine]");
ok((await titles()).length === 4, "Private to me lists the four held adds (the shared import is out)");
await click("[data-testid=filter-all]");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));
const rq = reqs();
ok(rq.every((r) => r.url.startsWith(origin + "/")) && rq.filter((r) => /\/workbench\//.test(r.url)).every((r) => r.method === "GET"), `every request same-origin, every one so far a GET (${rq.length})`);
ok((await ev(`document.querySelectorAll('select, datalist, [role=listbox], [role=combobox], dialog, [role=dialog]').length`)) === 0, "no select, datalist, listbox or dialog on the screen");
await axeBoth("Imports list");

// ---- 2. a failed fetch: reason, Try again ONCE
await pickRow("refused");
ok(/The link could not be imported/.test(await txt("[data-testid=fc-what]")), "a failed fetch says what happened, in the app's own words (R4)");
ok(/Only me/.test(await txt("[data-testid=imp-details]")) && /alpha plan/.test(await txt("[data-testid=imp-details]")), "details name who sees it and where it landed");
await axeBoth("Imports details of a failed item");
await click("[data-testid=fc-retry]");
ok(await waitFor(`/Trying again/.test(document.querySelector('[data-testid=imp-note]').textContent)`), "Try again says it is trying again");
ok(await ev(`!document.querySelector('[data-testid=fc-retry]')`), "Try again is gone while it runs");
let lg = await stub("/__log");
ok(lg.filter((x) => /\/retry$/.test(x.url)).length === 1 && lg.filter((x) => /\/retry$/.test(x.url))[0].keyOk, "exactly one retry reached the server, with the door key");
await stub("/__set/alice/refused/failed?error=the%20page%20answered%20with%20an%20error", "POST");
ok(await waitFor(`!!document.querySelector('[data-testid=imp-no-retry]')`, 15000), "after the second failure (the page's own poll sees it) the screen says it was already tried twice");
ok(await ev(`!document.querySelector('[data-testid=fc-retry]')`) && /The link could not be imported/.test(await txt("[data-testid=fc-what]")), "Retry is not offered a third time and what happened is still shown");
lg = await stub("/__log");
ok(lg.filter((x) => /\/retry$/.test(x.url)).length === 1, "still exactly one retry request in total");
await axeBoth("Imports after the second failure");

// ---- 3. cancel a running one
await pickRow("chat-link");
ok(await ev(`!!document.querySelector('[data-testid=imp-cancel]')`), "a fetching item offers Cancel");
await click("[data-testid=imp-cancel]");
ok(await waitFor(`/Cancelled/.test(document.querySelector('[data-testid=imp-note]').textContent)`), "Cancel is confirmed on screen");
ok((await stub("/__log")).filter((x) => /\/cancel$/.test(x.url)).length === 1, "one cancel reached the server");

// ---- 4. One link into the chosen document, through the existing route
await click("[data-testid=imp-add-toggle]");
ok(await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`), "the form offers alice's two documents and her idea (not the trashed or others')");
ok(!(await ev(`document.body.innerText`)).match(/BRAVO/), "no one else's document or idea is offered");
await axeBoth("Imports add form");
await ev(`[...document.querySelectorAll('[data-testid=where-opt]')].find(o=>o.parentElement.textContent.includes('ALPHA plan')).click()`);
await ev(`document.querySelector('[data-testid=add-link]').focus()`);
await send("Input.insertText", { text: "https://alpha.example/brand-new" });
await click("[data-testid=add-submit]");
ok(await waitFor(`!document.querySelector('[data-testid=imp-form]')`), "the form closes once the link is accepted");
const post = (await stub("/__log")).filter((x) => x.method === "POST" && x.url === "/workbench/intake/add");
ok(post.length === 1 && JSON.stringify(post[0].keys.sort()) === JSON.stringify(["path", "url"]), `one POST /workbench/intake/add with only url and path: ${JSON.stringify(post.map((p) => p.keys))}`);
ok(await waitFor(`[...document.querySelectorAll('[data-testid=imp-title]')].some(e=>e.textContent==='https://alpha.example/brand-new')`), "the new link is in the list");
await pickRow("brand-new");
ok(/alpha plan/.test(await txt("[data-testid=imp-details]")) && /Waiting/.test(await txt("[data-testid=imp-details]")), "its details say it will land in the chosen document, and that it is waiting");
// a file, as a multipart form
await click("[data-testid=imp-add-toggle]");
await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`);
await ev(`[...document.querySelectorAll('[data-testid=where-opt]')].find(o=>o.parentElement.textContent.includes('ALPHA pantry idea')).click()`);
await click("[data-testid=mode-file]");
await ev(`(()=>{const i=document.querySelector('[data-testid=add-file]');const dt=new DataTransfer();dt.items.add(new File(['%PDF-1.7 ALPHA'],'ALPHA-upload.pdf',{type:'application/pdf'}));i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await click("[data-testid=add-submit]");
ok(await waitFor(`[...document.querySelectorAll('[data-testid=imp-title]')].some(e=>e.textContent==='ALPHA-upload.pdf')`), "a PDF added from the form is in the list");
const fpost = (await stub("/__log")).filter((x) => x.method === "POST" && x.url === "/workbench/intake/add").pop();
ok(JSON.stringify(fpost.keys.sort()) === JSON.stringify(["file", "refinery_id"]), `the file went as multipart with its file and the idea's refinery_id only: ${JSON.stringify(fpost.keys)}`);
// over the upload limit (500 MB; a file between 25 and 500 MB goes up in pieces) is refused on the page, before any request
await click("[data-testid=imp-add-toggle]");
await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`);
await ev(`[...document.querySelectorAll('[data-testid=where-opt]')].find(o=>o.parentElement.textContent.includes('ALPHA plan')).click()`);
await click("[data-testid=mode-file]");
const before = (await stub("/__log")).filter((x) => x.method === "POST").length;
await ev(`(()=>{const i=document.querySelector('[data-testid=add-file]');const dt=new DataTransfer();dt.items.add(new File(Array(63).fill(new Uint8Array(8 * 1024 * 1024)),'big.pdf',{type:'application/pdf'}));i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await click("[data-testid=add-submit]");
ok(/over 500 MB/.test(await txt("[data-testid=add-problem]")) && (await stub("/__log")).filter((x) => x.method === "POST").length === before, "a file over 500 MB (the upload session's own limit) is refused with a reason and nothing is sent");
{
  const ul = (await stub("/__log")).filter((x) => /\/contract\/uploads/.test(x.url));
  ok(ul.length >= 1 && ul.every((x) => x.method === "GET" && x.url === "/workbench/contract/uploads" && x.keyOk && x.keys.length === 0), "the screen's only upload-session request so far is GET /workbench/contract/uploads (its own list), no body, no start, no piece: " + ul.map((x) => x.method + " " + x.url).join(", "));
}
await axeBoth("Imports add form with a refusal");
await click("[data-testid=imp-add-toggle]");

// ---- 5. the connected inlets panel
await click("[data-testid=panel-inlets]");
ok(await waitFor(`document.querySelectorAll('[data-testid=inlet-row]').length===2`), "the inlets panel lists alice's two own connections");
ok(/Gmail/.test(await ev(`document.querySelectorAll('[data-testid=inlet-row]')[0].textContent`)) && /Vault/.test(await ev(`document.querySelectorAll('[data-testid=inlet-row]')[1].textContent`)), "kind and when, no mailbox id or owner");
ok(/Open WebUI chats: 1\./.test(await txt("[data-testid=inlets-origin]")) && !/can't be listed/.test(await txt("[data-testid=imp-inlets]")), "alice's own Open WebUI item is counted; nothing says the connections cannot be listed");
const il = (await stub("/__log")).filter((x) => /inlets/.test(x.url));
ok(il.length >= 1 && il.every((x) => x.method === "GET" && x.url === "/workbench/contract/inlets/connections" && x.keyOk && x.keys.length === 0), "the panel read only GET /workbench/contract/inlets/connections, no body, no person named");
await axeBoth("Imports connected inlets panel");
await click("[data-testid=panel-details]");

// ---- 6. nothing kept; no toast; no inline cache
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,toasts:document.querySelectorAll('[data-testid=toast]').length}))()`));
ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && keep.toasts === 0, `storage, cookies, caches, IndexedDB hold nothing beyond workbench.theme, and no toast is up: ${JSON.stringify(keep)}`);
ok(problems().length === 0, `no console problems through all of the above (${problems().length})`);

// ---- 7. two identities: bob after alice, same browser
await go("/imports");
ok(/alpha/i.test(await ev(`document.documentElement.outerHTML`)), "(alice's page does hold her ALPHA text: the next check is not vacuous)");
await setMode("bob"); await go("/imports");
const bt = await titles();
ok(JSON.stringify(bt) === JSON.stringify(["https://bravo.example/own"]), `bob sees only his own import: ${JSON.stringify(bt)}`);
const html = await ev(`document.documentElement.outerHTML + document.body.innerText`);
ok(!/ALPHA|alpha\.example|alice|the file could not be read|the page answered/i.test(html), "bob's page source holds no ALPHA, no alpha.example, no 'alice', none of her reasons");
const bw = JSON.parse(await ev(`JSON.stringify(Object.fromEntries(['came','failed'].map(k=>[k,document.querySelector('[data-testid=week-'+k+']').textContent])))`));
ok(bw.came === "1" && bw.failed === "0", `bob's counts are his own: ${JSON.stringify(bw)}`);
ok((await ev(`document.querySelector('[data-testid=filter-all]').textContent`)).replace(/\D/g, "") === "1" && (await ev(`document.querySelector('[data-testid=filter-mine]').textContent`)).replace(/\D/g, "") === "1", "bob's filter totals are his own");
await click("[data-testid=imp-add-toggle]");
await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===2`);
ok(!/ALPHA|alpha/i.test(await ev(`document.documentElement.outerHTML`)), "bob's add form offers none of alice's documents or ideas");
await click("[data-testid=panel-inlets]");
ok(await waitFor(`document.querySelectorAll('[data-testid=inlet-row]').length===1`) && !/Vault/.test(await ev(`document.body.innerText`)) && /Open WebUI chats: 0\./.test(await txt("[data-testid=inlets-origin]")), "bob's inlets panel lists his one connection and counts none of alice's");
await axeBoth("Imports as bob");
// bob asks for alice's job by id: the same 404 as a missing one (the stub's fake is the server's logic)
const aid = await ev(`fetch('/workbench/intake/jobs?kinds=import,add').then(r=>r.json()).then(j=>j.jobs.length)`);
ok(aid === 1, "the jobs read for bob holds exactly one job");

// ---- 7a. live switch: alice has a message and an open form, the identity changes, the shell's whoami refresh shows bob
await setMode("alice"); await go("/imports");
await pickRow("held-article");
await click("[data-testid=imp-add-toggle]");
await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`);
await ev(`document.querySelector('[data-testid=add-link]').focus()`);
await send("Input.insertText", { text: "https://alpha.example/half-typed" });
await setMode("bob");
let sw = false;
for (let i = 0; i < 80 && !sw; i++) { await sleep(500); sw = await ev(`/Bob/.test(document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')||'')`); }
ok(sw, "live switch: the top bar now says bob (the shell's refresh)");
await waitFor(`!document.querySelector('[data-testid=imp-loading]') && document.querySelectorAll('[data-testid=imp-title]').length===1`, 10000);
const live = await ev(`document.documentElement.outerHTML + document.body.innerText`);
ok(!/ALPHA|alpha\.example|half-typed|alice/i.test(live) && !(await ev(`!!document.querySelector('[data-testid=imp-form]')`)), "live switch: alice's list, open form, half-typed link and details are gone; bob's own list is shown");
ok(await ev(`document.querySelectorAll('[data-testid=toast], dialog, [role=dialog]').length===0 && document.querySelector('[data-testid=imp-note]').textContent===''`), "live switch: no toast, dialog or message survives");
await scheme("dark"); await axe("dark Imports after a live switch"); await scheme("light");
await setMode("alice");

// ---- 8. keyboard
await go("/imports");
await ev(`document.activeElement.blur()`);
const stops = [];
for (let i = 0; i < 60; i++) {
  await key("Tab", "Tab", 9);
  stops.push(JSON.parse(await ev(`(()=>{const e=document.activeElement;const cs=getComputedStyle(e);return JSON.stringify({t:e.dataset.testid||e.textContent.trim().slice(0,24),inMain:!!e.closest('main'),ow:parseFloat(cs.outlineWidth),os:cs.outlineStyle,fv:e.matches(':focus-visible')})})()`)));
}
const main = stops.filter((s) => s.inMain);
for (const need of ["imp-add-toggle", "filter-all", "filter-run", "filter-fail", "filter-mine", "imp-row", "panel-details", "panel-inlets", "panel-insights"]) ok(main.some((s) => s.t === need), `Tab reaches ${need}`);
ok(main.every((s) => s.fv && s.os !== "none" && s.ow >= 2), `all ${main.length} Tab stops on the screen show a focus ring of at least 2px`);
await ev(`[...document.querySelectorAll('[data-testid=imp-row]')].find(r=>r.textContent.includes('refused')).focus()`);
await key("Enter", "Enter", 13);
ok(await waitFor(`document.querySelector('[data-testid=imp-details] h2')?.textContent==='${"https://alpha.example/refused"}'`), "Enter on a focused row opens its details");
// the form by keyboard: toggle, radio choice by arrow keys, the link typed, Enter submits
await ev(`document.querySelector('[data-testid=imp-add-toggle]').focus()`);
await key("Enter", "Enter", 13);
ok(await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`), "Enter on '+ Add a link or file' opens the form");
await ev(`document.querySelector('[data-testid=where-opt]').focus()`);
await key("ArrowDown", "ArrowDown", 40);
ok(await ev(`document.querySelectorAll('[data-testid=where-opt]')[1].checked`), "the arrow keys choose a landing (the radio group is one tab stop)");
await ev(`document.querySelector('[data-testid=add-link]').focus()`);
await send("Input.insertText", { text: "notalink" });
await key("Enter", "Enter", 13);
ok(await waitFor(`/http or https/.test(document.querySelector('[data-testid=add-problem]').textContent)`), "Enter in the link box submits the form (a bad link is refused with a reason)");
ok(await ev(`document.querySelector('[data-testid=add-problem]').getAttribute('role')==='alert'`), "the refusal is announced (role=alert)");
await click("[data-testid=imp-add-toggle]");

// ---- 9. narrow screens: no inner overflow pushing main wider (alice has a very long unbroken address)
for (const [w, h] of [[800, 900], [400, 800]]) {
  await viewport(w, h); await go("/imports");
  await clickText("[data-testid=imp-row]", "unbroken");
  const o = await overflow();
  ok(o.sw <= o.cw && o.doc <= o.vw, `at ${w}px wide with a 250-character address in the list and the details: no horizontal scroll (main ${o.sw}/${o.cw}, page ${o.doc}/${o.vw})`);
  await axe(`light Imports at ${w}px`);
  await scheme("dark"); await axe(`dark Imports at ${w}px`); await scheme("light");
  await click("[data-testid=imp-add-toggle]"); await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`);
  const o2 = await overflow();
  ok(o2.sw <= o2.cw, `at ${w}px wide the add form does not overflow (${o2.sw}/${o2.cw})`);
  await click("[data-testid=imp-add-toggle]");
}
await viewport(1440, 900);

// ---- 9b. rwr-imports-fid: the canvas (v95): panels beside the list, Only me by default, a failed import as an R4 card, See the N items, Insights
await go("/imports");
{
  const geo = JSON.parse(await ev(`JSON.stringify((()=>{const r=(t)=>document.querySelector('[data-testid='+t+']').getBoundingClientRect();const l=r('imp-layout').children?null:null;const lay=document.querySelector('[data-testid=imp-layout]');const a=lay.children[0].getBoundingClientRect(),b=document.querySelector('[data-testid=imp-side]').getBoundingClientRect(),row=r('imp-row'),tog=r('imp-add-toggle'),flt=r('filter-all');return {listR:a.right,sideL:b.left,sideT:b.top,listT:a.top,rowB:row.bottom,tog:tog.top,flt:flt.top,rowT:row.top,sideW:b.width,vw:innerWidth}})())`));
  ok(geo.sideL >= geo.listR - 1 && Math.abs(geo.sideT - geo.listT) < 4, `R1: the panels column sits beside the list column at 1440 px, top-aligned (list right ${Math.round(geo.listR)}, panels left ${Math.round(geo.sideL)}, tops ${Math.round(geo.listT)}/${Math.round(geo.sideT)})`);
  ok(geo.tog < geo.flt && geo.flt < geo.rowT, `R1: Add, then the filters, then the list rows, top to bottom (${Math.round(geo.tog)} < ${Math.round(geo.flt)} < ${Math.round(geo.rowT)})`);
  ok((await ev(`document.querySelector('[data-testid=panel-insights]').getAttribute('aria-pressed')`)) === "true" && /No suggestions yet/.test(await txt("[data-testid=imp-insights]")), "the right panel opens on Insights for your inlets, with an empty state (no suggestion source yet)");
  ok(await waitFor(`!!document.querySelector('[data-testid=insights-muted]')`) && /Turn on attention tracking in Settings/.test(await txt("[data-testid=insights-muted]")), "attention tracking off: Reading vs inlets is one muted line linking to Settings");
  ok((await ev(`document.querySelector('[data-testid=insights-muted] a').getAttribute('href')`)) === "/settings?pane=user-attention-tracking&from=imports", "... and the link goes to the attention setting");
  await shot("imports-normal-default");
  await axeBoth("Imports Insights panel (default)");
}
{
  await click("[data-testid=panel-inlets]"); await waitFor(`document.querySelectorAll('[data-testid=inlet-row]').length===2`);
  ok(/Connected/.test(await txt("[data-testid=inlet-status]")) && (await ev(`[...document.querySelectorAll('[data-testid=inlet-manage]')].every(a=>a.textContent==='Manage in Settings'&&a.getAttribute('href')==='/settings')`)) && !/\b(Pause|Resume)\b/.test(await txt("[data-testid=inlets-list]")) && (await ev(`document.querySelectorAll('[data-testid=imp-inlets] button').length`)) === 0, "Inlets panel: status, Manage in Settings, and no Pause or Resume button");
  await shot("imports-inlets-panel");
}
{
  await pickRow("refused");
  ok(await ev(`!!document.querySelector('[data-testid=imp-failure]')`) && /Can you fix it\? Yes/.test(await txt("[data-testid=fc-fixable]")) && (await ev(`document.querySelector('[data-testid=fc-fixes] a').getAttribute('href')`)) === "/imports?add=1", "R4: a failed import: what happened, can you fix it, a link to add it again");
  const fcw = await ev(`document.querySelector('[data-testid=imp-failure] [data-testid=fc-retry]') ? 'retry' : 'none'`);
  ok(fcw === "retry" || (await ev(`!!document.querySelector('[data-testid=imp-no-retry]')`)), "R4: Retry is there (or the screen says it was already tried twice)");
  await clickText("[data-testid=imp-failure] button", "Show details");
  ok(/stopped before anything was changed/.test(await txt("[data-testid=fc-details]")) && !/the page answered with an error/.test(await txt("[data-testid=imp-failure]")), "R4: Show details shows only the fixed lines, never the service's sentence");
  await shot("imports-details-failed");
  await axeBoth("Imports failed card with details");
  await pickRow("held-article");
  const see = JSON.parse(await ev(`JSON.stringify({t:document.querySelector('[data-testid=imp-see-link]').textContent,h:document.querySelector('[data-testid=imp-see-link]').getAttribute('href')})`));
  ok(see.t === "See the 1 item this import added" && /^\/library\?import=[0-9a-f-]{36}$/.test(see.h), `Details of a landed import: "${see.t}" -> ${see.h.slice(0, 20)}...`);
  await shot("imports-details-landed");
  await click("[data-testid=imp-see-link]");
  ok(await waitFor(`!!document.querySelector('[data-testid=import-chip]')`) && (await ev(`document.querySelector('[data-testid=import-back]').getAttribute('href')`)) === "/imports" && !/alpha|held-article/i.test(await txt("[data-testid=import-chip-bar]")), "'See the N items' opens Discover with the import chip and Back to Imports (no title in the chip)");
  await go("/imports");
}
{
  await click("[data-testid=imp-add-toggle]");
  await waitFor(`!!document.querySelector('[data-testid=who-me]')`);
  ok((await ev(`document.querySelector('[data-testid=who-me]').getAttribute('aria-pressed')`)) === "true" && /Held private to you/.test(await txt("[data-testid=imp-who]")) && !(await ev(`!!document.querySelector('[data-testid=who-gate]')`)), "Add an import: Who sees it opens on Only me");
  await shot("imports-add-an-import");
  await click("[data-testid=who-all]");
  ok(/same admission gate as research before anyone else can see it/.test(await txt("[data-testid=who-gate]")), "ticking Everyone shows the admission-gate line");
  await axeBoth("Imports add form with Everyone");
  await click("[data-testid=who-me]");
  await click("[data-testid=mode-links]");
  await ev(`document.querySelector('[data-testid=add-paste]').focus()`);
  await send("Input.insertText", { text: "https://alpha.example/m1\nnot a link\nhttps://alpha.example/m2" });
  ok(/3 lines: 2 to import, 1 that is not a web link/.test(await txt("[data-testid=paste-summary]")), "Many links: each line is checked as you paste");
  await click("[data-testid=add-submit]");
  ok(await waitFor(`/Added 2 of 3/.test(document.querySelector('[data-testid=imp-note]').textContent)`), "Many links: two made, one left out, said in the note");
  const bp = (await stub("/__log")).filter((x) => x.method === "POST" && x.url === "/workbench/intake/batch").pop();
  ok(bp && JSON.stringify(bp.keys.sort()) === JSON.stringify(["text", "who_sees"]) && bp.keyOk, "the batch POST carried only text and who_sees, with the door key");
  ok(await waitFor(`[...document.querySelectorAll('[data-testid=imp-row]')].some(r=>r.textContent.includes('alpha.example/m1')&&/Only me/.test(r.textContent))`), "the batch's jobs are in the list as Only me");
}
for (const [w, h] of [[1100, 900], [400, 800]]) {
  await viewport(w, h); await go("/imports");
  const o = await overflow();
  const inner = await ev(`JSON.stringify([...document.querySelectorAll('main *')].filter(e=>{const c=getComputedStyle(e);return e.scrollWidth>e.clientWidth+1&&!/(auto|scroll|hidden)/.test(c.overflowX)&&e.clientWidth>0&&e.tagName!=='INPUT'&&getComputedStyle(e).display!=='inline'}).slice(0,5).map(e=>e.tagName+'.'+e.className))`);
  ok(o.sw <= o.cw && o.doc <= o.vw && inner === "[]", `at ${w}px the whole screen (panels included) fits: main ${o.sw}/${o.cw}, inner overflow ${inner}`);
  await click("[data-testid=panel-details]"); await clickText("[data-testid=imp-row]", "refused");
  const o3 = await overflow();
  ok(o3.sw <= o3.cw, `at ${w}px a failed import's card fits (${o3.sw}/${o3.cw})`);
  if (w === 400) await shot("imports-400px");
}
await viewport(1440, 900);

// ---- 9c. rwr-import-joinup: what an import turned into and what it connected to (Details panel), per person
await setMode("alice");
await go("/imports");
await pickRow("held-article");
ok(await waitFor(`!!document.querySelector('[data-testid=imp-outcome]')`), "a finished job's Details panel shows what it turned into");
ok((await txt("[data-testid=fig-passages]")) === "5" && (await txt("[data-testid=fig-duplicates]")) === "1", "the passages and the other copies are the server's counts (5 and 1)");
ok((await txt("[data-testid=fig-claims]")) === "–" && (await txt("[data-testid=fig-topics]")) === "–" && (await txt("[data-testid=fig-matched]")) === "–", "figures the pipeline does not write are a dash, never a zero");
ok(/Speaks to a gap in your document: how the ALPHA pump seal is replaced/.test(await txt("[data-testid=imp-gaps]")), "what it connected to: the gap of the target document it speaks to");
ok(/Your private item: ALPHA field notes/.test(await txt("[data-testid=imp-conn-sources]")), "... and the person's own private item");
ok(/Held in your idea/.test(await txt("[data-testid=imp-outcome-note]")), "the held note says what a held add is");
await shot("imports-outcome-held");
await axeBoth("Imports outcome card (held add)");
await pickRow("unbroken-address");
ok(await waitFor(`!!document.querySelector('[data-testid=imp-outcome-failed]')`), "a read that fails is a sentence on the card");
{
  const t = await txt("[data-testid=imp-outcome-failed]");
  ok(t === "What this import turned into could not be read just now. Try again in a moment." && !/internal|500|error/i.test(t), `the failed read is the fixed sentence, never the server's words (${t})`);
  ok(!(await ev(`!!document.querySelector('[data-testid=imp-figs]')`)), "no figure is drawn for a failed read (no zero)");
}
{
  const aliceJob = await ev(`fetch('/workbench/intake/jobs?kinds=import,add').then(r=>r.json()).then(j=>j.jobs.find(x=>x.detail.url&&x.detail.url.includes('held-article')).id)`);
  await setMode("bob");
  const miss = await ev(`fetch('/workbench/intake/outcomes/jobs/00000000-0000-4000-8000-00000000beef').then(async r=>JSON.stringify([r.status, await r.text()]))`);
  const theirs = await ev(`fetch('/workbench/intake/outcomes/jobs/${aliceJob}').then(async r=>JSON.stringify([r.status, await r.text()]))`);
  ok(theirs === miss && JSON.parse(theirs)[0] === 404 && !/ALPHA/.test(theirs), `bob asking for alice's outcome gets the missing row's answer (${theirs})`);
  await go("/imports");
  await pickRow("bravo.example/own");
  ok(await waitFor(`!!document.querySelector('[data-testid=imp-outcome]')`) && (await txt("[data-testid=fig-passages]")) === "2" && !/ALPHA/.test(await ev(`document.body.innerText`)), "bob's own outcome shows his figures and nothing of alice's");
  await setMode("alice");
}

// ---- 10. an explicit theme choice, the end state
await ev(`localStorage.setItem('workbench.theme','dark')`); await go("/imports"); await axe("explicit dark choice on Imports");
await ev(`localStorage.removeItem('workbench.theme')`);
const after = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(after.ls === 0 && after.ss === 0 && after.ck === "" && after.caches === 0 && after.idb === 0, `at the end: storage, cookies, caches, IndexedDB hold nothing: ${JSON.stringify(after)}`);
await go("/imports");
const fromCache = events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker));
ok(fromCache.length === 0, "no /workbench/ read was answered from the browser's cache");
const planted = (await stub("/__log")).filter((x) => /\/workbench\/(contract\/search|sources|library)/.test(x.url));
ok(planted.length === 0, "the screen never touched a shared surface (shared search, library): the log holds no such request");

// ---- 11. rw-upload-sessions-imports: a 26 MB file goes up in pieces, in the real browser (last: it adds a job). The lab serves the app over plain
// http, which is not a secure context (no crypto.subtle): the bundled SHA-256 makes the digest, and the row never says "the connection dropped".
await go("/imports");
await click("[data-testid=imp-add-toggle]");
await waitFor(`document.querySelectorAll('[data-testid=where-opt]').length===3`);
await ev(`[...document.querySelectorAll('[data-testid=where-opt]')].find(o=>o.parentElement.textContent.includes('ALPHA plan')).click()`);
await click("[data-testid=mode-file]");
const secure = await ev(`window.isSecureContext`);
await ev(`(()=>{const a=new Uint8Array(26*1024*1024);a.set(new TextEncoder().encode('%PDF-1.7 '));const i=document.querySelector('[data-testid=add-file]');const dt=new DataTransfer();dt.items.add(new File([a],'ALPHA-big.pdf',{type:'application/pdf'}));i.files=dt.files;i.dispatchEvent(new Event('change',{bubbles:true}));})()`);
await click("[data-testid=add-submit]");
ok(await waitFor(`[...document.querySelectorAll('[data-testid=imp-title]')].some(e=>e.textContent==='ALPHA-big.pdf')`, 60000), `a 26 MB file (secure context: ${secure}) ends as ONE job in the list`);
ok(!/connection dropped|Not uploaded|paused/.test(await ev(`document.body.innerText`)) && (await ev(`document.querySelectorAll('[data-testid=imp-upload]').length`)) === 0, "the strip says nothing about a drop or a failure and holds no row once it is done");
{
  const L = (await stub("/__log")).filter((x) => /\/contract\/uploads/.test(x.url));
  const offs = L.filter((x) => x.method === "PUT").map((x) => Number(new URL(x.url, "http://x").searchParams.get("offset")) / 1048576);
  ok(JSON.stringify(offs) === JSON.stringify([0, 8, 16, 24]), `the pieces went once each, in order: ${JSON.stringify(offs)}`);
  ok(L.filter((x) => x.method === "POST" && x.url === "/workbench/contract/uploads").length === 1 && L.filter((x) => x.method === "POST" && /\/finish$/.test(x.url)).length === 1, "one start and one finish");
  ok((await stub("/__log")).filter((x) => x.method === "POST" && x.url === "/workbench/intake/add" && x.keys.includes("file") && x.keys.length === 2).length === 1, "the earlier small file is the only multipart add: the big one made no multipart request");
}

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
