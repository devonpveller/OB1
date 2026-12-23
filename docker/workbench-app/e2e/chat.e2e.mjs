// Headless-Chromium e2e for the Chat screen (rwr-chat), driven over CDP. Run by run-chat-e2e.ps1 inside an --internal lab network with the
// stub in chat.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
import { readFileSync } from "node:fs";
import { overflowExpr } from "./overflow.mjs";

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
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const hook = (name, o = {}) => fetch(`http://stub:9000/__hook/${name}`, { method: "POST", body: JSON.stringify(o) }).then((r) => r.json());
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
// a failed request the page makes on purpose (a refusal's 404 / 403) is logged by Chrome as a console error: those are expected where a check says so
const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const waitFor = async (expr, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
const T = (t) => `document.querySelector('[data-testid=${t}]')`;
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=chat-list]') && !document.querySelector('[data-testid=chat-loading],[data-testid=chat-open-loading]')`)) break;
  }
  await sleep(250);
};
const openRoom = async (room) => { await click(`[data-testid=chat-row][data-room="${room}"]`); await waitFor(`!!document.querySelector('[data-testid=chat-open]') && location.search.includes(${JSON.stringify(room)}) && !document.querySelector('[data-testid=chat-open-loading]')`); await sleep(150); };
const typeAndSend = async (text) => {
  await ev(`document.querySelector('[data-testid=compose-text]').focus()`);
  await send("Input.insertText", { text });
  await click("[data-testid=compose-send]");
};
const msgCount = () => ev(`document.querySelectorAll('[data-testid=msg]').length`);
const askAndWait = async (text) => { const n = await msgCount(); await typeAndSend(text); return waitFor(`document.querySelectorAll('[data-testid=msg]').length===${n + 2}`); };
const ids = await stub("/__ids");
const rowKinds = () => ev(`JSON.stringify([...document.querySelectorAll('[data-testid=chat-row]')].map(r=>r.querySelector('[data-testid=chat-row-kind]').textContent))`).then(JSON.parse);

// ---- 1. alice: the list, every chat says what it is about
await scheme("light"); await setMode("alice"); await go("/chat");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Chat" && (await ev(`document.title`)) === "Chat - Research workbench", "the Chat screen opens with its heading and a title that names no chat");
await waitFor(`[...document.querySelectorAll('[data-testid=chat-row-title]')].every(e=>e.textContent!=='...')`);
const kinds = await rowKinds();
ok(kinds.length === 6 && kinds.every((k) => ["Whole library", "Document", "Idea", "Research run", "Source", "Choice"].includes(k)) && new Set(kinds).size === 6, `six chats, each with its subject kind: ${JSON.stringify(kinds)}`);
const titles = await read("[data-testid=chat-row-title]");
ok(titles.every((t) => t.length > 0) && titles.some((t) => /ALPHA Upgrading the CPU/.test(t)) && titles.some((t) => /The library/.test(t)), `each row has its title: ${JSON.stringify(titles)}`);
ok(!/BRAVO/.test(await ev(`document.documentElement.outerHTML`)), "no BRAVO anywhere on alice's page");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));
ok(reqs().filter((r) => /\/workbench\//.test(r.url)).every((r) => r.url.startsWith(origin + "/") && r.method === "GET"), "opening the screen made only same-origin GET reads");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Chat list, nothing open`); }
await scheme("light");

// ---- 2. the header of every kind
const heads = {};
for (const [k, room] of [["library", ids.rLibrary], ["document", ids.rDoc], ["idea", ids.rIdea], ["session", ids.rSession], ["source", ids.rSource], ["choice", ids.rChoice]]) {
  await openRoom(room);
  heads[k] = await ev(`JSON.stringify({kind:document.querySelector('[data-testid=head-kind]').textContent,title:document.querySelector('[data-testid=head-title]').textContent,see:document.querySelector('[data-testid=head-see]').textContent,goes:document.querySelector('[data-testid=head-goes]').textContent,back:document.querySelector('[data-testid=head-back]')?.textContent,change:!!document.querySelector('[data-testid=change-about]')})`).then(JSON.parse);
}
ok(Object.values(heads).every((h) => h.kind && h.title && h.see && h.goes && h.change), `every header states what it is about, what it can see, where citations go, and offers Change what it is about`);
ok(/Document/.test(heads.document.kind) && /ALPHA Upgrading the CPU/.test(heads.document.title) && /references it holds/.test(heads.document.see), `the document header: ${JSON.stringify(heads.document)}`);
ok(/run \(an answer used as a steer/.test(heads.choice.goes), "the choice header says its citations go to the run");
ok(heads.library.back === "Open in the library" && heads.idea.back === "Back to the idea" && heads.source.back === "Open the source" && heads.document.back === "Back to the document" && heads.session.back === "Back to the run", `the back buttons use the canvas's words: ${JSON.stringify(Object.fromEntries(Object.entries(heads).map(([k, h]) => [k, h.back])))}`);
ok(/held sources/.test(heads.idea.see), "an idea chat says the server also reads the idea's held sources");
ok(heads.library.goes === "asks which document" && heads.session.goes === "asks which document when you add a reference" && heads.source.goes === "asks which document when you add a reference" && /^ALPHA Upgrading the CPU \(this document\)$/.test(heads.document.goes) && /what each option would change/.test(heads.choice.see) && /^the document text and the references it holds$/.test(heads.document.see), `the headers use the canvas's words where they are true: ${JSON.stringify({ lib: heads.library.goes, run: heads.session.goes, src: heads.source.goes, doc: heads.document.goes })}`);
await openRoom(ids.rDoc);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} an open document chat`); }
await scheme("light");

let before = (await stub("/__log")).length;
let st;
// ---- 3. a session chat: ask; what an answer came from is a "from [n] title" line, and the old per-citation / per-answer buttons are gone
await openRoom(ids.rSession);
ok(await askAndWait("what fits the board?"), "asking adds the question and the answer");
await waitFor(`document.querySelectorAll('[data-testid=cite]').length===2 && /ALPHA Socket guide/.test(document.querySelector('[data-testid=cites]').textContent)`);
ok(/^from \[1\] ALPHA Socket guide/.test(await ev(`document.querySelector('[data-testid=cites]').textContent`)), "each answer says what it came from: 'from [1] <the source's title>'");
ok(await ev(`(()=>{const c=document.querySelectorAll('[data-testid=cites-chip]'); const m=document.querySelectorAll('[data-testid=msg][data-kind=assistant]'); const links=[...c[0].querySelectorAll('a[data-testid=cite-link]')]; return c.length===m.length && links.length===2 && links.every(a=>a.getAttribute('href')&&a.tabIndex>=0&&a.textContent.trim().length>3) && /^\\[1\\] .*, \\[2\\] /.test(c[0].textContent)})()`), "the 'from' line is ONE chip per answer holding every label, each shared source's label its own keyboard-reachable link named by its title");
ok(!(await ev(`!!document.querySelector('[data-testid=act-add],[data-testid=act-both]')`)), "no per-citation 'Add to references' and no 'Add both' / 'Add all N' on the answer");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} an answered chat with its panel`); }
await scheme("light");

// ---- 4. the panel "Used in this chat": the canvas's numbers (Chat.dc.html v116, measured in Chrome), every property pinned, expected values from the canvas
const pin = async (label, specs) => {
  const bad = await ev(`(${function (specs) {
    const out = [];
    for (const [sel, want, nth] of specs) {
      const els = document.querySelectorAll(sel);
      const e = els[nth || 0];
      if (!e) { out.push(sel + " (missing)"); continue; }
      const cs = getComputedStyle(e), b = e.getBoundingClientRect();
      for (const [k, v] of Object.entries(want)) {
        const got = k === "w" ? Math.round(b.width * 2) / 2 : k === "h" ? Math.round(b.height * 2) / 2 : cs[k];
        if (String(got) !== String(v)) out.push(`${sel}${nth ? "[" + nth + "]" : ""} ${k}: got ${got}, canvas ${v}`);
      }
    }
    return JSON.stringify(out);
  }})(${JSON.stringify(specs)})`);
  const list = JSON.parse(bad);
  ok(list.length === 0, `fidelity (${label}): ${specs.length} regions pinned to the canvas` + (list.length ? " " + JSON.stringify(list) : ""));
};
const set6 = await hook("plant-set", { n: 6, claims: 3, prefix: "SIX" });
await hook("plant-entry", { room: ids.rLibrary, kind: "user", body: "Is the 10980XE worth it?" });
await hook("plant-entry", { room: ids.rLibrary, kind: "assistant", body: "For builds, yes [1]. For GPU work, little [2]. See also [3].", context: set6.sources.slice(0, 3).map((s) => ({ source_id: s, chunk: 1, held: false, kind: "source", private: false })) });
await hook("plant-entry", { room: ids.rLibrary, kind: "user", body: "And the rest?" });
await hook("plant-entry", { room: ids.rLibrary, kind: "assistant", body: "Two more [1] [2]; the first is cited again [3].", context: [set6.sources[3], set6.sources[4], set6.sources[0]].map((s) => ({ source_id: s, chunk: 1, held: false, kind: "source", private: false })) });
await go(`/chat?room=${ids.rLibrary}`);
await waitFor(`document.querySelectorAll('[data-testid=used-row]').length>=8 && !document.querySelector('[data-testid=used-reading]') && [...document.querySelectorAll('[data-testid=used-title]')].every(t=>t.textContent!=='A source in the library')`, 12000);
const rowsN = await ev(`document.querySelectorAll('[data-testid=used-row]').length`);
ok(rowsN === 8 && (await ev(T("used-n-sources") + ".textContent")) === "5" && (await ev(T("used-n-claims") + ".textContent")) === "3", `the panel lists the real set: 5 sources (6 cites, one repeated) and 3 claims (${rowsN} rows)`);
ok((await ev(`document.querySelectorAll('[data-testid=used-tick][aria-checked=true]').length`)) === 0 && (await ev(T("used-count") + ".textContent")) === "nothing ticked", "nothing is ticked on arrival");
ok((await read("[data-testid=used-came]"))[0] === "came up in answer 1 · [1]" && (await read("[data-testid=used-came]"))[3] === "came up in answer 2 · [1]", `each row names the first answer it came up in: ${JSON.stringify((await read("[data-testid=used-came]")).slice(0, 5))}`);
ok(await ev(`(()=>{const p=document.querySelector('[data-testid=used]'); const bar=p.querySelector('[data-testid=used-bar]').getBoundingClientRect(), lists=p.querySelector('[data-testid=used-lists]').getBoundingClientRect(); return bar.bottom<=lists.top+1})()`), "R1: the action bar sits above the lists");
// the artboard's boxes, at 1440: list card 270, panel 340, bar buttons 30 high, ticks 18, flag 24 ...
const MAIN_PAD = 28;
await pin("Chat frame at 1440", [
  ["[data-testid=chat-list]", { w: 270, paddingTop: "10px", paddingLeft: "10px", borderTopWidth: "1px", borderTopColor: "rgb(222, 219, 210)", borderTopLeftRadius: "10px", rowGap: "2px", backgroundColor: "rgb(255, 255, 255)" }],
  ["[data-testid=new-chat]", { h: 36, fontSize: "13px", fontWeight: "500", paddingLeft: "14px", borderTopLeftRadius: "8px", marginTop: "4px", marginBottom: "8px", borderTopColor: "rgb(207, 203, 192)" }],
  [".chat-help", { fontSize: "12px", color: "rgb(91, 102, 112)", paddingLeft: "10px", paddingBottom: "6px", lineHeight: "18px" }],
  [".conv.csel", { backgroundColor: "rgb(240, 238, 232)", paddingTop: "8px", paddingLeft: "10px", borderTopLeftRadius: "6px", rowGap: "3px" }],
  [".conv.csel .kind", { fontSize: "10px", letterSpacing: "0.6px", paddingTop: "2px", paddingLeft: "6px", borderTopLeftRadius: "4px", lineHeight: "15px", textTransform: "uppercase" }],
  [".conv.csel .chat-title", { fontSize: "14px", fontWeight: "500", color: "rgb(29, 35, 39)" }],
  ["[data-testid=chat-head]", { paddingTop: "14px", paddingLeft: "16px", borderTopLeftRadius: "10px", columnGap: "14px", borderTopWidth: "1px" }],
  ["[data-testid=head-title]", { fontSize: "16px", fontWeight: "600", lineHeight: "24px" }],
  ["[data-testid=head-back]", { h: 30, fontSize: "12px", fontWeight: "500", paddingLeft: "10px", borderTopLeftRadius: "8px" }],
  [".chat-body", { columnGap: "12px" }],
  [".chat-talk", { w: 510, paddingTop: "16px", paddingLeft: "20px", borderTopLeftRadius: "10px", rowGap: "12px" }],
  [".chat-msgs", { rowGap: "12px" }],
  [".msg.user", { h: 41, backgroundColor: "rgb(240, 238, 232)", paddingTop: "10px", paddingLeft: "14px", borderTopLeftRadius: "12px" }],
  [".msg.assistant .cite", { fontSize: "11px", paddingTop: "1px", paddingLeft: "5px", borderTopLeftRadius: "4px", backgroundColor: "rgb(227, 241, 240)", color: "rgb(11, 85, 85)" }],
  [".chat-replybar", { h: 52, paddingTop: "10px", paddingLeft: "12px", borderTopLeftRadius: "10px", columnGap: "8px", borderTopColor: "rgb(207, 203, 192)" }],
  [".chat-replybar label", { fontSize: "12px", color: "rgb(91, 102, 112)" }],
  [".chat-replybar input", { fontSize: "15px" }],
  ["[data-testid=compose-send]", { h: 30, fontSize: "12px", paddingLeft: "10px", backgroundColor: "rgb(15, 110, 110)", color: "rgb(255, 255, 255)", borderTopLeftRadius: "8px" }],
]);
ok(await ev(`(()=>{const u=document.querySelector('.msg.user').getBoundingClientRect(), m=document.querySelector('.chat-msgs').getBoundingClientRect(), a=document.querySelector('.msg.assistant').getBoundingClientRect(); return Math.abs(u.right-m.right)<=1 && Math.abs(a.left-m.left)<=1 && u.width<=m.width*0.8+1 && a.width<=m.width*0.92+1})()`), "fidelity: the user's bubble is right-aligned (max 80%), the answer is left-aligned (max 92%)");
await pin("the panel at 1440", [
  ["[data-testid=used]", { w: 340, paddingTop: "14px", paddingLeft: "14px", borderTopWidth: "1px", borderTopColor: "rgb(222, 219, 210)", borderTopLeftRadius: "10px", rowGap: "8px", backgroundColor: "rgb(255, 255, 255)" }],
  [".used-title-h", { fontSize: "14px", fontWeight: "600" }],
  ["[data-testid=used-count]", { fontSize: "12px", color: "rgb(91, 102, 112)" }],
  ["[data-testid=used-bar]", { columnGap: "6px", rowGap: "6px" }],
  ["[data-testid=act-refs]", { h: 30, fontSize: "12px", fontWeight: "500", paddingLeft: "10px", borderTopLeftRadius: "8px", backgroundColor: "rgb(251, 241, 223)", borderTopColor: "rgb(230, 201, 146)", color: "rgb(110, 65, 0)", opacity: "0.5" }],
  ["[data-testid=act-coverage]", { h: 30, backgroundColor: "rgb(251, 241, 223)", borderTopColor: "rgb(230, 201, 146)", color: "rgb(110, 65, 0)", opacity: "0.5" }],
  ["[data-testid=act-save]", { h: 30, backgroundColor: "rgb(255, 255, 255)", borderTopColor: "rgb(207, 203, 192)", color: "rgb(29, 35, 39)", opacity: "0.5" }],
  ["[data-testid=act-flag]", { h: 30, backgroundColor: "rgb(255, 255, 255)", borderTopColor: "rgb(207, 203, 192)", color: "rgb(29, 35, 39)", opacity: "0.5" }],
  ["[data-testid=used-hint]", { fontSize: "12px", color: "rgb(91, 102, 112)", lineHeight: "18px" }],
  [".used .lab", { fontSize: "11px", letterSpacing: "0.88px", textTransform: "uppercase", color: "rgb(91, 102, 112)", paddingTop: "2px", lineHeight: "16.5px" }],
  [".used .lab", { paddingTop: "10px" }, 1],
  ["[data-testid=used-lists]", { rowGap: "2px" }],
  ["[data-testid=used-scroll]", { overflowY: "auto" }],
  ["[data-testid=used-row]", { paddingTop: "6px", paddingBottom: "6px", paddingLeft: "0px", columnGap: "8px", borderBottomColor: "rgb(240, 238, 232)", borderBottomWidth: "1px" }],
  ["[data-testid=used-tick]", { w: 18, h: 18, borderTopWidth: "1px", borderTopColor: "rgb(91, 102, 112)", borderTopLeftRadius: "4px", backgroundColor: "rgb(255, 255, 255)", marginTop: "1px" }],
  [".used-main", { fontSize: "13px", color: "rgb(29, 35, 39)" }],
  ["[data-testid=used-came]", { fontSize: "12px", color: "rgb(91, 102, 112)", lineHeight: "18px" }],
  ["[data-testid=used-flag]", { h: 24, fontSize: "11px", paddingLeft: "8px", borderTopLeftRadius: "6px", color: "rgb(61, 71, 79)", backgroundColor: "rgb(255, 255, 255)", borderTopColor: "rgb(207, 203, 192)" }],
  [".used-foot", { fontSize: "12px", color: "rgb(91, 102, 112)", borderTopWidth: "1px", borderTopColor: "rgb(236, 233, 225)", paddingTop: "6px" }],
]);
// absolute tops, relative to the page: the list card and the right column start 20 px under the top bar; the panel starts 12 px under the header card
ok(await ev(`(()=>{const m=document.querySelector('main').getBoundingClientRect(), l=document.querySelector('[data-testid=chat-list]').getBoundingClientRect(), h=document.querySelector('[data-testid=chat-head]').getBoundingClientRect(), p=document.querySelector('[data-testid=used]').getBoundingClientRect(), t=document.querySelector('.chat-talk').getBoundingClientRect(); return Math.abs(l.top-m.top-20)<=1 && Math.abs(h.top-l.top)<=1 && Math.abs(p.top-h.bottom-12)<=1 && Math.abs(t.top-p.top)<=1 && Math.abs(l.left-m.left-28)<=1 && Math.abs(h.left-l.right-20)<=1 && Math.abs(p.right-h.right)<=1})()`), "fidelity: the list card is 20 px under main's top and 28 px in; the header card is 20 px right of it; the panel is 12 px under the header and flush with its right edge");
// every action off with the reason; one tick turns the three that apply on
ok((await ev(`['act-refs','act-coverage','act-save','act-flag'].every(t=>document.querySelector('[data-testid='+t+']').getAttribute('aria-disabled')==='true')`)) && (await ev(T("used-hint") + ".textContent")) === "Tick sources or claims; the buttons act on the ticked ones only.", "with nothing ticked the four actions are off and the hint says why");
await ev(`document.querySelectorAll('[data-testid=used-tick]')[1].click()`);
await ev(`document.querySelectorAll('[data-testid=used-tick]')[6].click()`);
ok((await ev(T("used-count") + ".textContent")) === "2 ticked" && !(await ev(T("act-save") + ".getAttribute('aria-disabled')")) && (await ev(T("act-coverage") + ".getAttribute('aria-disabled')")) === "true" && /needs a document/.test(await ev(T("used-hint") + ".textContent")), "two ticked: Save and Flag on, Coverage off with its reason (a library chat with no locked document)");
await pin("a ticked row and the enabled bar", [
  ["[data-testid=used-tick][aria-checked=true]", { backgroundColor: "rgb(15, 110, 110)", borderTopColor: "rgb(15, 110, 110)", color: "rgb(255, 255, 255)" }],
  ["[data-testid=act-save]", { opacity: "1" }],
]);
// Add to references with none locked: the question first, nothing sent
before = (await stub("/__log")).length;
await click("[data-testid=act-refs]");
ok(await waitFor(`!!document.querySelector('[data-testid=used-ask]') && document.querySelectorAll('[data-testid=used-doc]').length>0`), "Add to references with no locked document asks 'Which document gets these references?'");
ok(!(await stub("/__log")).slice(before).some((x) => x.method === "POST"), "nothing was sent before a document was chosen");
await pin("the document question", [
  ["[data-testid=used-ask]", { paddingTop: "8px", paddingLeft: "10px", rowGap: "3px", borderTopColor: "rgb(230, 201, 146)", backgroundColor: "rgb(255, 250, 241)", borderTopLeftRadius: "8px" }],
  [".used-ask-q", { fontSize: "12px", color: "rgb(110, 65, 0)", lineHeight: "18px" }],
  ["[data-testid=used-doc]", { fontSize: "13px", paddingTop: "2px", columnGap: "8px", color: "rgb(29, 35, 39)" }],
  ["[data-testid=used-doc] input", { w: 14, h: 14, borderTopWidth: "2px", borderTopColor: "rgb(110, 65, 0)", borderTopLeftRadius: "50%" }],
  ["[data-testid=used-ask-ok]", { h: 30, fontSize: "12px", backgroundColor: "rgb(15, 110, 110)", color: "rgb(255, 255, 255)" }],
  ["[data-testid=used-ask-cancel]", { h: 30, fontSize: "12px", backgroundColor: "rgb(255, 255, 255)" }],
]);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} the panel with the document question open`); }
await scheme("light");
await ev(`[...document.querySelectorAll('[data-testid=used-doc]')].find(d=>/Upgrading the CPU/.test(d.textContent)).querySelector('input').click()`);
await click("[data-testid=used-ask-ok]");
ok(await waitFor(`/Added 2 to the references of “ALPHA Upgrading the CPU”/.test(document.querySelector('[data-testid=used-note]')?.textContent||'')`), "the references are added and the panel confirms, naming the document");
await pin("the confirmation note", [["[data-testid=used-note]", { paddingTop: "6px", paddingLeft: "10px", columnGap: "8px", borderTopColor: "rgb(169, 211, 207)", backgroundColor: "rgb(243, 248, 247)", borderTopLeftRadius: "8px" }]]);
st = await stub("/__state");
const mine2 = st.pending.filter((p) => /^5e[78]/.test(p.source));
ok(mine2.length === 2 && mine2.map((p) => p.kind).sort().join() === "claim,source" && mine2.every((p) => /cpu\.md$/.test(p.path) && p.owner === "u-alice"), `server side: the two ticked items (a source and a claim) are in alice's To place list of the chosen document ${JSON.stringify(mine2)}`);
ok((await ev(`document.querySelectorAll('[data-testid=used-tick][aria-checked=true]').length`)) === 0, "the rows that went through are un-ticked");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} the panel after Add to references`); }
await scheme("light");
// Save for reading and a per-row Flag
await ev(`document.querySelectorAll('[data-testid=used-tick]')[0].click()`);
await ev(`document.querySelectorAll('[data-testid=used-tick]')[5].click()`);
await click("[data-testid=act-save]");
ok(await waitFor(`/Saved 2 for reading/.test(document.querySelector('[data-testid=used-note]')?.textContent||'')`), "Save for reading saves exactly the two ticked rows");
await ev(`document.querySelectorAll('[data-testid=used-flag]')[2].click()`);
ok(await waitFor(`document.querySelectorAll('[data-testid=used-flag]')[2].textContent==='Flagged ✓'`), "a per-row Flag flags that row");
st = await stub("/__state");
ok(st.saved === 2 && st.flags === 1 && st.flagReasons.join() === "other", `server side: 2 saved, 1 flagged ${JSON.stringify({ saved: st.saved, flags: st.flags })}`);
// partial failure: the second of three ticked rows is refused by the server: the others go, it stays ticked, Retry sends only it
const tick3 = [1, 2, 3];
for (const i of tick3) await ev(`document.querySelectorAll('[data-testid=used-tick]')[${i}].click()`);
const failKey = await ev(`document.querySelectorAll('[data-testid=used-row]')[2].getAttribute('data-key').split(':')[1]`);
await hook("inject", { method: "POST", url: "saved", body: failKey, status: 503, times: 1 });
const savedBefore = (await stub("/__state")).saved;
await click("[data-testid=act-save]");
ok(await waitFor(`!!document.querySelector('[data-testid=used-failure]')`), "one row fails: the shared failure card appears");
const card = await ev(`document.querySelector('[data-testid=used-failure]').innerText`);
ok(/What happened:/.test(card) && /Can you fix it\?/.test(card) && /What happens next:/.test(card) && /may or may not have been saved for reading/.test(card), `the card says what happened, whether you can fix it and what happens next: ${JSON.stringify(card.slice(0, 160))}`);
ok((await ev(`document.querySelectorAll('[data-testid=used-tick][aria-checked=true]').length`)) === 1 && (await stub("/__state")).saved === savedBefore + 2, "the two that went through are un-ticked; the failed one is still ticked");
ok(await ev(`(()=>{const c=document.querySelector('[data-testid=used-failure]'); const r=document.querySelector('[data-testid=used-scroll]'); const bar=r.offsetWidth-r.clientWidth; return Math.round(c.getBoundingClientRect().width)===310-bar && (bar===0 || r.scrollHeight>r.clientHeight)})()`), "the failure card fills the panel: 310 px as on the canvas, and 15 px less only when the panel really scrolls and shows a scrollbar");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} the panel with a failure card`); }
await scheme("light");
const logN = (await stub("/__log")).length;
await click("[data-testid=used-failure] [data-testid=fc-retry]");
ok(await waitFor(`!document.querySelector('[data-testid=used-failure]')`), "Retry clears the card once the row goes through");
ok((await stub("/__log")).slice(logN).filter((x) => x.method === "POST" && /contract\/saved$/.test(x.url)).length === 1 && (await stub("/__state")).saved === savedBefore + 3, "Retry sent exactly one write: the failed row; the two that went through were not written twice");
// the bar applies to what is ticked: Flag it on two, a second press on the same two sends nothing
for (const i of [0, 4]) await ev(`document.querySelectorAll('[data-testid=used-tick]')[${i}].click()`);
await click("[data-testid=act-flag]");
ok(await waitFor(`/Flagged 2/.test(document.querySelector('[data-testid=used-note]')?.textContent||'')`), "Flag it flags the two ticked rows");
// focus stays on the button that was pressed
await ev(`document.querySelector('[data-testid=act-flag]').focus()`);
for (const i of [0, 4]) await ev(`document.querySelectorAll('[data-testid=used-tick]')[${i}].click()`);
await ev(`document.querySelector('[data-testid=act-flag]').focus()`);
await ev(`document.querySelector('[data-testid=act-flag]').click()`);
await waitFor(`/already flagged/.test(document.querySelector('[data-testid=used-note]')?.textContent||'')`);
ok((await ev(`document.activeElement && document.activeElement.getAttribute('data-testid')`)) === "act-flag" && (await stub("/__state")).flags === 3, "the focus stayed on the pressed button and the flags already made were not sent again (3 flags in all)");

// ---- 4b. sizes: 0, 1, 12 and 200 used items with long titles, at 1440 and at 400 px
const sizeRooms = [[0, 0, ids.rIdea, "a chat that used nothing"], [1, 1, ids.rSource, "one source"], [12, 6, ids.rChoice, "twelve sources"], [200, 40, ids.rDoc, "two hundred sources"]];
let set200 = null;
for (const [n, m, room, label] of sizeRooms) {
  const set = await hook("plant-set", { n, claims: m, long: true, prefix: "N" + n });
  if (n === 200) set200 = set;
  if (n > 0) {
    await hook("plant-entry", { room, kind: "user", body: "q" });
    await hook("plant-entry", { room, kind: "assistant", body: "A [1]", context: set.sources.map((s) => ({ source_id: s, chunk: 1, held: false, kind: "source", private: false })) });
  }
  for (const [w, h] of [[1440, 900], [400, 800]]) {
    await viewport(w, h);
    await go(`/chat?room=${room}`);
    await waitFor(`document.querySelectorAll('[data-testid=used-row]').length===${n + m} && !document.querySelector('[data-testid=used-reading]') && [...document.querySelectorAll('[data-testid=used-title]')].every(t=>t.textContent!=='A source in the library')`, 40000);
    await sleep(300);
    const cnt = await ev(`JSON.stringify([document.querySelectorAll('[data-testid=used-row]').length, document.querySelector('[data-testid=used-n-sources]').textContent, document.querySelector('[data-testid=used-n-claims]').textContent])`).then(JSON.parse);
    ok(cnt[0] === n + m && cnt[1] === String(n) && cnt[2] === String(m), `${label} at ${w} px: the panel lists ${n} sources and ${m} claims (${JSON.stringify(cnt)})`);
    const bad = await ev(overflowExpr({ scroll: "any", edge: "right" }));
    ok(bad.length === 0, `${label} at ${w} px: nothing inside main overflows (long titles included)` + (bad.length ? " " + JSON.stringify(bad) : ""));
    const geo = await ev(`(()=>{const p=document.querySelector('[data-testid=used]').getBoundingClientRect(), l=document.querySelector('[data-testid=used-scroll]'), bar=document.querySelector('[data-testid=used-bar]').getBoundingClientRect(), c=document.querySelector('[data-testid=compose-text]').getBoundingClientRect(), head=document.querySelector('[data-testid=chat-head]').getBoundingClientRect(); return JSON.stringify({panelH:p.height, panelTop:p.top, listScrolls:l.scrollHeight>l.clientHeight+1, listOverflow:getComputedStyle(l).overflowY, barAbove:bar.bottom<=l.getBoundingClientRect().top+1, composeVisible:c.width>0&&c.height>0, panelBelowHead:p.top>=head.bottom-1, panelRight:p.right<=innerWidth+1})})()`).then(JSON.parse);
    ok(geo.barAbove && geo.panelRight && geo.composeVisible && (n < 12 || (geo.listOverflow === "auto" && (n < 200 || geo.listScrolls))), `${label} at ${w} px: the bar stays above the lists, the lists scroll inside the panel, the reply box is there (${JSON.stringify(geo)})`);
    if (w === 400) {
      ok(geo.panelBelowHead && geo.panelH <= h * 0.75, `${label} at 400 px: the panel sits under the header and is at most 75% of the screen (${Math.round(geo.panelH)} of ${h})`);
      await ev(`document.querySelector('[data-testid=compose-text]').scrollIntoView({behavior:'instant',block:'center'})`);
      await sleep(700);
      const comp = await ev(`(()=>{const r=document.querySelector('[data-testid=compose-text]').getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight})()`);
      ok(comp, `${label} at 400 px: the reply box can be scrolled to, the panel does not trap it`);
      await click("[data-testid=used-toggle]");
      ok((await ev(`getComputedStyle(document.querySelector('.used-body')).display`)) === "none" && (await ev(T("used-toggle") + ".getAttribute('aria-expanded')")) === "false", `${label} at 400 px: the panel folds away with its toggle`);
      await click("[data-testid=used-toggle]");
    } else {
      ok((await ev(`getComputedStyle(document.querySelector('[data-testid=used-toggle]')).display`)) === "none", `${label} at 1440 px: the narrow-screen toggle is not drawn`);
    }
    if (n > 0 && (n === 12 || n === 200) && w === 400) { await axe(`light ${label} at 400 px`); await scheme("dark"); await axe(`dark ${label} at 400 px`); await scheme("light"); }
  }
}
await viewport(1440, 900);
{
  // a tick follows its item: tick the 120th source of the 200, a new answer arrives, the same item is still ticked, and the list under the person's eye did not move
  const room = ids.rDoc, set = set200;
  await go(`/chat?room=${room}`);
  await waitFor(`document.querySelectorAll('[data-testid=used-row]').length>=240 && !document.querySelector('[data-testid=used-reading]')`, 40000);
  await ev(`document.querySelectorAll('[data-testid=used-tick]')[120].scrollIntoView({block:'center'}); document.querySelectorAll('[data-testid=used-tick]')[120].click()`);
  const key = await ev(`document.querySelector('[data-testid=used-tick][aria-checked=true]').closest('[data-testid=used-row]').getAttribute('data-key')`);
  await sleep(200);
  const top0 = await ev(`document.querySelector('[data-testid=used-scroll]').scrollTop`);
  await hook("plant-entry", { room, kind: "assistant", body: "B", context: [{ source_id: set.sources[5], chunk: 1, held: false, kind: "source", private: false }] });
  await typeAndSend("more");
  await waitFor(`document.querySelectorAll('[data-testid=msg]').length>=4`);
  await sleep(600);
  ok((await ev(`document.querySelector('[data-testid=used-tick][aria-checked=true]')?.closest('[data-testid=used-row]').getAttribute('data-key')`)) === key && (await ev(`document.querySelector('[data-testid=used-scroll]').scrollTop`)) === top0, "a new answer leaves the ticked row ticked (the same item) and does not move the list under the person's eye");
}
// ---- 4d. every combination of the document question, a failure card and a note, at both widths and at 600 px height: the lists keep a height, the footer stays inside the panel
const measure = (label, w, h, want) => ev(`(()=>{const r=document.querySelector('[data-testid=used-scroll]'); const f=document.querySelector('.used-foot'); const bar=document.querySelector('[data-testid=used-bar]'); const panel=document.querySelector('[data-testid=used]'); const bt0=bar.getBoundingClientRect().top; r.scrollTop=r.scrollHeight; const rb=r.getBoundingClientRect(), fb=f.getBoundingClientRect(), bb=bar.getBoundingClientRect(), pb=panel.getBoundingClientRect(); return JSON.stringify({regionH:Math.round(rb.height), scrolls:r.scrollHeight>r.clientHeight+1, footInside: fb.top>=rb.bottom-1 && fb.bottom<=pb.bottom+1, gap: Math.round(pb.bottom-fb.bottom), barStays: Math.abs(bb.top-bt0)<1 && bb.top>=pb.top && bb.bottom<=pb.bottom && bb.bottom<=rb.top+1 && bb.top>=0 && bb.bottom<=innerHeight, q:!!document.querySelector('[data-testid=used-ask]'), card:!!document.querySelector('[data-testid=used-failure]'), note:!!document.querySelector('[data-testid=used-note]')})})()`).then(JSON.parse).then(async (g) => {
  const bad = await ev(overflowExpr({ scroll: "any", edge: "right" }));
  ok(g.regionH >= 100 && g.footInside && (w !== 1440 || (g.gap >= 10 && g.gap <= 20)) && g.barStays && g.q === want[0] && g.card === want[1] && g.note === want[2] && bad.length === 0, `${label} at ${w} x ${h}: the part under the bar is ${g.regionH} px high, scrolled to its end the footer is inside it and the action bar has not moved or left the panel, nothing overflows sideways (${JSON.stringify(g)})` + (bad.length ? " " + JSON.stringify(bad) : ""));
});
let vi = 0;
for (const [w, h] of [[1440, 900], [1440, 600], [400, 800], [400, 600]]) {
  vi++;
  await viewport(w, h);
  await go(`/chat?room=${ids.rChoice}`);
  await waitFor(`document.querySelectorAll('[data-testid=used-row]').length>=18 && !document.querySelector('[data-testid=used-reading]')`, 20000);
  await hook("inject-clear");
  const allKeys = await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=used-sources] [data-testid=used-row]')].slice(0, 12).map(r=>r.getAttribute('data-key')))`).then(JSON.parse);
  const tickRows = async (ks) => { for (const k of ks) await ev(`(()=>{const t=document.querySelector('[data-key="${k}"] [data-testid=used-tick]'); if (t.getAttribute('aria-checked')!=='true') t.click()})()`); };
  const openQ = async () => { await click("[data-testid=act-refs]"); await waitFor(`!!document.querySelector('[data-testid=used-ask]') && document.querySelectorAll('[data-testid=used-doc]').length>0`); };
  const closeQ = async () => { await click("[data-testid=used-ask-cancel]"); await waitFor(`!document.querySelector('[data-testid=used-ask]')`); };
  const E = allKeys[7 + vi]; // a row not flagged in an earlier pass
  const P1 = allKeys.slice(0, 2).filter((k) => k !== E);
  await tickRows(P1);
  await openQ(); await measure("question only", w, h, [true, false, false]); await closeQ();
  await hook("inject", { method: "POST", url: "contract/saved", status: 503 });
  await click("[data-testid=act-save]"); await waitFor(`!!document.querySelector('[data-testid=used-failure]')`);
  await measure("failure card only", w, h, [false, true, true]); // the note ("1 item may or may not have been saved.") is there beside the card: it carries the count, which the card does not
  await openQ(); await measure("failure card + question", w, h, [true, true, true]); await closeQ();
  await hook("inject-clear");
  await ev(`document.querySelector('[data-key="${E}"] [data-testid=used-flag]').click()`); await waitFor(`!document.querySelector('[data-testid=used-failure]') && !!document.querySelector('[data-testid=used-note]')`);
  await measure("note only", w, h, [false, false, true]);
  await openQ(); await measure("note + question", w, h, [true, false, true]); await closeQ();
  await hook("inject", { method: "POST", url: "contract/saved", body: P1[0].split(":")[1], status: 503, times: 1 });
  await click("[data-testid=act-save]"); await waitFor(`!!document.querySelector('[data-testid=used-failure]') && !!document.querySelector('[data-testid=used-note]')`);
  await measure("failure card + note", w, h, [false, true, true]);
  await openQ(); await measure("question + failure card + note", w, h, [true, true, true]);
  if (w === 1440 && h === 600) { await axe("light the panel with the question, a card and a note at 600 px height"); await scheme("dark"); await axe("dark the same"); await scheme("light"); }
}
await viewport(1440, 900);

// ---- 4e. the footer is at the bottom of the panel (the canvas: 15 px above its edge) in a short chat, a crowded one and an empty one; and a chat with many answers does not make the page taller
const footGap = () => ev(`(()=>{const f=document.querySelector('.used-foot'), p=document.querySelector('[data-testid=used]'); if(!f||!p) return -1; const fb=f.getBoundingClientRect(), pb=p.getBoundingClientRect(); return Math.round(pb.bottom-fb.bottom)})()`);
await viewport(1440, 900);
for (const [name, room] of [["a short chat", ids.rLibrary], ["a crowded chat", ids.rChoice], ["a chat with no answer yet", ids.rSource]]) {
  await go(`/chat?room=${room}`);
  await waitFor(`!!document.querySelector('[data-testid=used]') && !document.querySelector('[data-testid=used-reading]')`, 20000);
  await sleep(400);
  const g = await footGap();
  ok(g >= 10 && g <= 20, `${name}: the panel's footer sits ${g} px above the panel's bottom edge (the canvas: 15)`);
}
const pageH = () => ev(`document.documentElement.scrollHeight - innerHeight`);
await go(`/chat?room=${ids.rSession}`);
await waitFor(`document.querySelectorAll('[data-testid=msg]').length>=1`);
await viewport(400, 800); await sleep(300);
const extra0 = await pageH();
await viewport(1440, 900);
for (let i = 0; i < 12; i++) {
  await hook("plant-entry", { room: ids.rSession, kind: "user", body: "question " + i });
  await hook("plant-entry", { room: ids.rSession, kind: "assistant", body: "An answer of some length, so that the list has to scroll inside its card. ".repeat(3), context: [] });
}
await go(`/chat?room=${ids.rSession}`);
await waitFor(`document.querySelectorAll('[data-testid=msg]').length>=24`);
await sleep(500);
const extra1 = await pageH();
ok(extra1 <= 4, `a chat with 12 more answers does not make the page taller than the window (the hidden headings are positioned against the list): ${extra1} px beyond the window`);
await viewport(400, 800); await sleep(400);
const extra2 = await pageH();
ok(extra2 <= 2000, `at 400 px the page does not grow without bound with the answers (the list scrolls inside its card; the fault made it 4,800 px beyond the window): ${extra0} px beyond the window with the chat as it was, ${extra2} with 12 more answers`);
await viewport(1440, 900);

// ---- 5. Use this: steer lands on the choice chat's run only; a research-run chat has none
await openRoom(ids.rSession); await askAndWait("narrow it");
ok(!(await ev(`!!document.querySelector('[data-testid=act-steer]')`)), "a research-run chat has no Use this: steer (the canvas draws it on the choice chat only)");
await openRoom(ids.rChoice); await askAndWait("which?");
await click("[data-testid=act-steer]");
ok(await waitFor(`/added to the run/.test(document.querySelector('[data-testid=say-text]')?.textContent||'')`), "Use this: steer says the steer was added");
st = await stub("/__state");
ok(st.steers[ids.choice] === 1 && st.steers[ids.run] === 0 && st.steers[ids.runBob] === 0, `server side: the steer is on the choice chat's run and no other ${JSON.stringify(st.steers)}`);

// ---- 6. Save as a revision: idea chats only, after a confirmation
await openRoom(ids.rDoc); await askAndWait("a question");
ok(!(await ev(`!!document.querySelector('[data-testid=act-revision]')`)) && !(await ev(`!!document.querySelector('[data-testid=act-steer]')`)), "a document chat offers neither Save as a revision nor Use this: steer");
await openRoom(ids.rIdea); await askAndWait("rewrite it");
await click("[data-testid=act-revision]");
ok(await waitFor(`!!document.querySelector('[data-testid=confirm-revision]')`), "Save as a revision asks first");
ok((await stub("/__state")).revisions[ids.idea] === 1, "nothing was saved before the yes");
await axe("light the revision confirmation"); await scheme("dark"); await axe("dark the revision confirmation"); await scheme("light");
await click("[data-testid=confirm-yes]");
ok(await waitFor(`/Saved as revision 2/.test(document.querySelector('[data-testid=say-text]')?.textContent||'')`), "the idea gets a second revision");
st = await stub("/__state");
ok(st.revisions[ids.idea] === 2 && st.revisions[ids.ideaBob] === 1, `server side: alice's idea has revision 2, bob's is untouched ${JSON.stringify(st.revisions)}`);

// ---- 7. Search results mode
await openRoom(ids.rLibrary);
await click("[data-testid=mode-search]");
before = (await stub("/__log")).length;
await typeAndSend("ALPHA");
ok(await waitFor(`document.querySelectorAll('[data-testid=hit]').length>0 && !!document.querySelector('[data-testid=search-docs]')`), "Search results mode lists the library's hits and the caller's own documents");
ok(!(await stub("/__log")).slice(before).some((x) => x.method === "POST"), "Search results mode asked no model and wrote nothing");
ok(!/BRAVO/.test(await ev(`document.documentElement.outerHTML`)), "no result of bob's");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Search results mode`); }
await scheme("light");

// ---- 8. Change what it is about
await click("[data-testid=change-about]");
ok(await waitFor(`!!document.querySelector('[data-testid=about]')`), "Change what it is about opens the subject picker");
await click("[data-testid=about-idea]");
ok(await waitFor(`document.querySelectorAll('[data-testid=about-idea-row]').length===1`), "it lists only alice's idea");
await axe("light the subject picker"); await scheme("dark"); await axe("dark the subject picker"); await scheme("light");

// ---- 9. 400 px: nothing inside main overflows (a long unbroken title among the citations)
await hook("answer-cites", { n: 4 });
await go(`/chat?room=${ids.rSession}`);
await askAndWait("show all of it");
await viewport(400, 800); await sleep(300);
let bad = await ev(overflowExpr({ scroll: "any", edge: "right" }));
ok(bad.length === 0, "400 px: nothing inside main overflows, with long citations, actions and the list" + (bad.length ? " " + JSON.stringify(bad) : ""));
await click("[data-testid=act-revision]").catch(() => {});
await openRoom(ids.rIdea); await askAndWait("again"); await click("[data-testid=act-revision]");
await sleep(200);
bad = await ev(overflowExpr({ scroll: "any", edge: "right" }));
ok(bad.length === 0, "400 px: nothing overflows with the revision confirmation open" + (bad.length ? " " + JSON.stringify(bad) : ""));
await axe("light 400 px"); await viewport(1440, 900);
await hook("answer-cites", { n: 2 });

// ---- 10. refusals: chat off, a private context with a non-local model, an admin acting as the user
await hook("chat", { state: "off" });
await go(`/chat?room=${ids.rSession}`);
ok(await ev(`document.querySelector('[data-testid=compose-text]').disabled`) && /not switched on/.test(await ev(`document.querySelector('[data-testid=compose-hint]').textContent`)), "chat off: the box is disabled and says why");
await hook("chat", { state: "on" });
await hook("locality", { locality: "cloud" });
await go(`/chat?room=${ids.rDoc}`);
const nBefore = await msgCount();
await typeAndSend("x");
ok(await waitFor(`/not local/.test(document.querySelector('[data-testid=compose-problem]')?.textContent||'')`) && (await msgCount()) === nBefore, "a private chat with a non-local model is refused in words, no answer shown");
await hook("locality", { locality: "local" });
await hook("actas", { on: true });
await go(`/chat?room=${ids.rDoc}`);
ok((await ev(`!!document.querySelector('[data-testid=subject-gone]')`)) && (await ev(`document.querySelector('[data-testid=compose-text]').disabled`)), "an admin acting as the user: the document chat reads as unavailable and cannot be asked, never blank");
await hook("actas", { on: false });

// ---- 11. two identities: bob never sees alice's chats; a refusal looks like a missing row; a live switch drops everything
await setMode("bob"); await go("/chat");
await waitFor(`[...document.querySelectorAll('[data-testid=chat-row-title]')].every(e=>e.textContent!=='...')`);
ok((await rowKinds()).length === 3 && !/ALPHA|alice/i.test(await ev(`document.documentElement.outerHTML`)), "bob sees his three chats and no ALPHA anywhere");
await go(`/chat?room=${ids.rDoc}`);
const refA = await ev(`document.querySelector('[data-testid=chat-refused]')?.textContent`);
await go(`/chat?room=f0000000-0000-4000-8000-0000000000ff`);
const refM = await ev(`document.querySelector('[data-testid=chat-refused]')?.textContent`);
ok(!!refA && refA === refM && !/ALPHA/.test(await ev(`document.documentElement.outerHTML`)), "bob opening alice's chat gets the same refusal as for a chat that does not exist");
await setMode("alice"); await go(`/chat?room=${ids.rSession}`);
await waitFor(`document.querySelectorAll('[data-testid=used-tick]').length>0`);
await ev(`document.querySelector('[data-testid=used-tick]').click()`); // a ticked row and a half-finished action are in the panel when the person changes
await ev(`document.querySelector('[data-testid=act-refs]').click()`);
ok(await waitFor(`!!document.querySelector('[data-testid=used-ask]')`), "live switch set-up: alice has a ticked row and the document question open");
await ev(`document.querySelector('[data-testid=compose-text]').focus()`); await send("Input.insertText", { text: " ALPHA-UNSENT-DRAFT" });
await setMode("bob");
let sw = false;
for (let i = 0; i < 80 && !sw; i++) { await sleep(500); sw = await ev(`/Bob/.test(document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')||'')`); }
ok(sw, "live switch: the top bar now says bob (the shell's refresh)");
await waitFor(`document.querySelectorAll('[data-testid=chat-row]').length===3`, 10000);
ok(!/ALPHA|alice|UNSENT/i.test(await ev(`document.documentElement.outerHTML`)) && !(await ev(`!!document.querySelector('[data-testid=chat-open]')`)), "live switch: alice's list, open chat and unsent draft are gone; bob's chats are shown, no ALPHA anywhere");
ok(!(await ev(`!!document.querySelector('[data-testid=used],[data-testid=used-ask],[data-testid=used-row],[data-testid=used-note]')`)), "live switch: the panel, the ticks and the half-finished action are gone");
ok((await ev(`location.search`)) === "" && !(await ev(`!!document.querySelector('[data-testid=chat-refused]')`)), "live switch: alice's chat address is dropped, not read as bob's");
await scheme("dark"); await axe("dark Chat after a live switch"); await scheme("light");
await setMode("alice");

// ---- 11b. a private source in a library chat is named by state only, has no tick and no Flag, and nothing of it reaches the page title, address or storage
await hook("plant-entry", { room: ids.rLibrary, kind: "assistant", body: "From your own notes [1]", context: [{ source_id: ids.privSrc, chunk: 0, held: false, kind: "private_source", private: true }, { source_id: set6.sources[5], chunk: 1, held: false, kind: "source", private: false }] });
await go(`/chat?room=${ids.rLibrary}`);
await waitFor(`document.querySelectorAll('[data-private=true]').length===1`);
const privRow = await ev(`JSON.stringify((()=>{const r=document.querySelector('[data-private=true]'); return {txt:r.textContent, tick:r.querySelector('[data-testid=used-tick]').getAttribute('aria-disabled'), flag:!!r.querySelector('[data-testid=used-flag]')}})())`).then(JSON.parse);
ok(/Your private source/.test(privRow.txt) && privRow.tick === "true" && !privRow.flag && !/ALPHA my private/.test(await ev(`document.documentElement.outerHTML`)), `a private source is named by state, has no tick and no Flag, and its title is not in the page: ${JSON.stringify(privRow)}`);
ok(!(await stub("/__log")).some((x) => x.url.includes(ids.privSrc)), "no request names the private source (no title read, no claims read, no write)");
ok((await ev(`document.title`)) === "Chat - Research workbench" && !(await ev(`location.href`)).includes(ids.privSrc), "the page title and the address name no private item");

// ---- 11c. a long list of chats: + New chat keeps the canvas's 36 px, at both widths
await hook("plant-rooms", { n: 30 });
for (const [w, h] of [[1440, 900], [400, 800]]) {
  await viewport(w, h);
  await go("/chat");
  await waitFor(`document.querySelectorAll('[data-testid=chat-row]').length>=36`);
  await pin(`+ New chat with 36 chats at ${w} px`, [["[data-testid=new-chat]", { h: 36, marginTop: "4px", marginBottom: "8px", fontSize: "13px" }]]);
  const bad = await ev(overflowExpr({ scroll: "any", edge: "right" }));
  ok(bad.length === 0, `36 chats at ${w} px: nothing inside main overflows` + (bad.length ? " " + JSON.stringify(bad) : ""));
}
await viewport(1440, 900);

// ---- 12. nothing kept
await go("/chat");
const fin = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(fin.ls === 0 && fin.ss === 0 && fin.ck === "" && fin.caches === 0 && fin.idb === 0, `at the end: storage, cookies, caches, IndexedDB hold nothing: ${JSON.stringify(fin)}`);
const fromCache = events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker));
ok(fromCache.length === 0, "no /workbench/ read was answered from the browser's cache");
const lgAll = await stub("/__log");
ok(lgAll.every((x) => x.keyOk) && lgAll.every((x) => !/alpha|bravo|u-alice|u-bob/i.test(x.url.replace(/\/contract\/search\?q=[^&]*/, ""))), "every request carried the door key and no URL names a person or a chat's words (the typed search words of the Search results check are the one query a person types)");

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
