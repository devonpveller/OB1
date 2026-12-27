// rwr-r4-home-chat round 6, the doors in a real browser: every way to choose a chat ends one way (see test/chat-doors.test.tsx for the full table).
//   CHROME=<chrome.exe> DIST=<dist> AXE=<axe.min.js> OUT=<dir> [W=400] node e2e/r4-doors-check.mjs     (BASE default 19400; same stub and server as r4-home-chat-check)
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

const APP = process.cwd(), DIST = process.env.DIST, DIST_BASE = process.env.DIST_BASE, OUT = process.env.OUT, CHROME = process.env.CHROME, AXE = readFileSync(process.env.AXE, "utf8");
const BASE = Number(process.env.BASE || 19400);
mkdirSync(OUT, { recursive: true });
const KEY = "lab" + Math.random().toString(16).slice(2, 10);
const pids = [];
const run = (cmd, args, env) => { const p = spawn(cmd, args, { cwd: APP, env: { ...process.env, ...env }, stdio: "ignore" }); pids.push(p.pid); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

const STUB = `http://127.0.0.1:${BASE}`, NEW = `http://127.0.0.1:${BASE + 1}`, OLD = `http://127.0.0.1:${BASE + 2}`;
run("node", ["e2e/r4-home-chat.stub.mjs"], { STUB_PORT: String(BASE), LAB_KEY: KEY });
run("node", ["serve.mjs"], { PORT: String(BASE + 1), WORKBENCH_APP_DIST: DIST, WORKBENCH_URL: STUB, WORKBENCH_KEY: KEY });
if (DIST_BASE) run("node", ["serve.mjs"], { PORT: String(BASE + 2), WORKBENCH_APP_DIST: DIST_BASE, WORKBENCH_URL: STUB, WORKBENCH_KEY: KEY });
const post = (p, b) => fetch(STUB + p, { method: "POST", body: JSON.stringify(b ?? {}) }).then((r) => r.json());
const get = (p) => fetch(STUB + p).then((r) => r.json());
for (const u of [NEW, ...(DIST_BASE ? [OLD] : [])]) for (let i = 0; i < 60; i++) { try { await fetch(u + "/__health"); break; } catch { await sleep(300); } }
const CDP = BASE + 5;
run(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${join(OUT, "profile")}`, "--no-first-run", "--disable-gpu", "--no-sandbox", "about:blank"], {});
let tgt;
for (let i = 0; i < 60; i++) { try { tgt = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" })).json(); break; } catch { await sleep(500); } }
const ws = new WebSocket(tgt.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const until = async (x, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(x)) return true; await sleep(100); } return false; };
const T = (tid) => `document.querySelector('[data-testid="${tid}"]')`;
const TA = (tid) => `[...document.querySelectorAll('[data-testid="${tid}"]')]`;
const text = (tid) => ev(`${T(tid)}?.textContent ?? null`);
const exists = (tid) => ev(`!!${T(tid)}`);
const click = (tid) => ev(`${T(tid)}.click()`);
const focus = (tid) => ev(`${T(tid)}.focus()`);
const active = () => ev(`document.activeElement?.getAttribute?.('data-testid') ?? document.activeElement?.tagName`);
const key = async (k, code, vk) => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: k, code, windowsVirtualKeyCode: vk, ...(type === "keyDown" && k === "Enter" ? { text: "\r" } : {}) }); };
const enter = () => key("Enter", "Enter", 13);
const shot = async (name, tid) => { if (tid) await ev(`${T(tid)}?.scrollIntoView({ block: "center" })`); await sleep(150); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(OUT, name + ".png"), Buffer.from(r.result.data, "base64")); };
const overflow = () => ev(`(() => { const m = document.querySelector('main') || document.body; const bad = []; for (const el of m.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width && r.right > document.documentElement.clientWidth + 1) bad.push(el.tagName + '.' + el.className); } return document.documentElement.scrollWidth - document.documentElement.clientWidth <= 0 && bad.length === 0; })()`);
const open = async (base, path) => { await send("Page.navigate", { url: base + path }); await sleep(400); };
const axe = async (label, within) => { // within: a selector, to judge only the card and its note line
  await ev(AXE + ";1");
  const r = await ev(`axe.run(${within ? `document.querySelector('${within}').parentElement` : "document"}, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.slice(0,3).map(n=>n.target.join(' '))})))`);
  ok(Array.isArray(r) && r.length === 0, `axe ${label}: ${r?.length} violations ${JSON.stringify(r)}`);
};
const rectOf = (tid) => ev(`(() => { const e = ${T(tid)}; if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left * 10) / 10, Math.round(r.top * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10]; })()`);
const fail = (path, mode, method) => post("/__fail", { path, mode, ...(method ? { method } : {}) });
const heal = () => post("/__fail-clear");
await send("Page.enable"); await send("Runtime.enable");
const reads = () => get("/__log");
const countSince = async (n, re) => (await reads()).slice(n).filter((r) => r.method === "GET" && re.test(r.url)).length;
const ids = await get("/__ids");

const fx = (path, mode, method) => post("/__fail", { path, mode, once: true, ...(method ? { method } : {}) });
const posted = async () => (await reads()).filter((r) => r.method === "POST" && r.url === "/workbench/rooms").length;
const room = () => ev(`new URLSearchParams(location.search).get("room")`);
const focused = () => ev(`(() => { const a = document.activeElement; if (!a || a === document.body) return "BODY"; return a.getAttribute("data-testid") + (a.getAttribute("data-room") ? ":" + a.getAttribute("data-room") : ""); })()`);
const gone = (tid) => `!${T(tid)}`;
const byKey = async (expr) => { await ev(`${expr}.focus()`); await enter(); }; // a real press: the browser itself drops the focus of a removed or disabled button
const tid = (t) => T(t);
const rowOf = (id) => `document.querySelector('[data-testid="chat-row"][data-room="${id}"]')`;
const fresh = async (path = "/chat") => { await heal(); await post("/__mode/alice"); await open(NEW, path); await until(`!!${tid("chat-list")} && ${gone("chat-loading")} && !${TA("chat-row-title")}.some(e => e.textContent === "...")`); await sleep(200); };
const subject = async (which) => { await byKey(tid("new-chat")); await until(`!!${tid("about-" + which)}`); await byKey(tid("about-" + which)); };
const pickDoc = async (n) => {
  if (!(await exists("picker-q"))) await subject("document");
  await until(`!!${tid("picker-q")}`);
  await ev(`(() => { const i = ${tid("picker-q")}; if (i.value === "document") return; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, "document"); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(`[...(${tid("picker-list")}?.querySelectorAll('[role=option]') ?? [])].some(o => o.textContent.includes("document number ${n}"))`);
  await ev(`[...${tid("picker-list")}.querySelectorAll('[role=option]')].find(o => o.textContent.includes("document number ${n}")).click()`);
  await byKey(tid("picker-ok"));
};
const settled = async (id, label) => {
  const good = await until(`new URLSearchParams(location.search).get("room") === ${JSON.stringify(id)} && !!${tid("chat-open")} && ${gone("chat-open-loading")} && ${gone("chat-open-card")} && ${gone("about")}`, 8000);
  await sleep(300);
  ok(good && (await focused()) === "chat-row:" + id, `${label}: the chat is open, nothing waits, the keyboard is on its row (${await focused()})`);
};
await send("Emulation.setDeviceMetricsOverride", { width: Number(process.env.W || 1440), height: 900, deviceScaleFactor: 1, mobile: false });
await post("/__plant", { docs: 3 });

await fresh();
await subject("library"); await settled(ids.rLibrary, "The library by keyboard");
await subject("library"); await settled(ids.rLibrary, "D-b: The library while the library chat is open");
await subject("idea"); await until(`${TA("about-idea-row")}.length > 0`); await byKey(`${TA("about-idea-row")}.find(e => e.textContent.includes("ALPHA Plan"))`); await settled(ids.rIdea, "An idea by keyboard");
await pickDoc(1); await settled(ids.rDoc, "A document by keyboard");

await fresh();
await fx("/workbench/documents/state", "slow:2500");
let n = await posted();
await pickDoc(2); await sleep(200); await pickDoc(1);
await settled(ids.rDoc, "D-a: document 2 then document 1, the older look-up answers last");
await sleep(2800);
ok((await posted()) === n + 1 && (await room()) === ids.rDoc, `D-a: ... one POST in all, and the newer one stays (${(await posted()) - n})`);

await fresh(); await byKey(rowOf(ids.rSession)); await settled(ids.rSession, "a row of the list");
await fx("/workbench/documents/state", "slow:2000"); n = await posted();
await pickDoc(1); await sleep(200); await ev(`history.back()`); await sleep(2600);
ok((await posted()) === n && (await exists("chat-open-loading")) === false, `D-a: a document chosen, then Back: no POST, nothing waits (${(await posted()) - n})`);

await fresh();
await fx("/workbench/documents/state", "slow:2000"); n = await posted();
await pickDoc(1); await sleep(200); await subject("idea"); await sleep(2600);
ok((await posted()) === n && (await exists("about-idea-row")) && (await room()) === null, `D-a: a document chosen, then "An idea" browsed: the list stays, nothing opens behind it`);
await byKey(`[...${tid("about")}.querySelectorAll('button')].find(b => b.textContent === "Cancel")`);
ok(await until(`document.activeElement === ${tid("new-chat")}`, 3000), `Cancel gives the keyboard back to New chat (${await focused()})`);

await fresh(); await byKey(rowOf(ids.rLibrary)); await settled(ids.rLibrary, "the library row");
await fx("/workbench/rooms", "after:500", "POST");
await subject("library"); await until(`!!${tid("chat-open-failed")}`); await sleep(300);
ok((await focused()) === "fc-retry", `a lost open: the keyboard is on the card's Retry (${await focused()})`);
await byKey(tid("fc-retry")); await settled(ids.rLibrary, "D-b: the lost-open card over the library chat, Retry");

await fresh();
await fx("/workbench/documents/state", "status:500");
await pickDoc(1); await until(`!!${tid("about-doc-failed")}`); await sleep(300);
ok((await focused()) === "fc-retry", `a look-up that fails: the keyboard is on the card's Retry (${await focused()})`);
await byKey(tid("fc-retry")); await settled(ids.rDoc, "D-c: the document card, Retry by keyboard");

await fresh();
await fx(`/workbench/rooms/${ids.rIdea}`, "status:503"); await byKey(rowOf(ids.rIdea)); await until(`!!${tid("chat-open-failed")}`); await sleep(300);
await fx(`/workbench/rooms/${ids.rIdea}`, "slow:1000"); await byKey(tid("fc-retry")); await sleep(300);
ok((await exists("chat-open-failed")), "a read card stays while its Retry reads");
await settled(ids.rIdea, "the read card, Retry by keyboard");

await fresh(); await byKey(rowOf(ids.rIdea)); await settled(ids.rIdea, "a row"); await byKey(rowOf(ids.rChoice)); await settled(ids.rChoice, "another row");
await ev(`document.activeElement.blur(); history.back()`); await settled(ids.rIdea, "Back to the chat before");
await ev(`document.activeElement.blur(); history.back()`);
ok(await until(`!!${tid("chat-none")} && document.activeElement === ${tid("new-chat")}`, 4000), `Back to /chat: the keyboard is on New chat (${await focused()})`);

await fresh(); await byKey(rowOf(ids.rIdea)); await settled(ids.rIdea, "a row");
await ev(`history.pushState({}, "", "/chat?about=library"); history.pushState({}, "", "/chat?room=${ids.rIdea}"); document.activeElement.blur(); history.back()`);
await settled(ids.rLibrary, "Back to an ?about= address (the browser's own popstate)");

for (const p of pids) { try { process.kill(p); } catch { /* already gone */ } }
console.log(fails ? `${fails} check(s) FAILED` : "all checks passed");
process.exit(fails ? 1 : 0);
