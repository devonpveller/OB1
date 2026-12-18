// Headless-Chromium e2e for the Library time strip (rwr-lib-timeline), driven over CDP with REAL pointer input (Input.dispatchMouseEvent). Run by
// run-timeline-e2e.ps1 inside an --internal lab network with the stub in timeline.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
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



// ---- planted data: today is the real UTC day; alice has saves on several days and attention on others; bob has nothing
await stub("/__reset", "POST"); await setMode("alice"); await scheme("light");
const DAY = 86400000;
const todayN = Math.floor(Date.now() / DAY);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ds = (ago) => { const t = new Date((todayN - ago) * DAY); return `${t.getUTCDate()} ${MON[t.getUTCMonth()]}`; };
const rng = (a, b) => { const x = new Date((todayN - a) * DAY), y = new Date((todayN - b) * DAY); return x.getUTCMonth() === y.getUTCMonth() ? `${x.getUTCDate()}\u2013${ds(b)}` : `${ds(a)}\u2013${ds(b)}`; };
const isoOf = (ago) => new Date((todayN - ago) * DAY).toISOString().slice(0, 10);
const post = (p, b) => stub(p, "POST", b);
let item = 1;
for (const [ago, n] of [[0, 2], [1, 1], [2, 3], [5, 1], [6, 2], [12, 4]]) for (let c = 0; c < n; c++) await post("/__saved-at", { person: "alice", item: item++, kind: "reading", daysAgo: ago });
await post("/__days/alice", { daysAgo: 0, points: 5.5 }); await post("/__days/alice", { daysAgo: 3, points: 2 }); await post("/__days/bob", { daysAgo: 1, points: 99 });
const T2 = (id) => `[data-testid=${id}]`;
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const account = async (p) => (await (await fetch(`http://stub:9000/__account/${p}`)).json());
const spanOf = async (p) => (await account(p))["library.timeline_span"]?.value;
const stripReady = () => waitFor(`document.querySelector('[data-testid=timeline]') !== null && !document.body.innerText.match(/Reading the dates|Reading your Saved list/)`);
const spanOn = () => ev(`document.querySelector('[data-testid=tl-span] [aria-checked=true]')?.textContent ?? null`);
const rect = (sel) => ev(`JSON.stringify((()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}})())`).then(JSON.parse);
const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
const barX = async (k, n) => { const r = await rect(T2("tl-bars")); return r.l + ((k + 0.5) / n) * r.w; };
const barY = async () => { const r = await rect(T2("tl-bars")); return r.t + r.h / 2; };
const drag = async (x1, x2, y) => { await mouse("mouseMoved", x1, y, { buttons: 0 }); await mouse("mousePressed", x1, y); const steps = 6; for (let i = 1; i <= steps; i++) await mouse("mouseMoved", x1 + ((x2 - x1) * i) / steps, y); await mouse("mouseReleased", x2, y); await sleep(150); };
const filterText = () => text(T2("tl-filter"));
const savedShown = () => count(T2("saved-row"));
const stor = () => ev(`JSON.stringify({ls:{...localStorage},ss:{...sessionStorage},cookie:document.cookie})`).then(JSON.parse);


const savedReady = () => waitFor(`document.querySelector('[data-testid=saved][data-ready=true]') !== null`);

const shot = async (name) => { try { const { writeFileSync, existsSync } = await import("node:fs"); if (!existsSync("/shots")) return; const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`/shots/${name}.png`, Buffer.from(r.result.data, "base64")); } catch { /* screenshots are for the artboard comparison only */ } };

// ---- 1. one strip above the lists of the four tabs, meaning per tab (R1: a real layout check, not only DOM order)
const tabs = [["/library", "When it joined"], ["/library/for-document", "When it joined"], ["/library/saved", "When you saved it"], ["/library/insights", "Attention in this period"]];
for (const [path, meaning] of tabs) {
  await go(path); await stripReady(); await sleep(300);
  ok((await text(T2("tl-meaning"))) === meaning, `${path}: the strip says "${meaning}"`);
  const s = await rect(T2("timeline")), rv = await rect(T2("strip"));
  const below = await ev(`(()=>{const t=document.querySelector('[data-testid=timeline]');const l=document.querySelector('[data-testid=saved], [data-testid=fd-lock], [data-testid=fd], [data-testid=discover], [data-testid=ins], [data-testid=ins-optin]');return l? (t.compareDocumentPosition(l)&4)!==0 : false})()`);
  ok(s && rv && s.b <= rv.t + 1 && below, `${path}: the strip (bottom ${Math.round(s?.b)}) is above Recently viewed (top ${Math.round(rv?.t)}) and above the list`);
  ok((await count(T2("timeline"))) === 1, `${path}: exactly one strip`);
  ok(s.h < 140, `${path}: the strip is slim (${Math.round(s.h)} px with its notes)`);
}
await go("/library"); await stripReady(); await sleep(400); await shot("discover");
await go("/library/private"); await sleep(500);
ok((await count(T2("timeline"))) === 1, "the old Only me address is Saved with its chip, so it has the Saved strip (rwr-lib-saved-fid)");

// ---- 2. Saved: bars are saves per day, the default span, the presets
await go("/library/saved"); await stripReady();
ok((await spanOn()) === "This week", "the default span is This week");
ok((await count(T2("tl-col"))) === 7, "seven bars for This week");
ok(JSON.stringify(await attr(T2("tl-col"), "data-n")) === JSON.stringify(["2", "1", "0", "0", "3", "1", "2"]), `saves per day: ${JSON.stringify(await attr(T2("tl-col"), "data-n"))}`);
await click(T(`tl-month`)); await waitFor(`document.querySelectorAll('[data-testid=tl-col]').length===30`);
ok((await spanOn()) === "This month" && (await count(T2("tl-col"))) === 30, "This month draws thirty bars");
await waitFor(`true`); await sleep(400);
ok((await spanOf("alice")) === "this_month", `This month is written to alice's account (${await spanOf("alice")})`);
await click(T(`tl-week`)); await sleep(400);
ok((await spanOf("alice")) === "this_week", "This week is written back");

// ---- 3. brush select with real pointer input
await go("/library/saved"); await stripReady(); await savedReady();
const y = await barY();
ok((await savedShown()) === 13, "13 saved rows before any range");
await drag(await barX(4, 7), await barX(6, 7), y);
ok(await ev(`document.querySelector('[data-testid=tl-band]') !== null`), "dragging across the bars shows the band");
ok((await filterText()).startsWith(`Saved ${rng(2, 0)}`), `the chip names the days: ${await filterText()}`);
await shot("saved");
ok((await savedShown()) === 6, "the list is filtered to the days selected (6 rows)");
ok((await text(T2("tl-hidden"))).startsWith("7 hidden by the time filter"), `hidden items are counted: ${await text(T2("tl-hidden"))}`);
ok(await ev(`!!document.querySelector('[data-testid=tl-handle-left]') && !!document.querySelector('[data-testid=tl-handle-right]')`), "the band has two handles");
// resize by the left handle
const hl = await rect(T2("tl-handle-left"));
await mouse("mouseMoved", hl.l + hl.w / 2, hl.t + hl.h / 2, { buttons: 0 }); await mouse("mousePressed", hl.l + hl.w / 2, hl.t + hl.h / 2);
const xl = await barX(2, 7); for (let i = 1; i <= 5; i++) await mouse("mouseMoved", hl.l + hl.w / 2 + ((xl - hl.l - hl.w / 2) * i) / 5, hl.t + hl.h / 2);
await mouse("mouseReleased", xl, hl.t + hl.h / 2); await sleep(150);
ok((await filterText()).startsWith(`Saved ${rng(4, 0)}`), `a handle resizes the band: ${await filterText()}`);
// move the band: press inside, slide left by two bars
await go("/library/saved"); await stripReady(); await savedReady();
await drag(await barX(4, 7), await barX(5, 7), y);
await drag(await barX(4, 7), await barX(2, 7), y);
ok((await filterText()).startsWith(`Saved ${rng(4, 3)}`), `dragging inside the band moves it: ${await filterText()}`);
// a click on a bar picks that day, a tooltip says the day and the count
await mouse("mouseMoved", await barX(4, 7), y, { buttons: 0 }); await sleep(150);
ok(/ 3 items$/.test((await text(T2("tl-tip"))) ?? ""), `the hover tooltip says the day and the count: ${await text(T2("tl-tip"))}`);
await mouse("mousePressed", await barX(4, 7), y); await mouse("mouseReleased", await barX(4, 7), y); await sleep(150);
ok((await filterText()).startsWith(`Saved ${ds(2)}`) && (await savedShown()) === 3, `a click on a bar picks that day (${await filterText()}, ${await savedShown()} rows)`);
// clear: double-click, x on the band, x on the chip, show all
await ev(`document.querySelector('[data-testid=tl-bars]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`); await sleep(150);
ok(!(await ev(`document.querySelector('[data-testid=tl-band]') !== null`)) && (await savedShown()) === 13, "double-click clears the range");
await drag(await barX(1, 7), await barX(3, 7), y);
await click(T("tl-band-clear")); await sleep(150);
ok(!(await ev(`document.querySelector('[data-testid=tl-band]') !== null`)), "the x on the band clears it");
await drag(await barX(1, 7), await barX(3, 7), y);
await click(T("tl-show-all")); await sleep(150);
ok((await savedShown()) === 13 && (await count(T2("tl-hidden"))) === 0, "'show all' puts the hidden items back");
ok((await spanOf("alice")) === "this_week", "the selected range was never stored (the account still holds this_week)");

// ---- 4. Custom: the calendar
await go("/library/saved"); await stripReady(); await savedReady();
await click(T("tl-custom")); await waitFor(`document.querySelector('[data-testid=tl-cal]') !== null`);
ok((await ev(`document.querySelector('[data-testid=tl-cal]').getAttribute('role')`)) === "dialog", "Custom opens the calendar dialog");
ok((await count("[data-testid=tl-quick]")) === 3, "three quick picks");
const cell = (ago) => `document.querySelector('[data-testid=tl-cell][data-day="${todayN - ago}"]')`;
const first3 = 3;
// pick a range inside the current month if it has room, else step back a month
const mday = new Date(todayN * DAY).getUTCDate();
const lo = mday > 5 ? 4 : 0;
if (mday <= 5) { await click(T("tl-cal-prev")); }
const aAgo = mday > 5 ? 4 : mday + 2, bAgo = mday > 5 ? 1 : mday;
await click(cell(aAgo)); await click(cell(bAgo));
await click(T("tl-cal-apply")); await sleep(500);
ok((await text(T2("tl-custom"))) === `Custom: ${rng(aAgo, bAgo)}`, `Apply shows 'Custom: ${rng(aAgo, bAgo)}': ${await text(T2("tl-custom"))}`);
ok((await filterText()).startsWith(`Saved ${rng(aAgo, bAgo)}`), "the list is filtered to the applied range");
ok((await spanOf("alice")) === `custom:${isoOf(aAgo)}..${isoOf(bAgo)}`, `the custom span is on the account: ${await spanOf("alice")}`);
await axe("Saved with a custom range (light)");
await click(T("tl-custom")); await waitFor(`document.querySelector('[data-testid=tl-cal]') !== null`);
await click(cell(0)); await click(T("tl-cal-cancel")); await sleep(300);
ok((await text(T2("tl-custom"))) === `Custom: ${rng(aAgo, bAgo)}` && (await spanOf("alice")) === `custom:${isoOf(aAgo)}..${isoOf(bAgo)}`, "Cancel keeps the old span");
await click(T("tl-custom")); await waitFor(`document.querySelector('[data-testid=tl-cal]') !== null`);
await shot("custom-range-picker");
await axe("calendar open (light)"); await scheme("dark"); await axe("calendar open (dark)"); await scheme("light");
await view(400); await inner("calendar open, 400 px"); await view(1440);
await click(T("tl-cal-cancel"));

// ---- 5. the span survives a reload and a second browser, and is not in browser storage
await go("/library/saved"); await stripReady();
ok((await text(T2("tl-custom"))) === `Custom: ${rng(aAgo, bAgo)}`, "after a reload the span is the one chosen");
ok(!(await ev(`document.querySelector('[data-testid=tl-band]') !== null`)), "... and the selected range is not remembered");
const s2 = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws2 = new WebSocket(s2.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws2.onopen = r));
let id2 = 0; const w2 = new Map();
ws2.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && w2.has(d.id)) { w2.get(d.id)(d); w2.delete(d.id); } };
const send2 = (method, params = {}) => new Promise((r) => { const i = ++id2; w2.set(i, r); ws2.send(JSON.stringify({ id: i, method, params })); });
await send2("Page.enable"); await send2("Network.setCacheDisabled", { cacheDisabled: true });
await send2("Storage.clearDataForOrigin", { origin, storageTypes: "all" }).catch(() => {});
await send2("Page.navigate", { url: origin + "/library/saved" });
let second = null;
for (let i = 0; i < 60 && !(second ?? "").startsWith("Custom:"); i++) { await sleep(250); const r = await send2("Runtime.evaluate", { expression: `document.querySelector('[data-testid=tl-custom]')?.textContent ?? null`, returnByValue: true }); second = r.result?.result?.value; }
ok(second === `Custom: ${rng(aAgo, bAgo)}`, `a second browser (cleared storage) opens on the same span: ${second}`);
ws2.close();
const st = await stor();
ok(Object.keys(st.ls).every((k) => k === "workbench.theme") && Object.keys(st.ss).length === 0 && st.cookie === "", `the only thing in browser storage is workbench.theme: ${JSON.stringify(st)}`);
ok(!JSON.stringify(st).match(/timeline|custom:|this_week|this_month/), "no span anywhere in browser storage");

// ---- 6. Insights: attention per day (the stub answers the days read of rwr-ins-api-a)
await go("/library/insights"); await stripReady(); await sleep(400);
await click(T("tl-week")); await sleep(500);
ok(JSON.stringify(await attr(T2("tl-col"), "data-n")) === JSON.stringify(["0", "0", "0", "2", "0", "0", "5.5"]), `attention per day: ${JSON.stringify(await attr(T2("tl-col"), "data-n"))}`);
ok(!(await ev(`document.body.innerText`)).includes("99"), "bob's attention is not on alice's strip");
await post("/__days-state/alice", { state: "paused" }); await click(T("tl-month")); await click(T("tl-week")); await sleep(500);
ok(await ev(`document.querySelector('[data-testid=tl-off]') !== null`), "attention off or paused: the strip says so");
await post("/__days-state/alice", { state: "on" });

// ---- 7. R4: a failed read says what happened, with Retry and Show details
await go("/library/saved"); await stripReady(); await click(T("tl-month")); await sleep(500);
ok((await spanOf("alice")) === "this_month", "alice's remembered span is This month before the read fails");
await post("/__fail", { what: "settings" });
await go("/library/saved"); await sleep(1200);
ok(await ev(`document.querySelector('[data-testid=tl-span-error]') !== null`), "a failed span read is said");
ok(!/relation user_settings|database says/.test(await ev(`document.body.innerText`)), "... without the server's own text");
await click(T("tl-span-details-btn"));
ok((await text(T2("tl-details"))) === "Reading GET /workbench/settings: HTTP 500", `Show details: ${await text(T2("tl-details"))}`);
await post("/__fail", { what: null }); await click(T("tl-span-retry")); await sleep(800);
ok((await count(T2("tl-span-error"))) === 0 && (await spanOn()) === "This month", `Retry brings the remembered span back (${await spanOn()})`);
await post("/__fail", { what: "days" });
await go("/library/insights"); await sleep(1200);
ok(await ev(`document.querySelector('[data-testid=tl-feed-error]') !== null && document.querySelector('[data-testid=tl-feed-retry]') !== null`), "a failed days read says so, with Retry");
await post("/__fail", { what: null }); await click(T("tl-feed-retry")); await sleep(800);
ok((await count(T2("tl-feed-error"))) === 0, "Retry reads the days again");

// ---- 8. overflow at 400 px on every tab, and axe in both colour schemes
for (const [path] of tabs) {
  await go(path); await stripReady(); await sleep(300);
  await view(400); await inner(`${path}, strip`); await view(1440);
}
await go("/library/saved"); await stripReady(); await savedReady();
await drag(await barX(4, 7), await barX(6, 7), await barY()).catch(() => {});
await view(400); await inner("Saved with a selected range"); await view(1440);
await axe("Saved strip (light)"); await scheme("dark"); await axe("Saved strip (dark)"); await scheme("light");
await go("/library/insights"); await stripReady(); await axe("Insights strip (light)");
await go("/library"); await stripReady(); await axe("Discover strip (light)");

// ---- 9. hide, and the hidden state is remembered
await go("/library/saved"); await stripReady();
await click(T("tl-hide")); await sleep(500);
ok((await text(T2("tl-show"))).endsWith("Show timeline") && (await count(T2("tl-bars"))) === 0, "Hide leaves a one-line chip");
await go("/library/saved"); await sleep(800);
ok((await count(T2("tl-show"))) === 1, "the hidden strip stays hidden after a reload");
await click(T("tl-show")); await sleep(400);

// ---- 10. two people: B never sees A's span; switching person clears it without a reload
await go("/library/saved"); await stripReady(); await savedReady();
await drag(await barX(4, 7), await barX(6, 7), await barY());
ok(await ev(`document.querySelector('[data-testid=tl-band]') !== null`), "alice has a range selected");
const avatarA = await text(T2("avatar"));
const aliceBefore = await spanOf("alice");
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent !== ${JSON.stringify(avatarA)}`, 45000), "bob arrives on the page without a reload");
await sleep(800);
ok((await spanOn()) === "This week" && (await count(T2("tl-band"))) === 0 && (await count(T2("tl-filter"))) === 0, "alice's span and range are gone: bob starts on This week with no range");
ok(!/Custom: /.test(await ev(`document.body.innerText`)), "no trace of alice's custom span on bob's page");
ok((await spanOf("bob")) === undefined, "the switch wrote nothing for bob");
await go("/library/saved"); await stripReady();
ok((await spanOn()) === "This week", "bob, after a reload, still sees his own (default) span, never alice's");
await click(T("tl-month")); await sleep(500);
ok((await spanOf("bob")) === "this_month" && (await spanOf("alice")) === aliceBefore && aliceBefore !== undefined, `bob's choice is bob's; alice's is untouched (${aliceBefore})`);
await setMode("alice");

// ---- 11. a server without slot 807
await post("/__nokey", { off: true });
await go("/library/saved"); await stripReady();
ok(await ev(`document.querySelector('[data-testid=tl-unsupported]') !== null`), "a server without the key says it cannot keep the span");
await post("/__nokey", { off: false });

// ---- 12. nothing select-like, no console noise
ok((await count("select, datalist")) === 0, "no <select> or <datalist> on the screen");
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
