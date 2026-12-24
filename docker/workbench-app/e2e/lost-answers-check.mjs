// The labs of rw-lost-answers-honest on a LOCAL build: the real stubs (review, settings, appearance, attention), the real serve.mjs, local Chrome over CDP. No image, no container.
// From docker/workbench-app:  npx vite build --outDir <dist> --emptyOutDir
//   CHROME=<chrome.exe> DIST=<dist> OUT=<screenshots dir> node e2e/lost-answers-check.mjs
// It starts, on 127.0.0.1, one stub and one serve.mjs per lab (ports BASE+n and BASE+100+n, BASE default 18900) and one Chrome (CDP port BASE+500), and stops exactly those
// processes at the end, by the PIDs it recorded. Each lab loses answers with the stubs' own switches (e2e/lost-switches.mjs): the write is applied and the answer lost
// (502), the reads go down, a write lands late, a second session acts first. Every check prints PASS / FAIL; exit 1 on any FAIL. Widths 1440 and 400.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const APP = process.env.APP || process.cwd(), DIST = process.env.DIST, OUT = process.env.OUT, CHROME = process.env.CHROME;
const BASE = Number(process.env.BASE || 18900);
mkdirSync(OUT, { recursive: true });
const { uid } = await import(pathToFileURL(join(APP, "e2e", "docs-fake.mjs")).href);
const CPU = "documents/k-a/Hardware/cpu.md", REF = uid(CPU);
const pids = [];
const run = (cmd, args, env) => { const p = spawn(cmd, args, { cwd: APP, env: { ...process.env, ...env }, stdio: "ignore" }); pids.push(p.pid); return p; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

const LABS = { review: 1, settings: 2, appearance: 3, attention: 4 };
const stubUrl = (n) => `http://127.0.0.1:${BASE + LABS[n]}`, appUrl = (n) => `http://127.0.0.1:${BASE + 100 + LABS[n]}`;
for (const n of Object.keys(LABS)) {
  run("node", [`e2e/${n}.stub.mjs`], { STUB_PORT: String(BASE + LABS[n]), LAB_KEY: "lab" });
  run("node", ["serve.mjs"], { PORT: String(BASE + 100 + LABS[n]), WORKBENCH_APP_DIST: DIST, WORKBENCH_URL: stubUrl(n), WORKBENCH_KEY: "lab" });
}
const post = (lab, p, b) => fetch(stubUrl(lab) + p, { method: "POST", body: JSON.stringify(b ?? {}) }).then((r) => r.json());
const get = (lab, p) => fetch(stubUrl(lab) + p).then((r) => r.json());
for (const n of Object.keys(LABS)) { for (let i = 0; i < 60; i++) { try { await fetch(appUrl(n) + "/__health"); break; } catch { await sleep(300); } } }

const CDP = BASE + 500;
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
const text = (tid) => ev(`${T(tid)}?.textContent ?? null`);
const click = (tid) => ev(`${T(tid)}.click()`);
const focus = (tid) => ev(`${T(tid)}.focus()`);
const active = () => ev(`document.activeElement?.getAttribute?.('data-testid') ?? document.activeElement?.tagName`);
const enter = async () => { for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); };
const shot = async (name, tid) => { if (tid) await ev(`${T(tid)}?.scrollIntoView({ block: "center" })`); await sleep(150); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(OUT, name + ".png"), Buffer.from(r.result.data, "base64")); };
const overflow = () => ev(`(() => { const m = document.querySelector('main') || document.body; const bad = []; for (const el of m.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width && r.right > document.documentElement.clientWidth + 1) bad.push(el.tagName + '.' + el.className); } return document.documentElement.scrollWidth - document.documentElement.clientWidth <= 0 && bad.length === 0; })()`);
const open = async (lab, path) => { await send("Page.navigate", { url: appUrl(lab) + path }); await sleep(400); };
await send("Page.enable"); await send("Runtime.enable");
const MAY = (what) => `The answer did not come back, so ${what} may or may not have been saved. Reload the page to see what is saved.`;

for (const w of [1440, 400]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  const tag = (s) => `${w}: ${s}`;

  // ---------- Review ----------
  const changeId = async () => (await get("review", `/workbench/documents/changes?path=${encodeURIComponent(CPU)}&state=open&limit=50`)).changes[0].id;
  const openChange = async () => { await post("review", "/__reset"); const cid = await changeId(); await open("review", `/documents/d/${REF}/review/${cid}`); await until(`!!${T("rev-parts")}`); return cid; };
  const lose = (lab, p) => post(lab, "/__lose", p);
  {
    let cid = await openChange();
    await click("rev-accept-all"); ok(await until(`!${T("rev-merge")}.disabled`), tag("review: merge ready"));
    await lose("review", { method: "POST", re: "/merge$", how: "502", apply: true, readDown: true });
    await click("rev-merge");
    ok(await until(`/may or may not be merged\\. Merge and Discard stay off until the change can be read\\./.test(${T("rev-err")}?.textContent ?? '')`), tag("review: merge unknown, exact words"));
    ok(await ev(`${T("rev-merge")}.disabled && ${T("rev-discard")}.disabled`), tag("review: Merge and Discard are off"));
    await shot(`review-unknown-${w}`, "rev-err");
    // keyboard: the button keeps the focus while it reads and the read is still down
    await focus("rev-recheck"); ok((await active()) === "rev-recheck", tag("review: focus is on Read it again"));
    await enter(); await sleep(600);
    ok((await active()) === "rev-recheck" && !!(await ev(`!!${T("rev-recheck")}`)), tag("review: after Enter with the read still down the focus is still on the button (not on the page)"));
    ok(/may or may not be merged/.test(await text("rev-err")), tag("review: the sentence is still there"));
    // the read is up: the answer is the quiet line and the focus moves to it
    await post("review", "/__readdown", { down: false });
    await focus("rev-recheck"); await enter();
    ok(await until(`/now merged as v3/.test(${T("rev-said")}?.textContent ?? '')`), tag("review: landed after Read it again"));
    ok((await active()) === "rev-said", tag("review: the focus moved to the new sentence"));
    ok(await ev(`!${T("rev-err")}`), tag("review: the error line is gone"));
    ok(await overflow(), tag("review: no overflow")); await shot(`review-landed-${w}`, "rev-said");
  }
  {
    // late landing: the read right after says "Not merged"; the write lands afterwards; pressing Merge again is answered by the server
    await openChange();
    await click("rev-accept-all"); await until(`!${T("rev-merge")}.disabled`);
    await lose("review", { method: "POST", re: "/merge$", how: "502", apply: true, lateMs: 1500 });
    await click("rev-merge");
    ok(await until(`${T("rev-err")}?.textContent === 'Not merged. Nothing was changed.'`), tag("review: late landing, the first read says Not merged"));
    await sleep(2200);
    await click("rev-merge");
    ok(await until(`/merged|no longer open|closed/i.test((${T("rev-err")}?.textContent ?? '') + (${T("rev-merged")}?.textContent ?? ''))`), tag("review: the second Merge is answered by the server (one merge in all)"));
    await shot(`review-late-${w}`, "rev-err");
  }
  {
    // a second session discarded the change first
    const cid = await openChange();
    await click("rev-accept-all"); await until(`!${T("rev-merge")}.disabled`);
    await lose("review", { method: "POST", re: "/merge$", how: "502", apply: false, other: { mode: "alice", requests: [{ method: "POST", url: `/workbench/documents/changes/${cid}/discard` }] } });
    await click("rev-merge");
    ok(await until(`${T("rev-err")}?.textContent === 'Not merged: the change is discarded.'`), tag("review: the other session discarded it"));
    await shot(`review-other-${w}`, "rev-err");
  }
  {
    // a second session decided one part first, then my "Accept all" is lost after landing on the rest
    const cid = await openChange();
    const parts = (await get("review", `/workbench/documents/changes/${cid}`)).parts_list;
    await lose("review", { method: "POST", re: "/decide$", how: "502", apply: true, other: { mode: "alice", requests: [{ method: "POST", url: `/workbench/documents/changes/${cid}/decide`, body: { part_id: parts[0].id, decision: "rejected" } }] } });
    await click("rev-accept-all");
    ok(await until(`${T("rev-err")}?.textContent === 'Some parts had already been decided. The parts now show the decisions the server holds.'`), tag("review: decide all, some parts already decided"));
    await shot(`review-decideall-${w}`, "rev-err");
  }

  // ---------- Settings ----------
  const openSettings = async () => { await post("settings", "/__mode/alice"); await open("settings", "/settings"); await until(`!!${T("spanel")}`); await ev(`[...document.querySelectorAll('[data-testid=snav] button')].find((b) => /Research defaults/.test(b.textContent))?.click()`); await until(`!!${T("setting-research.ask_over_fetch")}`); };
  const setNum = (v) => ev(`(() => { const i = ${T("setting-research.ask_over_fetch")}.querySelector('[data-testid=control]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '${v}'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  const NUM = "research.ask_over_fetch";
  {
    await openSettings();
    await lose("settings", { method: "PUT", re: "ask_over_fetch$", how: "502", apply: true });
    await setNum(50);
    ok(await until(`${T("saved-" + NUM)}?.textContent === 'Saved'`), tag("settings: landed shows Saved")); ok(await ev(`!${T("error-" + NUM)}`), tag("settings: no Not saved"));
    await lose("settings", { method: "PUT", re: "ask_over_fetch$", how: "503", apply: false });
    await setNum(60);
    ok(await until(`/^Not saved: the server could not complete this$/.test(${T("error-" + NUM)}?.textContent ?? '')`), tag("settings: not landed, Not saved"));
    await lose("settings", { method: "PUT", re: "ask_over_fetch$", how: "502", apply: false, other: { mode: "alice", requests: [{ method: "PUT", url: "/workbench/settings/research.ask_over_fetch", body: { value: 77 } }] } });
    await setNum(61);
    ok(await until(`${T("error-" + NUM)}?.textContent === 'Changed on another browser. Showing the latest value.'`), tag("settings: another browser wrote"));
    await lose("settings", { method: "PUT", re: "ask_over_fetch$", how: "502", apply: true, readDown: true });
    await setNum(62);
    ok(await until(`${T("error-" + NUM)}?.textContent === ${JSON.stringify(MAY("this"))}`, 40000), tag("settings: the read fails too, may or may not and a way forward"));
    ok(await overflow(), tag("settings: no overflow")); await shot(`settings-unknown-${w}`, "error-" + NUM);
    await post("settings", "/__readdown", { down: false });
  }

  // ---------- Appearance (the theme) ----------
  {
    await post("appearance", "/__mode/alice"); await open("appearance", "/settings"); await until(`!!${T("spanel")}`);
    await ev(`[...document.querySelectorAll('[data-testid=snav] button')].find((b) => /Appearance/.test(b.textContent))?.click()`);
    await until(`!!${T("ap-theme")}`);
    const pickTheme = (name) => ev(`[...${T("ap-theme")}.querySelectorAll('label')].find((l) => l.textContent.trim().toLowerCase() === '${name}').querySelector('input').click()`);
    await lose("appearance", { method: "PUT", re: "ui\\.theme$", how: "502", apply: true });
    await pickTheme("dark"); await sleep(1500);
    ok(await ev(`!${T("ap-error")}`), tag("theme: landed, no sentence"));
    await lose("appearance", { method: "PUT", re: "ui\\.theme$", how: "502", apply: false });
    await pickTheme("light");
    ok(await until(`${T("ap-error")}?.textContent === 'Not saved (Theme): the server could not complete this. It applies on this device only until it is saved.'`), tag("theme: not landed, Not saved (Theme)"));
    await lose("appearance", { method: "PUT", re: "ui\\.theme$", how: "502", apply: true, readDown: true });
    await pickTheme("dark");
    ok(await until(`${T("ap-error")}?.textContent === ${JSON.stringify("Theme: " + MAY("this"))}`, 40000), tag("theme: the read fails too, Theme: may or may not, reload"));
    ok(await overflow(), tag("theme: no overflow")); await shot(`theme-unknown-${w}`, "ap-error");
    await post("appearance", "/__readdown", { down: false });
  }

  // ---------- Attention ----------
  {
    await post("attention", "/__mode/alice"); await open("attention", "/settings"); await until(`!!${T("spanel")}`);
    await click("sec-attention"); await until(`!!${T("attention")}`);
    await click("attention-yes"); await until(`!!${T("attention-pause")}`);
    await lose("attention", { method: "PUT", re: "attention/state$", how: "502", apply: true });
    await click("attention-pause");
    ok(await until(`${T("attention-msg")}?.textContent === 'The answer did not come back. The panel now shows what is saved.'`), tag("attention: lost, read again, true sentence"));
    ok(/paused/.test(await text("attention-state")), tag("attention: the panel shows paused"));
    await lose("attention", { method: "PUT", re: "attention/state$", how: "502", apply: true, readDown: true });
    await click("attention-resume");
    ok(await until(`${T("attention-msg")}?.textContent === ${JSON.stringify(MAY("this"))}`, 30000), tag("attention: the read fails too, may or may not, reload"));
    ok(await overflow(), tag("attention: no overflow")); await shot(`attention-unknown-${w}`, "attention-msg");
    await post("attention", "/__readdown", { down: false });
  }
}
console.log(fails ? `FAILS ${fails}` : "ALL PASS");
ws.close();
for (const pid of pids) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
process.exit(fails ? 1 : 0);
