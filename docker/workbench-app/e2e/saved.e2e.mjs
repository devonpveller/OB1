// Headless-Chromium e2e for Saved (rwr-saved), driven over CDP. Run by run-saved-e2e.ps1 inside an --internal lab
// network with the stub in saved.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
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


// ---- planted data (the stub's saved fake: titles carry SAVED-SRC / SAVED-CLAIM / SAVED-PRIVATE so a leak is a string match)
await stub("/__reset", "POST"); await setMode("alice"); await scheme("light");
const SRC = (n) => `b3000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;
const CLAIM1 = "c3000000-0000-4000-8000-000000000001";
const rows = async () => (await (await fetch("http://stub:9000/__saved")).json());
const T2 = (id) => `[data-testid=${id}]`;
const press = (id) => click(T(id));
const savedReady = () => waitFor(`document.querySelector('[data-testid=saved][data-ready=true]') !== null`);
const buttonsReady = () => waitFor(`document.querySelector('[data-testid=save-buttons][data-ready=true]') !== null`);
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);

// ---- 1. the buttons on a source, a claim: save for reading, favourite; a reference is saved, never a title
await go(`/library?source=${SRC(1)}`);
await buttonsReady();
ok((await count(T2("save-buttons"))) === 1, "the source's tab carries the Save buttons");
await press("save-reading"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.getAttribute('data-saved')==='true'`);
await press("save-fav"); await waitFor(`document.querySelector('[data-testid=save-fav]')?.getAttribute('aria-pressed')==='true'`);
let r = await rows();
ok(r.length === 2 && r.every((x) => x.owner_sub === "u-alice" && x.item_id === SRC(1)) && JSON.stringify(r.map((x) => x.kind).sort()) === '["favourite","reading"]', `two rows, alice's, for the source: ${JSON.stringify(r.map((x) => x.kind))}`);
ok(!JSON.stringify(r).includes("SAVED-SRC"), "the stored rows hold a reference and no title");
ok(!(await ev(`document.title`)).includes("SAVED") && !(await ev(`location.href`)).includes("SAVED"), "no title in the page title or the address");
await go(`/library?claim=${CLAIM1}`); await buttonsReady();
await press("save-reading"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.getAttribute('data-saved')==='true'`);
ok((await rows()).length === 3, "a claim is saved the same way");
ok(problems().length === 0, "no console error on the buttons" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

// ---- 2. the Saved tab: reading list with the unread count, favourites by topic
await go("/library/saved"); await savedReady();
ok((await text(T2("saved-unread"))) === "2 unread of 2", `the reading list says ${await text(T2("saved-unread"))}`);
ok((await ev(`document.querySelectorAll('[data-testid=saved-group]').length`)) === 1 && (await text(`${T2("saved-group")} h3`)) === "Topic A", "the favourite sits under its topic");
await axe("Saved tab (light)"); await scheme("dark"); await axe("Saved tab (dark)"); await scheme("light");
await view(400); await inner("Saved tab"); await view(1440);

// ---- 3. mark read moves the count
await press("saved-mark"); await waitFor(`document.querySelector('[data-testid=saved-unread]')?.textContent==='1 unread of 2'`);
ok((await text(T2("saved-unread"))) === "1 unread of 2", "marking one read moves the unread count");

// ---- 4. never drop off: open 9+ other items, then come back
for (let n = 2; n <= 11; n++) { await go(`/library?source=${SRC(n)}`); }
await go("/library/saved"); await savedReady();
ok((await count(T2("saved-row"))) === 3, "after opening ten other sources every saved item is still listed");

// ---- 5. a saved source that is later hidden shows its state and reason, not its title
await stub(`/__lifecycle/${SRC(1)}/suppressed`, "POST");
await go("/library/saved"); await savedReady();
const hidden = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=saved-row][data-item-kind=source]')].map(e=>({state:e.getAttribute('data-state'),text:e.textContent})))`).then(JSON.parse);
ok(hidden.length === 2 && hidden.every((h) => h.state === "suppressed" && /Reason: wrong source/.test(h.text) && !/SAVED-SRC Alpha/.test(h.text)), `hidden: state and reason shown, title not (${hidden.length} rows)`);
ok((await count(T2("saved-row"))) === 3, "it was not removed");

// ---- 6. Take off Saved: removed at once, an undo toast, no confirm; Undo restores it
await press("saved-remove");
await waitFor(`document.querySelectorAll('[data-testid=saved-row]').length===2`);
ok((await rows()).length === 2 && (await count(T2("saved-confirm"))) === 0, "one press took it off, and no confirmation was asked");
ok(/Taken off Saved/.test((await text(T2("toast"))) ?? "") && (await count(T2("toast-undo"))) === 1, "a toast says so and offers Undo");
ok((await ev(`document.querySelectorAll('[role=dialog], dialog').length`)) === 0, "no dialog");
await view(400); await inner("Saved tab with the undo toast"); await view(1440);
await press("toast-undo");
await waitFor(`document.querySelectorAll('[data-testid=saved-row]').length===3`);
ok((await rows()).length === 3 && (await count(T2("toast-undo"))) === 0, "Undo put the item back (three saved items again)");
// ---- 6b. the Source tab's button reads Take off Saved once saved, with the same toast
await go(`/library?source=${SRC(3)}`); await buttonsReady();
await press("save-reading"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.textContent==='Take off Saved'`);
ok(true, "the Save button became Take off Saved");
await press("save-reading"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.textContent==='Save for reading'`);
ok(/Taken off Saved/.test((await text(T2("toast"))) ?? "") && (await count(T2("toast-undo"))) === 1, "taking it off from the source shows the same Undo toast");
await press("toast-undo"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.textContent==='Take off Saved'`);
ok(true, "Undo from the source brought it back");
await press("save-reading"); await waitFor(`document.querySelector('[data-testid=save-reading]')?.textContent==='Save for reading'`); // leave it off: three saved items stay

// ---- 6c. Who can see it: Everyone / Only me (alice's own private source and claim are saved; bob has none)
await stub("/__plant-saved", "POST", { person: "alice", item_kind: "claim", item_id: "c3000000-0000-4000-8000-0000000000f1", kind: "favourite" });
await stub("/__plant-saved", "POST", { person: "alice", item_kind: "source", item_id: "b3000000-0000-4000-8000-0000000000e1", kind: "reading" });
await go("/library/saved"); await savedReady();
ok(await ev(`(()=>{const g=document.querySelector('[data-testid=saved-who]');const l=document.querySelector('[data-testid=saved-reading]');return !!g&&!!l&&!!(g.compareDocumentPosition(l)&Node.DOCUMENT_POSITION_FOLLOWING)})()`), "R1: the Who can see it chips sit above the lists");
ok((await read("[data-testid=saved-who] button")).join("|") === "Everyone|Only me", "two chips: Everyone and Only me");
ok((await count("[data-testid=tab-private]")) === 0 && JSON.stringify(await read("[data-testid=library-tabs] a")) === JSON.stringify(["Discover", "For my document", "Saved", "Insights"]), "the Only me TAB is gone");
const everyone = await count(T2("saved-row"));
await press("saved-who-me"); await waitFor(`document.querySelector('[data-testid=saved-who-me]')?.getAttribute('aria-pressed')==='true'`);
await sleep(600);
const mineRows = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=saved-row]')].map(e=>e.querySelector('[data-testid=saved-private]')!==null))`).then(JSON.parse);
ok(everyone === 5 && mineRows.length === 2 && mineRows.every(Boolean), `Only me lists only the private items (${mineRows.length} of ${everyone}), each marked private`);
ok(await waitFor(`document.querySelector('[data-testid=private-tab]') !== null`), "and shows the owner's private material under them");
await axe("Saved, Only me (light)"); await view(400); await inner("Saved, Only me"); await view(1440);
ok(!(await ev(`location.href`)).includes("only") && !/Private|SAVED/.test(await ev(`JSON.stringify({...localStorage, ...sessionStorage})`)), "the filter is in no address and no storage");
await press("saved-who-everyone"); await waitFor(`document.querySelectorAll('[data-testid=saved-row]').length===5`);
await go("/library/private"); await savedReady();
ok((await ev(`document.querySelector('[data-testid=saved-who-me]')?.getAttribute('aria-pressed')`)) === "true" && (await ev(`document.querySelector('[data-testid=tab-saved]')?.getAttribute('aria-current')`)) === "page", "the old /library/private address opens Saved with Only me on");
await setMode("bob"); await go("/library/saved"); await savedReady();
await press("saved-who-me"); await waitFor(`document.querySelector('[data-testid=saved-private-none]') !== null`);
ok((await count(T2("saved-row"))) === 0 && !/SAVED-|Private mail|CLAIM-PRIVATE/.test(await ev(`document.body.innerText`)), "two identities: bob's Only me shows none of alice's private items");
await setMode("alice");
// remove the two private plants so the later checks see three items
for (const x of (await rows()).filter((x) => x.owner_sub === "u-alice" && /e1$|f1$/.test(x.item_id))) await fetch(`http://stub:9000/workbench/contract/saved/${x.id}`, { method: "DELETE" });

// ---- 7. bob sees none of it, and no title of alice's is on his page
await setMode("bob"); await go("/library/saved"); await savedReady();
ok((await count(T2("saved-row"))) === 0 && (await text(T2("saved-unread"))) === "0 unread of 0", "bob's list is empty, count 0");
ok(!/SAVED-/.test(await ev(`document.body.innerText`)), "nothing of alice's is on bob's page");
await go(`/library?source=${SRC(2)}`); await buttonsReady();
ok((await ev(`document.querySelector('[data-testid=save-reading]')?.getAttribute('data-saved')`)) === "false", "a source alice saved is not saved for bob");
await setMode("alice");

// ---- 8. nothing is kept in the browser; nothing select-like on the screen
await go("/library/saved"); await savedReady();
ok(!/SAVED/.test(await ev(`JSON.stringify({...localStorage, ...sessionStorage})`)), "no title in the browser's storage");
ok((await count("select, datalist")) === 0, "no <select> or <datalist>");
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
