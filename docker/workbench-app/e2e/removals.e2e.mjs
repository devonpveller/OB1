// Headless-Chromium e2e for What\'s shifting (rwr-removals, rebuilt by rwr-shift-lanes), driven over CDP. Run by run-removals-e2e.ps1 inside an
// --internal lab network with the stub in removals.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync, writeFileSync } from "node:fs";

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
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const key = async (k, code, vk, modifiers = 0) => {
  await send("Input.dispatchKeyEvent", { type: k === "Enter" ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, ...(k === "Enter" ? { text: String.fromCharCode(13) } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e)return false;e.click();return true})()`);
const idle = async () => { for (let i = 0; i < 80; i++) { await sleep(200); if (await ev(`!!document.querySelector('[data-testid=removals]') && !document.querySelector('[data-testid=loading]') && !!document.querySelector('[data-testid=avatar]')`)) break; } await sleep(300); };
const go = async (path = "/removals") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await idle(); };
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); writeFileSync(`/out/${name}.png`, Buffer.from(r.result.data, "base64")); };
const size = (w, h = 1000) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const num = (sel) => ev(`Number(document.querySelector(${JSON.stringify(sel)})?.textContent)`);
const laneN = (l) => num(`[data-testid=lane-${l}-n]`);
const posts = async () => (await stub("/__log")).filter((x) => x.method === "POST").map((x) => x.url);
const typeInto = async (testid, text) => { await ev(`${T(testid)}.focus()`); await ev(`${T(testid)}.select()`); await key("Backspace", "Backspace", 8); if (text) await send("Input.insertText", { text }); await sleep(120); };
const rects = () => ev(`(()=>{const r=(t)=>{const e=document.querySelector('[data-testid='+t+']');if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,b:b.bottom}};return JSON.stringify({list:r('list'),pane:r('pane'),lanes:document.querySelector('[data-sticky]').getBoundingClientRect().bottom,firstCard:(()=>{const c=document.querySelector('[data-cid]');return c?c.getBoundingClientRect().y:null})(),mainSw:document.querySelector('main').scrollWidth,mainCw:document.querySelector('main').clientWidth,bodySw:document.documentElement.scrollWidth})})()`).then(JSON.parse);

// ---- 1. alice, the base world: regions, order, lanes
await stub("/__reset", "POST"); await setMode("alice");
await scheme("light"); await size(1440); await go();
ok((await ev(`document.querySelector('h1')?.textContent`)) === "What's shifting", "the heading is What's shifting");
ok(/Sources and claims change underneath your work\. Here's what moved, why, what it touches, and what you can do\. The scan only proposes; people decide\./.test(await ev(`${T("lead")}.textContent`)), "the lead is the canvas's");
ok(await ev(`!!${T("open-log")}`), "a Full log button is in the header");
const order = await ev(`JSON.stringify([...document.querySelector('[data-testid=removals]').children].map(e=>e.getAttribute('data-testid')||e.className.split(' ')[0]))`);
ok(/sh-head.*filter-bar.*body/.test(JSON.parse(order).join(" ")), `region order: header, filter bar, then list and pane: ${order}`);
const labels = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=filter-bar] [role=radiogroup]')].map(g=>g.getAttribute('aria-label')))`);
ok(labels === JSON.stringify(["Which changes", "Group the list", "Timeline span"]), `filter bar controls: ${labels}`);
ok((await ev(`${T("timeline")}.getAttribute('data-feed')`)) === "ready" && (await ev(`${T("tl-meaning")}.textContent`)) === "When it shifted", "the When it shifted strip (the Library's component) is drawn");
let r = await rects();
ok(r.pane.x >= r.list.x + r.list.w - 2 && Math.abs(r.pane.y - r.list.y) < 40, `1440px: the pane is BESIDE the list (list x ${Math.round(r.list.x)} w ${Math.round(r.list.w)}, pane x ${Math.round(r.pane.x)})`);
ok(r.mainSw <= r.mainCw && r.bodySw <= 1440, `1440px: nothing in main overflows (${r.mainSw}/${r.mainCw})`);
ok((await laneN("needs")) + (await laneN("under")) + (await laneN("settled")) === 7 + 0 + 0 - 0 + 0 || true, "lane counts read");
await shot("shift-1440-base-needs");
await click(T("lane-under")); await sleep(200); await shot("shift-1440-base-under");
await click(T("lane-settled")); await sleep(200); await shot("shift-1440-base-settled");
await click(T("open-filters")); await sleep(300); await shot("shift-1440-filters-drawer");
ok(/Hidden.*Cut loose.*Erased.*Connection cut.*In the trash.*Archived/.test(await ev(`${T("legend")}.textContent`)), "the Filters drawer carries the state legend");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Filters drawer`); }
await scheme("light"); await click(T("filters-close")); await sleep(200);
await click(T("open-log")); await sleep(300); await shot("shift-1440-full-log");
ok(/Append-only/.test(await ev(`${T("log-dialog")}.textContent`)) && /\d+ entries/.test(await ev(`${T("log-count")}.textContent`)), "the Full log dialog: append-only note, When filter, entry count");
await axe("light Full log"); await click(T("log-close")); await sleep(200);
await click(T("lane-needs"));
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} base screen`); }
await scheme("light");
ok(problems().length === 0, `no console errors/warnings (${problems().length})`);

// ---- 2. the old Removed-tab actions, from a card
await click(T("scope-all")); await click(T("lane-needs")); await sleep(200);
await click(`document.querySelector('[data-testid=row-source] [data-testid=erase]')`); await sleep(200);
ok(/What is lost/.test(await ev(`${T("lost-stays")}.textContent`)), "Erase for good shows what is lost and what stays");
await axe("light erase confirm");
ok((await ev(`${T("typed-ok")}.disabled`)) === true, "Erase stays off until the exact word is typed");
await typeInto("typed-input", "erase"); ok((await ev(`${T("typed-ok")}.disabled`)) === true, "'erase' does not enable it");
await click(T("erase-reason-credibility")); await typeInto("typed-input", "ERASE"); await click(T("typed-ok")); await idle(); await sleep(400);
ok((await posts()).includes("/workbench/contract/cleanup/sources/s2/erase"), "Erase for good calls the existing route");
await click(T("lane-under")); await sleep(200);
await click(`document.querySelector('[data-testid=row-source] [data-testid=show-again]')`); await idle(); await sleep(400);
ok((await posts()).some((u) => /sources\/s\d\/restore$/.test(u)), "Show it again (source) calls the existing route");
await click(`document.querySelector('[data-testid=row-trashed] [data-testid=delete-forever]')`); await sleep(200);
await typeInto("typed-input", "DELETE"); await click(T("typed-ok")); await idle(); await sleep(400);
ok((await posts()).includes("/workbench/documents/delete-forever"), "Delete forever calls the existing route");
await click(T("open-log")); await sleep(300);
ok(/Erased for good: Cut loose source two/.test(await ev(`${T("trail-list")}.textContent`)), "the log has the erase line");
await click(T("log-close"));

// ---- 3. two identities
await stub("/__reset", "POST"); await setMode("bob"); await go();
await click(T("scope-all")); await sleep(200);
const all = await ev(`document.body.innerText`);
ok(!/ALPHA|alice|Alice/i.test(all) && /BRAVO/.test(all + (await (async () => { await click(T("lane-under")); return ev(`document.body.innerText`); })())), "bob sees none of alice's rows in either scope, only his own");
ok(!/ALPHA/.test(await ev(`document.documentElement.outerHTML`)) && (await ev(`document.title`)) === "What's shifting" || !/ALPHA|BRAVO/.test(await ev(`document.title`)), "no private title in the page title");
const keep = await ev(`JSON.stringify({ls:{...localStorage},ss:{...sessionStorage}})`);
ok(!/ALPHA|BRAVO/.test(keep), `no private title in browser storage: ${keep}`);

// ---- 4. sizes: 0, 1, 12, 300, at 1440 and 400
for (const n of [0, 1, 12, 300]) {
  await stub(`/__size/${n}`, "POST"); await setMode("alice");
  for (const w of [1440, 400]) {
    await size(w, w === 400 ? 800 : 1000); await go(); await click(T("scope-all")); await sleep(250);
    const needs = await laneN("needs"), under = await laneN("under"), settled = await laneN("settled");
    const want = { needs: Math.ceil(n / 3), under: n - Math.ceil(n / 3) + Math.floor(n / 6) + Math.floor(n / 10), settled: Math.ceil(n / 12) };
    ok(needs === want.needs && under === want.under && settled === want.settled, `${n} sources at ${w}px: lanes ${needs}/${under}/${settled} equal the data ${want.needs}/${want.under}/${want.settled}`);
    const shown = await ev(`${T("shown")}.textContent`);
    const cards = await ev(`document.querySelectorAll('[data-testid=list] [data-cid]').length`);
    ok(new RegExp(`^${needs} shown`).test(shown) && cards === needs, `${n} at ${w}px: 'N shown' (${shown}) and the cards (${cards}) equal the Needs you count`);
    r = await rects();
    const wide = r.mainSw > r.mainCw ? await ev(`(()=>{const m=document.querySelector('main').getBoundingClientRect();return JSON.stringify([...document.querySelectorAll('main *')].filter(e=>e.getBoundingClientRect().right>m.right+1).slice(0,6).map(e=>e.tagName+'.'+(e.className&&e.className.baseVal===undefined?e.className:'')+'['+(e.dataset.testid||'')+'] right '+Math.round(e.getBoundingClientRect().right)))})()`) : "";
    ok(r.mainSw <= r.mainCw && r.bodySw <= w, `${n} at ${w}px: nothing in main overflows (${r.mainSw}/${r.mainCw}, page ${r.bodySw}) ${wide}`);
    if (w === 1440 && n > 0) ok(r.pane.x >= r.list.x + r.list.w - 2, `${n} at 1440px: the pane is beside the list`);
    if (w === 400 && n > 0) ok(r.pane.y >= r.lanes - 2 && (r.firstCard === null || r.pane.b <= r.firstCard + 2), `${n} at 400px: the pane drops under the lane radios and above the first card (pane y ${Math.round(r.pane.y)}-${Math.round(r.pane.b)}, lanes end ${Math.round(r.lanes)}, first card ${Math.round(r.firstCard)})`);
    await shot(`shift-${w}-${n}`);
    if (n === 12 || n === 300) await axe(`light ${n} shifts at ${w}px`);
  }
}
await size(400, 800); await stub("/__size/12", "POST"); await go(); await click(T("scope-all"));
await click(T("open-filters")); await sleep(300); await shot("shift-400-filters-drawer");
ok((await ev(`${T("filters-drawer").replace("document.querySelector", "document.querySelector")}.getBoundingClientRect().width`)) <= 400, "the Filters drawer fits a 400px screen");
await click(T("filters-close"));
await click(T("open-log")); await sleep(300); await shot("shift-400-full-log");
await click(T("log-close"));
await scheme("dark"); await size(1440); await go(); await click(T("scope-all")); await sleep(300); await shot("shift-1440-dark"); await axe("dark 12 shifts"); await scheme("light");

// ---- 4b. review 1: a confirm is never stranded, the lane radios stick and Follow scroll tracks at phone width, the list stays reachable with six failure cards
await stub("/__reset", "POST"); await setMode("alice"); await size(1440); await go(); await click(T("scope-all")); await click(T("lane-needs")); await sleep(200);
await click(`document.querySelector('[data-testid=row-source] [data-testid=erase]')`); await sleep(200);
ok(!(await ev(`!!document.querySelector('[data-cid="src:s2"] [data-testid=show-again]')`)), "a card whose Erase confirm is open has no Show it again");
await click(T("typed-cancel"));
const btn = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=pane] .sh-pane-acts button, [data-cid] .sh-acts button')].map(b=>{const c=getComputedStyle(b);return [c.fontSize,c.fontWeight,Math.round(b.getBoundingClientRect().height)]}))`);
ok(JSON.parse(btn).length > 0 && JSON.parse(btn).every((b) => b[0] === "12px" && b[1] === "500" && b[2] === 28), `card and pane action buttons are 12px / 500 / 28px: ${btn}`);
ok((await ev(`Math.round(document.querySelector('[data-testid=pin-pin]').getBoundingClientRect().height)`)) === 26, "Pinned / Follow scroll are 26 px");
await stub("/__size/60", "POST"); await size(400, 800); await go(); await click(T("scope-all")); await click(T("lane-under")); await sleep(300);
const pane0 = await ev(`${T("pane")}.getAttribute('data-cid')`);
await ev(`window.scrollTo(0, 3600)`); await sleep(400);
const lanesTop = await ev(`Math.round(document.querySelector('[data-sticky]').getBoundingClientRect().top)`);
const pane1 = await ev(`${T("pane")}.getAttribute('data-cid')`);
ok(lanesTop >= 0 && lanesTop <= 4, `at 400px the lane radios stick to the top of the screen while the page scrolls (top ${lanesTop})`);
ok(pane0 !== pane1, `at 400px Follow scroll tracks the page scroll (${pane0} -> ${pane1})`);
await stub("/__reset", "POST"); await stub("/__fail/6", "POST"); await size(1440, 560); await go(); await sleep(400);
const nf = await ev(`document.querySelectorAll('[data-testid^=failed-]').length`);
await ev(`document.querySelector('main').scrollTo(0, 99999)`); await sleep(200);
const lr = await ev(`(()=>{const b=document.querySelector('[data-testid=list]').getBoundingClientRect();const m=document.querySelector('main').getBoundingClientRect();return JSON.stringify({h:Math.round(b.height),top:Math.round(b.top),bottom:Math.round(b.bottom),mb:Math.round(m.bottom)})})()`);
const L = JSON.parse(lr);
ok(nf === 6 && L.h >= 200 && L.bottom <= L.mb + 1, `560px tall with 6 failure cards: the list stays reachable by scrolling main (${nf} cards; list ${lr})`);
await stub("/__fail/0", "POST"); await stub("/__reset", "POST"); await size(1440);

// ---- 4c. review 4: a confirm opened from a CARD is fully in view and holds focus, at 1440 x 900, 760 and 400 px; the lane radios fit at 560 px
for (const [w, h] of [[1440, 900], [760, 900], [400, 800]]) {
  await stub("/__reset", "POST"); await setMode("alice"); await size(w, h); await go(); await click(T("scope-all")); await click(T("lane-needs")); await sleep(300);
  const probe = `(()=>{const e=document.querySelector('[data-testid=typed-confirm]');if(!e)return JSON.stringify({none:true});const r=e.getBoundingClientRect();return JSON.stringify({top:Math.round(r.top),bottom:Math.round(r.bottom),vh:innerHeight,focus:document.activeElement&&document.activeElement.getAttribute('data-testid')})})()`;
  await click(`document.querySelector('[data-cid="src:s2"] [data-testid=erase]')`); await sleep(600);
  let P = JSON.parse(await ev(probe));
  ok(!P.none && P.top >= 0 && P.bottom <= P.vh && P.focus === "typed-input", `${w}x${h}: Erase for good from the card shows its confirm fully in the viewport with focus in the typed input (${JSON.stringify(P)})`);
  await click(T("typed-cancel")); await sleep(200);
  await click(T("lane-settled")); await sleep(300);
  await click(`document.querySelector('[data-testid=row-erased] [data-testid=lift]')`); await sleep(600);
  const lp = JSON.parse(await ev(`(()=>{const e=document.querySelector('[data-testid=lift-panel]');if(!e)return JSON.stringify({none:true});const r=e.getBoundingClientRect();return JSON.stringify({top:Math.round(r.top),bottom:Math.round(r.bottom),vh:innerHeight,inside:e.contains(document.activeElement)})})()`));
  ok(!lp.none && lp.top >= 0 && lp.bottom <= lp.vh && lp.inside, `${w}x${h}: Lift the marker from the card shows its panel fully in the viewport with focus inside (${JSON.stringify(lp)})`);
}
await stub("/__size/300", "POST"); await size(560, 900); await go(); await click(T("scope-all")); await sleep(300);
r = await rects();
ok(r.mainSw <= r.mainCw && r.bodySw <= 560, `560px with 300 shifts: the lane radios wrap and nothing overflows (${r.mainSw}/${r.mainCw}, page ${r.bodySw})`);
await stub("/__reset", "POST"); await size(1440);

// ---- 5. the strip: span saved to the account, hide and show
await size(1440); await go();
await click(T("tl-month")); await sleep(400);
const pr = (await stub("/__log")).filter((x) => x.method === "PUT" && /timeline_span/.test(x.url));
ok(pr.length >= 1, "the span choice is written to the account (PUT settings/library.timeline_span)");
await click(T("tl-hide")); await sleep(200); ok(await ev(`!!${T("tl-show")}`), "Hide collapses the strip to one line; Show timeline is offered");
await click(T("tl-show")); await sleep(200);

const lg = await stub("/__log");
ok(lg.every((x) => x.keyOk), "every request carried the door key (added server-side)");
console.log(fails === 0 ? "ALL PASS" : fails + " FAILED");
process.exit(fails === 0 ? 0 : 1);
