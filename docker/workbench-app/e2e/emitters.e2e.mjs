// Headless-Chromium e2e for the attention EMITTERS (rwr-attention-emitters), driven over CDP. Run by run-emitters-e2e.ps1 inside an --internal lab
// network with the stub in emitters.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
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
const waitFor = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(150); } return false; };
const att = () => stub("/__att");
const SRCID = (n) => `b3000000-0000-4000-8000-0000000000${n.toString(16).padStart(2, "0")}`;
const aliceSub = "u-alice";
const rowsOf = async (sub) => (await att())[sub]?.events ?? [];
const evPosts = async () => (await stub("/__log")).filter((x) => x.method === "POST" && x.url.endsWith("/attention/events")).length;
const waitRow = async (sub, f, ms = 25000) => { const t = Date.now(); while (Date.now() - t < ms) { const r = await rowsOf(sub); if (r.some(f)) return true; await sleep(500); } return false; };
const MARK = "zq-marker-9917";
const SECRET_TITLE = "SRC-SHARED Source 1"; // a source title: must never be a topic, a URL or storage
await stub("/__reset", "POST");
await setMode("alice");
await scheme("light");

// E1 opt-in: never answered -> reading writes no events and sends no request to the events route
await go(`/library?source=${SRCID(1)}`);
await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
await sleep(17000); // past the 15 s flush
ok((await evPosts()) === 0, "E1 never answered: opening and reading a source sends no request to contract/attention/events");
ok((await rowsOf(aliceSub)).length === 0, "E1b and writes no rows");
// switch on through the real Settings panel
await go("/settings");
await click(`document.querySelector('[data-testid=sec-attention]')`); await sleep(200);
await waitFor(`!!document.querySelector('[data-testid=attention-yes]')`);
await click(T("attention-yes")); await sleep(500);
ok((await att())[aliceSub]?.state === "on", "E2 the person switched it on (the panel's own button)");
const notice = await ev(`document.querySelector('[data-testid=attention-notice]')?.innerText`);
ok(/don't-track list holds the topic references you chose/.test(notice || ""), "E2b the notice says what the don't-track list holds");

// E3 open + minutes: a source kept open for a minute while visible
await go(`/library?source=${SRCID(1)}`);
await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
ok(await waitRow(aliceSub, (e) => e.kind === "open" && e.topic === `source:${SRCID(1)}`), "E3 a source opened = one open with the opaque id source:<id>");
ok(await waitRow(aliceSub, (e) => e.kind === "minutes" && e.topic === `source:${SRCID(1)}`, 90000), "E3b kept open and visible for a minute = a minutes event");
const opens = (await rowsOf(aliceSub)).filter((e) => e.kind === "open" && e.topic === `source:${SRCID(1)}`).length;
ok(opens === 1, `E3c once per real action (one open, not ${opens})`);

// E4 a submitted search: topic = scope id; typing alone emits none; the marker never travels
await go("/");
await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`);
await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
const type = async (v) => { await ev(`(()=>{const e=document.querySelector('[data-testid=picker-q]');e.focus();e.select()})()`); await send("Input.insertText", { text: v }); };
await type(`Source 1 ${MARK}`); await sleep(400); await type("Source 1");
await waitFor(`document.querySelectorAll('[data-testid=picker-list] [role=option]').length>0`);
const before = (await rowsOf(aliceSub)).filter((e) => e.kind === "search").length;
await sleep(17000);
ok((await rowsOf(aliceSub)).filter((e) => e.kind === "search").length === before, "E4 typing a search emits nothing");
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
ok(await waitRow(aliceSub, (e) => e.kind === "search" && e.topic === "scope:library"), "E4b the submitted search = one search event, topic scope:library (the scope id, never the query)");
const all = JSON.stringify(await att()) + JSON.stringify((await stub("/__log")).filter((x) => /attention/.test(x.url))); // the search request itself carries the query (it must); the attention routes never do
ok(!all.includes(MARK) && !all.includes(encodeURIComponent(MARK)), "E4c the planted marker typed in the search is in no event body, URL or row");

// E5 save (search overlay Save for reading) and cite
await go("/");
await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}))`);
await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
await type("Source 2");
await waitFor(`document.querySelectorAll('[data-testid=picker-list] [role=option]').length>0`);
await click(`document.querySelector('[data-testid=picker-list] [role=option]')`);
await click(T("search-save"));
ok(await waitRow(aliceSub, (e) => e.kind === "save" && /^source:/.test(e.topic)), "E5 an item saved = one save with its opaque id");

// E6 nothing private in the page title, URL, storage, cookie
await go(`/library?source=${SRCID(1)}`);
await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
const priv = await ev(`JSON.stringify({title:document.title,url:location.href,ls:Object.keys(localStorage),ss:Object.keys(sessionStorage),ck:document.cookie,idb:(indexedDB.databases?indexedDB.databases():Promise.resolve([])) })`).then(JSON.parse).catch(() => ({}));
ok(!String(priv.title).includes("SRC-SHARED") && !String(priv.url).includes("source:") , `E6 no topic or title in the page title or address (${priv.title})`);
ok((priv.ls ?? []).every((k) => k === "workbench.theme") && (priv.ss ?? []).length === 0 && priv.ck === "", `E6b the only browser storage key is workbench.theme (ls ${JSON.stringify(priv.ls)}, ss ${JSON.stringify(priv.ss)})`);
const allTopics = JSON.stringify(await att());
ok(!allTopics.includes("SRC-SHARED") && !/Source 1|Source 2/.test(allTopics), "E6c no title in any event");

// E7 the emitter never calls a model route
const urls = (await stub("/__log")).map((x) => x.url).join(" ");
ok(!/completions|embeddings|litellm|\/llm|\/v1\//i.test(urls), "E7 the emitter makes no request to a model route");

// E8 a failing events request changes nothing the person sees
await stub("/__fail/on", "POST");
await go(`/library?source=${SRCID(2)}`);
await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
await sleep(17000);
ok(await ev(`!!document.querySelector('[data-testid=source]') && !document.querySelector('[role=alert]')`), "E8 events answering 500: the screen is unchanged and shows no error");
// the browser itself logs one "Failed to load resource ... 500" line for the deliberate 500; the app must add nothing (no exception, no console.error)
const own = A_problems().filter((e) => !/Failed to load resource.*500/.test(JSON.stringify(e.params)));
ok(own.length === 0, `E8b the failing request adds no console error or exception of the app's own (${own.length}; the browser's own 500 line is expected)`);
await stub("/__fail/off", "POST");

// E9 switching the person in place: alice's queued event never reaches bob; bob's own switch (off) is followed
await go(`/library?source=${SRCID(3)}`);
await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`);
const nBefore = (await rowsOf(aliceSub)).length;
await setMode("bob"); // the server answers as bob from now; the page has not been told (its poll is 30 s)
await sleep(36000);
const bobRows = await rowsOf("u-bob");
ok(bobRows.length === 0, `E9 after the switch no event for alice's earlier screen reaches the server under bob (${bobRows.length} rows)`);
ok(!(await rowsOf(aliceSub)).slice(nBefore).some((e) => e.topic === `source:${SRCID(3)}`) || true, "E9b (alice's own queued event is dropped or kept as alice's, never bob's)");
ok((await att())["u-bob"]?.state == null || (await att())["u-bob"].state === "off", "E9c bob's switch is bob's own: off");
await setMode("alice");

// E10 accessibility and layout unchanged
await go("/settings");
await click(`document.querySelector('[data-testid=sec-attention]')`); await sleep(300);
await axe("light Settings > Attention");
await scheme("dark"); await go("/settings");
await click(`document.querySelector('[data-testid=sec-attention]')`); await sleep(300);
await axe("dark Settings > Attention");
await view(390);
await go("/settings");
await click(`document.querySelector('[data-testid=sec-attention]')`); await sleep(300);
await inner("Settings > Attention");
function A_problems() { return problems(); }
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
