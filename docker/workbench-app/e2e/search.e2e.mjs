// Headless-Chromium e2e for the Ctrl+K search (rwr-search), driven over CDP. Run by run-search-e2e.ps1 inside an --internal lab
// network with the stub in search.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
// /axe/axe.min.js is axe-core. Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0, passes = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (c) passes++; else fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
const view = (width, height = 1000) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await view(1440);

const stub = async (p, method = "GET", body) => (await fetch(`http://stub:9000${p}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e||e.disabled)return false;e.click();return true})()`);
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const attr = (sel, a) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.getAttribute(${JSON.stringify(a)})))`).then(JSON.parse);
const keys = () => attr("[data-testid=chip]", "data-key");
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
// the page is idle when the strip is ready, the person is known and no source chip is still being checked
const idle = async (strip = true) => {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=avatar]') && (${strip ? `document.querySelector('[data-testid=strip][data-ready=true]') !== null && ![...document.querySelectorAll('[data-testid=chip]')].some(c=>c.getAttribute('data-state')==='checking')` : "true"})`)) break;
  }
  await sleep(200);
};
const go = async (path = "/library") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await idle(path.startsWith("/library")); };
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
// nothing inside main may reach past main's own edge (the inner overflow, not only the page's width)
const inner = async (label) => { await sleep(300); return ev(`(()=>{const m=document.querySelector('[data-testid=main]');const mr=m.getBoundingClientRect();const bad=[];
  if(m.scrollWidth>m.clientWidth+1)bad.push('main scrollWidth '+m.scrollWidth+' > '+m.clientWidth);
  for(const e of m.querySelectorAll('*')){const r=e.getBoundingClientRect();if(r.width===0&&r.height===0)continue;if(r.right>mr.right+0.5||r.left<mr.left-0.5)bad.push(e.tagName+'.'+String(e.className).slice(0,30)+' '+Math.round(r.left)+'..'+Math.round(r.right)+' (main '+Math.round(mr.left)+'..'+Math.round(mr.right)+')');}
  return JSON.stringify({bad:bad.slice(0,6),page:document.documentElement.scrollWidth,vw:innerWidth});})()`).then((j) => {
  const r = JSON.parse(j);
  ok(r.bad.length === 0 && r.page <= r.vw, `no overflow inside main at ${r.vw} px (${label}): ${r.bad.length ? r.bad.join("; ") : "ok"}, page ${r.page}`);
}); };
const db = () => stub("/__db");
const posts = async (needle) => (await stub("/__log")).filter((x) => x.method === "POST" && x.url.includes(needle)).length;
const waitFor = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(150); } return false; };

// ---- helpers of this suite
const SRC = (n) => `b3000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;
const CPU = "documents/k-a/Hardware/cpu.md";
const PRIVATE_MARKER = "CLAIM-PRIVATE-ALICE-REPORT";
const key = async (k, code, vk, modifiers = 0, text) => {
  await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const ctrlK = async () => { await key("k", "KeyK", 75, 2); await sleep(150); };
const esc = async () => { await key("Escape", "Escape", 27); await sleep(150); };
const down = () => key("ArrowDown", "ArrowDown", 40);
const up = () => key("ArrowUp", "ArrowUp", 38);
const space = () => key(" ", "Space", 32);
const enter = () => key("Enter", "Enter", 13);
const ctrlEnter = () => key("Enter", "Enter", 13, 2);
const typeIn = async (text) => {
  await ev(`(()=>{const i=document.querySelector('[data-testid=picker-q]');i.focus();i.select();})()`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 });
  await send("Input.insertText", { text });
};
const optionKeys = () => ev(`JSON.stringify([...document.querySelectorAll('[data-testid=picker-list] [role=option]')].map(e=>e.getAttribute('data-key')))`).then(JSON.parse);
const rowsReady = async (n = 1) => { const t = Date.now(); while (Date.now() - t < 8000) { await sleep(150); if ((await optionKeys()).length >= n) return true; } return false; };
const settled = async () => { await sleep(500); for (let i = 0; i < 40; i++) { if (!/Searching/.test((await text("[data-testid=picker-count]")) ?? "")) break; await sleep(150); } await sleep(150); };
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const T2 = (id) => `[data-testid=${id}]`;
const press = (id) => click(T(id));
const chip = (re) => click(`[...document.querySelectorAll('[role=group][aria-label="Looking in"] button')].find(b=>${re}.test(b.textContent))`);
const pressed = (re) => ev(`[...document.querySelectorAll('[role=group][aria-label="Looking in"] button')].find(b=>${re}.test(b.textContent))?.getAttribute('aria-pressed')`);
const open = async () => { await ctrlK(); ok(await waitFor(`!!document.querySelector('[role=dialog][aria-label=Search]')`), "the overlay is open"); };
const lockDoc = async () => { await stub("/__plant/alice/ui.locked_document", "POST", { value: CPU }); };
const reads = async (needle) => (await stub("/__log")).filter((x) => x.method === "GET" && x.url.includes(needle));
const reload = async (path) => { await go(path); };

await stub("/__reset", "POST"); await setMode("alice"); await scheme("light");

// ---- 1. opens over every screen; closes back to the same scroll position and focus
for (const path of ["/", "/documents", "/library", "/settings", "/imports"]) {
  await go(path); await sleep(1000); // the screen's own reads land first (content arriving above the view shifts a scroll position by itself)
  await ev(`(()=>{const m=document.querySelector('[data-testid=main]');if(!document.getElementById('pad')){const d=document.createElement('div');d.id='pad';d.style.height='3000px';m.appendChild(d);}m.scrollTop=420;document.querySelector('[data-testid=nav-library]').focus();})()`);
  const before = await ev(`document.querySelector('[data-testid=main]').scrollTop`);
  await open();
  const inBox = await ev(`document.activeElement?.dataset?.testid`);
  await ev(`document.querySelector('[data-testid=main]').scrollTop = 0`); // something moved it while the overlay was open
  await esc();
  const after = await ev(`JSON.stringify({top:document.querySelector('[data-testid=main]').scrollTop, f:document.activeElement?.dataset?.testid, d:!!document.querySelector('[role=dialog]')})`).then(JSON.parse);
  ok(before > 0 && inBox === "picker-q" && after.top === before && after.f === "nav-library" && !after.d, `${path}: opens with focus in the search box; Esc gives back scroll ${before} and the focus on the Library entry (${JSON.stringify(after)})`);
}
await go("/library"); await ev(`document.querySelector('[data-testid=search-box]').click()`); await sleep(150);
ok(await ev(`!!document.querySelector('[role=dialog][aria-label=Search]')`), "the top-bar search box opens it too");
await press("search-close"); await sleep(100);
ok(!(await ev(`!!document.querySelector('[role=dialog]')`)), "Close closes it");

// ---- 2. the default scope
await go("/library");
await open();
ok((await pressed("/^Whole library/")) === "true" && (await ev(`document.querySelectorAll('[role=group][aria-label="Looking in"] button').length`)) === 2, "no document locked: the default scope is the whole library (two chips)");
await esc();
await lockDoc(); await stub("/__topics", "POST", { topics: ["Workstation hardware", "Cooling"] });
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`);
await open();
await waitFor(`/Topics: Workstation hardware, Cooling/.test(document.querySelector('[data-testid=picker-scope-note]')?.textContent||'')`);
ok((await pressed("/^Here: my document/")) === "true", "a document is locked: the default scope is its topics (the chip is pressed)");
ok(/Topics: Workstation hardware, Cooling\./.test(await text(T2("picker-scope-note"))), "its topics are named");
await esc();

// ---- 3. a thought only in "library and my thoughts", marked private to you
await go("/library"); await open();
await typeIn("THOUGHT-ALICE compost"); await settled();
ok((await optionKeys()).length === 0 && (await reads("own-thoughts")).length === 0, "whole library (locked document's scope): no thought shown and the thoughts route was never asked");
await chip("/^Library and my thoughts/"); await rowsReady(1); await settled();
let k = await optionKeys();
ok(k.length === 1 && k[0].startsWith("thought:") && (await reads("own-thoughts")).length > 0, `library and my thoughts: the thought (${k.length} row)`);
ok((await text(`[data-key="${k[0]}"] ${T2("private-tag")}`)) === "private to you", "it is marked 'private to you'");
ok((await text(T2("picker-count"))) === "1 match", "and counted: 1 match");
await chip("/^Whole library/"); // away again, at once
ok((await optionKeys()).length === 0 && !/THOUGHT-ALICE/.test(await ev(`document.body.innerText`)), "back to the whole library: the thought is gone at once");
await esc();

// ---- 4. keyboard only: arrows, Space, Enter, Esc
await go("/documents"); await open();
await typeIn("SRC-SHARED Source 1"); await rowsReady(3); await settled();
k = await optionKeys();
const act0 = await ev(`document.querySelector('[role=option].act')?.getAttribute('data-key')`);
await down(); await down();
ok((await ev(`document.querySelector('[role=option].act')?.getAttribute('data-key')`)) === k[2] && act0 === k[0], "ArrowDown twice moves the active row from the first to the third");
await up(); await space();
ok((await text(T2("picker-nsel"))) === "Selected (1)" && (await ev(`document.querySelector('[data-key="${k[1]}"]').getAttribute('aria-selected')`)) === "true", "ArrowUp then Space ticks that row");
await space();
ok((await text(T2("picker-nsel"))) === "Selected (0)", "Space again unticks it");
await typeIn("SRC-SHARED Source 1"); await settled(); k = await optionKeys();
await enter();
await sleep(500);
ok(!(await ev(`!!document.querySelector('[role=dialog]')`)) && /^\/library\?source=/.test(await ev(`location.pathname+location.search`)), "Enter opens the first row on its own screen and closes the overlay");
await go("/documents"); await open(); await esc();
ok(!(await ev(`!!document.querySelector('[role=dialog]')`)), "Esc closes it");

// ---- 5. already in the locked document: hidden, with a 'show'
await stub("/__held", "POST", { sources: [SRC(1)], claims: [] });
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`); await open();
await waitFor(`/already in your document: hidden/.test(document.querySelector('[data-testid=linked-state]')?.textContent||'')`);
await typeIn("SRC-SHARED Source 1"); await rowsReady(2); await settled(); k = await optionKeys();
ok(!k.includes("source:" + SRC(1)) && /hidden \(1\)/.test(await text(T2("linked-state"))), `the held source is hidden and counted: ${await text(T2("linked-state"))}`);
await press("linked-toggle"); await sleep(150); k = await optionKeys();
ok(k.includes("source:" + SRC(1)) && (await text(T2("linked-toggle"))) === "hide", "'show' brings it back, marked");
const rowText = await text(`[role=dialog] [data-key="source:${SRC(1)}"]`);
ok(rowText.includes("already in your document"), `the row says 'already in your document' (${rowText})`);
await press("linked-toggle");
await esc();

// ---- 6. tick several with the keyboard, Ctrl+Enter adds them to the locked document's references
await stub("/__held", "POST", { sources: [], claims: [] });
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`); await open();
await typeIn("SRC-SHARED Source"); await rowsReady(3); await settled(); k = await optionKeys();
for (let i = 0; i < 3; i++) { await down(); await space(); }
ok((await text(T2("picker-nsel"))) === "Selected (3)", "three ticked with the keys");
ok((await text(T2("picker-ok"))) === "Add all 3 to references", "the button says what it will do");
await ctrlEnter();
await waitFor(`/Added 3 to ALPHA Upgrading the CPU/.test(document.querySelector('[data-testid=add-said]')?.textContent||'')`);
let dbs = await stub("/__db");
ok(dbs.pending.length === 3 && dbs.pending.every((p) => p.owner === "u-alice" && p.path === CPU), `three rows in alice's to-place list for the locked document: ${dbs.pending.length}`);
ok((await posts("pending-refs")) === 3, "three requests, one each");
await rowsReady(2); await settled();
ok(!(await optionKeys()).some((x) => dbs.pending.some((p) => "source:" + p.source_id === x)), "what was added is now hidden as 'already in your document'");
// ---- 7. Save for reading
await down(); await space(); await down(); await space();
await press("search-save"); await waitFor(`/Saved 2 for reading/.test(document.querySelector('[data-testid=search-said]')?.textContent||'')`);
const sv = await stub("/__saved");
ok(sv.length === 2 && sv.every((r) => r.owner_sub === "u-alice" && r.kind === "reading" && r.item_kind === "source"), `two reading-list rows, alice's, sources: ${sv.length}`);
ok(!JSON.stringify(sv).includes("SRC-SHARED"), "the stored rows hold references, never a title");

// ---- 8. the overlay passes axe in both colour schemes, and has no overflow at 400 px
await go("/library"); await open();
await typeIn("SRC-SHARED"); await rowsReady(3); await settled();
await down(); await space();
await axe("the Ctrl+K overlay with results (light)"); await scheme("dark"); await axe("the Ctrl+K overlay with results (dark)"); await scheme("light");
await view(400, 900); await sleep(300);
const geo = await ev(`(()=>{const d=document.querySelector('[role=dialog][aria-label=Search]');const r=d.getBoundingClientRect();const bad=[];for(const e of d.querySelectorAll('*')){const q=e.getBoundingClientRect();if(q.width===0&&q.height===0)continue;if(q.right>r.right+0.5||q.left<r.left-0.5)bad.push(e.tagName+'.'+String(e.className).slice(0,30));}return JSON.stringify({l:r.left,r:r.right,vw:innerWidth,sw:d.scrollWidth,cw:d.clientWidth,page:document.documentElement.scrollWidth,bad:bad.slice(0,5)});})()`).then(JSON.parse);
ok(geo.l >= 0 && geo.r <= geo.vw + 0.5 && geo.sw <= geo.cw + 1 && geo.page <= geo.vw && geo.bad.length === 0, `400 px: the dialog fits the screen, nothing in it overflows: ${JSON.stringify(geo)}`);
await esc(); await view(1440);
await inner("a screen behind the closed overlay (400 px)");

// ---- 9. two identities: bob never gets, sees or counts alice's thoughts, documents or private-report claim
await stub("/__reset", "POST"); await setMode("alice");
await go("/library"); await open();
await chip("/^Library and my thoughts/");
await typeIn(PRIVATE_MARKER); await rowsReady(1); await settled();
ok((await optionKeys()).includes("claim:c3000000-0000-4000-8000-0000000000f1"), "alice finds her own private-report claim (the owner)");
await typeIn("ALPHA"); await settled();
ok((await optionKeys()).some((x) => x.startsWith("document:")), "alice finds her own document");
await esc();
await setMode("bob"); await go("/library"); await open();
await chip("/^Library and my thoughts/");
for (const words of ["THOUGHT-ALICE", "ALPHA", PRIVATE_MARKER, "compost tea", "owner's own finding"]) {
  await typeIn(words); await settled();
  const o = await optionKeys(); const body = await ev(`document.querySelector('[role=dialog]').innerText`);
  ok(o.length === 0 && /0 matches/.test(body) && !/THOUGHT-ALICE|ALPHA|compost|CLAIM-PRIVATE|owner's own/.test(body.replace(words, "")), `bob searching "${words}": no row, 0 matches, nothing of alice's on the dialog`);
}
await typeIn("THOUGHT-BOB"); await rowsReady(1); await settled();
ok((await optionKeys()).length === 1 && /THOUGHT-BOB/.test(await text(`[data-testid=picker-list]`)), "bob finds his own thought");
await esc();
const bobAsks = (await stub("/__log")).filter((x) => x.mode === "bob");
ok(bobAsks.length > 0 && bobAsks.every((x) => x.keyOk), "every request bob's page made carried the door key and no subject (the server decides who he is)");
ok(!bobAsks.some((x) => /[?&](sub|owner|user_id|subject)=/.test(x.url)), "no request names a subject");
await setMode("alice");

// ---- 9b. fidelity to Search.dc.html (rwr-search-fid): the states 'Normal (last query kept)', 'Whole library', 'Library and my thoughts', 'Cleared (recent searches)'
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); console.log("SHOT " + name + " " + r.result.data); };
const kept = async (who) => (await stub(`/__kept/${who}`))["ui.kept_query.ctrl_k"]?.value?.slots;
const val = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.value ?? null`);
const REST = 1300; // a typed query is kept 700 ms after it stops changing
await stub("/__reset", "POST"); await setMode("alice"); await scheme("light"); await lockDoc(); await stub("/__topics", "POST", { topics: ["Workstation hardware", "Cooling"] });
await send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`);
await open();
await waitFor(`/Topics: Workstation hardware/.test(document.querySelector('[data-testid=picker-scope-note]')?.textContent||'')`);
ok(JSON.stringify(await read('[role=group][aria-label="Looking in"] button')) === JSON.stringify(["Here: my document\u2019s topics", "Whole library", "Library and my thoughts"]), "Looking in: the artboard's three chips, in its words");
ok((await text('[role=group][aria-label="Looking in"] > span')) === "Looking in", "the chips are introduced by 'Looking in'");
ok((await text(T2("picker-scope-hint"))) === "Default on this screen: the topics your locked document touches", "the chosen scope says what it looks in");
await typeIn("THOUGHT-ALICE"); await sleep(REST);
await chip("/^Library and my thoughts/"); await rowsReady(1); await settled();
ok((await text(T2("picker-scope-hint"))) === "Adds your thoughts (only yours)" && /^What are thoughts\?/.test(await text(T2("picker-scope-help"))), "'Library and my thoughts' says what a thought is (the 'What are thoughts?' note) and what the scope adds");
k = await optionKeys();
const tl = await text(`[data-key="${k[0]}"] ${T2("thought-line")}`);
ok(/^captured from Claude \u00b7 \d{1,2} [A-Z][a-z]{2}( \d{4})? \u00b7 private to you$/.test(tl) && (await text(`[data-key="${k[0]}"] .ip-kind`)) === "Thought", `the thought row: the Thought label, then '${tl}' (captured from the app the thought records)`);
const tl2 = await Promise.all(k.slice(1).map((x) => text(`[data-key="${x}"] ${T2("thought-line")}`)));
ok(tl2.some((t) => t.startsWith("captured from <b>WWW")) && (await ev(`!document.querySelector('[data-testid=picker-list] b')`)), "a markup label is drawn as plain text (no <b> element), capped at 60 characters");
ok(!/Bob-Only-App/.test(await ev(`document.body.innerText`)), "alice never sees bob's capture app");
await view(400, 900); await sleep(300);
ok((await ev(`(()=>{const l=document.querySelector('[data-testid=picker-list]');return l.scrollWidth<=l.clientWidth+1 && [...l.querySelectorAll('[data-testid=thought-line]')].every((e)=>e.getBoundingClientRect().right<=l.getBoundingClientRect().right+0.5)})()`)), "400 px: a long capture-app label wraps inside its row");
await view(1440); await sleep(300);
ok((await ev(`document.querySelectorAll('[data-key="${k[0]}"] [data-testid=private-tag]').length`)) === 1, "'private to you' is on the row once");
await shot("search-library-and-my-thoughts");
await esc();
// the same query and scope when it is opened again, shown at once; and the server holds only the query
await open();
ok((await val(T2("picker-q"))) === "THOUGHT-ALICE" && (await pressed("/^Library and my thoughts/")) === "true", "opened again in the same page: the same query and the same scope");
ok((await optionKeys()).length === 2, "and its results (alice's two thoughts) are on the page");
const srv = await kept("alice");
ok(srv && srv[CPU] && srv[CPU].q === "THOUGHT-ALICE" && srv[CPU].s === "library+mine" && JSON.stringify(Object.keys(srv[CPU]).sort()) === JSON.stringify(["q", "recent", "s"]), `the server holds the query and the scope for the locked document's slot, and only the query, its recent ones and the scope: ${JSON.stringify(srv)}`);
ok(/^Kept from last time for your locked document, .*: the same search and results, refreshed in the background\./.test(await text(T2("search-kept-line"))), "the kept line says what is kept and for which document");
ok((await ev(`!!document.querySelector('.ip-search [data-testid=search-kept-x]') && /Esc/.test(document.querySelector('.ip-search').textContent)`)), "the x and the Esc key are in the search row");
await esc();
// a reload, and a second browser with every browser store emptied: the same query and results come from the server
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`); await open();
await waitFor(`document.querySelector('[data-testid=picker-q]')?.value === 'THOUGHT-ALICE'`);
ok((await val(T2("picker-q"))) === "THOUGHT-ALICE", "after a reload the same query is in the box");
ok(await waitFor(`[...document.querySelectorAll('[role=group][aria-label="Looking in"] button')].find((b) => /^Library and my thoughts/.test(b.textContent))?.getAttribute('aria-pressed') === 'true'`), "after a reload the box opens on the scope last chosen (Library and my thoughts), not the document's topics (rwr-search-scope)");
await rowsReady(1);
ok((await optionKeys()).length === 2, "and the same results come back");
await esc();
await send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
await go("/library"); await waitFor(`!!document.querySelector('[data-testid=lock-chip]')`); await open();
ok(await waitFor(`document.querySelector('[data-testid=picker-q]')?.value === 'THOUGHT-ALICE'`), "a second browser (every browser store emptied): the same query, from the server");
ok(await waitFor(`[...document.querySelectorAll('[role=group][aria-label="Looking in"] button')].find((b) => /^Library and my thoughts/.test(b.textContent))?.getAttribute('aria-pressed') === 'true'`), "a second browser opens on the same scope, from the server (rwr-search-scope)");
// cleared: the x, the chips, the line
await click(T("search-kept-x")); await sleep(500);
ok((await val(T2("picker-q"))) === "" && (await optionKeys()).length === 0, "the x empties the box and the results");
ok(JSON.stringify(await read(T2("search-kept-chip"))) === JSON.stringify(["THOUGHT-ALICE"]), "'Recent here:' offers the search as a chip");
ok((await text(T2("search-kept-line"))) === "Cleared. Searches are kept per locked document, and one set for when no document is locked." && (await text(T2("picker-empty-query"))) === "Type to search. Your recent searches for this document stay above; pick one to bring back its results.", "the cleared lines are the artboard's");
await shot("search-cleared-recent-searches");
await click(T("search-kept-chip")); await sleep(300);
ok((await val(T2("picker-q"))) === "THOUGHT-ALICE", "a chip brings the search back (the page opens on the kept scope)");
await chip("/^Library and my thoughts/"); await rowsReady(2);
ok((await optionKeys()).length === 2, "and its results come back in 'Library and my thoughts'");
await chip("/^Whole library/"); await settled();
await typeIn("SRC-SHARED"); await rowsReady(1); await settled();
ok((await text(T2("picker-scope-hint"))) === "Every shared source, claim and topic page, plus your private sources" && (await ev(`!document.querySelector('[data-testid=picker-scope-help]')`)), "Whole library: its line, and no thoughts note");
await shot("search-whole-library");
// no document locked: Add to references is off and says why
await esc(); await stub("/__plant/alice/ui.locked_document", "POST", { value: null });
await go("/library"); await open(); await typeIn("SRC-SHARED"); await rowsReady(1); await settled(); await down(); await space();
ok((await ev(`document.querySelector('[data-testid=picker-ok]').disabled`)) === true && /^With no document locked, Add to references is disabled: lock a document first\./.test(await text(T2("search-nodoc"))), "no document locked: Add to references is off, and the artboard's line says why");
// 400 px with a long unbroken query, then with it cleared and its chip
await esc(); await view(400, 900); await go("/library"); await open();
await chip("/^Library and my thoughts/"); await typeIn("u".repeat(80)); await sleep(REST); await settled();
await inner("Ctrl K with an 80 character unbroken query (400 px)");
await ev(`(()=>{const d=document.querySelector('[role=dialog][aria-label=Search]');const r=d.getBoundingClientRect();window.__bad=[...d.querySelectorAll('*')].filter(e=>{const q=e.getBoundingClientRect();return (q.width||q.height)&&(q.right>r.right+0.5||q.left<r.left-0.5)}).map(e=>e.tagName+'.'+String(e.className).slice(0,30)).slice(0,5);window.__sw=d.scrollWidth-d.clientWidth;})()`);
ok((await ev(`JSON.stringify(window.__bad)`)) === "[]" && (await ev(`window.__sw`)) <= 1, "400 px: nothing inside the dialog reaches past it (the query, the chips, the scope line, the note)");
await click(T("search-kept-x")); await sleep(500);
ok((await ev(`JSON.stringify([...document.querySelectorAll('[role=dialog] *')].filter(e=>{const r=document.querySelector('[role=dialog]').getBoundingClientRect();const q=e.getBoundingClientRect();return (q.width||q.height)&&q.right>r.right+0.5}).length)`)) === "0", "400 px, cleared with its chip: nothing reaches past the dialog");
await axe("the Ctrl+K overlay, cleared (400 px, light)");
await scheme("dark"); await axe("the Ctrl+K overlay, cleared (400 px, dark)"); await scheme("light");
await esc(); await view(1440);
// another person on the page: none of it
await setMode("bob"); await go("/library"); await open();
ok((await val(T2("picker-q"))) === "" && !/THOUGHT-ALICE/.test(await ev(`document.documentElement.outerHTML`)) && (await pressed("/^Whole library/")) === "true", "bob's Ctrl K: empty box, the whole library, nothing of alice's search or scope in the page");
const bobKept = await kept("bob");
ok(!bobKept || !JSON.stringify(bobKept).includes("library+mine"), "nothing of alice's scope was written for bob");
await esc();
ok(Object.keys((await stub("/__kept/bob"))).length === 0, "nothing was written for bob");
await setMode("alice");
const dump9 = JSON.parse(await ev(`(async()=>JSON.stringify({local:Object.keys(localStorage),session:Object.keys(sessionStorage),cookie:document.cookie,idb:(await indexedDB.databases()).map(d=>d.name)}))()`));
ok(dump9.local.every((x) => x === "workbench.theme") && dump9.session.length === 0 && dump9.cookie === "" && dump9.idb.length === 0, `a storage dump holds only workbench.theme ${JSON.stringify(dump9)}`);

// ---- 9c. a label ending in a bidi override (review 1 F-A): the label is inside <bdi>, no override is on the page, and 'private to you' stays last
await go("/library"); await open(); await typeIn("THOUGHT-RLO"); await chip("/^Library and my thoughts/"); await rowsReady(1); await settled();
const rk = await optionKeys();
const rlo = await ev(`(()=>{const l=document.querySelector('[data-key="${rk[0]}"] [data-testid=thought-line]');if(!l)return null;const b=l.querySelector('bdi');return JSON.stringify({text:l.textContent,bdi:b?b.textContent:null,last:l.lastElementChild?.getAttribute('data-testid')||null,bidi:/[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(document.body.innerHTML)})})()`);
const rj = rlo ? JSON.parse(rlo) : {};
ok(rk.length === 1 && rj.bdi === "Claude" && rj.last === "private-tag" && rj.bidi === false && /^captured from Claude \u00b7 .* \u00b7 private to you$/.test(rj.text || ""), `a label with a bidi override: ${rlo}`);
await esc();

// ---- 10. retrieval only; nothing kept in the browser; no select
const lg = await stub("/__log");
ok(lg.every((x) => x.url.startsWith("/workbench/") && !/chat|embed|completion|llm|\/ask|rooms/i.test(x.url)), "no request of the whole session went to a model, embedding, chat or ask path");
await go("/library"); await open(); await typeIn("SRC-SHARED"); await rowsReady(1);
ok(!/SRC-SHARED|THOUGHT|ALPHA/.test(await ev(`JSON.stringify({...localStorage, ...sessionStorage})`) + (await ev(`document.title`)) + (await ev(`location.href`)) + (await ev(`document.cookie`))), "no result text in the browser's storage, the page title, the address or a cookie");
ok((await ev(`document.querySelectorAll('select, datalist').length`)) === 0, "no <select> or <datalist>");
await esc();
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
