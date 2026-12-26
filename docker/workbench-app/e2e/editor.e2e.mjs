// Headless-Chromium e2e for the writing surface (rwr-doc-editor), driven over CDP. Run by run-editor-e2e.ps1 inside an
// --internal lab network with the stub in docs.stub.mjs (the documents back end is docs-fake.mjs, which copies the
// server's file / history / research / reference routes). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is
// axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
// "A second tab" is the driver writing the same file straight at the stub (the same route and the same if_match rule).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { uid } from "./docs-fake.mjs";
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
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
  events.push(d);
  // the page warns before it is closed or reloaded with text that was not written (beforeunload): the driver says yes
  if (d.method === "Page.javascriptDialogOpening") ws.send(JSON.stringify({ id: ++id, method: "Page.handleJavaScriptDialog", params: { accept: true } }));
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
await send("Network.setCacheDisabled", { cacheDisabled: false });
const viewport = (w, h) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await viewport(1440, 900);

const stub = async (p, method = "GET") => (await fetch(`http://stub:9000${p}`, { method })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37, ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36, a: 65, s: 83, r: 82 };
const key = async (k, modifiers = 0, commands) => {
  const vk = KEYS[k] ?? k.toUpperCase().charCodeAt(0);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k.length === 1 ? "Key" + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers, ...(commands ? { commands } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k.length === 1 ? "Key" + k.toUpperCase() : k, windowsVirtualKeyCode: vk, modifiers });
};
const CTRL = 2, ALT = 1, SHIFT = 8;
const until = async (x, n = 60) => { for (let i = 0; i < n; i++) { if (await ev(x)) return true; await sleep(150); } return false; };
const settled = `!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && document.querySelectorAll('main [role=status]').length===0`;
const go = async (path) => { events.length = 0; await send("Page.navigate", { url: origin + path }); await until(settled); await sleep(200); };
const reload = async () => { events.length = 0; await send("Page.reload", { ignoreCache: false }); await sleep(300); await until(settled); await sleep(200); };
const click = (sel) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; e.click(); return true;})()`);
const mouse = async (sel) => {
  const r = JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)}); if(!e) return 'null'; const b=e.getBoundingClientRect(); return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`) || "null");
  if (!r) return false;
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button: "left", clickCount: 1 });
  return true;
};
const reqs = () => events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const db = () => stub("/__db");
// a document's address is its opaque id (the fake keeps it through every move: the SEEDED path names it)
const H = (p) => "/documents/d/" + uid(p);
const CPU = "documents/k-a/Hardware/cpu.md";
const SEL_TEXT = `(document.querySelector('[data-testid=doc-editor] .cm-content')?.innerText||'')`;
const version = () => ev(`document.querySelector('[data-testid=doc-version]')?.textContent||''`);
const typeIn = async (text) => { await ev(`document.querySelector('[data-testid=doc-editor] .cm-content').focus()`); await send("Input.insertText", { text }); await sleep(120); };
const typeAtEnd = async (text) => { await ev(`(()=>{const c=document.querySelector('[data-testid=doc-editor] .cm-content'); c.focus(); const s=getSelection(); s.selectAllChildren(c); s.collapseToEnd();})()`); await sleep(60); await typeIn(text); };
const fileOf = async (p = CPU) => (await (await fetch(`http://stub:9000/workbench/documents/file?path=${encodeURIComponent(p)}`)).json());
const putOther = async (p, content, ifMatch) => (await fetch(`http://stub:9000/workbench/documents/file?path=${encodeURIComponent(p)}&commit=1`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ content, if_match: ifMatch }) })).status;
const REF_A = "a1000000-0000-4000-8000-0000000000a1";
const openDoc = async (p = CPU) => { await go(H(p)); return until(`!!document.querySelector('[data-testid=doc-editor] .cm-content') && /^v\\d/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`); };

await stub("/__reset", "POST");
await scheme("light");
await setMode("alice");

// ---- 1. open: breadcrumb, version, text; reads only, same origin, door key, no console problem
ok(await openDoc(), "the document opens in the writing surface");
ok(/^Documents \/ Hardware \/$/.test(await ev(`document.querySelector('[data-testid=breadcrumb]').textContent`)), "breadcrumb: Documents / Hardware /");
ok(/^v1 · saved 2 h ago$/.test(await version()), `the indicator: ${await version()}`);
ok((await ev(SEL_TEXT)).trim() === "ALPHA body of the CPU plan.\nSecond line.", "the body is in the box (the front matter is not)");
ok(await ev(`document.querySelector('h1').textContent`) === "ALPHA Upgrading the CPU", "the title is the heading");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => (e.params?.entry?.text || e.params?.exceptionDetails?.text) + " " + (e.params?.entry?.url || ""))));
ok(reqs().every((r) => r.url.startsWith(origin + "/")), "every request same-origin");
ok((await stub("/__log")).every((x) => x.keyOk), "every request reached the stub with the door key (injected server-side)");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} document screen (editor)`); }
await scheme("light");

// ---- 2. acceptance 1: edit, save, reload
await typeAtEnd("\nThird line, typed in Chromium.");
ok(/^v1 · unsaved changes$/.test(await version()), `unsaved: ${await version()}`);
await click("[data-testid=doc-save]");
ok(await until(`/^v2 · saved/.test(document.querySelector('[data-testid=doc-version]').textContent)`), `saved as a new version: ${await version()}`);
let f = await fileOf();
ok(f.content === `---\ntitle: "ALPHA Upgrading the CPU"\n---\nALPHA body of the CPU plan.\nSecond line.\nThird line, typed in Chromium.`, "the file on the server is the front matter + the typed body, byte for byte");
await reload();
ok(await openDoc(), "reopened after a reload");
ok(/Third line, typed in Chromium\./.test(await ev(SEL_TEXT)) && /^v2 · saved/.test(await version()), `after the reload: text kept, ${await version()}`);

// ---- 3. a pause in typing writes the file; no version
await typeAtEnd(" more");
ok(await until(`/^v2 · saved/.test(document.querySelector('[data-testid=doc-version]').textContent)`, 40), "autosave: back to 'saved' after a pause");
f = await fileOf();
ok(/Chromium\. more$/.test(f.content), "the autosaved text is on the server");
ok((await db()).docs.find((d) => d.path === CPU).history.length === 2, "autosave made no version (history unchanged: created + one edit)");

// ---- 4. acceptance 2: a concurrent edit from a second tab is refused, never overwritten, nothing lost
const base = await fileOf();
const theirs = base.content.replace("Second line.", "Tab B's line.");
ok((await putOther(CPU, theirs, base.hash)) === 200, "tab B writes the file (200)");
await typeAtEnd(" TAB-A-WORDS");
await click("[data-testid=doc-save]");
ok(await until(`!!document.querySelector('[data-testid=doc-conflict]')`), "tab A's save is refused with a message");
ok(/changed somewhere else/.test(await ev(`document.querySelector('[data-testid=doc-conflict]').textContent`)), "the message says the document changed elsewhere and nothing was overwritten");
ok((await fileOf()).content === theirs, "tab B's text is on the server, untouched");
ok(/TAB-A-WORDS/.test(await ev(SEL_TEXT)), "tab A's text is still in A's box");
ok(/not saved/.test(await version()), `the indicator says so: ${await version()}`);
await sleep(1900);
ok((await fileOf()).content === theirs, "no autosave wrote into the conflict");
await scheme("dark"); await axe("dark conflict state"); await scheme("light"); await axe("light conflict state");
await click("[data-testid=doc-close]");
await sleep(500);
ok((await ev("location.pathname")) === H(CPU), "Close does not close while the text is unsaved");
await click("[data-testid=doc-take-other]");
ok(/lost unless you copied it/.test(await ev(`document.querySelector('[data-testid=doc-conflict]').textContent`)) && /TAB-A-WORDS/.test(await ev(SEL_TEXT)), "Load the other version asks first; A's text is still there");
await click("[data-testid=doc-take-other-ok]");
ok(await until(`/Tab B's line\\./.test(${SEL_TEXT}) && !document.querySelector('[data-testid=doc-conflict]')`), "after the second click the other version is in the box");

// ---- 5. acceptance 3: a citation chip opens the cited section of the pinned revision
await stub("/__reset", "POST"); await setMode("alice");
{
  const b = await fileOf();
  await putOther(CPU, `---\ntitle: "ALPHA Upgrading the CPU"\n---\nThe board supports it [@ref:${REF_A}] as stated.`, b.hash);
}
await reload();
ok(await openDoc(), "the document with a citation opens");
ok((await ev(`document.querySelector('button.ws-chip')?.textContent`)) === "[1]", "the citation shows as [1]");
await mouse("button.ws-chip");
ok(await until(`!!document.querySelector('[data-testid=drawer-body]')`), "clicking [1] opens the side drawer");
const dr = JSON.parse(await ev(`JSON.stringify({t:document.querySelector('[data-testid=drawer-title]').textContent,pin:document.querySelector('[data-testid=drawer-pin]').textContent,q:document.querySelector('[data-testid=drawer-quote]').textContent,hit:document.querySelector('[data-target=true]')?.textContent})`));
ok(dr.t === "SRC-ALPHA Socket guide" && /Pinned at revision 2/.test(dr.pin) && /newer revision \(3\)/.test(dr.pin) && dr.q === "the LGA2066 socket takes a 165 W part" && /^Chunk two/.test(dr.hit), `the drawer shows the pinned section: ${JSON.stringify(dr)}`);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} with the source drawer open`); }
await scheme("light");
await key("Escape");
ok(await until(`!document.querySelector('[data-testid=source-drawer]')`), "Esc closes the drawer");

// ---- 6. the In this doc tabs
// rwr-doc-tools-panel: a vertical list of seven tools in the canvas order (canvas v95, project/Document.dc.html), Refine is gone
const names = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=in-this-doc] [role=tab]')].map(t=>t.firstChild.textContent.trim()))`));
const ORDER = ["References", "Find sources", "Coverage", "Topics", "History", "Details", "Export"];
ok(JSON.stringify(names) === JSON.stringify(ORDER), `seven tools in the canvas order: ${names}`);
ok(!/Refine|not built yet/.test(await ev(`document.querySelector('[data-testid=in-this-doc]').innerText`)), "no Refine tool and no 'not built yet' anywhere in the tool area");
// every tool is built: its own panel, the title / "this document" tag / blurb above it, never an alert or a blank
const BUILT = { References: "refs-tab", "Find sources": "find-tab", Coverage: "cov-panel", Topics: "tpc-panel", History: "hist-panel", Details: "details", Export: "export" };
const ID = { References: "references", "Find sources": "find", Coverage: "coverage", Topics: "topics", History: "history", Details: "details", Export: "export" };
const tabSeen = {};
for (const t of names) {
  await click(`[data-testid=dtab-${ID[t]}]`);
  tabSeen[t] = JSON.parse(await ev(`JSON.stringify({p:document.querySelector('[role=tabpanel]').textContent.trim(),soon:/ is not built yet\\./.test(document.querySelector('[role=tabpanel]').textContent),real:!!document.querySelector('[role=tabpanel] [data-testid=${BUILT[t]}]'),a:document.querySelectorAll('[data-testid=in-this-doc] [role=alert]').length,title:document.querySelector('[data-testid=dhead] h2').textContent,tag:document.querySelector('[data-testid=dhead] .doc-tool-tag').textContent,blurb:document.querySelector('[data-testid=dhead-blurb]').textContent.length})`));
}
ok(names.every((t) => tabSeen[t].p.length > 0 && tabSeen[t].a === 0 && tabSeen[t].real === true && !tabSeen[t].soon && tabSeen[t].title === t && tabSeen[t].tag === "this document" && tabSeen[t].blurb > 40), `each tool shows its title, the 'this document' tag, a blurb and its own panel: ${JSON.stringify(Object.fromEntries(names.map((t) => [t, { real: tabSeen[t].real, alerts: tabSeen[t].a, soon: tabSeen[t].soon, title: tabSeen[t].title, tag: tabSeen[t].tag, blurb: tabSeen[t].blurb, p: tabSeen[t].p.length }])))}`);
await ev(`document.querySelector('[data-testid=dtab-references]').click(); document.querySelector('[data-testid=dtab-references]').focus()`);
await key("ArrowDown"); await key("ArrowDown");
ok((await ev(`document.activeElement.textContent`)).startsWith("Coverage") && await ev(`document.activeElement.getAttribute('aria-selected')`) === "true", "ArrowDown moves down the vertical list");
await key("End");
ok((await ev(`document.activeElement.textContent`)).startsWith("Export"), "End moves to the last tool");
await key("ArrowUp");
ok((await ev(`document.activeElement.textContent`)).startsWith("Details"), "ArrowUp moves up the vertical list");
await click("[data-testid=dtab-references]");

// ---- 7. selected-text toolbar: Research this (keyboard and mouse)
ok(await ev(`document.querySelector('[data-testid=research-this]').disabled`), "Research this is off with nothing selected");
await ev(`document.querySelector('[data-testid=doc-editor] .cm-content').focus()`);
await key("a", CTRL, ["selectAll"]);
ok(await until(`!document.querySelector('[data-testid=research-this]').disabled`), "selecting text turns Research this on");
await click("[data-testid=research-this]");
ok(await until(`/Research queued on the selected text\\./.test(document.querySelector('[data-testid=toasts]').textContent)`), "Research this queues it (a toast, without the words)");
const rs = (await db()).research;
ok(rs.length === 1 && rs[0].path === CPU && rs[0].kind === "research" && rs[0].query.includes("The board supports it"), `the document's research route got the selection: ${JSON.stringify(rs[0])}`);

// ---- 8. keyboard only: Tab order, focus rings, Escape out of the box, Ctrl+S, Ctrl+Alt+R
await stub("/__reset", "POST"); await setMode("alice");
await openDoc();
await ev(`document.activeElement.blur()`);
const stops = [];
for (let i = 0; i < 44; i++) {
  await key("Tab");
  await sleep(90);
  stops.push(JSON.parse(await ev(`(()=>{const e=document.activeElement;const host=e.closest('.cm-editor')||e;const cs=getComputedStyle(host);return JSON.stringify({t:e.dataset.testid||e.getAttribute('role')||e.tagName,inMain:!!e.closest('main'),ow:parseFloat(cs.outlineWidth),os:cs.outlineStyle,fv:e.matches(':focus-visible'),cm:!!e.closest('.cm-editor')})})()`)));
  if (stops[stops.length - 1].t === "tab") { /* the strip is one stop */ }
}
const main = stops.filter((s) => s.inMain);
for (const need of ["doc-lock", "doc-save", "doc-close", "dtab-", "dpanel-"]) ok(main.some((s) => s.t.startsWith(need)), `Tab reaches ${need.replace(/-$/, "")}`);
ok(main.some((s) => s.cm), "Tab reaches the text box");
ok(main.every((s) => s.fv && s.os !== "none" && s.ow >= 1), `all ${main.length} Tab stops on the screen show a focus indicator` + (main.every((s) => s.fv && s.os !== "none" && s.ow >= 1) ? "" : " " + JSON.stringify(main)));
await ev(`document.querySelector('[data-testid=doc-editor] .cm-content').focus()`);
await key("Escape");
ok(await ev(`document.activeElement.dataset.testid`) === "doc-save", "Escape leaves the text box for the Save button");
await typeAtEnd(" keyboard words");
await key("s", CTRL);
ok(await until(`/^v2 · saved/.test(document.querySelector('[data-testid=doc-version]').textContent)`), "Ctrl+S saves a version from the box");
await key("Home", CTRL);
await key("ArrowRight", SHIFT);
await key("ArrowRight", SHIFT);
await key("ArrowRight", SHIFT);
const selNow = await ev(`getSelection().toString()`);
await key("r", CTRL | ALT);
ok(await until(`/Research queued/.test(document.querySelector('[data-testid=toasts]').textContent)`), `Ctrl+Alt+R researches the selection (selected: ${JSON.stringify(selNow)}; bar: ${await ev(`document.querySelector('[data-testid=sel-bar]').textContent`)})`);

// ---- 9. Lock / Unlock / Swap, and Close then open from Documents lands at the top
await stub("/__reset", "POST"); await setMode("alice");
{
  const b = await fileOf();
  await putOther(CPU, `---\ntitle: "ALPHA Upgrading the CPU"\n---\n` + Array.from({ length: 160 }, (_, i) => `Line ${i + 1} of a long plan.`).join("\n\n"), b.hash);
}
await openDoc();
ok((await ev(`document.querySelector('[data-testid=doc-lock]').textContent`)) === "Lock", "Lock");
await click("[data-testid=doc-lock]");
ok(await until(`document.querySelector('[data-testid=doc-lock]').textContent==='Unlock' && /Locked: ALPHA Upgrading the CPU/.test(document.querySelector('[data-testid=lock-chip]')?.textContent||'')`), "locked: the button says Unlock and the top bar shows the chip");
await click("[data-testid=doc-lock]");
ok(await until(`document.querySelector('[data-testid=doc-lock]').textContent==='Lock' && !document.querySelector('[data-testid=lock-chip]')`), "unlocked");
await ev(`document.getElementById('main').scrollTop = 900`);
await click("[data-testid=doc-close]");
ok(await until(`location.pathname==='/documents' && document.querySelectorAll('[data-testid=doc-row]').length>=3`), "Close returns to Documents");
await ev(`[...document.querySelectorAll('[data-testid=doc-row]')].find(r=>r.querySelector('[data-testid=doc-title]').textContent==='ALPHA Upgrading the CPU').querySelector('[data-testid=doc-title]').click()`);
ok(await until(`!!document.querySelector('[data-testid=doc-editor] .cm-content')`), "opened again from Documents");
await sleep(300);
const top = JSON.parse(await ev(`JSON.stringify({st:document.getElementById('main').scrollTop, first:(document.querySelector('.cm-line')?.textContent||'')})`));
ok(top.st === 0 && top.first === "Line 1 of a long plan.", `the same document at the top: ${JSON.stringify(top)}`);

// ---- 10. 800 and 400 px: no overflow, with the editor, the conflict message and the drawer
for (const w of [800, 400]) {
  await viewport(w, 900);
  await stub("/__reset", "POST"); await setMode("alice");
  { const b = await fileOf(); await putOther(CPU, `---\ntitle: "ALPHA Upgrading the CPU"\n---\nThe board supports it [@ref:${REF_A}] as stated, with a long unbroken word ${"x".repeat(80)}.`, b.hash); }
  await openDoc();
  const probe = async (label) => {
    const o = await ev(overflowExpr({ root: "body", scroll: false, edge: "right" })); // computed-style visually-hidden skip, shared with the other e2e runs
    ok(o.length === 0, `at ${w}px ${label}: no horizontal page scroll and no element past the edge` + (o.length ? " " + JSON.stringify(o) : ""));
  };
  await probe("the editor");
  await axe(`light editor at ${w}px`);
  await mouse("button.ws-chip");
  await until(`!!document.querySelector('[data-testid=drawer-body]')`);
  await probe("with the drawer open");
  await axe(`light drawer at ${w}px`);
  await key("Escape");
  // a conflict state
  const b2 = await fileOf();
  await putOther(CPU, b2.content + " other tab", b2.hash);
  await typeAtEnd(" mine");
  await click("[data-testid=doc-save]");
  await until(`!!document.querySelector('[data-testid=doc-conflict]')`);
  await probe("with the conflict message");
  await axe(`light conflict at ${w}px`);
}
await viewport(1440, 900);

// ---- 11. acceptance 7: two identities
await stub("/__reset", "POST"); await setMode("alice");
await openDoc();
await click("[data-testid=doc-lock]");
await until(`document.querySelector('[data-testid=doc-lock]').textContent==='Unlock'`);
await setMode("bob");
const seen = [];
for (const p of [CPU, "documents/k-a/.trash/Hardware/dup.md", "documents/k-b/no-such.md"]) {
  await go(H(p)); await until(`!!document.querySelector('[data-testid=doc-gone]')`);
  seen.push(await ev(`document.querySelector('main').innerText`));
}
ok(seen.length === 3 && new Set(seen).size === 1 && !/ALPHA/.test(seen[0]), `bob opening alice's document (live or trashed) sees exactly what a missing document shows: ${JSON.stringify(seen[0])}`);
const bobHtml = await ev(`document.documentElement.outerHTML`);
ok(!/ALPHA|k-a|u-alice|Hardware|Upgrading/.test(bobHtml) && !(await ev(`!!document.querySelector('[data-testid=lock-chip]')`)), "bob's page holds nothing of alice's text, title, path, lock or last document");
await go(H("documents/k-b/bravo.md")); await until(`!!document.querySelector('[data-testid=doc-editor] .cm-content')`);
ok(/BRAVO text\./.test(await ev(SEL_TEXT)) && !(await ev(`!!document.querySelector('[data-testid=lock-chip]')`)) && !/ALPHA/.test(await ev(`document.documentElement.outerHTML`)), "bob's own document opens, with no lock of alice's on his bar");
const log0 = await stub("/__log");
ok(log0.filter((x) => x.mode === "bob" && x.method !== "GET" && !x.url.startsWith("/workbench/settings")).length === 0, "bob made no change request");
await scheme("dark"); await axe("dark document as bob"); await scheme("light");

// ---- 12. the unsent draft of one person never reaches the next (a live change of person, no reload)
await stub("/__reset", "POST"); await setMode("alice");
await openDoc();
await typeAtEnd(" ALICE-DRAFT-MARKER");
await setMode("bob");
const switched = await until(`document.querySelector('[data-testid=avatar]')?.getAttribute('aria-label')==='Signed in as Bob Builder'`, 260);
ok(switched, "the shell noticed the new person without a reload");
await sleep(500);
ok(!/ALICE-DRAFT-MARKER|ALPHA/.test(await ev(`document.documentElement.outerHTML`)) && !(await ev(`!!document.querySelector('[data-testid=doc-editor]')`)), "alice's draft and document are gone from the page");
const log1 = await stub("/__log");
ok(!log1.some((x) => x.mode === "bob" && /ALICE-DRAFT-MARKER/.test(x.body + x.url)), "nothing of the draft was sent under bob's sign-in" + JSON.stringify(log1.filter((x) => x.mode === "bob" && /ALICE-DRAFT-MARKER/.test(x.body + x.url)).map((x) => x.method + " " + x.url)));

// ---- 13. acceptance 8: nothing private is kept in the browser
await setMode("alice"); await stub("/__reset", "POST");
await openDoc();
await typeAtEnd(" PLANTED-MARKER-7731");
await click("[data-testid=doc-save]");
await until(`/^v2 · saved/.test(document.querySelector('[data-testid=doc-version]').textContent)`);
await click("[data-testid=doc-lock]");
await sleep(300);
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,title:document.title,all:JSON.stringify(localStorage)+JSON.stringify(sessionStorage)}))()`));
ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && !/ALPHA|PLANTED/.test(keep.title + keep.all), `storage, cookies, caches, IndexedDB hold nothing; title "${keep.title}"`);
const acct = (await stub("/__log")).filter((x) => x.url.startsWith("/workbench/settings") && x.method !== "GET");
ok(acct.length > 0 && acct.every((x) => !/PLANTED|ALPHA/.test(x.body)), "the account keys written hold identifiers only");
const fromCache = events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker));
ok(fromCache.length === 0, "no /workbench/ read was answered from the browser's cache");

// ---- 14. rwr-doc-tools-panel: the numbers on the list at 0, 1, a typical count, 99 and 100 (never one fixed fixture), the layout at 1440 and 400 px
const SHOTS = existsSync("/shots") ? "/shots" : null;
const shot = async (name) => { if (!SHOTS) return; const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(r.result.data, "base64")); };
const listText = () => ev(`JSON.stringify([...document.querySelectorAll('[data-testid=in-this-doc] [role=tab]')].map(t=>t.textContent))`).then(JSON.parse);
const SIZES = [[0, 0, 0, "0 queued", "0 open", "0 changes"], [1, 1, 1, "1 queued", "1 open", "1 change"], [6, 4, 2, "6 queued", "4 open", "2 changes"], [99, 99, 99, "99 queued", "99 open", "99 changes"], [100, 100, 100, "99+ queued", "99+ open", "99+ changes"]];
for (const [q, g, c, wq, wo, wc] of SIZES) {
  await stub("/__reset", "POST"); await setMode("alice");
  await stub(`/__plant/${q}/${g}/${c}`, "POST");
  await openDoc();
  const want = [`References ${wq}`, "Find sources", `Coverage ${wo}`, "Topics", `History ${wc}`, "Details", "Export"];
  ok(await until(`JSON.stringify([...document.querySelectorAll('[data-testid=in-this-doc] [role=tab]')].map(t=>t.textContent))===${JSON.stringify(JSON.stringify(want))}`, 80), `the list at ${q} queued / ${g} gaps / ${c} changes reads ${JSON.stringify(want)}: ${JSON.stringify(await listText())}`);
}
// the tool survives a reload (the address of this document keeps it; nothing is stored in the browser)
await stub("/__reset", "POST"); await setMode("alice");
await openDoc();
await click("[data-testid=dtab-history]");
ok((await ev("location.search")) === "?tool=history", `the choice is in the address: ${await ev("location.search")}`);
await reload();
// the reload keeps the address (?tool=history): wait for the editor where the page already is, never navigate to the plain document address
ok(await until(`!!document.querySelector('[data-testid=doc-editor] .cm-content') && /^v\\d/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`), "reopened");
ok(await until(`document.querySelector('[data-testid=dtab-history]')?.getAttribute('aria-selected')==='true'`), "History is still the tool after a reload");
// a planted private title never reaches the page title or the address
ok(!/ALPHA/.test(await ev("document.title + location.href")), "no private title in the page title or the address");
await go(H(CPU) + "?tool=refine");
await until(`!!document.querySelector('[data-testid=dtab-references]')`);
ok(await ev(`document.querySelector('[data-testid=dtab-references]').getAttribute('aria-selected')`) === "true", "an unknown ?tool= falls back to References");
for (const w of [1440, 400]) {
  await viewport(w, 900);
  await stub("/__reset", "POST"); await setMode("alice");
  await stub("/__plant/100/100/100", "POST");
  await openDoc();
  await until(`/99\\+ queued/.test(document.querySelector('[data-testid=dtab-references]')?.textContent||'')`, 80);
  for (const t of names) {
    await click(`[data-testid=dtab-${ID[t]}]`);
    await sleep(250);
    const o = await ev(overflowExpr({ root: "main", scroll: "any", edge: "right" }));
    ok(o.length === 0, `at ${w}px, ${t} (largest fixture): nothing in main overflows` + (o.length ? " " + JSON.stringify(o) : ""));
    await axe(`${w}px, ${t} tool`);
    await shot(`doc-tools-${w}-${ID[t]}`);
  }
  const lay = JSON.parse(await ev(`(()=>{const a=document.querySelector('[data-testid=in-this-doc]').getBoundingClientRect(), l=document.querySelector('.doc-tools-list').getBoundingClientRect(), m=document.querySelector('.doc-tools-main').getBoundingClientRect(); return JSON.stringify({aw:Math.round(a.width), listLeftOfPanel:l.right<=m.left+1, listAbovePanel:l.bottom<=m.top+1})})()`));
  if (w === 1440) ok(lay.aw === 440 && lay.listLeftOfPanel, `1440 px: the aside is 440 px wide with the list beside the panel: ${JSON.stringify(lay)}`);
  else ok(lay.listAbovePanel, `400 px: the list sits above the panel: ${JSON.stringify(lay)}`);
  if (w === 1440) {
    // fidelity to canvas v116 (project/Document.dc.html): the computed colours, the flat frame, the one-line label, whole words, rows about 32 px
    await click("[data-testid=dtab-references]");
    const st = JSON.parse(await ev(`(()=>{const q=(s)=>document.querySelector(s),c=(e,p)=>getComputedStyle(e)[p],a=q('[data-testid=in-this-doc]'),w=q('.doc-tools-list-wrap'),on=q('.doc-tools-list .toolon'),h=q('[data-testid=dhead]'),lab=q('.doc-tools-list-wrap > .doc-tools-lab'),topics=q('[data-testid=dtab-topics]');return JSON.stringify({list:c(w,'backgroundColor'),listEdge:c(w,'borderRightColor'),on:c(on,'backgroundColor'),head:c(h,'backgroundColor'),headEdge:c(h,'borderBottomColor'),radius:c(a,'borderTopLeftRadius'),bl:c(a,'borderLeftWidth'),bt:c(a,'borderTopWidth'),br:c(a,'borderRightWidth'),bb:c(a,'borderBottomWidth'),labH:Math.round(lab.getBoundingClientRect().height),wrap:c(on,'overflowWrap'),tH:Math.round(topics.getBoundingClientRect().height)})})()`));
    ok(st.list === "rgb(255, 250, 240)" && st.on === "rgb(251, 241, 223)", `the list column is #fffaf0 and the selected tool #fbf1df: ${st.list} / ${st.on}`);
    ok(st.head === "rgb(255, 252, 246)" && st.headEdge === "rgb(240, 226, 196)" && st.listEdge === "rgb(240, 226, 196)", `the panel header is #fffcf6 and the hairlines #f0e2c4: ${st.head} ${st.headEdge} ${st.listEdge}`);
    ok(st.radius === "0px" && st.bl === "1px" && st.bt === "0px" && st.br === "0px" && st.bb === "0px", `the aside is a flat pane with a left border only: ${JSON.stringify([st.radius, st.bl, st.bt, st.br, st.bb])}`);
    // THE FIDELITY BAR (fix round 2): one table of every visible box and type property of the tool area, the expected value read from the
    // canvas v116 artboard (project/Document.dc.html lines 164-176 and the .tool / .toolon / .count / .meta / .lab rules, lines 36-48). A CSS
    // change to a property in this table fails here; a property not in this table is not part of the bar. [min, max] = a pixel range.
    const PX = (n) => `${n}px`, P4 = (t, r, b, l) => ({ paddingTop: PX(t), paddingRight: PX(r), paddingBottom: PX(b), paddingLeft: PX(l) });
    const NOB = { borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderLeftWidth: "0px" };
    const AMBER = "rgb(110, 65, 0)", MUTED = "rgb(91, 102, 112)", HAIR = "rgb(240, 226, 196)", LINE = "rgb(222, 219, 210)";
    const TOOL = { ...P4(8, 0, 8, 0), ...NOB, borderTopLeftRadius: "8px", borderTopRightRadius: "8px", borderBottomLeftRadius: "8px", borderBottomRightRadius: "8px", rowGap: "2px", flexDirection: "column", alignItems: "center", display: "flex", fontSize: "11px", color: AMBER, textAlign: "center", marginTop: "0px", marginBottom: "0px", lineHeight: [15.9, 16.0], letterSpacing: "normal", fontFamily: /IBM Plex Sans/ };
    const BAR = [
      ["aside", "[data-testid=in-this-doc]", { width: [439.5, 440.5], display: "flex", backgroundColor: "rgb(255, 255, 255)", borderLeftWidth: "1px", borderLeftStyle: "solid", borderLeftColor: LINE, borderTopWidth: "0px", borderRightWidth: "0px", borderBottomWidth: "0px", borderTopLeftRadius: "0px", borderBottomRightRadius: "0px", flexDirection: "row" }],
      ["list column", ".doc-tools-list-wrap", { width: [75.5, 76.5], ...P4(10, 0, 10, 0), rowGap: "2px", display: "flex", flexDirection: "column", alignItems: "center", backgroundColor: "rgb(255, 250, 240)", borderRightWidth: "1px", borderRightStyle: "solid", borderRightColor: HAIR, borderLeftWidth: "0px", borderTopWidth: "0px", borderBottomWidth: "0px" }],
      ["IN THIS DOC label", ".doc-tools-list-wrap > .doc-tools-lab", { fontSize: "9px", letterSpacing: "0.72px", textTransform: "uppercase", color: AMBER, textAlign: "center", fontWeight: "400", paddingTop: "0px", paddingBottom: "6px", whiteSpace: "nowrap", fontFamily: /IBM Plex Mono/ }],
      ["selected tool", ".doc-tools-list .toolon", { ...TOOL, fontWeight: "600", backgroundColor: "rgb(251, 241, 223)", width: [64, 70] }],
      ["unselected tool (Topics)", "[data-testid=dtab-topics]", { ...TOOL, fontWeight: "400", backgroundColor: "rgba(0, 0, 0, 0)", width: [64, 64], height: [31.7, 32.2] }],
      ["unselected tool (Details)", "[data-testid=dtab-details]", { ...TOOL, fontWeight: "400", width: [64, 64], height: [31.7, 32.2] }],
      ["unselected tool (Export)", "[data-testid=dtab-export]", { ...TOOL, fontWeight: "400", width: [64, 64], height: [31.7, 32.2] }],
      ["unselected tool (Find sources)", "[data-testid=dtab-find]", { ...TOOL, fontWeight: "400", width: [64, 64], height: [47.6, 48.2] }],
      ["tool with a count (Coverage)", "[data-testid=dtab-coverage]", { ...TOOL, fontWeight: "400", width: [64, 64] }],
      ["the count under a tool", "[data-testid=dtab-coverage] .count", { fontSize: "12px", color: MUTED, marginTop: "0px", marginBottom: "0px", marginLeft: "0px", marginRight: "0px", textAlign: "center", fontWeight: "400", fontFamily: /IBM Plex Mono/, whiteSpace: "normal", lineHeight: [17.35, 17.45], letterSpacing: "normal", width: [1, 64.5] }],
      ["panel header", "[data-testid=dhead]", { ...P4(14, 16, 12, 16), rowGap: "8px", display: "flex", flexDirection: "column", backgroundColor: "rgb(255, 252, 246)", borderBottomWidth: "1px", borderBottomStyle: "solid", borderBottomColor: HAIR, borderTopWidth: "0px", borderLeftWidth: "0px", borderRightWidth: "0px" }],
      ["panel title row", ".doc-tool-title", { display: "flex", columnGap: "8px", alignItems: "baseline" }],
      ["panel title", "[data-testid=dhead] h2", { fontSize: "15px", fontWeight: "600", marginTop: "0px", marginBottom: "0px", lineHeight: [21.7, 21.8], fontFamily: /IBM Plex Sans/, letterSpacing: "normal" }],
      ["'this document' tag", ".doc-tool-tag", { fontSize: "11px", letterSpacing: "0.88px", textTransform: "uppercase", color: AMBER, fontFamily: /IBM Plex Mono/, lineHeight: [15.9, 16.0] }],
      ["blurb", "[data-testid=dhead-blurb]", { fontSize: "12px", color: MUTED, marginTop: "0px", marginBottom: "0px", lineHeight: [17.35, 17.45], fontFamily: /IBM Plex Sans/, letterSpacing: "normal", fontWeight: "400" }],
    ];
    const bar = JSON.parse(await ev(`(()=>{const out={};for(const [n,s] of ${JSON.stringify(BAR.map((b) => [b[0], b[1]]))}){const e=document.querySelector(s);if(!e){out[n]=null;continue;}const cs=getComputedStyle(e),r=e.getBoundingClientRect(),o={width:r.width,height:r.height};for(const k of ${JSON.stringify([...new Set(BAR.flatMap((b) => Object.keys(b[2])))])})o[k]=k in o?o[k]:cs[k];out[n]=o;}
      const rows=[...document.querySelectorAll('.doc-tools-list .tool')].map((e)=>e.getBoundingClientRect()),h=document.querySelector('[data-testid=dhead]'),cs=getComputedStyle(h),kids=[...h.children].filter((e)=>getComputedStyle(e).display!=='none').map((e)=>e.getBoundingClientRect().height),lw=document.querySelector('.doc-tools-list-wrap').getBoundingClientRect(),hr=h.getBoundingClientRect(),mr=document.querySelector('.doc-tools-main').getBoundingClientRect(),ar=document.querySelector('[data-testid=in-this-doc]').getBoundingClientRect();
      out.__counts=['references','coverage','history'].map((id)=>{const t=document.querySelector('[data-testid=dtab-'+id+']'),c=t.querySelector('.count'),tr=t.getBoundingClientRect(),cr=c.getBoundingClientRect(),lh=parseFloat(getComputedStyle(t).lineHeight),clh=parseFloat(getComputedStyle(c).lineHeight);return {id,h:tr.height,ch:cr.height,cw:cr.width,tw:tr.width,lh,clh,text:c.textContent};});
      out.__gaps=rows.slice(1).map((r,i)=>Math.round((r.top-rows[i].bottom)*10)/10);
      out.__headBox=Math.round((hr.height-(parseFloat(cs.paddingTop)+parseFloat(cs.paddingBottom)+parseFloat(cs.borderBottomWidth)+kids.reduce((a,b)=>a+b,0)+parseFloat(cs.rowGap)*kids.length))*10)/10; // the canvas's empty buttons row (Document.dc.html:185-187) is a zero-height flex item that still adds one gap: gaps = items (title row, blurb, [input row], the empty row) - 1 = kids.length
      out.__cols={listW:lw.width,mainLeft:mr.left-lw.right,mainW:mr.width,asideW:ar.width,headTop:hr.top-mr.top,listTop:lw.top-ar.top};
      return JSON.stringify(out);})()`));
    const bad = [];
    for (const [n, , want] of BAR) {
      const got = bar[n];
      if (!got) { bad.push(`${n}: not found`); continue; }
      for (const [k, w] of Object.entries(want)) {
        const g0 = got[k], g = typeof g0 === "string" && Array.isArray(w) && /px$/.test(g0) ? parseFloat(g0) : g0;
        const good = Array.isArray(w) ? g >= w[0] && g <= w[1] : w instanceof RegExp ? w.test(String(g)) : String(g) === w;
        if (!good) bad.push(`${n}.${k}: ${g} (canvas ${Array.isArray(w) ? w.join("-") : w})`);
      }
    }
    for (const c of bar.__counts) {
      const lines = c.ch / c.clh, label = (c.h - 16 - 2 - c.ch) / c.lh;
      if (Math.abs(lines - Math.round(lines)) > 0.03 || lines < 0.97) bad.push(`count ${c.id} "${c.text}": ${c.ch}px is not whole lines of ${c.clh}`);
      if (Math.abs(label - Math.round(label)) > 0.03 || label < 0.97) bad.push(`tool ${c.id}: height ${c.h} is not 8+8 + gap 2 + whole label lines (${label}) + the count`);
      if (c.cw > c.tw + 0.5) bad.push(`count ${c.id} spills past its tool (${c.cw} > ${c.tw}): it must wrap`);
    }
    if (!bar.__gaps.every((g) => g === 2)) bad.push(`gap between tool rows: ${bar.__gaps} (canvas 2 each)`);
    if (Math.abs(bar.__headBox) > 0.6) bad.push(`panel header height is not padding 14+12 + hairline + title row + blurb + 2 gaps of 8 (the canvas's always-present empty buttons row adds the second one) (off by ${bar.__headBox})`);
    // the ABSOLUTE header on every tool (fix round 4): header = 14 + title row + 8 + blurb + 8 (the canvas's empty buttons row) + 12 + 1, and the body (the tab panel) starts at the header's bottom edge
    const heads = {};
    for (const t of names) {
      await click(`[data-testid=dtab-${ID[t]}]`); await sleep(120);
      heads[t] = JSON.parse(await ev(`(()=>{const h=document.querySelector('[data-testid=dhead]'),hr=h.getBoundingClientRect(),ar=document.querySelector('[data-testid=in-this-doc]').getBoundingClientRect(),row=h.querySelector('.doc-tool-title').getBoundingClientRect().height,bl=document.querySelector('[data-testid=dhead-blurb]').getBoundingClientRect().height,tp=document.querySelector('[role=tabpanel]').getBoundingClientRect().top,lh=parseFloat(getComputedStyle(document.querySelector('[data-testid=dhead-blurb]')).lineHeight);return JSON.stringify({h:hr.height,row,bl,lh,bodyTop:tp-ar.top,headBottom:hr.bottom-ar.top});})()`));
    }
    // Find sources is the one tool here with controls in its header (canvas Document.dc.html tool "search": the box row, then the buttons row), in place of the empty buttons row.
    // This document is not the locked one, so a two or three line sentence stands where the canvas draws the Library button (a named difference): measured, and whole lines.
    const findHead = async () => { await click("[data-testid=dtab-find]"); await sleep(150); return JSON.parse(await ev(`(()=>{const h=document.querySelector('[data-testid=dhead]'),r=(q)=>h.querySelector(q)?.getBoundingClientRect().height,line=h.querySelector('[data-testid=find-library-lock]');return JSON.stringify({h:h.getBoundingClientRect().height,row:r('.doc-tool-title'),bl:r('[data-testid=dhead-blurb]'),box:r('.fs-form'),acts:r('.fs-acts'),button:r('[data-testid=find-library]')??null,lines:line?line.getBoundingClientRect().height/parseFloat(getComputedStyle(line).lineHeight):null});})()`)); };
    const unlocked = await findHead();
    await click("[data-testid=doc-lock]"); await until(`!!document.querySelector('[data-testid=find-library]')`);
    const locked = await findHead();
    await click("[data-testid=doc-lock]"); await until(`!!document.querySelector('[data-testid=find-library-lock]')`);
    for (const [name, m] of [["unlocked", unlocked], ["locked", locked]]) {
      const want = 14 + m.row + 8 + m.bl + 8 + m.box + 8 + m.acts + 12 + 1;
      if (Math.abs(m.h - want) > 0.6 || Math.abs(m.box - 34) > 0.6) bad.push(`Find sources (${name}): header ${m.h} px, its rows add to ${Math.round(want * 100) / 100}; box row ${m.box} (canvas 34)`);
    }
    if (Math.abs(locked.button - 30) > 0.6 || Math.abs(locked.h - 171.53) > 0.7) bad.push(`Find sources header with the Library button: ${locked.h} px, button ${locked.button} (canvas 171.53 and 30)`);
    if (unlocked.button !== null || Math.abs(unlocked.lines - Math.round(unlocked.lines)) > 0.03) bad.push(`Find sources unlocked: ${JSON.stringify(unlocked)}`);
    for (const [t, m] of Object.entries(heads)) {
      if (t === "Find sources") { if (Math.abs(m.bodyTop - m.headBottom) > 0.6) bad.push(`${t}: the body starts ${m.bodyTop} px below the aside top, the header ends at ${m.headBottom}`); continue; }
      const want = 14 + m.row + 8 + m.bl + 8 + 12 + 1;
      if (Math.abs(m.h - want) > 0.6) bad.push(`${t}: header ${m.h} px, the canvas's is ${Math.round(want * 100) / 100} (14 + title row ${m.row} + 8 + blurb ${m.bl} + 8 for the empty buttons row + 12 + 1)`);
      if (Math.abs(m.bodyTop - m.headBottom) > 0.6) bad.push(`${t}: the body starts ${m.bodyTop} px below the aside top, the header ends at ${m.headBottom}`);
      if (Math.abs(m.bl / m.lh - Math.round(m.bl / m.lh)) > 0.03) bad.push(`${t}: blurb is not whole lines`);
    }
    if (Math.abs(heads.References.h - 134.31) > 0.7) bad.push(`References header ${heads.References.h} px (the canvas's, same Chrome and fonts as this lab: 134.31)`);
    await click("[data-testid=dtab-references]"); await sleep(120);
    if (bar.__cols.mainLeft !== 0 || bar.__cols.headTop !== 0 || bar.__cols.listTop !== 0) bad.push(`columns: ${JSON.stringify(bar.__cols)} (panel starts at the list column edge, header and list at the top of the aside)`);
    ok(bad.length === 0, `fidelity bar: ${BAR.length} elements, ${BAR.reduce((a, b) => a + Object.keys(b[2]).length, 0)} property checks, row gaps, header height and columns all equal canvas v116` + (bad.length ? ": " + bad.join(" | ") : ""));
    ok(st.labH < 24 && st.wrap === "normal" && st.tH >= 24 && st.tH <= 34,`the IN THIS DOC label keeps one line (${st.labH}px), words do not break mid-word (${st.wrap}), a row is about 32 px (${st.tH}px, at least 24 for the touch target)`);
  }
}
await viewport(1440, 900);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} tool list (References)`); }
await scheme("light");

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
