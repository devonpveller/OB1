// Headless-Chromium e2e for the fix-link arrival and the R4 failure card (rwr-fix-link; helpers copied from settings.e2e.mjs), driven over CDP. Run by run-settings-e2e.ps1 inside an
// --internal lab network with the stub in settings.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";
import { overflowExpr } from "./overflow.mjs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AXE = readFileSync("/axe/axe.min.js", "utf8");

// One browser TAB with its own event log. A second tab is "another browser": the lab clears its storage for the origin first
// and the test checks the page holds nothing, so what it shows can only have come from the account.
async function client() {
  const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const waiting = new Map(); const events = [];
  ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
  for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const key = async (k, code, vk) => {
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk });
  };
  const go = async (path) => {
    events.length = 0;
    await send("Page.navigate", { url: origin + path });
    for (let i = 0; i < 60; i++) {
      await sleep(150);
      if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && (!document.querySelector('[data-testid=settings]') || !!document.querySelector('[data-testid=spanel]') || !!document.querySelector('[data-testid=settings-failed]'))`)) break;
    }
    await sleep(200);
  };
  const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
  const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
  const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
    || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
  const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
  // type into a field: focus, select all, insert, then Tab away (the field saves when you leave it)
  const type = async (sel, text) => {
    await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.select&&e.select()})()`);
    await send("Input.insertText", { text });
    await key("Tab", "Tab", 9);
  };
  const waitFor = async (expr, ms = 4000) => { for (let t = 0; t < ms; t += 100) { if (await ev(expr)) return true; await sleep(100); } return false; };
  return { send, ev, key, go, reqs, problems, scheme, type, waitFor };
}
const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");

async function axe(c, label) {
  await c.ev(AXE + ";1");
  const r = await c.ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const text = (c, sel) => c.ev(`document.querySelector(${JSON.stringify(sel)})?.textContent?.trim() ?? null`);
const texts = (c, sel) => c.ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const section = (c, id) => c.ev(`document.querySelector('[data-testid=sec-${id}]').click()`).then(() => sleep(150));


const MARK = "PLANTED-SECRET-7c1e";
const failMode = (m) => stub(`/__fail/${m}`, "POST");
async function noOverflow(c, label) {
  const bad = await c.ev(overflowExpr({ scroll: "scrolling", edge: "both" }));
  ok(bad.length === 0, `${label}: no sideways overflow in the page, in main, or inside it (${JSON.stringify(bad)})`);
}
const arrived = (c) => c.waitFor(`!!document.querySelector('[data-testid=arrival-banner]')`);

// ---- 1. the arrival: pane + row, highlighted, banner, scrolled to, Clear highlight
await setMode("alice");
const A = await client();
await A.scheme("light");
await A.go("/settings?pane=user-digest&row=podcast.team&from=podcasts");
ok(await arrived(A), "the arrival banner shows");
ok((await text(A, "[data-testid=section-title]")) === "Daily digest and podcast", "the right pane is open");
ok(/^Opened from Podcasts\./.test((await text(A, "[data-testid=arrival-banner]")) || ""), "the banner reads 'Opened from Podcasts'");
ok(/The team that voices my daily episode/.test((await text(A, "[data-testid=arrival-banner]")) || ""), "and names the row by its label (read from the server, not the address)");
ok((await A.ev(`document.querySelectorAll('[data-arrive]').length`)) === 1 && (await A.ev(`document.querySelector('[data-arrive]').dataset.key`)) === "podcast.team", "exactly that row is marked");
ok((await A.ev(`getComputedStyle(document.querySelector('[data-arrive]')).outlineStyle`)) === "solid" && (await A.ev(`parseFloat(getComputedStyle(document.querySelector('[data-arrive]')).outlineWidth)`)) >= 2, "and drawn with a visible 2 px outline (the artboard's .arrive)");
ok((await A.ev(`(()=>{const r=document.querySelector('[data-arrive]').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()`)), "the row is inside the viewport (scrolled to)");
ok((await A.ev(`document.querySelectorAll('select, datalist').length`)) === 0, "no native select or datalist on the screen");
ok(await A.ev(`document.title`) === "Settings - Research workbench", "the page title is the screen's name only");
ok(await A.ev(`location.search`) === "?pane=user-digest&row=podcast.team&from=podcasts", "the address holds only keys and a screen slug");
ok(((await A.ev(`document.querySelector('[data-testid=arrival-banner] a')?.getAttribute('href')`)) === "/podcasts"), "Back to Podcasts links to the screen");
await axe(A, "arrival (light)");
await A.scheme("dark"); await sleep(200);
await axe(A, "arrival (dark)");
await A.scheme("light");
await A.ev(`[...document.querySelectorAll('[data-testid=arrival-banner] button')].find(b=>b.textContent==='Clear highlight').click()`);
ok(await A.waitFor(`!document.querySelector('[data-testid=arrival-banner]') && !document.querySelector('[data-arrive]')`), "Clear highlight removes the banner and the highlight");
ok((await A.ev(`location.search`)) === "" && (await text(A, "[data-testid=section-title]")) === "Daily digest and podcast", "the address is clean and the pane stays open");
ok(A.problems().length === 0, `no console errors/warnings (${A.problems().length})`);

// ---- 2. a link to a missing row, a missing pane, an admin pane for a person: a plain note, never a blank page
await A.go("/settings?pane=user-digest&row=podcast.gone&from=podcasts");
ok(await arrived(A), "a missing row still shows the banner");
ok(/not on this page/.test((await text(A, "[data-testid=arrival-banner]")) || "") && !/podcast\.gone/.test(await text(A, "[data-testid=arrival-banner]")), "with a plain note that does not echo the key");
ok((await A.ev(`document.querySelectorAll('[data-testid=spanel] [data-key]').length`)) > 0 && (await A.ev(`document.querySelectorAll('[data-arrive]').length`)) === 0, "the pane is there and nothing is highlighted");
await A.go("/settings?pane=admin-digest&row=podcast.archive_destination&from=imports");
ok(await arrived(A) && /not available to you/.test((await text(A, "[data-testid=arrival-banner]")) || ""), "an admin pane for a person says it is not available to them");
ok(!/ADMINONLY/.test(await A.ev(`document.documentElement.outerHTML`)), "and the page holds nothing of the admin tier");
await A.go("/settings?pane=user-digest&from=" + encodeURIComponent("Secret " + MARK));
ok(await arrived(A) && /Opened from a link/.test((await text(A, "[data-testid=arrival-banner]")) || "") && !(await A.ev(`document.documentElement.outerHTML`)).includes(MARK), "an unknown 'from' is never printed");

// ---- 3. 400 px: nothing inside main overflows
const M = await client();
await M.send("Emulation.setDeviceMetricsOverride", { width: 400, height: 800, deviceScaleFactor: 1, mobile: false });
await M.scheme("light");
await M.go("/settings?pane=user-digest&row=podcast.team&from=podcasts");
await arrived(M);
await noOverflow(M, "arrival at 400 px");

// ---- 4. the R4 card: Settings' own failed read (what happened, not fixable, what happens next, Retry, Show details through the allow-list)
await failMode("on");
const F = await client();
await F.send("Emulation.setDeviceMetricsOverride", { width: 400, height: 800, deviceScaleFactor: 1, mobile: false });
await F.scheme("light");
await F.go("/settings");
ok(await F.waitFor(`!!document.querySelector('[data-testid=settings-failed] [data-testid=failure-card]')`), "a failed read shows the failure card");
const card = (await text(F, "[data-testid=failure-card]")) || "";
ok(/What happened:/.test(card) && /Can you fix it\? No/.test(card) && /What happens next:/.test(card), "it says what happened, that you cannot fix it here, and what happens next");
ok((await F.ev(`document.querySelectorAll('[data-testid=failure-card] a').length`)) === 0, "no fix link on the not-fixable branch");
await F.ev(`[...document.querySelectorAll('[data-testid=failure-card] button')].find(b=>b.textContent==='Show details').click()`);
ok(await F.waitFor(`!!document.querySelector('[data-testid=fc-details]')`), "Show details opens");
ok(!(await F.ev(`document.documentElement.outerHTML`)).includes(MARK) && /left out/.test((await text(F, "[data-testid=fc-details]")) || ""), "the planted marker in the server's error text never shows; the count of lines left out does");
await noOverflow(F, "failure card at 400 px");
await axe(F, "failure card (light, 400 px)");
await F.scheme("dark"); await sleep(200);
await axe(F, "failure card (dark, 400 px)");
await failMode("off");
await F.ev(`[...document.querySelectorAll('[data-testid=failure-card] button')].find(b=>/Try again|Retrying/.test(b.textContent)).click()`);
ok(await F.waitFor(`!!document.querySelector('[data-testid=spanel]')`), "Retry reads again and the screen comes back");

ok([A, M].every((c) => c.problems().length === 0), "no console error or warning in the arrival tabs");
ok(F.problems().every((e) => /500|Failed to load resource/i.test(JSON.stringify(e.params))), "the failure tab logged only the stub's own 500 (the failed read the test asked for)");
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
