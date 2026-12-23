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
const overflowing = () => ev(`(()=>{const m=document.querySelector('main'); const bad=[]; for(const e of m.querySelectorAll('*')){ if(e.closest('.cm-editor') || e.classList.contains('rev-sr') || e.classList.contains('rev-lead')) continue; /* a clipped 1 px spoken label cannot be seen or scrolled */ const cs=getComputedStyle(e); if(cs.display==='none'||cs.visibility==='hidden') continue; if(e.scrollWidth>e.clientWidth+1) bad.push(e.tagName+'.'+String(e.className).slice(0,40)+' '+e.scrollWidth+'>'+e.clientWidth); } if(m.scrollWidth>m.clientWidth+1) bad.push('main '+m.scrollWidth+'>'+m.clientWidth); if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1) bad.push('page '+document.documentElement.scrollWidth+'>'+document.documentElement.clientWidth); return bad.slice(0,8)})()`);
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
// (rwr-review-inline-diff: the +/- rows are prose now; the same promise, no empty block, with the struck and the inserted text rebuilt: section 8)
ok((await ev(`[...document.querySelectorAll('[data-testid=rev-diff] del, [data-testid=rev-diff] ins')].filter(b=>[...b.childNodes].filter(n=>!(n.nodeType===1 && n.hasAttribute('data-aux'))).map(n=>n.textContent).join('').trim()==='').length`)) === 0, "no struck or inserted block is empty");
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
ok(/sent back to the research run/.test(await text("[data-testid=rev-part-1]")) && /^You:keep this line and say why/.test(await text("[data-testid=rev-part-1] [data-testid=rev-comment]")), "the note line reads 'You: <comment>' and 'sent back to the research run'");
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
ok(await ev(`[0,1,2].every((i)=>{const g=document.querySelector('[data-testid=rev-part-'+i+'] [role=group]'); return g && [...g.querySelectorAll('button')].map(b=>b.textContent).join('|')=== 'Accept|Reject|Send back with a comment'})`), "each part has one Accept / Reject / Send back group");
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

// ---- 8. rwr-review-inline-diff: each part as prose. The expected values of the fidelity table come from the canvas (v116, project/Review.dc.html,
// measured in Chrome at 1440 px: .hunk, .hhead, .lab, .meta, .ctx, .del, .ins, .note), not from this build.
await stub("/__reset", "POST"); await setMode("alice");
await viewport(1440, 900);
const GWP = "documents/k-a/Stack/gateway.md", MANYP = "documents/k-a/alpha-many-parts.md";
const idOf = async (t) => (await changesOf()).find((c) => c.title.startsWith(t)).id;
const I0 = await idOf("INLINE-0"), I1 = await idOf("INLINE-1"), I4 = await idOf("INLINE-4"), IH = await idOf("INLINE-HOSTILE"), IX = await idOf("INLINE-HIDDEN"), I60 = await idOf("INLINE-60");
const REBUILD = `((root)=>{let o='',n='';for(const el of root.querySelectorAll('[data-seg]')){const c=el.cloneNode(true);c.querySelectorAll('[data-aux]').forEach(x=>x.remove());const t=c.textContent,k=el.dataset.seg;if(k!=='ins')o+=t;if(k!=='del')n+=t;}return {o,n}})`;
const partsOfChange = async (id) => (await changesOf()).find((c) => c.id === id).parts;
// every part of the change drawn, and its old and new text rebuilt from what is displayed equal the server's, byte for byte
async function fidelity(id, path, label) {
  await openChange(id, path);
  const server = await partsOfChange(id);
  const shown = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid^=rev-part-]')].filter(e=>/^rev-part-[0-9]+$/.test(e.dataset.testid)).map(p=>(${REBUILD})(p.querySelector('[data-testid=rev-diff]'))))`));
  const same = shown.length === server.length && server.every((p, i) => shown[i].o === p.old.join("") && shown[i].n === p.neu.join(""));
  ok(same, `${label}: all ${server.length} parts rebuild their old and new text exactly from what is displayed`);
  return server;
}
// 0 parts
await openChange(I0, GWP).catch(() => {});
ok(await until(`!!document.querySelector('[data-testid=rev-no-parts]')`) && !(await has("[data-testid=rev-part-0]")), "0 parts: the empty-change message, no part drawn");
// 1 part
await fidelity(I1, GWP, "1 part");
ok(await until(`/§ Cooling · ¶1/.test(document.querySelector('[data-testid=rev-where]')?.textContent||'')`), `1 part: where reads "${await text("[data-testid=rev-where]")}"`);
ok((await text("[data-testid=rev-what]")) === "changes text", `1 part: what reads "${await text("[data-testid=rev-what]")}"`);
// 4 parts of different shapes
await fidelity(I4, GWP, "4 parts");
const wheres = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev-where]')].map(e=>e.textContent))`));
const whats = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev-what]')].map(e=>e.textContent))`));
ok(JSON.stringify(wheres) === JSON.stringify(["§ Cooling · ¶1", "§ Cooling · ¶2", "§ Cooling · list", "§ Cooling · new ¶"]), "4 parts: where " + JSON.stringify(wheres));
ok(JSON.stringify(whats) === JSON.stringify(["changes text", "adds text", "adds text", "adds text"]), "4 parts: what " + JSON.stringify(whats));
ok(/The 10980XE draws far more/.test(await text("[data-testid=rev-part-0] [data-testid=rev-del]")) && /165 W more/.test(await text("[data-testid=rev-part-0] [data-testid=rev-ins]")), "4 parts: the old sentence is struck and the new one inserted");
ok(await ev(`(()=>{const p=document.querySelector('[data-testid=rev-part-0]'); const d=p.querySelector('del'), i=p.querySelector('ins'); return getComputedStyle(d).textDecorationLine.includes('line-through') && getComputedStyle(i).textDecorationLine.includes('underline') && d.querySelector('.rev-sr').textContent==='Removed: ' && i.querySelector('.rev-sr').textContent==='Added: ' && d.querySelector('.rev-sign').textContent==='\\u2212' && i.querySelector('.rev-sign').textContent==='+'})()`), "struck and inserted differ by more than colour: strike against underline, a - against a +, and the spoken labels 'Removed:' and 'Added:'");

const bare_ = (sel) => ev(`(()=>{const c=document.querySelector(${JSON.stringify(sel)}).cloneNode(true); c.querySelectorAll('[data-aux]').forEach(x=>x.remove()); return c.textContent})()`);
// round 3 shapes on screen: a nested item keeps its indentation, an indentation-only code change shows both
const IR3 = await idOf("INLINE-R3");
await fidelity(IR3, GWP, "nested item, indentation, removed cite");
const w3 = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev-what]')].map(e=>e.textContent))`));
ok(JSON.stringify(w3) === JSON.stringify(["changes text", "adds text", "changes spacing or line breaks only"]), "round 3 shapes: what " + JSON.stringify(w3));
ok((await ev(`document.querySelectorAll('[data-testid=rev-part-1] .rev-lead, [data-testid=rev-part-2] .rev-lead').length`)) === 0 && /^ {4}- a nested item/.test(await bare_('[data-testid=rev-part-1] ins')), "a nested list item keeps its four spaces; none is hidden in a zero-width box");
ok(/^ {4}code line/.test(await bare_('[data-testid=rev-part-2] ins')) && (await ev(`document.querySelectorAll('[data-testid=rev-part-2] .rev-vis').length`)) > 0, "an indentation-only code change shows the added spaces as marks");
await openChange(I4, GWP);
// the fidelity table: every visible property of a hunk, expected from the canvas
const T = [
  [".rev-hunk", "borderTopColor", "rgb(236, 233, 225)"], [".rev-hhead", "borderBottomColor", "rgb(236, 233, 225)"], ["del", "color", "rgb(138, 42, 29)"],
  [".rev-seg-b", "height", "26px"], [".rev-seg-b", "fontSize", "11px"], [".rev-seg-b", "paddingLeft", "10px"], [".rev-seg-b", "paddingRight", "10px"], [".rev-seg-b", "borderTopColor", "rgb(207, 203, 192)"], [".rev-seg-b", "backgroundColor", "rgb(255, 255, 255)"], [".rev-seg-b", "color", "rgb(29, 35, 39)"],
  [".rev-hunk", "borderTopWidth", "1px"], [".rev-hunk", "borderTopLeftRadius", "10px"], [".rev-hunk", "backgroundColor", "rgb(255, 255, 255)"], [".rev-hunk", "overflowX", "hidden"],
  [".rev-hhead", "display", "flex"], [".rev-hhead", "paddingTop", "8px"], [".rev-hhead", "paddingBottom", "8px"], [".rev-hhead", "paddingLeft", "12px"], [".rev-hhead", "paddingRight", "12px"],
  [".rev-hhead", "columnGap", "8px"], [".rev-hhead", "alignItems", "center"], [".rev-hhead", "backgroundColor", "rgb(250, 249, 246)"], [".rev-hhead", "borderBottomWidth", "1px"],
  [".rev-where", "fontSize", "11px"], [".rev-where", "letterSpacing", "0.88px"], [".rev-where", "textTransform", "uppercase"], [".rev-where", "color", "rgb(29, 35, 39)"], [".rev-where", "fontWeight", "400"],
  [".rev-what", "fontSize", "12px"], [".rev-what", "color", "rgb(91, 102, 112)"],
  [".rev-ix", "fontSize", "14px"], [".rev-ix", "lineHeight", "21.7px"],
  [".rev-ictx", "display", "block"], [".rev-ictx", "paddingTop", "6px"], [".rev-ictx", "paddingRight", "12px"], [".rev-ictx", "paddingBottom", "6px"], [".rev-ictx", "paddingLeft", "30px"], [".rev-ictx", "color", "rgb(91, 102, 112)"],
  ["del", "display", "block"], ["del", "paddingTop", "6px"], ["del", "paddingRight", "12px"], ["del", "paddingBottom", "6px"], ["del", "paddingLeft", "30px"], ["del", "backgroundColor", "rgb(251, 233, 231)"], ["del", "textDecorationLine", "line-through"],
  ["ins", "display", "block"], ["ins", "paddingTop", "6px"], ["ins", "paddingRight", "12px"], ["ins", "paddingBottom", "6px"], ["ins", "paddingLeft", "30px"], ["ins", "backgroundColor", "rgb(230, 242, 230)"], ["ins", "color", "rgb(31, 90, 42)"],
];
const rowsBad = [];
for (const [sel, prop, want] of T) {
  const got = await ev(`(()=>{const p=document.querySelector('[data-testid=rev-part-0]'); const e=${JSON.stringify(sel)}==='.rev-hunk' ? p : p.querySelector(${JSON.stringify(sel)}); return e? getComputedStyle(e)[${JSON.stringify(prop)}] : 'missing'})()`);
  if (got !== want) rowsBad.push(`${sel} ${prop}: ${got} (canvas ${want})`);
}
ok(rowsBad.length === 0, `fidelity table (${T.length} properties against the canvas)` + (rowsBad.length ? ": " + rowsBad.join("; ") : ""));
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=rev-part-0] .rev-ix')).fontFamily`)).startsWith('"IBM Plex Serif"') && (await ev(`getComputedStyle(document.querySelector('[data-testid=rev-part-0] .rev-where')).fontFamily`)).startsWith('"IBM Plex Mono"'), "fidelity table: the diff is set in the canvas's serif and the where label in its mono");
ok((await ev(`[...document.querySelectorAll('[data-testid=rev-part-0] .rev-seg-b')].map(b=>b.textContent).join('|')`)) === "Accept|Reject|Send back with a comment", "fidelity table: the three buttons read as the canvas's");
ok(/^written against v[0-9]+ \(current\) · no conflicts$/.test(await text("[data-testid=rev-basedon]") || "") === false && /overlaps another open change/.test(await text("[data-testid=rev-basedon]")) && !/no conflicts/.test(await text("[data-testid=rev-basedon]")), `'written against' says only what is true (this change overlaps another): "${await text("[data-testid=rev-basedon]")}"`);
// an inserted sentence's leading space takes no room: the first letter is where a paragraph's first letter is
const lead = JSON.parse(await ev(`(()=>{const ins=document.querySelector('[data-testid=rev-part-1] ins'); const l=ins.querySelector('.rev-lead'); if(!l) return 'null'; const tn=l.nextSibling; const r=document.createRange(); const n=ins.querySelector('.rev-lead').nextElementSibling||l.nextSibling; r.selectNodeContents(n.nodeType===3?n:n); const ib=ins.getBoundingClientRect(); return JSON.stringify({w:l.getBoundingClientRect().width, textLeft:Math.round((r.getBoundingClientRect().left-ib.left)*10)/10, lead:l.textContent})})()`));
ok(lead && lead.w === 0 && lead.lead === " " && Math.abs(lead.textLeft - 31) <= 1.5, `the leading space of an inserted sentence takes no room: first letter ${lead && lead.textLeft} px from the block's edge (30 padding + 1 hairline) ${JSON.stringify(lead)}`);
// round 3 (coordinator, point 5): the canvas stacks hunks 12 px apart; its hint row is the label, the "written against" meta, then the hint pushed to the right
const gap = JSON.parse(await ev(`(()=>{const a=document.querySelector('[data-testid=rev-part-0]').getBoundingClientRect(), b=document.querySelector('[data-testid=rev-part-1]').getBoundingClientRect(); return JSON.stringify(Math.round((b.top-a.bottom)*10)/10)})()`));
ok(Math.abs(gap - 12) <= 0.5, `fidelity table: hunks are 12 px apart (${gap})`);
const hint = JSON.parse(await ev(`(()=>{const h=document.querySelector('[data-testid=rev-hint]'), l=h.parentElement, hb=h.getBoundingClientRect(), lb=l.getBoundingClientRect(), cs=getComputedStyle(h); return JSON.stringify({right:Math.round(hb.right), parentRight:Math.round(lb.right), ml:cs.marginLeft, align:cs.textAlign})})()`));
ok(Math.abs(hint.right - hint.parentRight) <= 1 && hint.align === "right", `fidelity table: the hint sits at the right of the label row ${JSON.stringify(hint)}`);
ok((await text("[data-testid=rev-part-0] [data-testid=rev-decision]")).startsWith("Decision: ") && (await ev(`getComputedStyle(document.querySelector('[data-testid=rev-part-0] [data-testid=rev-decision]')).position`)) === "absolute", "fidelity table: no decision pill is drawn in the head (the word is spoken)");
// the stack: head, sentence before, struck, inserted each start where the one above ends
const stack = JSON.parse((await ev(`(()=>{const p=document.querySelector('[data-testid=rev-part-0]'); const r=(s)=>{const e=p.querySelector(s); const b=e.getBoundingClientRect(); return {t:Math.round(b.top*10)/10,b:Math.round(b.bottom*10)/10,l:Math.round(b.left*10)/10}}; return JSON.stringify({head:r('.rev-hhead'), ctx:r('.rev-ictx'), del:r('del'), ins:r('ins')})})()`)) || "{}");
ok(!!stack.ctx && Math.abs(stack.ctx.t - stack.head.b) <= 1 && Math.abs(stack.del.t - stack.ctx.b) <= 1 && Math.abs(stack.ins.t - stack.del.b) <= 1, `fidelity table: head, sentence before, struck and inserted stack with no gap ${JSON.stringify(stack)}`);
// the order of regions: where, what, the choice in the head; before, struck, inserted in the body
ok(await ev(`(()=>{const p=document.querySelector('[data-testid=rev-part-0]'); const q=(s)=>p.querySelector(s); const o=(a,b)=>!!(q(a).compareDocumentPosition(q(b))&4); return o('.rev-where','.rev-what') && o('.rev-what','.rev-seg') && o('.rev-hhead','.rev-ictx') && o('.rev-ictx','del') && o('del','ins')})()`), "regions in the canvas's order: where, what, the choice; the sentence before, struck, inserted");
// Accept / Reject / Send back, per part, and the note line
await click("[data-testid=rev-accept-0]");
await until(`document.querySelector('[data-testid=rev-part-0]').dataset.decision==='accepted'`); // one write at a time: the buttons lock until the answer
await click("[data-testid=rev-reject-1]");
await until(`document.querySelector('[data-testid=rev-part-1]').dataset.decision==='rejected'`);
await click("[data-testid=rev-sendback-3]");
await typeInto("[data-testid=rev-comment-text]", "Keep this, but it needs a source: which boards?");
await click("[data-testid=rev-comment-send]");
ok(await until(`document.querySelector('[data-testid=rev-part-3]').dataset.decision==='sent_back'`) && JSON.stringify(await decisionsOf(I4)) === JSON.stringify(["accepted", "rejected", "undecided", "sent_back"]), "Accept, Reject and Send back with a comment decide their own part (the server holds each)");
const note = await ev(`(()=>{const n=document.querySelector('[data-testid=rev-part-3] [data-testid=rev-comment]'); const cs=getComputedStyle(n); return {bg:cs.backgroundColor, pad:cs.paddingTop+' '+cs.paddingRight+' '+cs.paddingBottom+' '+cs.paddingLeft, bt:cs.borderTopStyle+' '+cs.borderTopWidth, size:cs.fontSize, text:n.textContent, youWeight:Number(getComputedStyle(n.querySelector('.rev-you')).fontWeight), gap:cs.columnGap, disp:cs.display}})()`);
ok(note.bg === "rgb(255, 252, 246)" && note.pad === "8px 12px 8px 12px" && note.bt === "dashed 1px" && note.size === "12px" && note.gap === "8px" && note.disp === "flex" && note.text.startsWith("You:") && note.youWeight >= 600, `the note line is the canvas's: ${JSON.stringify(note)}`);
// decided states as drawn: accepted card #a9cfa9, rejected #e8b7ae, pressed Accept #1f5a2a, pressed Reject #8a2a1d; still readable without colour (the pill, aria-pressed, bold)
const dcol = async (sel, prop) => ev(`getComputedStyle(document.querySelector(${JSON.stringify(sel)}))[${JSON.stringify(prop)}]`);
ok((await dcol("[data-testid=rev-part-0]", "borderTopColor")) === "rgb(169, 207, 169)" && (await dcol("[data-testid=rev-part-1]", "borderTopColor")) === "rgb(232, 183, 174)", "decided cards: accepted border #a9cfa9, rejected border #e8b7ae");
ok((await dcol("[data-testid=rev-accept-0]", "backgroundColor")) === "rgb(31, 90, 42)" && (await dcol("[data-testid=rev-reject-1]", "backgroundColor")) === "rgb(138, 42, 29)" && (await dcol("[data-testid=rev-sendback-3]", "backgroundColor")) === "rgb(110, 65, 0)", "pressed buttons: Accept #1f5a2a, Reject #8a2a1d, Send back #6e4100");
ok(await ev(`(()=>{const a=document.querySelector('[data-testid=rev-accept-0]'); return a.getAttribute('aria-pressed')==='true' && getComputedStyle(a).fontWeight==='600' && /accepted/.test(document.querySelector('[data-testid=rev-part-0] [data-testid=rev-decision]').textContent)})()`), "a decision is readable without colour: aria-pressed, bold, and the pill's word");
// failures of the document read: the labels fall back, review never waits
for (const m of ["500", "never"]) {
  await stub("/__reset", "POST"); await setMode("alice");
  await stub(`/__file/${m}`, "POST");
  await openChange(I4, GWP);
  const w = await text("[data-testid=rev-where]");
  ok(/^near line [0-9]+$/.test(w), `document read ${m}: where falls back to the plain line (nothing about headings is certain without the text): "${w}"`);
  await click("[data-testid=rev-accept-2]");
  ok(await until(`document.querySelector('[data-testid=rev-part-2]').dataset.decision==='accepted'`), `document read ${m}: deciding a part still works`);
  ok(!/Loading|Reading/.test(await ev(`[...document.querySelectorAll('main [role=status]')].map(e=>e.textContent).join(' ')`)), `document read ${m}: nothing keeps spinning`);
}
await stub("/__file/ok", "POST");
await stub("/__reset", "POST"); await setMode("alice");
// hostile text and hidden characters
await fidelity(IH, GWP, "hostile markup");
ok(await ev(`document.querySelectorAll('[data-testid=rev-diff] img, [data-testid=rev-diff] script, [data-testid=rev-diff] b, [data-testid=rev-diff] a').length === 0 && window.__pwned === undefined`) && /<img src=x onerror=/.test(await text("[data-testid=rev-ins]")) && /<script>window\.__pwned=1<\/script>/.test(await text("[data-testid=rev-ins]")), "hostile markup is drawn as text: no element made, nothing ran, the literal text is shown");
await fidelity(IX, GWP, "whitespace and hidden characters");
const marks = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=rev-diff] .rev-vis')].map(e=>getComputedStyle(e,'::before').content))`));
ok(marks.some((m) => /U\+200B/.test(m)) && marks.some((m) => /·/.test(m)), `a double space and a zero-width space are drawn as visible marks: ${marks.slice(0, 4).join(" ")}`);
ok(/spacing/.test(await text("[data-testid=rev-part-0] [data-testid=rev-what]")), `a whitespace-only part says so: "${await text("[data-testid=rev-part-0] [data-testid=rev-what]")}"`);
// round 5: line breaks beside a changed word are drawn; a document that moves on while the screen is open loses its labels
const IBR = await idOf("INLINE-BREAKS");
await fidelity(IBR, GWP, "line breaks beside a changed word");
const brMarks = await ev(`[...document.querySelectorAll('[data-testid=rev-part-0] .rev-vis')].filter(e=>e.dataset.show==='↵').length`);
ok(brMarks >= 3, `three line breaks added after a reworded paragraph are drawn as marks (${brMarks} drawn)`);
ok((await ev(`[...document.querySelectorAll('[data-testid=rev-part-1] .rev-vis')].filter(e=>e.dataset.show==='↵').length`)) >= 1, "a blank line put into a list is drawn as a mark");
await axeBoth("line breaks drawn");
await stub("/__reset", "POST"); await setMode("alice");
await openChange(I4, GWP);
ok(await until(`/^§ /.test(document.querySelector('[data-testid=rev-part-2] [data-testid=rev-where]').textContent)`, 100), "before the document moves on, a part is named by its section");
await stub("/__moveon", "POST");
await click("[data-testid=rev-accept-2]");
ok(await until(`document.querySelector('[data-testid=rev-part-2]').dataset.decision==='accepted'`), "a decision after the move still works");
ok(await until(`[...document.querySelectorAll('[data-testid=rev-where]')].every(e=>/^near line/.test(e.textContent))`, 100), "after the document moved on, every card says the plain place at once, with no reload: " + await ev(`[...document.querySelectorAll('[data-testid=rev-where]')].map(e=>e.textContent).join(' | ')`));
await stub("/__reset", "POST"); await setMode("alice");
// 60 parts and one 1,500-character sentence, at both widths
await fidelity(I60, MANYP, "60 parts and a 1,500-character sentence");
ok((await ev(`document.querySelectorAll('[data-testid=rev-where]').length`)) === 60 && (await text("[data-testid=rev-part-7] [data-testid=rev-ins]")).includes("A very long sentence about power stages"), "60 parts are drawn, one of them the 1,500-character sentence");
for (const w of [1440, 400]) {
  await viewport(w, 900);
  await openChange(I60, MANYP);
  const o = await overflowing();
  ok(o.length === 0, `60 parts at ${w}px: nothing overflows inside main (the long sentence wraps)` + (o.length ? " " + JSON.stringify(o) : ""));
}
await axeBoth("60 parts at 400px");
for (const w of [1440, 400]) {
  await viewport(w, 900);
  await openChange(I4, GWP);
  const o = await overflowing();
  ok(o.length === 0, `4 parts at ${w}px: nothing overflows inside main` + (o.length ? " " + JSON.stringify(o) : ""));
  await axeBoth(`4 parts at ${w}px`);
}
await openChange(IX, GWP); await axeBoth("hidden characters at 400px");
await openChange(IH, GWP); await axeBoth("hostile markup at 400px");
await viewport(1440, 900);
await openChange(I0, GWP).catch(() => {}); await axeBoth("0 parts");
// round 4: the cost. 60 parts on a 100 KB document: opening blocks the page for under 200 ms at a time, a decision for under 50 ms (no long task at all)
await stub("/__reset", "POST"); await setMode("alice");
const BIGP = "documents/k-a/alpha-big.md";
const IB = await idOf("INLINE-BIG");
await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__lt=[];try{new PerformanceObserver((l)=>l.getEntries().forEach((e)=>window.__lt.push(Math.round(e.duration)))).observe({entryTypes:['longtask']})}catch(e){}" });
await openChange(IB, BIGP);
ok(await until(`document.querySelectorAll('[data-testid=rev-where]').length===60 && !/near line/.test(document.querySelectorAll('[data-testid=rev-where]')[59].textContent)`, 400), "the big change: 60 parts, all labelled");
const openLong = JSON.parse(await ev(`JSON.stringify(window.__lt)`));
const docKB = Math.round((await docText(BIGP)).length / 1024);
ok(docKB >= 90 && Math.max(0, ...openLong) < 200, `opening 60 parts on a ${docKB} KB document: the longest block of the page is ${Math.max(0, ...openLong)} ms (long tasks ${JSON.stringify(openLong)}; budget 200)`);
await ev(`window.__lt.length=0`);
// round 5: five decisions on five different parts, each timed on its own (the host's load is noted by whoever runs the lab)
const djs = [];
for (const n of [30, 31, 32, 33, 34]) {
  await ev(`window.__lt.length=0`);
  const dec = await ev(`(async()=>{const b=document.querySelector('[data-testid=rev-accept-${n}]'); const t0=performance.now(); b.click(); await new Promise((r)=>{const i=setInterval(()=>{ if(document.querySelector('[data-testid=rev-part-${n}]').dataset.decision==='accepted'){clearInterval(i); r()} },0)}); const t=performance.now()-t0; await new Promise((r)=>setTimeout(r,300)); return JSON.stringify({ms:Math.round(t), long:window.__lt.slice()})})()`);
  djs.push(JSON.parse(dec));
}
const worst = Math.max(0, ...djs.flatMap((d) => d.long));
ok(worst < 50 && djs.every((d) => d.ms < 400), `five decisions on 60 parts of a ${docKB} KB document: ms from click to shown ${JSON.stringify(djs.map((d) => d.ms))}, longest block of the page ${worst} ms, long tasks ${JSON.stringify(djs.map((d) => d.long))} (budget: none, i.e. under 50 ms)`);
await ev(`window.__lt.length=0`);
if (process.env.SHOTS) {
  const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png" }); await (await import("node:fs/promises")).writeFile(`/shots/${name}.png`, Buffer.from(r.result.data, "base64")); };
  await stub("/__reset", "POST"); await setMode("alice");
  await openChange(I4, GWP); await sleep(300); await shot("inline-4-1440");
  await click("[data-testid=rev-accept-0]"); await until(`document.querySelector('[data-testid=rev-part-0]').dataset.decision==='accepted'`); await click("[data-testid=rev-reject-1]"); await until(`document.querySelector('[data-testid=rev-part-1]').dataset.decision==='rejected'`); await click("[data-testid=rev-sendback-3]"); await typeInto("[data-testid=rev-comment-text]", "Keep this, but it needs a source: which boards?"); await click("[data-testid=rev-comment-send]"); await sleep(500); await shot("inline-4-decided-1440");
  await scheme("dark"); await sleep(200); await shot("inline-4-dark-1440"); await scheme("light");
  await openChange(IX, GWP); await sleep(300); await shot("inline-hidden-1440");
  await viewport(400, 900); await openChange(I4, GWP); await sleep(300); await shot("inline-4-400"); await viewport(1440, 900);
  const IR = await idOf("INLINE-R3");
  await openChange(IR, GWP); await sleep(300); await shot("inline-r3-1440");
  await ev(`document.querySelector('[data-testid=rev-part-1]').scrollIntoView()`); await sleep(200); await shot("inline-r3-parts-1440");
  await viewport(400, 900); await openChange(IR, GWP); await sleep(300);
  await ev(`document.querySelector('[data-testid=rev-part-0]').scrollIntoView()`); await sleep(200); await shot("inline-r3-400"); await viewport(1440, 900);
  // round 5: blank lines beside a changed word, a document that moved on, a real heading as the line before, the captions
  await stub("/__reset", "POST"); await setMode("alice");
  const IBR2 = await idOf("INLINE-BREAKS");
  await openChange(IBR2, GWP); await sleep(400); await shot("round5-breaks-1440");
  await viewport(400, 900); await openChange(IBR2, GWP); await sleep(400); await shot("round5-breaks-400"); await viewport(1440, 900);
  await openChange(I4, GWP); await sleep(400); await shot("round5-captions-before-1440");
  await stub("/__moveon", "POST"); await click("[data-testid=rev-accept-2]"); await sleep(600); await shot("round5-moved-on-1440");
  await stub("/__reset", "POST"); await setMode("alice");
  await openChange(I60, MANYP); await sleep(300); await ev(`document.querySelector('[data-testid=rev-part-6]').scrollIntoView()`); await sleep(200); await shot("inline-60-1440");
  await viewport(400, 900); await openChange(I60, MANYP); await sleep(300); await ev(`document.querySelector('[data-testid=rev-part-6]').scrollIntoView()`); await sleep(200); await shot("inline-60-400"); await viewport(1440, 900);
}

ws.close();
await fetch(`http://${CH}:9222/json/close/${tgt.id}`).catch(() => {});
console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
