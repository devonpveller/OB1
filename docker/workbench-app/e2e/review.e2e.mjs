// Headless-Chromium e2e for the Review screen (rwr-doc-review), driven over CDP. Run by run-review-e2e.ps1 inside an
// --internal lab network with the stub in review.stub.mjs (the documents back end is docs-fake.mjs, which copies the
// server's file / history / research / reference routes). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is
// axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
// "A second tab" is the driver writing the same file straight at the stub (the same route and the same if_match rule).
import { readFileSync } from "node:fs";
import { uid } from "./docs-fake.mjs";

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
const KEYS = { ArrowDown: 40, PageDown: 34, Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37, End: 35, Home: 36, a: 65, s: 83, r: 82 };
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
const H = (p) => "/documents/d/" + uid(p);
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const MARK = "PRIVATE-REVIEW-MARKER-5521";
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const has = (sel) => ev(`!!document.querySelector(${JSON.stringify(sel)})`);
const version = () => ev(`document.querySelector('[data-testid=doc-version]')?.textContent||''`);
const EDITOR = `(document.querySelector('[data-testid=doc-editor] .cm-content')?.innerText||'')`;
const typeInto = async (sel, s) => { await ev(`document.querySelector(${JSON.stringify(sel)}).focus()`); await send("Input.insertText", { text: s }); };
const axeBoth = async (label) => { for (const s of ["light", "dark"]) { await scheme(s); await axe(`${s} ${label}`); } await scheme("light"); };
const asApp = async (path, method = "GET", body) => ev(`fetch(${JSON.stringify(path)}, {method:${JSON.stringify(method)}, headers:${body ? '{"content-type":"application/json"}' : "{}"}, body:${body ? JSON.stringify(JSON.stringify(body)) : "undefined"}, cache:"no-store"}).then(async r=>({status:r.status, body: await r.text()}))`);
const overflowing = () => ev(`(()=>{const m=document.querySelector('main'); const bad=[]; for(const e of m.querySelectorAll('*')){ if(e.closest('.cm-editor')) continue; const cs=getComputedStyle(e); if(cs.display==='none'||cs.visibility==='hidden') continue; if(e.scrollWidth>e.clientWidth+1) bad.push(e.tagName+'.'+String(e.className).slice(0,40)+' '+e.scrollWidth+'>'+e.clientWidth); } if(m.scrollWidth>m.clientWidth+1) bad.push('main '+m.scrollWidth+'>'+m.clientWidth); if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1) bad.push('page '+document.documentElement.scrollWidth+'>'+document.documentElement.clientWidth); return bad.slice(0,8)})()`);
const openDoc = async (p = CPU) => { await go(H(p)); return until(`!!document.querySelector('[data-testid=doc-editor] .cm-content') && /^v\\d/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`); };
const openHist = async (p = CPU) => { const o = await openDoc(p); await click("[data-testid=dtab-history]"); return o && await until(`!!document.querySelector('[data-testid=hist-list]')`); };
const writesOf = async (pred) => (await stub("/__log")).filter((x) => x.method !== "GET" && pred(x.url));
const R = (p = CPU, id) => `${H(p)}/review${id ? "/" + id : ""}`;
const changesOf = async () => (await db()).changes;
const decisionsOf = async (id) => (await changesOf()).find((c) => c.id === id).parts.map((p) => p.decision);
const docText = async (p = CPU) => { const d = (await db()).docs.find((x) => x.path === p); return d.raw ?? ""; };
const panel = (sel = "[data-testid=review]") => text(sel);
const gone = `!!document.querySelector('[data-testid=rev-gone]')`;
const openChange = async (id, p = CPU) => { await go(R(p, id)); return until(`!!document.querySelector('[data-testid=rev-parts]')`); };

await stub("/__reset", "POST");
await scheme("light");
await setMode("alice");
const A = (await changesOf()).find((c) => c.owner === "u-alice").id;
const B = (await changesOf()).find((c) => c.owner === "u-bob").id;

// ---- 1. the list
await go(R());
ok(await until(`!!document.querySelector('[data-testid=rev-list]')`), "the list opens");
ok(/1 proposed change$/.test(await text("[data-testid=rev-open-count]")) && (await text(`[data-testid=rev-row-${A}]`)).includes("3 parts: 3 undecided"), "one proposed change, 3 parts, all undecided");
ok(!(await has("select, datalist, [role=listbox], [role=combobox]")), "no select, datalist or listbox on the page");
ok(await has("[data-testid=rev-cmp-run]"), "Compare two versions is on the screen");
await click("[data-testid=rev-cmp-run]");
ok(await until(`!!document.querySelector('[data-testid=rev-cmp-diff]')`) && /From v1 to v2/.test(await text("[data-testid=rev-cmp-counts]")), "Compare reads v1 and v2 and shows the changed lines");
ok((await writesOf((u) => u.startsWith("/workbench/documents/"))).length === 0, "nothing was written by looking");
await axeBoth("list");

// ---- 1b. fix round 1: History's row link (?change=<n>) opens the change with no id in the address; diff blocks have no phantom empty row
await go(R() + "?change=1");
ok(await until(`!!document.querySelector('[data-testid=rev-parts]')`) && (await ev(`location.pathname + location.search`)) === R() + "?change=1", "/review?change=1 opens the oldest open change and the address carries no change id");
ok(JSON.stringify(await ev(`[...document.querySelectorAll('[data-testid=rev-part-0] .rev-dl')].length`)) === "8" && (await ev(`[...document.querySelectorAll('.rev-diff .rev-dl')].filter(r=>r.textContent.replace(/^[-+ ] ?/,'').trim()==='').length`)) === 0, "part 1 shows its 8 lines and no diff block has an empty row");
await go(R() + "?change=2");
ok(await until(gone) && /no such change/i.test(await text("[data-testid=rev-gone]")), "?change=2 (there is only one) is the missing-change sentence");
// ---- 2. acceptance 1: merge waits for every part
ok(await openChange(A), "the change opens");
ok(await ev(`document.querySelector('[data-testid=rev-merge]').disabled`) && /3 parts are undecided and have no comment/.test(await text("[data-testid=rev-blockers]")), "Merge is disabled and says why");
await click("[data-testid=rev-accept-0]");
ok(await until(`document.querySelector('[data-testid=rev-part-0]').dataset.decision==='accepted'`), "part 1 accepted");
await click("[data-testid=rev-reject-1]");
await until(`document.querySelector('[data-testid=rev-part-1]').dataset.decision==='rejected'`);
ok(await ev(`document.querySelector('[data-testid=rev-merge]').disabled`) && /1 part is undecided and has no comment/.test(await text("[data-testid=rev-blockers]")), "still disabled with one part left");
await click("[data-testid=rev-sendback-2]");
ok(await until(`document.activeElement?.getAttribute('data-testid')==='rev-comment-text'`), "Send back opens the comment box and it takes focus");
ok(await ev(`document.querySelector('[data-testid=rev-merge]').disabled`) && /still undecided/.test(await text("[data-testid=rev-merge-why]")), "Merge still waits while the box is open");
await typeInto("[data-testid=rev-comment-text]", "ask me about this one later");
await click("[data-testid=rev-comment-send]");
ok(await until(`!document.querySelector('[data-testid=rev-blockers]') && !document.querySelector('[data-testid=rev-merge]').disabled`), "sending the last part back enables Merge");
ok(JSON.stringify(await decisionsOf(A)) === JSON.stringify(["accepted", "rejected", "sent_back"]), "the server holds accepted, rejected, sent_back (with the comment)");
ok(/^Ready: merging makes v3 from the 1 accepted part/.test(await text("[data-testid=rev-merge-why]")), "the bar says what Merge will do");
await axeBoth("change view");

// ---- 3. acceptance 2: merge, then the document and History
ok((await text("[data-testid=rev-merge]")) === "Merge 1 accepted as v3", "the button says Merge 1 accepted as v3");
await click("[data-testid=rev-merge]");
ok(await until(`!!document.querySelector('[data-testid=rev-merged]')`) && /Merged as v3/.test(await text("[data-testid=rev-merged]")), "the screen says Merged as v3");
const t = await docText();
ok(t.includes(`rewritten ${MARK}`) && t.includes("ALPHA line five") && !t.includes("inserted line"), "only the accepted part is in the document");
await click("[data-testid=rev-open-doc]");
ok(await until(`/^v3/.test(document.querySelector('[data-testid=doc-version]')?.textContent||'')`), `the document shows v3: "${await version()}"`);
await click("[data-testid=dtab-history]");
ok(await until(`!!document.querySelector('[data-testid=hist-list]')`) && /Merged a proposed change/.test(await text("[data-testid=ver-3]")), "History shows the merge as v3");

// ---- 4. acceptance 3: send back; discard keeps the change readable
await stub("/__reset", "POST"); await setMode("alice");
await openChange(A);
await click("[data-testid=rev-sendback-1]");
ok(await ev(`document.querySelector('[data-testid=rev-comment-send]').disabled`), "Send back waits for a comment");
await typeInto("[data-testid=rev-comment-text]", "keep this line and say why");
await click("[data-testid=rev-comment-send]");
ok(await until(`document.querySelector('[data-testid=rev-part-1]').dataset.decision==='sent_back'`), "the part is sent back");
ok(/research run as a note/.test(await text("[data-testid=rev-part-1]")), "it says the research run reads it as a note");
ok(JSON.stringify(await decisionsOf(A)) === JSON.stringify(["undecided", "sent_back", "undecided"]) && (await changesOf()).find((c) => c.id === A).parts[1].comment === "keep this line and say why", "the server records sent_back with the comment");
await reload();
ok(await until(`document.querySelector('[data-testid=rev-part-1]')?.dataset.decision==='sent_back'`), "it is still sent back after a reload");
await click("[data-testid=rev-discard]");
ok(await has("[data-testid=rev-discard-ask]") && (await ev(`document.querySelector('[data-testid=rev-merge]').disabled`)) && !(await has("[data-testid=rev-discard]")), "Discard asks first (in the bar) and Merge is disabled while it is open");
ok((await writesOf((u) => /discard$/.test(u))).length === 0, "asking wrote nothing");
await click("[data-testid=rev-discard-ok]");
ok(await until(`!!document.querySelector('[data-testid=rev-discarded]')`) && (await changesOf()).find((c) => c.id === A).state === "discarded", "Discard closes the change");
await go(R());
ok(await until(`!!document.querySelector('[data-testid=rev-closed]')`) && /discarded/.test(await text("[data-testid=rev-closed]")), "the list still shows it, closed");

// ---- 4b. rwr-review-fid: the canvas's Review (v95): one choice per part, the sticky bar, Your decisions, how you got here
await stub("/__reset", "POST"); await setMode("alice");
await viewport(1440, 900);
await openChange(A);
await until(`/ALPHA Upgrading the CPU/.test(document.querySelector('[data-testid=rev-crumbs]')?.textContent||'')`);
ok(/^ALPHA Upgrading the CPU\s*\/\s*Review/.test(await text("[data-testid=rev-crumbs]")), "the breadcrumb reads '<document> / Review'");
ok(/from a research run - nothing in the document changes until you accept parts and merge/.test(await text("[data-testid=rev-headline]")), "the headline says where it is from and that nothing changes until merge");
ok(/How you got here: .*Draft an addition/.test(await text("[data-testid=rev-how]")) && (await ev(`document.querySelector('[data-testid=rev-origin-link]')?.getAttribute('href')`)) === "/research?run=run-7", "How you got here names the way in and links to the research run");
ok(/You reach this screen from a document, not from the main menu/.test(await text("[data-testid=rev-reached]")), "the 'reached from a document' line is there");
ok(await ev(`[0,1,2].every((i)=>{const g=document.querySelector('[data-testid=rev-part-'+i+'] [role=group]'); return g && [...g.querySelectorAll('button')].map(b=>b.textContent).join('|')==='Accept|Reject|Send back'})`), "each part has one Accept / Reject / Send back group");
ok(!(await has("[data-testid=rev-comment-0], [data-testid=rev-comment-save]")), "there is no separate Comment control");
ok(await ev(`(()=>{const b=document.querySelector('[data-testid=rev-bar]'), p=document.querySelector('[data-testid=rev-parts]'), d=document.querySelector('[data-testid=rev-decisions]'); return !!(b.compareDocumentPosition(p)&4) && !!(d.compareDocumentPosition(p)&4) && b.contains(document.querySelector('[data-testid=rev-merge]')) && b.contains(document.querySelector('[data-testid=rev-discard]')) && d.contains(document.querySelector('[data-testid=rev-accept-all]')) && !b.contains(document.querySelector('[data-testid=rev-accept-all]'))})()`), "R1: the bar (Merge, Discard) and Your decisions (Accept all, Reject all) come before the parts in the page");
ok(!(await has("select, datalist, [role=listbox], [role=combobox]")), "no select, datalist or listbox on the change view");
ok(/0 accepted/.test(await text("[data-testid=rev-pills]")) && /3 undecided/.test(await text("[data-testid=rev-pills]")), "Your decisions counts accepted / rejected / undecided / sent back");
// a part is one thing: send back, then Accept replaces it
await click("[data-testid=rev-sendback-0]");
await typeInto("[data-testid=rev-comment-text]", "which board?");
await click("[data-testid=rev-comment-send]");
await until(`document.querySelector('[data-testid=rev-part-0]').dataset.decision==='sent_back'`);
await click("[data-testid=rev-accept-0]");
await until(`document.querySelector('[data-testid=rev-part-0]').dataset.decision==='accepted'`);
ok(JSON.stringify(await ev(`[...document.querySelectorAll('[data-testid=rev-part-0] [aria-pressed=true]')].map(b=>b.textContent)`)) === '["Accept"]' && JSON.stringify(await decisionsOf(A)) === JSON.stringify(["accepted", "undecided", "undecided"]), "a part is Accepted or sent back, never both");
// Merge and Discard stay in view while the parts scroll (a short window so the parts list is longer than the screen)
for (const [w, h] of [[1440, 420], [800, 420], [400, 600]]) {
  await viewport(w, h);
  await go(R(CPU, A));
  await until(`!!document.querySelector('[data-testid=rev-parts]')`);
  const inView = `(()=>{const m=document.querySelector('[data-testid=rev-merge]').getBoundingClientRect(), d=document.querySelector('[data-testid=rev-discard]').getBoundingClientRect(); return [m,d].every(r=>r.top>=0 && r.bottom<=innerHeight && r.width>0)})()`;
  if (w >= 800) ok(await ev(inView), `at ${w}x${h} Merge and Discard are in view at the top`); // (at 400 px the menu stacks above the page, so the bar starts lower)
  await ev(`(()=>{const m=document.querySelector('main'); m.scrollTop=m.scrollHeight; window.scrollTo(0, document.documentElement.scrollHeight)})()`);
  await sleep(250);
  const far = await ev(`(()=>{const m=document.querySelector('main'); const sc = (m.scrollHeight>m.clientHeight+50 ? m.scrollTop : window.scrollY); const last=document.querySelector('[data-testid=rev-part-2]').getBoundingClientRect(); return {sc, lastTop:last.top}})()`);
  ok(far.sc > 100, `at ${w}x${h} the page really scrolled (${Math.round(far.sc)} px), so the next check means something`);
  ok(await ev(inView), `at ${w}x${h} Merge and Discard are still in view after scrolling past the parts`);
  const o = await overflowing();
  ok(o.length === 0, `at ${w}x${h} nothing overflows inside main with the bar` + (o.length ? " " + JSON.stringify(o) : ""));
}
await viewport(1440, 900);
if (process.env.SHOTS) {
  const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); await (await import("node:fs/promises")).writeFile(`/shots/${name}.png`, Buffer.from(r.result.data, "base64")); };
  await stub("/__reset", "POST"); await setMode("alice");
  await openChange(A); await sleep(300); await shot("review-default");
  await click("[data-testid=rev-accept-0]"); await click("[data-testid=rev-reject-1]"); await sleep(300);
  await click("[data-testid=rev-sendback-2]"); await typeInto("[data-testid=rev-comment-text]", "needs a source"); await click("[data-testid=rev-comment-send]"); await sleep(400); await shot("review-decided");
  await scheme("dark"); await sleep(200); await shot("review-decided-dark"); await scheme("light");
  await go(R()); await sleep(300); await shot("review-list");
  await viewport(400, 800); await openChange(A); await sleep(300); await shot("review-400"); await viewport(1440, 900);
}

// ---- 5. acceptance 4: two identities
await stub("/__reset", "POST");
await setMode("bob");
await go(R(CPU, A));
ok(await until(gone), "bob opening alice's change sees the one sentence");
const forA = await panel();
await go(R(CPU, "00000000-0000-4000-8000-000000000000"));
await until(gone);
ok((await panel()) === forA && !new RegExp(`${MARK}|ALPHA`).test(forA), `the sentence is the same as for a missing change and holds none of alice's words: "${forA.replace(/\s+/g, " ").trim()}"`);
await go(R(CPU));
ok(await until(gone) && /no such document/i.test(await text("[data-testid=rev-gone]")), "bob's list for alice's document is the document sentence");
const g1 = await asApp(`/workbench/documents/changes/${A}`);
const g2 = await asApp(`/workbench/documents/changes/00000000-0000-4000-8000-000000000000`);
const g3 = await asApp(`/workbench/documents/changes/not-an-id`);
ok(g1.status === 404 && g1.body === g2.body && g1.body === g3.body, `GET alice's change = missing = malformed: ${g1.status} ${g1.body}`);
const part0 = (await changesOf()).find((c) => c.id === A).parts[0].id;
const d1 = await asApp(`/workbench/documents/changes/${A}/decide`, "POST", { part_id: part0, decision: "accepted" });
const d2 = await asApp(`/workbench/documents/changes/00000000-0000-4000-8000-000000000000/decide`, "POST", { part_id: part0, decision: "accepted" });
const m1 = await asApp(`/workbench/documents/changes/${A}/merge`, "POST");
const m2 = await asApp(`/workbench/documents/changes/00000000-0000-4000-8000-000000000000/merge`, "POST");
const x1 = await asApp(`/workbench/documents/changes/${A}/discard`, "POST");
const x2 = await asApp(`/workbench/documents/changes/00000000-0000-4000-8000-000000000000/discard`, "POST");
ok(d1.status === 404 && d1.body === d2.body && m1.status === 404 && m1.body === m2.body && x1.status === 404 && x1.body === x2.body, "decide, merge and discard of alice's change answer like a missing one");
const l1 = await asApp(`/workbench/documents/changes?path=${encodeURIComponent(CPU)}`);
const l2 = await asApp(`/workbench/documents/changes?path=${encodeURIComponent("documents/k-b/none.md")}`);
ok(l1.status === 404 && l1.body === l2.body && !l1.body.includes(MARK), "a list for alice's document is refused like one for a missing document");
const lb = await asApp(`/workbench/documents/changes?state=all`);
ok(lb.status === 200 && !new RegExp(`${MARK}|ALPHA|${A}`).test(lb.body) && /BRAVO/.test(lb.body) && JSON.parse(lb.body).total === 1, "bob's own list holds only his change, and the totals count only his");
ok((await changesOf()).find((c) => c.id === A).state === "open" && JSON.stringify(await decisionsOf(A)) === JSON.stringify(["undecided", "undecided", "undecided"]), "alice's change was not touched by any of it");
await openChange(B, BRAVO);
ok(/BRAVO text, tidied/.test(await text("[data-testid=rev-diff]")) && !new RegExp(`${MARK}|ALPHA`).test(await ev(`document.body.innerText`)), "bob's own change opens and shows nothing of alice's");
await setMode("alice");

// ---- 6. acceptance 5: nothing private in the browser
await stub("/__reset", "POST"); await setMode("alice");
await openChange(A);
await click("[data-testid=rev-sendback-0]");
await typeInto("[data-testid=rev-comment-text]", "a private note " + MARK);
await click("[data-testid=rev-comment-send]");
await until(`document.querySelector('[data-testid=rev-part-0]').innerText.includes(${JSON.stringify(MARK)})`);
await click("[data-testid=rev-accept-all]");
await sleep(400);
const keep = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme'),ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length,title:document.title,all:JSON.stringify(localStorage)+JSON.stringify(sessionStorage)}))()`));
ok(keep.ls.length === 0 && keep.ss === 0 && keep.ck === "" && keep.caches === 0 && keep.idb === 0 && !/ALPHA|PRIVATE-REVIEW|rewritten/.test(keep.title + keep.all), `the browser holds nothing private (only workbench.theme in storage); title "${keep.title}"`);
ok(events.filter((e) => e.method === "Network.responseReceived" && /\/workbench\//.test(e.params.response.url) && (e.params.response.fromDiskCache || e.params.response.fromServiceWorker)).length === 0, "no /workbench/ read was answered from the browser's cache");
ok(problems().length === 0, "no console error or warning" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

// ---- 7. widths and accessibility with a long title, a long inserted line, the comment box and the discard question open
for (const w of [1440, 800, 400]) {
  await viewport(w, 900);
  await stub("/__reset", "POST"); await setMode("alice");
  await openChange(A);
  await click("[data-testid=rev-sendback-2]");
  await typeInto("[data-testid=rev-comment-text]", "a long unbroken comment word " + "z".repeat(120));
  let o = await overflowing();
  ok(o.length === 0, `at ${w}px nothing overflows inside main (long title, long diff line, the comment box)` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`change view with the comment box at ${w}px`);
  await click("[data-testid=rev-comment-cancel]");
  await click("[data-testid=rev-discard]");
  o = await overflowing();
  ok(o.length === 0, `at ${w}px nothing overflows with the discard question open` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`change view with the discard question at ${w}px`);
  await go(R());
  await until(`!!document.querySelector('[data-testid=rev-cmp-run]')`);
  await click("[data-testid=rev-cmp-run]");
  await until(`!!document.querySelector('[data-testid=rev-cmp-diff]')`);
  o = await overflowing();
  ok(o.length === 0, `at ${w}px nothing overflows on the list with a comparison open` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`list at ${w}px`);
}
await viewport(1440, 900);

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
