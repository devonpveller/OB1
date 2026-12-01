// Headless-Chromium e2e for Settings > Attention (rwr-attention-api, acceptance 12: every line a user can see), as two people
// (alice, bob), driven over CDP. Run by run-attention-e2e.ps1 inside an --internal lab network with the stub in attention.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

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
// ---- Settings > Attention in a real browser, two people
const T = (c, id) => text(c, `[data-testid=${id}]`);
const click = (c, id) => c.ev(`document.querySelector('[data-testid=${id}]').click()`).then(() => sleep(300));
const disabled = (c, id) => c.ev(`document.querySelector('[data-testid=${id}]')?.disabled`);
const typeIn = async (c, id, s) => { await c.ev(`(()=>{const e=document.querySelector('[data-testid=${id}]');e.focus();e.select&&e.select()})()`); await c.send("Input.insertText", { text: s }); await sleep(150); };
const A = await client();
await A.scheme("light");
await setMode("alice");
await A.go("/settings");
await section(A, "attention");
ok(await A.waitFor(`!!document.querySelector('[data-testid=attention]')`), "E1 Settings > Attention opens the panel");
const notice = (await T(A, "attention-notice")) || "";
for (const w of ["opens", "minutes", "cites", "searches", "research", "discussion", "saves", "Never kept", "typed", "Insights and suggestions", "no model", "this server", "12 weeks"]) ok(notice.includes(w), `E2 the notice says "${w}" before anything is switched on`);
ok(!!(await T(A, "attention-ask")) && (await T(A, "attention-controls")) === null, "E3 off until asked: the question is shown, no controls");
ok((await stub("/__wire")).filter((w) => /attention/.test(w.url) && w.method !== "GET").length === 0, "E4 opening the panel wrote nothing");
await click(A, "attention-yes");
ok(await A.waitFor(`/on/.test(document.querySelector('[data-testid=attention-state]')?.textContent||'')`), `E5 switch on: ${await T(A, "attention-state")}`);
ok((await T(A, "attention-ask")) === null, "E6 asked once: the question is gone after the answer");
await A.go("/settings"); await section(A, "attention"); await A.waitFor(`!!document.querySelector('[data-testid=attention]')`);
ok((await T(A, "attention-ask")) === null && /on/.test((await T(A, "attention-state")) || ""), "E7 and stays answered after a reload (the server's record, not the browser's)");
// alice's events (planted through the stub as alice): the panel counts them
await fetch("http://stub:9000/workbench/contract/attention/events", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ events: [{ topic: "alicesecrettopic", kind: "open" }, { topic: "alicesecrettopic", kind: "save" }, { topic: "x", kind: "cite" }] }) });
await A.go("/settings"); await section(A, "attention"); await A.waitFor(`!!document.querySelector('[data-testid=attention]')`);
ok(/3 events are held for you/.test(await A.ev(`document.querySelector('[data-testid=attention]').innerText`)), "E8 the count of held events is shown");
await click(A, "attention-pause");
ok(/paused/.test((await T(A, "attention-state")) || "") && !!(await T(A, "attention-resume")), "E9 Pause shows paused and a Resume");
await click(A, "attention-resume");
ok(/on/.test((await T(A, "attention-state")) || ""), "E10 Resume");
await typeIn(A, "attention-topic", "Alice Hidden Topic");
await click(A, "attention-untrack");
ok(await A.waitFor(`/alice-hidden-topic/.test(document.querySelector('[data-testid=attention-untracked]')?.textContent||'')`), `E11 don't track a topic: listed as its slug (${await T(A, "attention-untracked")})`);
ok(await disabled(A, "attention-clear"), "E12 Clear history is disabled until the phrase is typed");
await typeIn(A, "attention-clear-typed", "clear histor");
ok(await disabled(A, "attention-clear"), "E13 and stays disabled for a near miss");
await typeIn(A, "attention-clear-typed", "clear history");
ok(!(await disabled(A, "attention-clear")), "E14 enabled with the exact phrase");
await click(A, "attention-clear");
ok(await A.waitFor(`/Deleted 3 events/.test(document.querySelector('[data-testid=attention-msg]')?.textContent||'')`), `E15 Clear history deletes them: ${await T(A, "attention-msg")}`);
ok(/No events are held for you/.test(await A.ev(`document.querySelector('[data-testid=attention]').innerText`)), "E16 and the count is 0");
ok(A.problems().length === 0, `E17 no console errors (${A.problems().length})`);
await axe(A, "light Settings > Attention (alice, on, a topic not tracked)");
// ---- bob: nothing of alice's anywhere
await setMode("bob");
const Bc = await client();
await Bc.scheme("dark");
await Bc.go("/settings");
await section(Bc, "attention");
await Bc.waitFor(`!!document.querySelector('[data-testid=attention]')`);
const html = await Bc.ev(`document.documentElement.outerHTML`);
ok(!!(await T(Bc, "attention-ask")), "E18 bob is asked (alice's answer is not his)");
ok(!/alice-hidden-topic|alicesecrettopic|u-alice/.test(html), "E19 bob's page holds nothing of alice's (not even hidden)");
const bw = (await stub("/__wire")).filter((w) => w.mode === "bob" && /attention/.test(w.url));
ok(bw.length > 0 && bw.every((w) => !/alice|"rows":[1-9]/.test(w.body)), `E20 no attention response sent to bob holds alice's topic, subject or count (${bw.length})`);
await axe(Bc, "dark Settings > Attention (bob, asked)");
await Bc.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
await Bc.go("/settings"); await section(Bc, "attention");
ok(!(await Bc.ev(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`)), "E21 at 390 px the panel does not scroll sideways");
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
