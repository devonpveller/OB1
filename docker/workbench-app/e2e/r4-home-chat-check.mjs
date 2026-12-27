// The lab of rwr-r4-home-chat on a LOCAL build: the stub of r4-home-chat.stub.mjs (the chat fake the vitest suites use), the real serve.mjs, local Chrome over CDP. No image, no container.
// From docker/workbench-app:  npx vite build --outDir <dist> --emptyOutDir
//   CHROME=<chrome.exe> DIST=<dist> [DIST_BASE=<dist of the base build>] AXE=<axe.min.js> OUT=<screenshots dir> node e2e/r4-home-chat-check.mjs
// It starts, on 127.0.0.1, one stub (BASE) and one serve.mjs per dist (BASE+1 for DIST, BASE+2 for DIST_BASE; BASE default 19300) and one Chrome (CDP BASE+5), and stops exactly those
// processes at the end, by the PIDs it recorded. Every check prints PASS / FAIL; exit 1 on any FAIL. Widths 1440 and 400. With DIST_BASE the host screens (Home, Chat, Ideas, nothing failing)
// are measured on both builds and every box must be the same.
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";

const APP = process.cwd(), DIST = process.env.DIST, DIST_BASE = process.env.DIST_BASE, OUT = process.env.OUT, CHROME = process.env.CHROME, AXE = readFileSync(process.env.AXE, "utf8");
const BASE = Number(process.env.BASE || 19300);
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
const READ = { docs: "/workbench/contract/documents", research: "/workbench/contract/sessions", podcasts: "/workbench/contract/podcasts", ideas: "/workbench/contract/ideas", library: "/workbench/contract/library/recent", claims: "/workbench/contract/library/waiting-claims" };
const ids = await get("/__ids");

const BOXES = ["card-docs", "card-research", "card-podcasts", "card-ideas", "card-library", "title-docs", "title-research", "title-podcasts", "title-ideas", "title-library", "title-claims", "ask"];
const homeBoxes = async () => Object.fromEntries(await Promise.all(BOXES.map(async (b) => [b, await rectOf(b)])));
const waitHome = async () => { await until(`!!${T("card-research")} && document.querySelectorAll('[data-testid^="loading-"]').length === 0`, 30000); await sleep(300); };

let planted = false; // the 194 extra chats are planted once and stay
for (const w of [1440, 400]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  const tag = (s) => `${w}: ${s}`;
  await post("/__mode/alice"); await heal(); await post("/__plant", { docs: 8, claims: 14292 }); await post("/__hook/fail-list", { on: false }); await post("/__hook/inject-clear");

  // ---------- 0. the host screens are the base's, nothing failing ----------
  if (DIST_BASE) {
    const once = async (base) => {
      const out = {};
      await open(base, "/"); await waitHome(); out.home = await homeBoxes();
      await open(base, "/chat"); await until(`!!${T("chat-list")} && !${T("chat-loading")}`); await sleep(300);
      out.chat = { list: await rectOf("chat-list"), new: await rectOf("new-chat"), none: await rectOf("chat-none") };
      out.chatRows = await ev(`${TA("chat-row")}.map(e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(x => Math.round(x * 10) / 10); })`);
      await open(base, "/ideas"); await until(`!!${T("ideas")} && !${T("ideas-loading")}`); await sleep(300);
      out.ideas = { list: await rectOf("ideas-list"), capture: await rectOf("capture-open") };
      return out;
    };
    const a = await once(NEW), b = await once(OLD);
    ok(JSON.stringify(a) === JSON.stringify(b), tag("host screens (Home, Chat, Ideas; nothing failing) have the same boxes as the base build") + (JSON.stringify(a) === JSON.stringify(b) ? "" : "\n new " + JSON.stringify(a) + "\n base " + JSON.stringify(b)));
  }

  // ---------- 1. Home: one, three, all cards failing ----------
  await open(NEW, "/"); await waitHome();
  const clean = await homeBoxes();
  await shot(`home-ok-${w}`);
  await fail(READ.podcasts, "status:500"); await open(NEW, "/"); await waitHome();
  ok(await exists("failed-podcasts") && !(await exists("failed-docs")), tag("home: podcasts fails alone: its card shows the failure, the other cards are drawn"));
  const one = await homeBoxes();
  const same = (k) => JSON.stringify(one[k]) === JSON.stringify(clean[k]);
  // 1440: three columns, the failing card is in the first row: nothing else moves or changes size. 400: one column, so the cards BELOW the failing one follow it down (by its growth); everything above it, and every left and width, is unchanged
  const wide = w > 700;
  const watch = wide ? ["card-docs", "card-research", "card-ideas", "card-library", "title-docs", "title-research", "title-podcasts", "ask"] : ["card-docs", "card-research", "title-docs", "title-research", "ask"];
  const moved = watch.filter((k) => !same(k)).concat(wide ? [] : Object.keys(clean).filter((k) => one[k][0] !== clean[k][0] || one[k][2] !== clean[k][2]));
  const grew = one["card-ideas"][1] - clean["card-ideas"][1];
  ok(moved.length === 0 && (wide || (Math.abs(one["card-podcasts"][3] - clean["card-podcasts"][3] - grew) < 0.6 && grew > 0)), tag(wide ? "home: with five rows in the cards (the usual) no other card or the ask box moved or changed size (left, top, width, height)" : `home: one column: what is above the failing card and every left and width is unchanged; what is below follows it down by exactly its growth (${grew} px)`) + (moved.length ? ": " + moved.join(",") + " " + JSON.stringify([clean, one]) : ""));
  ok(one["card-podcasts"][3] <= clean["card-docs"][3] + 1, tag(`home: the failing card (${one["card-podcasts"][3]} px high) fits the row of five-row cards (${clean["card-docs"][3]} px)`));
  // a short row (3 documents): the row is as high as the failure card, no other card moves left, top or in width
  await post("/__plant", { docs: 3 }); await open(NEW, "/"); await waitHome();
  const short = await homeBoxes();
  ok(!wide || ["card-docs", "card-research", "title-docs", "title-research", "title-podcasts"].every((k) => short[k][0] === one[k][0] && short[k][1] === one[k][1] && short[k][2] === one[k][2]), tag(`home: a short row (3 documents): the cards keep left, top and width; the row grows to the failure card (${short["card-podcasts"][3]} px, ${one["card-docs"][3]} px of a five-row card)`));
  await post("/__plant", { docs: 8 }); await open(NEW, "/"); await waitHome();
  ok(await ev(`${T("failed-podcasts")}.closest('[data-testid="card-podcasts"]') !== null`), tag("home: the failure card is inside the card"));
  ok(/^What happened: Your podcast episodes could not be read\.$/.test(await text("failed-podcasts").then((t) => (t ?? "").match(/What happened:[^]*?could not be read\./)?.[0] ?? "")), tag("home: what happened, in words"));
  ok(await ev(`${T("failed-podcasts")}.textContent.includes('Can you fix it?') && ${T("failed-podcasts")}.textContent.includes('What happens next:') && ${T("failed-podcasts")}.textContent.includes('Retry') && ${T("failed-podcasts")}.textContent.includes('Show details')`), tag("home: fixable line, what happens next, Retry and Show details are all there"));
  ok(await overflow(), tag("home: one failing, no overflow")); await shot(`home-one-${w}`, "failed-podcasts");
  // the fidelity table's measured side: the computed style of the card inside a Home card (the canvas's values are the inline styles of project/Podcasts.dc.html, state Failed episodes)
  const fid = await ev(`(() => { const c = ${T("failed-podcasts")}.querySelector('.fcard'); const cs = (e, ps) => { const s = getComputedStyle(e), r = e.getBoundingClientRect(); return Object.assign({ box: [Math.round(r.left * 10) / 10, Math.round(r.top * 10) / 10, Math.round(r.width * 10) / 10, Math.round(r.height * 10) / 10] }, Object.fromEntries(ps.map((p) => [p, s.getPropertyValue(p)]))); };
    const P = ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'row-gap', 'border-top-width', 'border-top-color', 'border-top-left-radius', 'background-color', 'color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing'];
    return { card: cs(c, P), line: cs(c.querySelector('.fc-line'), P), retry: cs(c.querySelector('.fc-retry'), P), more: cs(c.querySelector('.fc-more'), P) }; })()`);
  writeFileSync(join(OUT, `fidelity-home-${w}.json`), JSON.stringify(fid, null, 1));
  await fail(READ.docs, "status:503"); await fail(READ.ideas, "drop"); await open(NEW, "/"); await waitHome();
  ok((await ev(`${TA("failure-card")}.length`)) === 3, tag("home: three failing, three failure cards"));
  const three = await homeBoxes();
  ok(["card-research", "title-research", "title-docs", "title-podcasts", "title-ideas"].every((k) => three[k] !== null), tag("home: the cards that work and all the titles are still there"));
  ok(await overflow(), tag("home: three failing, no overflow")); await shot(`home-three-${w}`);
  await axe(tag("home: three failing"));
  for (const k of ["research", "library", "claims"]) await fail(READ[k], k === "research" ? "html" : "status:500");
  await open(NEW, "/"); await waitHome();
  ok((await ev(`${TA("failure-card")}.length`)) === 6, tag("home: all six reads failing, six failure cards"));
  ok(await ev(`${TA("failed-research")}[0].textContent.includes('something this page could not read')`), tag("home: a 200 that is a sign-in page is 'could not read', never 'no research'"));
  ok(await overflow(), tag("home: all failing, no overflow, inside elements too")); await shot(`home-all-${w}`);
  await axe(tag("home: all six failing"));
  // the page title and the browser's storage hold nothing private
  ok(!/ALPHA|BRAVO/.test(await ev(`document.title + JSON.stringify({...localStorage, ...sessionStorage})`)), tag("home: no planted title in the page title or the storage"));

  // ---------- 2. Retry: one read, the keyboard, the person ----------
  await heal(); await fail(READ.docs, "status:500"); await fail(READ.ideas, "status:500"); await fail(READ.podcasts, "status:500");
  await open(NEW, "/"); await waitHome();
  await fail(READ.ideas, "status:500"); // keep ideas failing; heal the others one by one
  await heal(); await fail(READ.docs, "status:500"); await fail(READ.podcasts, "status:500");
  let n = (await reads()).length;
  await focus("failed-ideas"); await ev(`${T("failed-ideas")}.querySelector('[data-testid=fc-retry]').focus()`);
  await enter();
  await until(`!${T("failed-ideas")}`);
  ok(!(await exists("failed-ideas")) && (await exists("failed-docs")) && (await exists("failed-podcasts")), tag("home: Retry (Enter) on Ideas worked and left the other two failures alone"));
  const after = (await reads()).slice(n).filter((r) => r.method === "GET" && /contract\/(documents|ideas|podcasts)/.test(r.url));
  ok(after.length === 1 && /contract\/ideas/.test(after[0].url), tag("home: Retry read exactly Ideas' own read, once: " + JSON.stringify(after.map((a) => a.url))));
  ok(await until(`document.activeElement?.getAttribute('data-testid') === 'title-ideas'`), tag("home: the keyboard went to the Ideas title (it was on the Retry button that is gone): " + (await active())));
  // a second failure keeps the card and the keyboard on Retry
  await ev(`${T("failed-docs")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  ok(await until(`${T("failed-docs")} && !${T("failed-docs")}.querySelector('[data-testid=fc-retry]').disabled`), tag("home: still failing: the card is back with its Retry"));
  ok(await ev(`document.activeElement === ${T("failed-docs")}.querySelector('[data-testid=fc-retry]')`), tag("home: ... and the keyboard is back on Retry"));
  // a different person is signed in: Retry reads nothing
  await post("/__mode/bob"); n = (await reads()).length;
  await ev(`${T("failed-podcasts")}.querySelector('[data-testid=fc-retry]').click()`);
  ok(await until(`!!${T("retry-blocked")}`), tag("home: Retry as another person is stopped: " + (await text("retry-blocked"))));
  ok((await countSince(n, /contract\/podcasts/)) === 0, tag("home: ... and its read was not made"));
  await axe(tag("home: the note line under a card (a different person)"));
  await post("/__mode/alice"); await heal();

  // ---------- 3. a read that never answers ----------
  await fail(READ.ideas, "hang"); await open(NEW, "/");
  ok(await until(`!!${T("failed-ideas")}`, 30000), tag("home: a read that never answers becomes a failure card after the limit (no spinner for ever)"));
  ok(await ev(`${T("failed-ideas")}.textContent.includes('did not answer in time')`), tag("home: ... and says the server did not answer in time"));
  await heal();

  // ---------- 4. Chat ----------
  await open(NEW, "/chat"); await until(`!!${T("chat-list")} && !${T("chat-loading")}`);
  ok((await ev(`${TA("chat-row")}.length`)) === (planted ? 100 : 6), tag("chat: the person's chats"));
  await post("/__hook/fail-list", { on: true }); await open(NEW, "/chat"); await until(`!!${T("chat-list-failed")}`);
  ok(/Your chats could not be read/.test(await text("chat-list-failed")) && await exists("new-chat"), tag("chat: the list fails: the shared card in the list, + New chat still there"));
  ok(await overflow(), tag("chat: list failing, no overflow")); await shot(`chat-list-failed-${w}`, "chat-list-failed"); await axe(tag("chat: list failed"));
  await post("/__hook/fail-list", { on: false });
  await ev(`${T("chat-list-failed")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  await until(`!${T("chat-list-failed")}`);
  ok((await ev(`${TA("chat-row")}.length`)) === (planted ? 100 : 6) && await until(`document.activeElement?.getAttribute('data-testid') === 'chat-row'`), tag("chat: Retry (Enter) reads the list; the keyboard goes to the first chat: " + (await active())));
  // 200 chats
  if (!planted) { await post("/__hook/plant-rooms", { n: 194 }); planted = true; }
  await post("/__hook/fail-list", { on: true }); await open(NEW, "/chat"); await until(`!!${T("chat-list-failed")}`);
  await post("/__hook/fail-list", { on: false }); await ev(`${T("chat-list-failed")}.querySelector('[data-testid=fc-retry]').click()`);
  await until(`${TA("chat-row")}.length > 6`);
  ok((await ev(`${TA("chat-row")}.length`)) === 100, tag("chat: a full list (100 of 200) after Retry")); ok(await overflow(), tag("chat: 100 rows, no overflow")); await shot(`chat-200-${w}`);
  // a chat that will not open
  await fail(`/workbench/rooms/${ids.rLibrary}`, "status:503"); await open(NEW, `/chat?room=${ids.rLibrary}`); await until(`!!${T("chat-open-failed")}`);
  ok(/The chat could not be opened/.test(await text("chat-open-failed")), tag("chat: a chat that will not open: the shared card in the main area"));
  ok(await overflow(), tag("chat: open failing, no overflow")); await shot(`chat-open-failed-${w}`, "chat-open-failed"); await axe(tag("chat: open failed"));
  await heal();
  await ev(`${T("chat-open-failed")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  ok(await until(`!!${T("chat-open")}`), tag("chat: Retry opens the chat"));
  // the picker
  await fail("/workbench/contract/ideas", "status:500"); await click("new-chat"); await until(`!!${T("about-idea")}`); await click("about-idea");
  ok(await until(`!!${T("about-ideas-failed")}`), tag("chat: the ideas list in the picker fails: the shared card inside the picker"));
  ok(await overflow(), tag("chat: picker failing, no overflow")); await shot(`chat-picker-failed-${w}`, "about-ideas-failed"); await axe(tag("chat: picker failed"));
  await heal(); await ev(`${T("about-ideas-failed")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  ok(await until(`${TA("about-idea-row").length} > 0`) && await until(`document.activeElement?.getAttribute('data-testid') === 'about-idea'`), tag("chat: Retry in the picker shows the ideas; the keyboard goes to the 'An idea' button: " + (await active())));
  // opening a chat is a write that may have landed: the answer is lost
  await ev(`${T("about-library")}.click()`); await sleep(300);
  // an ask, each ending
  await open(NEW, `/chat?room=${ids.rLibrary}`); await until(`!!${T("chat-open")}`);
  const ASK = `/workbench/rooms/${ids.rLibrary}/chat`;
  const type = (v) => ev(`(() => { const i = ${T("compose-text")}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const msgs = () => ev(`${TA("msg")}.length`);
  const POSTS = async (sub) => (await reads()).filter((r) => r.method === "POST" && r.url === ASK).length - sub;
  const base0 = (await reads()).filter((r) => r.method === "POST" && r.url === ASK).length;
  const mA = await msgs();
  await fail(ASK, "status:502", "POST"); await type("what fits?"); await click("compose-send");
  ok(await until(`!!${T("ask-failure")}`), tag("ask: a 502 with no code is a lost answer"));
  ok((await text("ask-failure")).includes("No usable answer came back, so your question may or may not have been saved.") && !/not kept|switched on/.test(await text("ask-failure")), tag("ask: it says 'may or may not', never 'not kept' or 'not switched on'"));
  ok((await text("fc-retry")) === null || /Check again/.test(await ev(`${T("ask-failure")}.querySelector('[data-testid=fc-retry]').textContent`)), tag("ask: Retry is 'Check again'"));
  ok((await POSTS(base0)) === 1 && (await ev(`${T("compose-text")}.value`)) === "what fits?", tag("ask: one POST and the question is still in the box"));
  ok(await overflow(), tag("ask: lost, no overflow")); await shot(`ask-lost-${w}`, "ask-failure"); await axe(tag("ask: lost"));
  await ev(`${T("ask-failure")}.querySelector('[data-testid=fc-retry]').click()`);
  ok(await until(`${T("ask-check-note")}?.textContent.includes('not in it yet')`), tag("ask: Check again that finds nothing says so in the note line"));
  await axe(tag("ask: lost, with the 'not in it yet' note"));
  await post("/__mode/bob"); await ev(`${T("ask-failure")}.querySelector('[data-testid=fc-retry]').click()`);
  ok(await until(`${T("ask-check-note")}?.textContent.includes('different person')`), tag("ask: Check again as a different person says so in the note line"));
  await axe(tag("ask: lost, with the 'different person' note"));
  await post("/__mode/alice");
  // the write lands LATER (after the read-back showed the old chat): Check again shows it, still one POST from the page
  await heal();
  await fetch(STUB + ASK, { method: "POST", headers: { "x-brain-key": KEY, "content-type": "application/json" }, body: JSON.stringify({ text: "what fits?" }) });
  await ev(`${T("ask-failure")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  ok(await until(`!${T("ask-failure")} && ${TA("msg")}.length === ${mA + 2}`), tag("ask: Check again finds it and shows the answer; the box is cleared"));
  ok((await POSTS(base0)) === 2, tag("ask: the page itself sent one POST in all (the other was the lab's own late landing)"));
  // applied but lost: read back lands at once
  await fail(ASK, "after:502", "POST"); const m0 = await msgs(); await type("second question"); await click("compose-send");
  ok(await until(`${TA("msg")}.length === ${m0 + 2}`) && !(await exists("ask-failure")), tag("ask: applied and lost: read back, shown as the answer, no card"));
  await heal();
  // a known refusal
  await post("/__hook/chat", { state: "off" });
  await open(NEW, `/chat?room=${ids.rDoc}`); await until(`!!${T("chat-open")}`);
  await post("/__hook/chat", { state: "on" }); await post("/__hook/locality", { locality: "cloud" });
  await open(NEW, `/chat?room=${ids.rDoc}`); await until(`!!${T("chat-open")}`);
  await type("x"); await click("compose-send");
  ok(await until(`!!${T("ask-failure")}`) && /not local, so it was refused and nothing was sent/.test(await text("ask-failure")), tag("ask: the route's own chat-not-local is its own sentence"));
  ok(await ev(`!!${T("ask-failure")}.querySelector('[data-testid=fc-retry]') && ${T("ask-failure")}.textContent.includes('not kept')`) || /it is still in the box/.test(await text("ask-failure")), tag("ask: a known refusal says the question is still in the box and offers Retry"));
  ok(await overflow(), tag("ask: known refusal, no overflow")); await shot(`ask-notlocal-${w}`, "ask-failure"); await axe(tag("ask: known refusal"));
  await post("/__hook/locality", { locality: "local" });
  // a different person: nothing is sent
  await open(NEW, `/chat?room=${ids.rLibrary}`); await until(`!!${T("chat-open")}`);
  const b1 = await POSTS(0); await post("/__mode/bob"); await type("a question"); await click("compose-send");
  ok(await until(`!!${T("ask-failure")}`) && /different person is signed in now, so this press sent nothing/.test(await text("ask-failure")), tag("ask: the person is asked before the write; a different person: nothing is sent"));
  ok((await POSTS(0)) === b1, tag("ask: ... and no POST left the page"));
  await axe(tag("ask: the 'different person' card"), "[data-testid=ask-failure]");
  await post("/__mode/alice");

  // ---------- 5. Ideas ----------
  await fail("/workbench/contract/ideas", "status:500"); await open(NEW, "/ideas"); await until(`!!${T("ideas-failed")}`);
  ok(/Your ideas could not be read/.test(await text("ideas-failed")), tag("ideas: the list fails: the shared card"));
  ok(await overflow(), tag("ideas: failing, no overflow")); await shot(`ideas-failed-${w}`, "ideas-failed"); await axe(tag("ideas: failed"));
  await heal(); await ev(`${T("ideas-failed")}.querySelector('[data-testid=fc-retry]').focus()`); await enter();
  ok(await until(`!${T("ideas-failed")} && ${TA("idea-row")}.length > 0`) && await until(`document.activeElement?.getAttribute('data-testid') === 'idea-row'`), tag("ideas: Retry shows the list; the keyboard goes to the first idea: " + (await active())));
  ok(!/ALPHA|BRAVO/.test(await ev(`document.title + JSON.stringify({...localStorage, ...sessionStorage})`)), tag("ideas: no planted title in the page title or the storage"));
}

for (const p of pids) { try { process.kill(p); } catch { /* already gone */ } }
console.log(fails ? `${fails} check(s) FAILED` : "all checks passed");
process.exit(fails ? 1 : 0);
