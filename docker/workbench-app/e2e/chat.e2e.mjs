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
ok(kinds.length === 6 && kinds.every((k) => ["Library", "Document", "Idea", "Research run", "Source", "Choice"].includes(k)) && new Set(kinds).size === 6, `six chats, each with its subject kind: ${JSON.stringify(kinds)}`);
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
  heads[k] = await ev(`JSON.stringify({kind:document.querySelector('[data-testid=head-kind]').textContent,title:document.querySelector('[data-testid=head-title]').textContent,see:document.querySelector('[data-testid=head-see]').textContent,goes:document.querySelector('[data-testid=head-goes]').textContent,change:!!document.querySelector('[data-testid=change-about]')})`).then(JSON.parse);
}
ok(Object.values(heads).every((h) => h.kind && h.title && h.see && h.goes && h.change), `every header states what it is about, what it can see, where citations go, and offers Change what it is about`);
ok(/Document/.test(heads.document.kind) && /ALPHA Upgrading the CPU/.test(heads.document.title) && /nothing else/.test(heads.document.see), `the document header: ${JSON.stringify(heads.document)}`);
ok(/run \(an answer used as a steer/.test(heads.choice.goes), "the choice header says its citations go to the run");
await openRoom(ids.rDoc);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} an open document chat`); }
await scheme("light");

// ---- 3. a session chat: ask, citations, Add to references asks which document first
await openRoom(ids.rSession);
ok(await askAndWait("what fits the board?"), "asking adds the question and the answer");
await waitFor(`document.querySelectorAll('[data-testid=cite]').length===2 && /ALPHA Socket guide/.test(document.querySelector('[data-testid=cites]').textContent)`);
ok(/ALPHA Socket guide/.test(await ev(`document.querySelector('[data-testid=cites]').textContent`)), "the citation is labelled with the source's title");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} an answered chat with citations and actions`); }
await scheme("light");
let before = (await stub("/__log")).length;
await click("[data-testid=act-add]");
ok(await waitFor(`!!document.querySelector('[data-testid=picker]')`), "Add to references with no locked document asks which document");
ok(!(await stub("/__log")).slice(before).some((x) => x.method === "POST" && /pending-refs/.test(x.url)), "nothing was sent before a document was chosen");
await ev(`document.querySelector('[data-testid=picker-q]').focus()`);
await send("Input.insertText", { text: "ALPHA" });
ok(await waitFor(`document.querySelectorAll('[data-testid=picker-list] [role=option]').length>0`), "the picker lists the caller's documents");
await ev(`[...document.querySelectorAll('[data-testid=picker-list] [role=option]')].find(o=>/Upgrading the CPU/.test(o.textContent)).click()`);
await click("[data-testid=picker-ok]");
ok(await waitFor(`/1 added/.test(document.querySelector('[data-testid=say-text]')?.textContent||'')`), "the cite is added to the chosen document");
let st = await stub("/__state");
ok(st.pending.length === 1 && st.pending[0].owner === "u-alice" && /cpu\.md$/.test(st.pending[0].path), `server side: one cite in alice's To place list of the chosen document ${JSON.stringify(st.pending)}`);

// ---- 4. Add both sources
await click("[data-testid=act-both]");
ok(await waitFor(`!!document.querySelector('[data-testid=picker]')`), "Add both sources also asks which document when none is locked");
await click("[data-testid=picker] [data-testid=picker-q]").catch(() => {});
await ev(`document.querySelector('[data-testid=picker-q]').focus()`);
await send("Input.insertText", { text: "ALPHA" });
await waitFor(`document.querySelectorAll('[data-testid=picker-list] [role=option]').length>0`);
await ev(`[...document.querySelectorAll('[data-testid=picker-list] [role=option]')].find(o=>/Upgrading the CPU/.test(o.textContent)).click()`);
await click("[data-testid=picker-ok]");
ok(await waitFor(`/(1|2) added/.test(document.querySelector('[data-testid=say-text]')?.textContent||'') || /already/.test(document.querySelector('[data-testid=say-text]')?.textContent||'')`), "Add both sources reports what it did");
st = await stub("/__state");
ok(new Set(st.pending.map((p) => p.source)).size === 2, `server side: both cited sources are in the queue (one was already there): ${st.pending.length} rows`);

// ---- 5. Use this: steer lands on the chat's run only
await click("[data-testid=act-steer]");
ok(await waitFor(`/added to the run/.test(document.querySelector('[data-testid=say-text]')?.textContent||'')`), "Use this: steer says the steer was added");
st = await stub("/__state");
ok(st.steers[ids.run] === 1 && st.steers[ids.choice] === 0 && st.steers[ids.runBob] === 0, `server side: the steer is on the chat's run and no other ${JSON.stringify(st.steers)}`);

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
await ev(`document.querySelector('[data-testid=compose-text]').focus()`); await send("Input.insertText", { text: " ALPHA-UNSENT-DRAFT" });
await setMode("bob");
let sw = false;
for (let i = 0; i < 80 && !sw; i++) { await sleep(500); sw = await ev(`/Bob/.test(document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')||'')`); }
ok(sw, "live switch: the top bar now says bob (the shell's refresh)");
await waitFor(`document.querySelectorAll('[data-testid=chat-row]').length===3`, 10000);
ok(!/ALPHA|alice|UNSENT/i.test(await ev(`document.documentElement.outerHTML`)) && !(await ev(`!!document.querySelector('[data-testid=chat-open]')`)), "live switch: alice's list, open chat and unsent draft are gone; bob's chats are shown, no ALPHA anywhere");
ok((await ev(`location.search`)) === "" && !(await ev(`!!document.querySelector('[data-testid=chat-refused]')`)), "live switch: alice's chat address is dropped, not read as bob's");
await scheme("dark"); await axe("dark Chat after a live switch"); await scheme("light");
await setMode("alice");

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
