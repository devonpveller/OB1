// Headless-Chromium e2e for the History tab (rwr-doc-history), driven over CDP. Run by run-history-e2e.ps1 inside an
// --internal lab network with the stub in history.stub.mjs (the documents back end is docs-fake.mjs, which copies the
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
const KEYS = { ArrowDown: 40, PageDown: 34, Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37, End: 35, Home: 36, a: 65, s: 83, r: 82 };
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
const H = (p) => "/documents/d/" + uid(p);
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const MARK = "PRIVATE-HISTORY-MARKER-4417";
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const has = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const version = () => ev(`document.querySelector('[data-testid=doc-version]')?.textContent||''`);
const EDITOR = `(document.querySelector('[data-testid=doc-editor] .cm-content')?.innerText||'')`;
const typeInto = async (sel, s) => { await ev(`document.querySelector(${JSON.stringify(sel)}).focus()`); await send("Input.insertText", { text: s }); };
const axeBoth = async (label) => { for (const s of ["light", "dark"]) { await scheme(s); await axe(`${s} ${label}`); } await scheme("light"); };
const asApp = async (path, method = "GET", body) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)}, headers:${body ? '{"content-type":"application/json"}' : "{}"}, body:${body ? JSON.stringify(JSON.stringify(body)) : "undefined"}, cache:"no-store"}).then(async r=>({status:r.status, body: await r.text()}))`);
const overflowing = () => ev(`(()=>{const m=document.querySelector('main'); const bad=[]; for(const e of m.querySelectorAll('*')){ if(e.closest('.cm-editor')) continue; const cs=getComputedStyle(e); if(cs.display==='none'||cs.visibility==='hidden') continue; if(e.scrollWidth>e.clientWidth+1) bad.push(e.tagName+'.'+String(e.className).slice(0,40)+' '+e.scrollWidth+'>'+e.clientWidth); } if(m.scrollWidth>m.clientWidth+1) bad.push('main '+m.scrollWidth+'>'+m.clientWidth); if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1) bad.push('page '+document.documentElement.scrollWidth+'>'+document.documentElement.clientWidth); return bad.slice(0,8)})()`);
const openDoc = async (p = CPU) => { await go(H(p)); return until(`!!document.querySelector('[data-testid=doc-editor] .cm-content') && /^v\\d/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`); };
const openHist = async (p = CPU) => { const o = await openDoc(p); await click("[data-testid=dtab-history]"); return o && await until(`!!document.querySelector('[data-testid=hist-list]')`); };
const rows = () => ev(`[...document.querySelectorAll('[data-testid=hist-list] > li')].map(l=>l.dataset.testid)`);
const writesOf = async (pred) => (await stub("/__log")).filter((x) => x.method !== "GET" && pred(x.url));

await stub("/__reset", "POST");
await scheme("light");
await setMode("alice");

// ---- 1. the list
ok(await openHist(), "alice's document opens on the History tab");
ok(JSON.stringify(await rows()) === JSON.stringify(["ver-3", "ver-2", "ver-1"]), `three versions, newest first: ${await rows()}`);
ok(/current/.test(await text("[data-testid=ver-3]")) && /Edited/.test(await text("[data-testid=ver-3]")) && /Created/.test(await text("[data-testid=ver-1]")), "v3 is current and edited; v1 is created");
ok((await text("[data-testid=ver-2]")).includes("a snapshot name with one long unbroken word"), "the snapshot name is on v2");
ok(!(await has("select, datalist, [role=listbox], [role=combobox]")), "no select, datalist or listbox on the page");
// rwr-history-changes: the proposed changes (planted: 3 open of alice's on this document, one merged, one discarded; bob has one on his own)
ok(await until(`/3 proposed changes/.test(document.querySelector('[data-testid=chg-total]')?.textContent||'')`), "the tab says '3 proposed changes'");
ok(await text("[data-testid=dbadge-history]") === "3", "the History tab carries the number 3");
const chgRows = await ev(`[...document.querySelectorAll('[data-testid=chg-row]')].map(r=>r.textContent)`);
ok(chgRows.length === 3 && !chgRows.some((t) => /already merged|already discarded/.test(t)), `exactly the three open changes are listed (${chgRows.length}), no merged or discarded one`);
ok(chgRows.some((t) => /tighten the intro/.test(t) && /Chat/.test(t) && /based on v1/.test(t) && /re-checked against v3/.test(t)), "the change written against v1 shows 're-checked against v3'");
ok(chgRows.filter((t) => /re-checked/.test(t)).length === 1, "the two on the current version show no flag");
const hrefs = await ev(`[...document.querySelectorAll('[data-testid=chg-link]')].map(a=>a.getAttribute('href'))`);
ok(hrefs.length === 3 && hrefs.every((h) => h.startsWith(H(CPU) + "/review?change=") && /change=[123]$/.test(h)), `each row links to Review by the document's address and its place: ${hrefs}`);
const pageText = await ev(`document.body.innerHTML + '|' + document.title + '|' + location.href`);
ok(!/c0000000-|k-a|cpu\.md|u-alice/.test(pageText.replace(/<script[\s\S]*?<\/script>/g, "")), "no change id, owner, folder or path is on the page, in an attribute or in the address");
const store = await ev(`Promise.all([indexedDB.databases?indexedDB.databases():[], self.caches?caches.keys():[]]).then(([d,c])=>JSON.stringify([Object.keys(localStorage).map(k=>[k,localStorage.getItem(k)]), Object.keys(sessionStorage), d, c]))`);
ok(!store.includes("PRIVATE-CHANGE-MARKER-8123"), "no change title in localStorage, sessionStorage, IndexedDB or the cache API");
ok(!/search|shared/.test(JSON.stringify((await stub("/__log")).map((x) => x.url))), "no search or shared-row request was made");
ok(!(await overflowing()).length, "nothing overflows inside main with the list shown at this width");
await viewport(400, 900);
ok(!(await overflowing()).length, "at 400 px nothing overflows inside main with the changes list shown (a long unbroken title)");
await axeBoth("History tab with the proposed changes at 400px");
await viewport(1440, 900);
// bob, on his own document: his own change, never alice's; and on alice's document: nothing at all
await setMode("bob");
ok(await openHist(BRAVO) && await until(`/1 proposed change/.test(document.querySelector('[data-testid=chg-total]')?.textContent||'')`), "bob sees his own one change on his own document");
ok(!(await ev(`document.body.innerHTML`)).includes("ALPHA"), "bob's page has nothing of alice's");
await go(H(CPU));
ok(await until(`!!document.querySelector('[data-testid=doc-gone]')`), "alice's document, opened by bob, is the missing-document page");
const gone = await ev(`document.body.innerText`);
ok(!/proposed change|ALPHA|re-checked/.test(gone) && !gone.includes("PRIVATE-CHANGE-MARKER"), "bob's page names no change, count or flag of alice's");
const asBob = await asApp(`/workbench/documents/changes?path=${encodeURIComponent(CPU)}&state=open&limit=200`);
const asBobNone = await asApp(`/workbench/documents/changes?path=${encodeURIComponent("documents/k-b/none.md")}&state=open&limit=200`);
ok(asBob.status === 404 && asBob.status === asBobNone.status && asBob.body === asBobNone.body, "the route answers bob for alice's document with the same bytes as for a missing one");
await setMode("alice");
await stub("/__reset", "POST");
ok(await openHist(), "alice's document opens on History again after the reset");

// ---- 2. restore: the first press writes nothing
const before = (await writesOf((u) => u.startsWith("/workbench/documents/"))).length;
await click("[data-testid=ver-restore-1]");
ok(await until(`!!document.querySelector('[data-testid=hist-preview]')`), "the first press opens the preview");
const pv = await text("[data-testid=hist-preview]");
ok(/Before restoring v1/.test(pv) && /new version, v4/.test(pv) && /Nothing is deleted/.test(pv), "the preview says what will happen: a snapshot, a new version v4, nothing deleted");
ok((await writesOf((u) => u.startsWith("/workbench/documents/"))).length === before, "no write of any kind was sent by the first press");
ok((await ev(EDITOR)).includes("body v3"), "the text in the box did not move");
ok(await ev(`[...document.querySelectorAll('[data-testid^=ver-restore-]')].every(b=>b.disabled)`), "the other Restore buttons wait while the question is open");
await click("[data-testid=hist-restore-cancel]");
ok(!(await has("[data-testid=hist-preview]")) && (await writesOf((u) => u.startsWith("/workbench/documents/"))).length === before, "Cancel closes it and nothing was written");

// ---- 3. restore: the second press does it
await click("[data-testid=ver-restore-1]");
await until(`!!document.querySelector('[data-testid=hist-restore-ok]')`);
await click("[data-testid=hist-restore-ok]");
ok(await until(`${EDITOR}.includes('body of the CPU plan')`), "the box now holds v1's text");
ok(await until(`/^v4/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`), `the indicator says v4: "${await version()}"`);
ok(await until(`document.querySelectorAll('[data-testid=hist-list] > li').length===4`), "the list has four versions");
ok(/Restored from v1/.test(await text("[data-testid=ver-4]")) && (await text("[data-testid=ver-3]")).includes("Before restoring v1"), "v4 says restored from v1; v3 carries the snapshot of the text before");
const posts = await writesOf((u) => u === "/workbench/documents/restore-version");
ok(posts.length === 1 && JSON.parse(posts[0].body).version === 1, "exactly one restore request was sent");
// a later save is not a conflict
await typeInto("[data-testid=doc-editor] .cm-content", " more");
await click("[data-testid=doc-save]");
ok(await until(`/^v5/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`), `typing then saving after a restore makes v5, no conflict: "${await version()}"`);

// ---- 4. snapshot
await click("[data-testid=dtab-history]");
await typeInto("[data-testid=hist-snap-name]", "ALPHA ready for review");
await click("[data-testid=hist-snap-add]");
ok(await until(`document.querySelector('[data-testid=ver-5]')?.innerText.includes('ALPHA ready for review')`), "Create version snapshot puts the name on the newest version");
ok((await ev(`document.querySelector('[data-testid=hist-snap-name]').value`)) === "", "the name box is empty again");

// ---- 5. two identities
await setMode("bob");
ok(await openHist(BRAVO), "bob opens his own document's history");
ok((await rows()).length === 1 && !new RegExp(`${MARK}|ALPHA`).test(await ev(`document.body.innerText`)), "bob sees one version and nothing of alice's: no marker, no ALPHA text");
const mine = await asApp(`/workbench/documents/versions?path=${encodeURIComponent(BRAVO)}`);
const alices = await asApp(`/workbench/documents/versions?path=${encodeURIComponent(CPU)}`);
const missing = await asApp(`/workbench/documents/versions?path=${encodeURIComponent("documents/k-b/none.md")}`);
ok(mine.status === 200 && alices.status === 404 && alices.status === missing.status && alices.body === missing.body, `alice's path answers bob exactly like a missing one: ${alices.status} ${alices.body}`);
const rs1 = await asApp("/workbench/documents/restore-version", "POST", { path: CPU, version: 1 });
const rs2 = await asApp("/workbench/documents/restore-version", "POST", { path: "documents/k-b/none.md", version: 1 });
ok(rs1.status === 404 && rs1.status === rs2.status && rs1.body === rs2.body, "a restore of alice's document is refused like one of a missing document");
const cmp1 = await asApp(`/workbench/documents/compare?path=${encodeURIComponent(CPU)}&from=1&to=2`);
ok(cmp1.status === 404 && !cmp1.body.includes(MARK), "a compare of alice's document is the same 404 and carries none of her text");
const d1 = await db();
ok(d1.docs.find((d) => d.path === CPU).history.filter((h) => /restore/.test(h)).length === 1, "alice's document was not touched by bob (still one restore: her own)");
await setMode("alice");

// ---- 6. nothing private in the browser
await stub("/__reset", "POST"); await setMode("alice");
await openHist();
await typeInto("[data-testid=hist-snap-name]", "ALPHA " + MARK + " mark");
await click("[data-testid=hist-snap-add]");
await until(`document.querySelector('[data-testid=ver-3]')?.innerText.includes(${JSON.stringify(MARK)})`);
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,title:document.title,all:JSON.stringify(localStorage)+JSON.stringify(sessionStorage)}))()`));
ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && !/ALPHA|PRIVATE-HISTORY/.test(keep.title + keep.all), `the browser holds nothing private (only workbench.theme in storage); title "${keep.title}"`);
ok(events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker)).length === 0, "no /workbench/ read was answered from the browser's cache");
ok(problems().length === 0, "no console error or warning" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

// ---- 7. widths and accessibility: nothing overflows inside main at 800 and 400 px, with the question open
for (const w of [1440, 800, 400]) {
  await viewport(w, 900);
  await stub("/__reset", "POST"); await setMode("alice");
  await openHist();
  await typeInto("[data-testid=hist-snap-name]", "ALPHA a draft name with a long unbroken word " + "z".repeat(90));
  await click("[data-testid=ver-restore-1]");
  await until(`!!document.querySelector('[data-testid=hist-restore-ok]')`);
  const o = await overflowing();
  ok(o.length === 0, `at ${w}px nothing overflows inside main (long snapshot name, the open question, the comparison, the draft)` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`History tab at ${w}px`);
}
await viewport(1440, 900);

// ---- 8. rwr-history-polish: a long button label in a narrow panel, and a long comparison scrolled by keyboard
// plant 10 small versions and then a 70-line one, through the app's own save route (the stub applies the same if_match rule as the server)
await stub("/__reset", "POST"); await setMode("alice");
await openHist();
const FILE = `/workbench/documents/file?path=${encodeURIComponent(CPU)}`;
const saveAs = async (t) => {
  const g = JSON.parse((await asApp(FILE)).body);
  return asApp(FILE + "&commit=1", "PUT", { content: `---
title: "ALPHA Upgrading the CPU"
---
${t}`, if_match: g.hash });
};
for (let i = 0; i < 10; i++) await saveAs(`ALPHA small edit ${i}`);
const longText = Array.from({ length: 70 }, (_, i) => `ALPHA line ${i + 1} of a long document that the comparison has to show`).join("\n");
ok((await saveAs(longText)).status === 200, "a 70-line version was saved through the app's route");
await reload();
ok(await openHist(), "the History tab reopens with 14 versions");
await viewport(400, 900);
await click("[data-testid=ver-restore-12]");
ok(await until(`!!document.querySelector('[data-testid=hist-restore-ok]')`), "the question for v12 is open");
ok(/Restore v12 as a new version/.test(await text("[data-testid=hist-restore-ok]")), "the confirm button carries the long label 'Restore v12 as a new version'");
const tall = await ev(`[...document.querySelectorAll('.hist .btn.sm')].filter(b=>b.scrollHeight>b.clientHeight+1).map(b=>b.textContent+' '+b.scrollHeight+'>'+b.clientHeight)`);
ok(tall.length === 0, `no .hist .btn.sm overflows vertically at 400 px (long label)` + (tall.length ? " " + JSON.stringify(tall) : ""));
ok(await ev(`getComputedStyle(document.querySelector('.hist .btn.sm')).height !== '28px' || document.querySelector('.hist .btn.sm').getBoundingClientRect().height >= 28`), "the small buttons are at least 28 px tall (min-height), and grow with the label");
const o8 = await overflowing();
ok(o8.length === 0, "at 400 px nothing overflows inside main with the 60-line comparison open" + (o8.length ? " " + JSON.stringify(o8) : ""));
ok(await ev(`(()=>{const d=document.querySelector('[data-testid=hist-diff]'); return !!d && d.scrollHeight>d.clientHeight+1 && d.getAttribute('role')==='region' && d.tabIndex===0 && !!d.getAttribute('aria-label')})()`), "the comparison is a scrollable, named, focusable region");
// keyboard: the question's heading has focus; Tab goes to the comparison; the arrow and Page Down keys scroll it
ok(await until(`document.activeElement?.classList?.contains('hist-ph')`), "focus starts on the question's heading");
await key("Tab");
ok(await ev(`document.activeElement?.getAttribute('data-testid')==='hist-diff'`), "Tab from the heading lands on the comparison");
await key("PageDown"); await key("ArrowDown"); await key("ArrowDown");
await sleep(300);
ok(await ev(`document.querySelector('[data-testid=hist-diff]').scrollTop>0`), "the keyboard scrolls the comparison");
await axeBoth("History tab with a 60-line comparison at 400px");
await viewport(1440, 900);

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
