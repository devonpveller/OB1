// Headless-Chromium e2e for "Only me" (rwr-lib-private), driven over CDP: the Library's Only me tab and the Research screen's private
// jobs. Run by run-private-e2e.ps1 inside an --internal lab network with the stub in private.stub.mjs (the same shared fakes the vitest
// suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core. Every check prints PASS/FAIL; exit 1 on any failure.
import { readFileSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
let fails = 0, passes = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (c) passes++; else fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const events = [];
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } else events.push(d); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
const view = (width, height = 1000) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await view(1440);

const stub = async (p, method = "GET", body) => (await fetch(`http://stub:9000${p}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e||e.disabled)return false;e.click();return true})()`);
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const attr = (sel, a) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.getAttribute(${JSON.stringify(a)})))`).then(JSON.parse);
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const waitFor = async (f, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(150); } return false; };
const go = async (path) => { events.length = 0; await send("Page.navigate", { url: origin + path }); await waitFor(`!!document.querySelector('[data-testid=avatar]')`, 30000); await sleep(200); };
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const inner = async (label) => { await sleep(300); const j = await ev(`(()=>{const m=document.querySelector('[data-testid=main]');const mr=m.getBoundingClientRect();const bad=[];
  if(m.scrollWidth>m.clientWidth+1)bad.push('main scrollWidth '+m.scrollWidth+' > '+m.clientWidth);
  for(const e of m.querySelectorAll('*')){const r=e.getBoundingClientRect();if(r.width===0&&r.height===0)continue;if(r.right>mr.right+0.5||r.left<mr.left-0.5)bad.push(e.tagName+'.'+String(e.className).slice(0,30)+' '+Math.round(r.left)+'..'+Math.round(r.right)+' (main '+Math.round(mr.left)+'..'+Math.round(mr.right)+')');}
  return JSON.stringify({bad:bad.slice(0,6),page:document.documentElement.scrollWidth,vw:innerWidth});})()`);
  const r = JSON.parse(j);
  ok(r.bad.length === 0 && r.page <= r.vw, `no overflow inside main at ${r.vw} px (${label}): ${r.bad.length ? r.bad.join("; ") : "ok"}, page ${r.page}`);
};
const db = () => stub("/__db");
const text = () => ev(`document.body.innerText`);
const claimsReady = () => waitFor(`document.querySelector('[data-testid=priv-claims]')?.dataset.state==='ok'`, 30000);
const jobsReady = () => waitFor(`document.querySelector('[data-testid=private-jobs]')?.dataset.state==='ok'`, 30000);
const openTab = async () => { await go("/library/private"); await claimsReady(); };
const storage = async (label) => {
  const s = await ev(`(async()=>{const idb=indexedDB.databases?await indexedDB.databases():[];const sw=navigator.serviceWorker?(await navigator.serviceWorker.getRegistrations()).length:0;const keys=[...Object.keys(localStorage),...Object.keys(sessionStorage)];return JSON.stringify({idb:idb.length,sw,keys})})()`);
  const r = JSON.parse(s);
  ok(r.idb === 0 && r.sw === 0 && r.keys.every((k) => k === "workbench.theme"), `nothing private in the browser's storage (${label}): only workbench.theme may be there ${JSON.stringify(r)}`);
};
const reset = async (person = "alice") => { await stub("/__reset", "POST"); await setMode(person); };

await reset(); await scheme("light");

// ---- 1. acceptance 1: every planted row across pages, each once
await openTab();
const D = await db();
const want = D.alice.claims;
let got = await attr("[data-testid=priv-claim]", "data-id");
ok(want.length > 200 && got.length === want.length && new Set(got).size === got.length && want.every((x) => got.includes(x)), `alice sees all ${want.length} planted private claims, across pages, each exactly once (${got.length} shown, ${new Set(got).size} distinct)`);
const log1 = (await stub("/__log")).filter((x) => x.mode === "alice" && /private\/claims\?/.test(x.url));
ok(log1.length === Math.ceil(want.length / 100) && log1.slice(1).every((x) => /before=/.test(x.url)), `the page walked the cursor: ${log1.length} pages of claims`);
ok((await ev(`document.title`)) === "Library - Research workbench", "the page title is the screen's: " + (await ev(`document.title`)));
ok((await read("[data-testid=priv-title]"))[0] === "Who can see it: only me", "the heading says 'Who can see it: only me'");
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "no <select> or <datalist> on the screen");
const markers = await read("[data-testid=priv-claims] [data-testid=priv-marker]");
ok(markers.length === want.length && markers.every((m) => /^(Private: only me|Mixed: my private link)$/.test(m)), "every row carries its private marker");
ok(await ev(`[...document.querySelectorAll('[data-testid=private-tab] button, [data-testid=private-tab] a')].every(e=>!/\\b(cite|add to|save|share|publish)\\b/i.test(e.textContent))`), "no cite, add, save or share control anywhere in the tab");
const cc = await ev(`fetch('/workbench/contract/private/claims?limit=1').then(r=>r.headers.get('cache-control'))`);
ok(/no-store/.test(cc || ""), "a private answer reaches the browser as no-store: " + cc);
await storage("the claims");

// the filters
await click(T("priv-kind-mixed"));
await waitFor(`document.querySelector('[data-testid=priv-claims]')?.dataset.state==='ok' && document.querySelectorAll('[data-testid=priv-claim]').length===70`);
ok((await attr("[data-testid=priv-claim]", "data-kind")).every((k) => k === "mixed") && (await read("[data-testid=priv-marker]"))[0].startsWith("Mixed"), "the filter 'shared claims with my private link' shows only those, marked Mixed");
await click(T("priv-kind-all")); await claimsReady();

// ---- layout: a long unbroken claim, 400 px, axe
await stub("/__plant/alice/1", "POST", { text: "LONGWORD" + "x".repeat(400) });
await openTab();
for (const w of [400, 760, 1440]) { await view(w); await inner("the Only me tab, a long unbroken claim on top"); }
await view(1440);
await axe("the Only me tab, light"); await scheme("dark"); await axe("the Only me tab, dark"); await scheme("light");

// ---- moved sources: searched; one row per source; opened as private
await ev(`(()=>{const i=${T("priv-src-q")};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'quarterly invoice');i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await click(T("priv-src-go"));
ok(await waitFor(`document.querySelector('[data-testid=priv-sources]')?.dataset.state==='ok'`), "the search for the words in my emails and podcasts answers");
const srcIds = await attr("[data-testid=priv-src]", "data-id");
ok(srcIds.length > 0 && srcIds.length <= 50 && new Set(srcIds).size === srcIds.length, `at most 50 sources, each once (${srcIds.length})`);
ok((await read("[data-testid=priv-src-cap]")).length === 1, "it says only the best matches are shown");
await view(400); await inner("source search results"); await view(1440);
await ev(`(()=>{const i=${T("priv-src-q")};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'courier');i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await click(T("priv-src-go"));
await waitFor(`document.querySelectorAll('[data-testid=priv-src]').length===1`);
ok((await read("[data-testid=priv-snippet] mark"))[0]?.toLowerCase() === "courier", "the matched words are marked in the snippet");
await click(T("priv-open-source"));
ok(await waitFor(`!!document.querySelector('[data-testid=source][data-ready=true]')`) && /Private: only me/.test((await read("[data-testid=source-private-marker]"))[0] ?? ""), "opening it shows the private marker on the one-source screen");
ok(/Only me/.test((await read("[data-testid=head-opened]"))[0] ?? "") && (await ev(`document.title`)) === "Library - Research workbench", "opened from 'Only me'; the title is still the screen's");
ok(await ev(`!document.querySelector('[data-testid=cite-section], [data-testid=sel-cite], [data-testid=act-second]') && document.querySelector('[data-testid=item-add]').disabled`), "and it offers no cite, no second-source search");
await storage("a private source open");

// ---- 1b. rw-private-sources-list: the moved sources are LISTED (120, newest first), page by page, with no search typed
const listReady = () => waitFor(`document.querySelector('[data-testid=priv-sources]')?.dataset.state==='ok'`, 30000);
await stub("/__sources/alice/120", "POST");
const logMark = (await stub("/__log")).length;
await openTab(); await listReady();
const D2 = await db();
const wantSrc = D2.alice.sources;
ok(wantSrc.length === 120, `the lab planted 120 moved sources for alice (${wantSrc.length})`);
let srcRows = await attr("[data-testid=priv-src]", "data-id");
ok(srcRows.length === 50 && (await click(T("priv-src-more"))), `the list shows its first page (${srcRows.length}) with no search typed, and a Load more control`);
for (let i = 0; i < 6 && (await ev(`!!${T("priv-src-more")}`)); i++) {
  const n = (await attr("[data-testid=priv-src]", "data-id")).length;
  if (i > 0) await click(T("priv-src-more"));
  await waitFor(`document.querySelectorAll('[data-testid=priv-src]').length>${n} || !document.querySelector('[data-testid=priv-src-more]')`);
}
await waitFor(`!document.querySelector('[data-testid=priv-src-more]') && document.querySelector('[data-testid=priv-sources]')?.dataset.state==='ok'`);
srcRows = await attr("[data-testid=priv-src]", "data-id");
ok(srcRows.length === 120 && new Set(srcRows).size === 120 && wantSrc.every((x) => srcRows.includes(x)), `Load more reached all 120, each once (${srcRows.length} shown, ${new Set(srcRows).size} distinct), and then stopped offering more`);
const srcLog = (await stub("/__log")).slice(logMark).filter((x) => x.mode === "alice" && /private\/sources\/list/.test(x.url));
ok(srcLog.length === 3 && !/before=/.test(srcLog[0].url) && srcLog.slice(1).every((x) => /before=/.test(x.url)) , `three list reads, the cursor on the 2nd and 3rd (${srcLog.length}; the browser-side no-store is checked on the answer below and by vitest)`);
ok(!(await stub("/__log")).slice(logMark).some((x) => /private\/sources\?/.test(x.url)), "no search request was made to show the list");
const cc2 = await ev(`fetch('/workbench/contract/private/sources/list?limit=1').then(r=>r.headers.get('cache-control')+'|'+r.headers.get('etag'))`);
ok(/^no-store, private\|null$/.test(cc2 || ""), "the list answer reaches the browser as no-store, private with no ETag: " + cc2);
const srcText = await ev(`document.querySelector('[data-testid=priv-sources]').innerText`);
ok(!/120/.test(srcText) && !/\d+\s+(sources?|emails?|podcasts?|more|left|remaining)/i.test(srcText), "the section shows no count of sources");
for (const w of [400, 760, 1440]) { await view(w); await inner("the Only me tab with 120 listed sources"); }
await view(1440);
await axe("the Only me tab with the source list, light"); await scheme("dark"); await axe("the Only me tab with the source list, dark"); await scheme("light");
await storage("the source list");
ok((await ev(`document.title`)) === "Library - Research workbench" && !(await ev(`location.search`)), "the title and the address hold no source text");
// the search still works and gives way to the list again
await ev(`(()=>{const i=${T("priv-src-q")};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'planted body');i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await click(T("priv-src-go"));
await waitFor(`!!document.querySelector('[data-testid=priv-src-clear]') && document.querySelector('[data-testid=priv-sources]')?.dataset.state==='ok'`);
ok((await attr("[data-testid=priv-src]", "data-id")).length > 0 && (await attr("[data-testid=priv-src]", "data-id")).length <= 50, "the search box still finds parts (at most 50 places)");
await click(T("priv-src-clear")); await listReady();
ok((await attr("[data-testid=priv-src]", "data-id")).length === 120, "Back to my list shows the loaded list again");
// empty looks the same: a non-owner admin and an owner with none
await reset("admin"); await openTab(); await listReady();
const adminSrc = await ev(`document.querySelector('[data-testid=priv-sources]').innerText`);
ok(/Nothing here\./.test(adminSrc) && !(await ev(`!!${T("priv-src-more")}`)) && !/\d/.test(adminSrc.replace(/Words in my emails and podcasts/g, "")), "a non-owner admin's list is the plain 'Nothing here.' with no number and no Load more");
await reset("alice"); await stub("/__sources/alice/0", "POST"); await openTab(); await listReady();
ok((await ev(`document.querySelector('[data-testid=priv-sources]').innerText`)) === adminSrc, "an owner with no moved sources sees exactly what the admin saw");
await reset("bob"); await openTab(); await listReady();
ok((await attr("[data-testid=priv-src]", "data-id")).length === 1 && !(await text()).includes(D2.ids.PRIV_MARK), "bob's list is his one source and nothing of alice's");
await reset("alice");

// ---- 2. acceptance 2: two identities and a non-owner admin
await reset("bob"); await openTab();
let bobT = await text();
ok((await attr("[data-testid=priv-claim]", "data-id")).length === 3 && bobT.includes(D.ids.BOB_MARK) && !bobT.includes(D.ids.PRIV_MARK) && !bobT.includes(D.ids.PRIVATE_MARKER), "bob sees his three claims and nothing of alice's");
await reset("admin"); await openTab();
const adminT = await ev(`document.querySelector('[data-testid=priv-claims]').innerText`);
ok(adminT.includes("Nothing here.") && !/\d/.test(adminT) && !(await text()).includes(D.ids.PRIV_MARK), "a non-owner admin sees 'Nothing here.' with no number and nothing of alice's");
await ev(`(()=>{const i=${T("priv-src-q")};const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(i,'quarterly invoice');i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await click(T("priv-src-go"));
await waitFor(`document.querySelector('[data-testid=priv-sources]')?.dataset.state==='ok'`);
ok(/Nothing matches those words\./.test(await ev(`document.querySelector('[data-testid=priv-sources]').innerText`)) && (await attr("[data-testid=priv-src]", "data-id")).length === 0, "the admin's source search finds nothing, as for an owner with no match");
await reset("alice"); await stub("/__drop/alice", "POST"); await openTab();
ok((await ev(`document.querySelector('[data-testid=priv-claims]').innerText`)) === adminT, "an owner with nothing at all sees exactly what the admin saw");
const wireAs = async (m, p) => { await setMode(m); const r = await fetch(`http://${APP}:8080${p}`); return [r.status, await r.text()]; };
await reset("alice");
const missingJob = "f5200000-0000-4000-8000-0000000fffff";
await setMode("bob");
const [s1, b1] = await (async () => { const r = await fetch(`http://${APP}:8080/workbench/contract/private/jobs/${D.alice.jobs[0]}`); return [r.status, await r.text()]; })();
const [s2, b2] = await (async () => { const r = await fetch(`http://${APP}:8080/workbench/contract/private/jobs/${missingJob}`); return [r.status, await r.text()]; })();
ok(s1 === 404 && s1 === s2 && b1 === b2, "on the wire, another person's job answers exactly as a missing one");
void wireAs;

// ---- 3. Research: my private research jobs
await reset("alice");
await go("/research"); await jobsReady();
const jobs = await attr("[data-testid=pj-job]", "data-id");
ok(jobs.length === D.alice.jobs.length && new Set(jobs).size === jobs.length && D.alice.jobs.every((x) => jobs.includes(x)), `alice sees all ${D.alice.jobs.length} private research jobs, across pages, each once (${jobs.length})`);
ok((await read("[data-testid=pj-query]"))[0].includes("PRIV-ALICE job"), "each shows the question she asked");
await click(`document.querySelector('[data-testid=pj-job] [data-testid=pj-toggle]')`);
ok(await waitFor(`!!document.querySelector('[data-testid=pj-text]')`) && /PRIV-ALICE result text/.test((await read("[data-testid=pj-result]"))[0] ?? ""), "a job's own text is read when she opens it");
for (const w of [400, 760, 1440]) { await view(w); await inner("Research with a private job open"); }
await view(1440);
await axe("Research with private research, light"); await scheme("dark"); await axe("Research with private research, dark"); await scheme("light");
await storage("Research");
ok((await ev(`document.title`)).indexOf("PRIV") < 0, "no private text in the page title");
await reset("bob"); await go("/research"); await jobsReady();
ok((await attr("[data-testid=pj-job]", "data-id")).length === 3 && !(await text()).includes(D.ids.PRIV_MARK), "bob sees his three jobs and nothing of alice's");
await reset("admin"); await go("/research"); await jobsReady();
ok(/Nothing here\./.test(await ev(`document.querySelector('[data-testid=private-jobs]').innerText`)) && !(await text()).includes(D.ids.PRIV_MARK), "a non-owner admin sees 'Nothing here.' and nothing of alice's");

// ---- 4. a different person on the page: nothing of the one before
await reset("alice"); await openTab();
ok((await text()).includes(D.ids.PRIV_MARK), "alice's page holds her rows");
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent==='BB'`, 45000), "bob arrives on the page without a reload (the shell's 30 s refresh)");
await claimsReady(); await sleep(800);
ok(!(await text()).includes(D.ids.PRIV_MARK) && (await attr("[data-testid=priv-claim]", "data-id")).length === 3, "nothing of alice's is left on the page; bob's own three are read");

// ---- 5. no noise
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
