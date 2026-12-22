// Headless-Chromium e2e for the Discover tab (rwr-lib-discover), driven over CDP. Run by run-discover-e2e.ps1 inside an --internal lab
// network with the stub in discover.stub.mjs (the same shared fakes the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
// /axe/axe.min.js is axe-core. Every check prints PASS/FAIL (and every measured time prints as TIME); the exit code is 1 on any failure.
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
const ev = async (x) => { const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) console.log("EVAL ERROR", JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
for (const m of ["Network.enable", "Page.enable", "Log.enable", "Runtime.enable"]) await send(m);
const view = (width, height = 1000) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
await view(1440);

const stub = async (p, method = "GET", body) => (await fetch(`http://stub:9000${p}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })).json();
const setMode = (m) => stub(`/__mode/${m}`, "POST");
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e||e.disabled)return false;e.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));return true})()`);
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const attr = (sel, a) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.getAttribute(${JSON.stringify(a)})))`).then(JSON.parse);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
const waitFor = async (f, ms = 10000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(100); } return false; };
const go = async (path = "/library") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await waitFor(`!!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=dv-map]')`, 20000); await sleep(300); };
let axeChecked = false;
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const ver = await ev("axe.version");
  if (!axeChecked) { axeChecked = true; ok(/^4\.(1[4-9]|[2-9]\d)\./.test(ver), `axe-core is ${ver} (the lab needs 4.14.1 or newer: in 4.10.2 label-content-name-mismatch is experimental and does not run)`); }
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
// nothing inside main may reach past main's own edge; the map's own svg is a clipped box (its content is scaled inside it), so it is measured as a box, not by its children
const inner = async (label) => { await sleep(300); return ev(`(()=>{const m=document.querySelector('[data-testid=main]');const mr=m.getBoundingClientRect();const bad=[];
  if(m.scrollWidth>m.clientWidth+1)bad.push('main scrollWidth '+m.scrollWidth+' > '+m.clientWidth);
  for(const e of m.querySelectorAll('*')){if(e.closest('svg')&&e.tagName.toLowerCase()!=='svg')continue;const r=e.getBoundingClientRect();if(r.width===0&&r.height===0)continue;if(r.right>mr.right+0.5||r.left<mr.left-0.5)bad.push(e.tagName+'.'+String(e.className.baseVal??e.className).slice(0,30)+' '+Math.round(r.left)+'..'+Math.round(r.right)+' (main '+Math.round(mr.left)+'..'+Math.round(mr.right)+')');}
  return JSON.stringify({bad:bad.slice(0,6),page:document.documentElement.scrollWidth,vw:innerWidth});})()`).then((j) => {
  const r = JSON.parse(j);
  ok(r.bad.length === 0 && r.page <= r.vw, `no overflow inside main at ${r.vw} px (${label}): ${r.bad.length ? r.bad.join("; ") : "ok"}, page ${r.page}`);
}); };
const vpOf = () => ev(`(()=>{const m=document.querySelector('[data-testid=dv-map]');return m?m.getAttribute('data-zoom')+'|'+m.getAttribute('data-x')+'|'+m.getAttribute('data-y'):null})()`);
const bubbleKey = (re) => ev(`(()=>{const b=[...document.querySelectorAll('[data-testid=dv-bubble]')].find(b=>${re}.test(b.getAttribute('aria-label')));return b?b.getAttribute('data-key'):null})()`);
const clickBubble = (re) => click(`[...document.querySelectorAll('[data-testid=dv-bubble]')].find(b=>${re}.test(b.getAttribute('aria-label')))`);
// rwr-discover-bubble: a bubble click opens the focus picture; the overview of a topic's pages is the picture's "Show all pages"
const toOverview = async () => { await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")}`); await click(T("dv-hood-all")); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`); };
const D = await (async () => { await stub("/__reset", "POST"); return (await stub("/__db")).ids; })();
const S = (n) => D.SRC[n - 1];
const CPU = "documents/k-a/Hardware/cpu.md";

// time one interaction: run `act` in the page, then wait two frames (style, layout and paint have happened), in ms
const timed = (act) => ev(`(async()=>{const t=performance.now();${act};await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-t})()`);
const BUDGET = { pan: 100, zoom: 150, click: 400, step: Number(process.env.E2E_BUDGET_STEP ?? 600), settle: 4000 }; // ms per interaction at 800 nodes (stated in the findings)

// 30 pointer moves over the map, each timed to its second frame; run on a small library too, so a hiccup of the lab itself can be told from the app's
async function panRun(label) {
  const pan = [];
  await ev(`(()=>{const s=document.querySelector('[data-testid=dv-map]');const r=s.getBoundingClientRect();window.__p=(t,x,y)=>s.dispatchEvent(new PointerEvent(t,{bubbles:true,button:0,clientX:r.left+x,clientY:r.top+y,pointerId:1}));})()`);
  await ev(`__p('pointerdown',300,200)`);
  for (let i = 1; i <= 30; i++) pan.push(await timed(`__p('pointermove',${300 + i * 6},${200 + i * 3})`));
  await ev(`__p('pointerup',480,290)`);
  console.log(`TIME pan frames, ${label} (ms): ${pan.map((x) => x.toFixed(0)).join(" ")}`);
  const sorted = [...pan].sort((a, b) => a - b);
  console.log(`TIME pan frame, ${label}: median ${sorted[15].toFixed(1)} ms, p90 ${sorted[27].toFixed(1)} ms, max ${sorted[29].toFixed(1)} ms (budget ${BUDGET.pan} ms)`);
  return sorted;
}

// ---- 1. the map, sized by material, with the default planted library
await setMode("alice"); await scheme("light"); await go("/library");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Library", "the heading is Library");
ok((await count("[data-testid=panel-coming][data-tab=discover]")) === 0, "Discover is no longer a 'not built yet' panel");
ok((await count("[data-testid=dv-bubble]")) === 3, "three neighbourhoods are drawn");
ok(JSON.stringify((await attr("[data-testid=dv-bubble]", "data-material")).map(Number).sort()) === JSON.stringify([2, 3, 3]), "their sizes follow the material: 3 (Pump room), 3 (Gasket), 2 (Flange; its hidden and cut-loose sources are not material)");
ok(!(await ev(`document.body.innerText`)).match(/THOUGHT-MARKER|Worth a look|Discuss it/), "no thought page, no Worth a look, no Discuss it");
ok((await count("select, datalist")) === 0, "no <select> or <datalist>");
ok((await ev(`document.title`)).match(/SRC|Gasket|Flange|Pump/) === null, "the page title holds no library title");
await axe("map, light"); await scheme("dark"); await axe("map, dark"); await scheme("light");
await view(400); await inner("the map"); await view(1440);
const small = await panRun("the small library (14 pages), for comparison");
ok(small[27] <= BUDGET.pan, "panning the small library is within budget (p90)");

// ---- 2. step in, the centre, typed connections, breadcrumbs that return to the exact view
const v0 = await vpOf();
await click(T("dv-zoom-in")); await click(T("dv-zoom-in")); await sleep(300);
const mapVp = await vpOf();
ok(mapVp !== v0, "zoom changes the map's view");
await clickBubble("/Pump room/"); await toOverview();
ok((await ev(`${T("dv-hood")}.getAttribute('data-key')`)) !== null && (await read("[data-testid=dv-crumb]")).join() === "Library map", "stepping in shows the neighbourhood with a Library map crumb");
const hoodKey = await ev(`${T("dv-hood")}.getAttribute('data-key')`);
await click(T("dv-zoom-in")); await click(T("dv-zoom-in")); await click(T("dv-zoom-out")); await sleep(300);
const hoodVp = await vpOf();
await axe("a neighbourhood, light"); await view(400); await inner("a neighbourhood"); await view(1440);
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
const types = await attr("[data-testid=dv-conn]", "data-types");
const claimsOf = await attr("[data-testid=dv-conn]", "data-claim");
ok(types.length >= 3 && types.every((t) => /^[a-z_]+(,[a-z_]+)*$/.test(t)), `every connection row carries a type from the response (${JSON.stringify(types)})`);
ok(JSON.stringify(types[claimsOf.indexOf(D.CLAIM_TORQUE)]) === JSON.stringify("states,corroborates") && types[claimsOf.indexOf(D.CLAIM_LOST)] === "contradicts", "one claim shows its two edges, another shows contradicts");
ok(claimsOf.includes(D.CLAIM_PRIVATE_A), "alice (the owner) sees her own private-report claim");
await axe("a source at the centre, light"); await scheme("dark"); await axe("a source at the centre, dark"); await scheme("light");
for (const w of [400, 760, 1440]) { await view(w); await inner("the centre"); }
await view(1440);
// breadcrumbs: to the neighbourhood (its own zoom), then to the map (the map's own zoom)
await click(`document.querySelectorAll('[data-testid=dv-crumb]')[1]`); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
ok((await ev(`${T("dv-hood")}.getAttribute('data-key')`)) === hoodKey && (await vpOf()) === hoodVp, "the neighbourhood crumb returns to the same neighbourhood at the same zoom");
await click(`document.querySelectorAll('[data-testid=dv-crumb]')[0]`); await waitFor(`!${T("dv-hood")}`);
ok((await vpOf()) === mapVp, "the map crumb returns to the map at the same zoom");
// an untyped edge is not shown
await stub(`/__edge/${D.CLAIM_SHARED}/${S(1)}/`, "POST");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok((await ev(`${T("dv-untyped")}?.textContent||''`)).match(/1 connection/) !== null && !(await claimsOfPlain()).includes(D.CLAIM_SHARED), "an edge with no type is not shown, and is counted");
async function claimsOfPlain() { return attr("[data-testid=dv-conn]", "data-claim"); }

// ---- 2b. fix round 2 (F3): a failed topics read at the centre is an R4 failure, never an empty topics list
await stub("/__failtopics/on", "POST");
await go("/library");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")} && !!${T("dv-topics-error")}`);
const tfText = await ev(`${T("dv-topics-error")}.textContent`);
ok(/could not be read just now/.test(tfText) && /try again/.test(tfText), "a failed topics read says what happened and that you can try again");
ok(await ev(`${T("dv-topics-retry")}?.textContent==='Retry'`), "the failure has a Retry button");
ok((await count("[data-testid=dv-topic]")) === 0 && !(await ev(`document.body.innerText`)).match(/Topics it sits in/), "no empty topics list stands in for the failure");
ok((await count("[data-testid=dv-conn]")) > 0, "the claims, read fine, are still shown");
await click(T("dv-topics-details-toggle"));
const tfWhy = await ev(`${T("dv-topics-details")}?.textContent||''`);
ok(/HTTP 500/.test(tfWhy) && !/SECRET|db\.internal/.test(await ev(`document.body.innerText`)), "Show details gives an allow-listed sentence (HTTP 500), never the server's text");
await axe("a source centre with a failed topics read");
await view(400); await inner("a failed topics read"); await view(1440);
await stub("/__failtopics/off", "POST");
await click(T("dv-topics-retry"));
await waitFor(`${T("dv-topic")} !== null && ${T("dv-topics-error")} === null`);
ok((await count("[data-testid=dv-topic]")) > 0, "Retry reads again and the topics appear");

// ---- 3. a suppressed item shows its state
await go("/library");
await clickBubble("/Flange/"); await toOverview();
const hid = await ev(`(()=>{const m=[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${D.SRC_HIDDEN}');return m?m.getAttribute('data-state')+'|'+m.textContent:null})()`);
ok(hid !== null && hid.startsWith("suppressed|") && /Hidden source/.test(hid) && !/SRC-SHARED/.test(hid), "the hidden source stays in its neighbourhood, named by its state, with no title");
ok(!(await ev(`document.body.innerText`)).match(/SRC-SHARED Hidden|SRC-SHARED Cut/), "no hidden or cut-loose title is anywhere on the page");

// ---- 4. actions
await go("/library");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok((await ev(`${T("dv-act-open")}.getAttribute('href')`)) === `/library?source=${S(1)}` && (await ev(`${T("dv-act-research")}.getAttribute('href')`)) === `/research/start?source=${S(1)}` && (await count("[data-testid=dv-act-discuss]")) === 0, "Open in a tab and Research this topic point where they should; Discuss it is not offered");
await stub(`/__plant/alice/${encodeURIComponent("ui.locked_document")}`, "POST", { value: CPU });
await go("/library");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
await click(T("dv-act-use")); await waitFor(`!!${T("dv-use-result")}`);
ok(/Added 1 to/.test(await ev(`${T("dv-use-result")}.textContent`)) && (await stub("/__db")).pending.length === 1, "Use in a document adds the source to the locked document's To place list, once");

// ---- 5. two identities, no reload between
await stub("/__reset", "POST"); await setMode("bob"); await go("/library");
ok((await attr("[data-testid=dv-bubble]", "data-material")).map(Number).reduce((a, b) => a + b, 0) === 8, "bob's map holds the library's 8 sources of material, the same as alice's (the counts are the library's)");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok(!(await attr("[data-testid=dv-member]", "data-id")).includes(`content/source/${D.SRC_PRIVATE_A}`), "alice's private source page is not among bob's neighbourhood members");
const bobBody = await ev(`document.body.innerText`);
ok(!bobBody.includes(D.PRIVATE_MARKER) && !/SRC-PRIVATE-ALICE|THOUGHT-MARKER/.test(bobBody) && !(await claimsOfPlain()).includes(D.CLAIM_PRIVATE_A), "bob sees none of alice's private claim, private source page or thought");
ok(!(await ev(`location.href`)).match(new RegExp(`${D.CLAIM_PRIVATE_A}|${D.SRC_PRIVATE_A}`)), "none of it is in any address");
ok(JSON.stringify(await ev(`JSON.stringify(Object.keys(localStorage).filter(k=>k!=='workbench.theme'))`)) === JSON.stringify("[]"), "the browser's storage holds only workbench.theme");
// switch the person on the page without a reload: alice's centre must be gone
await setMode("alice"); await go("/library");
await clickBubble("/Pump room/"); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent==='BB' && !!${T("dv-map")} && !${T("dv-centre")}`, 45000), "when bob arrives on the page without a reload, alice's centre, neighbourhood and crumbs are gone");
ok(!(await ev(`document.body.innerText`)).includes(D.PRIVATE_MARKER), "and none of her words are left");
await setMode("alice");

// ---- 6. 800 nodes
await stub("/__reset", "POST"); await stub("/__pages800", "POST"); await setMode("alice"); await go("/library");
ok((await count("[data-testid=dv-map] .dv-dot")) === 795, "all 795 sources (800 pages) are on the map as dots");
// the first paint of 800 dots is slow in this lab's GPU-less Chromium (a frame can take up to ~1 s while it settles): a pan started 0.3 s after
// the load is measured and printed (informational), then the page is let settle (20 steady frames) and the interactions are held to the budget
const early = await panRun("800 nodes, started 0.3 s after the load (informational)");
const settled = await ev(`(async()=>{const t0=performance.now();let last=performance.now(),ok=0;while(ok<20){await new Promise(r=>requestAnimationFrame(r));const n=performance.now();ok=(n-last)<=50?ok+1:0;last=n;if(n-t0>15000)return -1}return performance.now()-t0})()`);
console.log(`TIME 800-node map: from 0.3 s after the load to 20 steady frames: ${settled.toFixed(0)} ms (budget ${BUDGET.settle} ms)`);
ok(settled >= 0 && settled <= BUDGET.settle, "the 800-node map settles (steady frames) within budget");
const pan = await panRun("800 nodes, settled");
ok(pan[29] <= BUDGET.pan, "panning, once settled, stays within budget (every one of 30 frames)");
ok(pan[27] <= BUDGET.pan, "panning stays within budget (p90)");
ok((await vpOf()) !== null && (await ev(`document.querySelector('[data-testid=dv-map]').getAttribute('data-x')`)) !== String(500), "the pan moved the map");
const zoomT = [];
for (let i = 0; i < 10; i++) zoomT.push(await timed(`document.querySelector('[data-testid=dv-map]').dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:-100,clientX:600,clientY:300}))`));
zoomT.sort((a, b) => a - b);
console.log(`TIME wheel zoom at 800 nodes: median ${zoomT[5].toFixed(1)} ms, max ${zoomT[9].toFixed(1)} ms (budget ${BUDGET.zoom} ms)`);
ok(zoomT[9] <= BUDGET.zoom, "zooming stays within budget (max)");
const clickT = await timed(`document.querySelector('[data-testid=dv-zoom-in]').click()`);
console.log(`TIME click (Zoom in) at 800 nodes: ${clickT.toFixed(1)} ms (budget ${BUDGET.click} ms)`);
ok(clickT <= BUDGET.click, "a click on a control is answered within budget");
const picT = await timed(`document.querySelector('[data-testid=dv-bubble]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
const inPic = await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")}`);
console.log(`TIME click a bubble, the picture shown, at 800 nodes: ${picT.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(inPic && picT <= BUDGET.step && (await count("[data-testid=dv-hood]")) === 0, "a bubble click shows the focus picture (not the overview) within budget");
const stepT = await timed(`document.querySelector('[data-testid=dv-hood-all]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
const inHood = await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
console.log(`TIME Show all pages (to first paint) at 800 nodes: ${stepT.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(inHood && stepT <= BUDGET.step, "'Show all pages' reaches the overview within budget and shows it");
ok((await count("[data-testid=dv-node]")) >= 196, "the neighbourhood draws every one of its pages");
const nodeT = await timed(`document.querySelector('[data-testid=dv-map] [data-testid=dv-node][data-cls=source]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
await waitFor(`!!${T("dv-centre")}`);
console.log(`TIME click a node, centre shown, at 800 nodes: ${nodeT.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(nodeT <= BUDGET.step, "clicking a node makes it the centre within budget");
const backT = await timed(`document.querySelector('[data-testid=dv-back]').click()`);
console.log(`TIME Step back at 800 nodes: ${backT.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(backT <= BUDGET.step, "Step back is within budget");
await click(`document.querySelectorAll('[data-testid=dv-crumb]')[0]`); await waitFor(`!${T("dv-hood")}`);
await view(400); await inner("800 nodes, map"); await view(1440);
await axe("800 nodes, map");

// ---- 6b. the live shape: 1,501 topics, one of them with 500 sources (attempt 1, Case 10)
await stub("/__reset", "POST"); await stub("/__pageslive", "POST"); await setMode("alice"); await go("/library");
ok((await count("[data-testid=dv-bubble]")) === 120, "the live-shape map draws the 120 topics with the most sources");
ok((await ev(`${T("dv-truncated")}?.textContent`)) === "Showing the 120 topics with the most sources, of 1,501 topics in the library.", "and says 'N of M' (120 of 1,501)");
ok(/The big topic: 500 sources/.test((await attr("[data-testid=dv-bubble]", "aria-label"))[0]), "the biggest topic is first, though its slug sorts last");
await axe("the live-shape map");
await view(400); await inner("the live-shape map"); await view(1440);
const liveStep = await timed(`document.querySelector('[data-testid=dv-bubble]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")}`);
console.log(`TIME click the 500-source topic's bubble, picture shown, at the live shape: ${liveStep.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(liveStep <= BUDGET.step, "opening the biggest topic's picture is within budget");
const liveAll = await timed(`document.querySelector('[data-testid=dv-hood-all]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
await waitFor(`!!${T("dv-hood")} && !${T("dv-hood-wait")}`);
console.log(`TIME Show all pages on the 500-source topic (the overview, to first paint) at the live shape: ${liveAll.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(liveAll <= BUDGET.step, "'Show all pages' on the biggest topic reaches its overview within budget");
ok(/^Showing (199|200) of 500 sources/.test(await ev(`${T("dv-hood-cap")}?.textContent||''`)), "it says 'Showing 200 of 500 sources', not that it holds them all");
await axe("the 500-source topic");
await view(400); await inner("the 500-source topic"); await view(1440);


// ---- 6c. rwr-lib-discover-fid: the two Home filters and the time strip over a neighbourhood (real pointer input)
const goReady = async (path) => { events.length = 0; await send("Page.navigate", { url: origin + path }); await waitFor(`!!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=discover]')`, 20000); await sleep(400); };
await stub("/__reset", "POST"); await setMode("alice");
await goReady("/library?added=week&backing=one-source");
ok(await waitFor(`!!${T("dv-added-count")} && !!${T("dv-backing-count")}`), "?added=week and ?backing=one-source: both filters show their lists");
ok(/^12 sources and \d+ claims joined in the last 7 days\.$/.test(await ev(`${T("dv-added-count")}.textContent`)), "the added filter counts the sources that joined in the last 7 days");
ok(/^4 claims are backed by exactly one source/.test(await ev(`${T("dv-backing-count")}.textContent`)), "the one-source filter counts the claims backed by one source");
ok(!(await ev(`document.body.innerText`)).includes(D.PRIVATE_MARKER), "a private-report claim is in neither list");
ok(await ev(`(()=>{const f=${T("dv-filters")},m=${T("dv-map")};return !!f && !!m && !!(f.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING)})()`), "R1: the filters sit above the map, not below it");
ok((await count("select, datalist")) === 0, "R2: no native select or datalist");
await axe("the two Home filters");
await view(400); await inner("the two Home filters"); await view(1440);
await click(T("dv-chip-added-remove")); await sleep(500);
ok(!(await ev(`!!${T("dv-filters")}`)) || (await ev(`location.search`)) === "", "removing a chip goes to the whole Library, filters gone");

// the time strip: dates for the three sources of one neighbourhood (6, 3 and 0 days ago), a real drag over the first four bars of the week
await stub("/__reset", "POST"); await setMode("alice");
await stub(`/__joined/${S(1)}/6`, "POST"); await stub(`/__joined/${S(2)}/3`, "POST"); await stub(`/__joined/${S(3)}/0`, "POST");
await go("/library");
ok(await waitFor(`document.querySelector('[data-testid=timeline]')?.getAttribute('data-feed') === 'ready'`), "the strip on Discover draws the days things joined (not 'no dates here')");
await clickBubble(/Pump room/); await toOverview(); await waitFor(`!${T("dv-hood-wait")}`);
const srcMembers = () => ev(`[...document.querySelectorAll('[data-testid=dv-member][data-cls=source]')].length`);
const stripBox = await ev(`JSON.stringify((()=>{const e=document.querySelector('[data-testid=tl-bars]').getBoundingClientRect();return {l:e.left,t:e.top,w:e.width,h:e.height}})())`).then(JSON.parse);
const cdp = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
const bx = (k) => stripBox.l + ((k + 0.5) / 7) * stripBox.w, by = stripBox.t + stripBox.h / 2;
await cdp("mouseMoved", bx(0), by, { buttons: 0 }); await cdp("mousePressed", bx(0), by);
for (let i = 1; i <= 6; i++) await cdp("mouseMoved", bx(0) + ((bx(3) - bx(0)) * i) / 6, by);
await cdp("mouseReleased", bx(3), by); await sleep(300);
ok(await waitFor(`!!${T("tl-hidden")}`), "with a range set, the strip counts what the filter hides");
ok(/hidden by the time filter/.test(await ev(`${T("tl-hidden")}.textContent`)), "'N hidden by the time filter - show all'");
ok((await srcMembers()) === 2 && (await count("[data-testid=dv-node][data-cls=source]")) === 2, "nothing outside the range is listed or drawn (2 of the 3 sources)");
await axe("a neighbourhood under a range");
await view(400); await inner("a neighbourhood under a range"); await view(1440);
await click(T("tl-show-all")); await sleep(500);
ok((await srcMembers()) >= 3, "show all puts them back");


// ---- 6d. rwr-discover-focus: the centre is a picture of its REAL neighbours; it matches the canvas v95 artboard (project/Library.dc.html :887-903, :1007-1019)
// Placement is measured on the rendered page and compared with the canvas's own rule: n neighbours at angle -pi/2 + i*2pi/n on an ellipse (x radius 300, y radius 205) round the centre.
await stub("/__reset", "POST"); const FX = await stub("/__focus", "POST"); await setMode("alice");
const SHOTS = "/shots";
const { existsSync, writeFileSync, mkdirSync } = await import("node:fs");
const shot = async (name, sel, w = 1440) => {
  if (!existsSync(SHOTS)) return;
  await view(w, 1700); await sleep(300); // a tall window, so the whole picture is painted
  const r = JSON.parse(await ev(`JSON.stringify((()=>{const e=${sel};e.scrollIntoView({block:'start'});const b=e.getBoundingClientRect();return {x:b.left+scrollX,y:b.top+scrollY,width:b.width,height:b.height}})())`));
  const shotRes = await send("Page.captureScreenshot", { format: "png", clip: { ...r, scale: 1 }, captureBeyondViewport: true });
  writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(shotRes.result.data, "base64"));
  console.log(`SHOT ${SHOTS}/${name}.png ${Math.round(r.width)}x${Math.round(r.height)}`);
  await view(w);
};
const focusOn = async (re) => { await go("/library"); await clickBubble(re); await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")}`); await sleep(200); };
// where each drawn neighbour really is, in the svg's own units, and what the canvas's rule says it should be
const placed = () => ev(`JSON.stringify((()=>{const svg=document.querySelector('[data-testid=dv-focus]');const sr=svg.getBoundingClientRect();const k=Number(svg.getAttribute('data-w'))/sr.width;
  const pt=(e)=>{const r=e.getBoundingClientRect();return {x:(r.left+r.width/2-sr.left)*k,y:(r.top+r.height/2-sr.top)*k}};
  const c=pt(svg.querySelector('[data-testid=dv-fcentre] .dv-fshape'));
  const ns=[...svg.querySelectorAll('[data-testid=dv-fnode]')].map((g)=>({key:g.getAttribute('data-key'),...pt(g.querySelector('.dv-fshape'))}));
  return {c,ns,w:sr.width};})())`).then(JSON.parse);
const geomOk = (p) => {
  const n = p.ns.length;
  const bad = p.ns.map((q, i) => { const a = -Math.PI / 2 + (i * 2 * Math.PI) / n; const ex = p.c.x + 300 * Math.cos(a), ey = p.c.y + 205 * Math.sin(a); return Math.hypot(q.x - ex, q.y - ey) > 2.5 ? `${i}:(${q.x.toFixed(0)},${q.y.toFixed(0)}) want (${ex.toFixed(0)},${ey.toFixed(0)})` : null; }).filter(Boolean);
  return { bad, n };
};
const pics = {};
for (const [name, re, want] of [["one", /Focus one topic/, 1], ["three", /Focus three topic/, 3], ["mid", /Focus mid topic/, 7], ["twelve", /Focus twelve topic/, 12], ["big", /Focus big topic/, 18]]) {
  await focusOn(re);
  const nodes = await count("[data-testid=dv-fnode]");
  const g = geomOk(await placed());
  ok(nodes === Math.min(want, 12) && (await count("[data-testid=dv-fedge]")) === nodes, `a topic with ${want} real neighbour(s) draws ${Math.min(want, 12)} nodes and as many lines (not a fixed 5)`);
  ok(g.bad.length === 0, `its ${g.n} nodes sit on the canvas's ellipse from 12 o'clock at 360/${g.n} degrees: ${g.bad.length ? g.bad.join("; ") : "ok"}`);
  if (want > 12) ok(/^\+6 more/.test(await ev(`${T("dv-fmore")}?.textContent||''`)), "'+6 more' is said for the 6 not drawn, and the list below holds all of them");
  pics[name] = (await attr("[data-testid=dv-fnode]", "data-angle")).join();
  if (name === "mid") { await axe("a topic centre (7 neighbours), light"); await scheme("dark"); await axe("a topic centre, dark"); await scheme("light"); await view(400); await inner("a topic centre"); await view(1440); }
  if (name === "big") { await shot("focus-topic-big-18", T("dv-focus-box")); }
}
ok(new Set(Object.values(pics)).size === 4 && pics.twelve === pics.big && pics.one !== pics.three, "topics of 1, 3, 7 and 12 neighbours give four different angle sets (the angles follow each one's own count; 18 is cut to the same 12)");
// a source: 8 typed claims, 3 other sources (one hidden) and 3 topics = 14 neighbours
await go("/library"); await clickBubble(/Focus mid topic/); await toOverview();
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${FX.F}')`);
await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")} && !${T("dv-topics-wait")}`); await sleep(300);
ok((await count("[data-testid=dv-fnode]")) === 12 && /^\+2 more/.test(await ev(`${T("dv-fmore")}?.textContent||''`)), "a source with 14 real neighbours draws 12 and says '+2 more'");
ok((await geomOk(await placed())).bad.length === 0, "the source's neighbours are on the canvas's ellipse");
const edgeOf = (id) => ev(`(()=>{const l=[...document.querySelectorAll('[data-testid=dv-fedge]')].find(e=>e.getAttribute('data-key')==='claim:${id}');if(!l)return null;const cs=getComputedStyle(l);return JSON.stringify({edge:l.getAttribute('data-edge'),dash:cs.strokeDasharray,stroke:cs.stroke,w:cs.strokeWidth})})()`).then((j) => (j ? JSON.parse(j) : null));
const E = await Promise.all(FX.claims.map(edgeOf));
const want = { states: "supports", corroborates: "supports", contradicts: "contradicts", inferred_from: "link" };
ok(E.every((e, i) => e && e.edge === want[FX.kinds[i]]), `each claim line's class is its contract edge_type (${FX.kinds.map((k) => want[k]).join(",")})`);
const sup = E[1], con = E[2], lnk = E[3];
ok(sup.dash === "none" && con.dash !== "none" && lnk.dash === "none" && sup.stroke !== con.stroke && sup.stroke !== lnk.stroke && con.stroke !== lnk.stroke && Number(parseFloat(lnk.w)) < Number(parseFloat(sup.w)), "the lines look different: supports solid teal, contradicts dashed red, a plain link thin grey");
const samec = await ev(`(()=>{const l=[...document.querySelectorAll('[data-testid=dv-fedge][data-edge=same]')];return l.length+'|'+getComputedStyle(l[0]).strokeDasharray})()`);
ok(/^3\|/.test(samec) && !/none/.test(samec), "the other sources on the same claims are dotted 'same claim' lines");
ok((await attr("[data-testid=dv-fnode][data-kind=topic]", "data-edge")).every((e) => e === "link"), "topic lines are grey links");
const hiddenTxt = await ev(`[...document.querySelectorAll('[data-testid=dv-fnode]')].filter(n=>n.getAttribute('data-state')==='suppressed').map(n=>n.textContent).join('|')`);
ok(/Hidden source/.test(hiddenTxt) && !/SRC-SHARED Hidden/.test(await ev(`document.body.innerText + document.body.innerHTML`)), "a hidden source on a claim is shown by its state, with no title anywhere");
ok(/supports/.test(await ev(`${T("dv-legend")}.textContent`)) && /contradicts/.test(await ev(`${T("dv-legend")}.textContent`)) && /same claim/.test(await ev(`${T("dv-legend")}.textContent`)) && /gap/.test(await ev(`${T("dv-legend")}.textContent`)), "the legend names the line kinds the canvas does (supports, contradicts, same claim, gap, links)");
// regions and order, as the artboard has them: the heading and actions, then the picture, then its legend, then the lists
ok(await ev(`(()=>{const q=(t)=>document.querySelector('[data-testid='+t+']');const f=(a,b)=>!!(q(a).compareDocumentPosition(q(b))&Node.DOCUMENT_POSITION_FOLLOWING);return f('dv-kinds','dv-focus')&&f('dv-focus','dv-legend')&&f('dv-legend','dv-centre-title')&&f('dv-centre-title','dv-conn')&&!!q('dv-focus').closest('.dv-fpane')&&!!q('dv-conn').closest('.dv-fside')})()`), "R1 order: Highlight chips, the picture and its legend, then the centre's card, then the connected list (the growing list last)");
const scale1440 = await ev(`JSON.stringify((()=>{const svg=document.querySelector('[data-testid=dv-focus]');const r=svg.getBoundingClientRect();const w=Number(svg.getAttribute('data-w')),h=Number(svg.getAttribute('data-h'));const k=Math.min(r.width/w,r.height/h);const t=svg.querySelector('[data-testid=dv-fnode] text');const p=document.querySelector('.dv-fpane').getBoundingClientRect(),s=document.querySelector('.dv-fside').getBoundingClientRect();return {board:Math.round(w*k),label:parseFloat(getComputedStyle(t).fontSize)*k,board_kind:svg.getAttribute('data-board'),below:s.top>=p.bottom-1,vw:innerWidth}})())`).then(JSON.parse);
ok(scale1440.board_kind === "wide" && scale1440.board >= 800 && scale1440.label >= 11 && scale1440.below, `at ${scale1440.vw} px the canvas's 820-unit board is drawn ${scale1440.board} px wide (at least 800, the canvas's own), labels ${scale1440.label.toFixed(1)} px (at least 11), and the centre's card and list sit below it`);
const look = await ev(`JSON.stringify((()=>{const q=(sel)=>document.querySelector(sel);const cs=(e,p)=>getComputedStyle(e)[p];
  const topic=q('[data-testid=dv-fnode][data-kind=topic] .dv-fshape'),claim=q('[data-testid=dv-fnode][data-kind=claim] .dv-fshape'),src=q('[data-testid=dv-fnode][data-kind=source] .dv-fshape'),same=q('[data-testid=dv-fedge][data-edge=same]');
  return {topicTag:topic.tagName.toLowerCase(),topicR:topic.getAttribute('r'),srcTag:src.tagName.toLowerCase(),srcR:src.getAttribute('r'),claimFill:cs(claim,'fill'),sameStroke:cs(same,'stroke'),chips:[...document.querySelectorAll('[data-testid=dv-kchip]')].map(c=>c.textContent)}})())`).then(JSON.parse);
ok(look.topicTag === "circle" && look.topicR === "15" && look.srcTag === "circle" && look.srcR === "8", "artboard: a topic is a circle twice a source's size (30 px vs 16 px), not a rounded square");
ok(look.claimFill === "rgb(125, 58, 114)" && look.sameStroke === "rgb(125, 58, 114)", "artboard: claims and the same-claim line are plum #7d3a72");
ok(JSON.stringify(look.chips) === JSON.stringify(["Sources", "Claims", "Gaps", "Topics", "Reports"]), "artboard: the focus state has the Highlight: chips Sources, Claims, Gaps, Topics, Reports");
await click(`[...document.querySelectorAll('[data-testid=dv-kchip]')].find(c=>c.getAttribute('data-kind')==='claim')`); await sleep(150);
ok((await attr("[data-testid=dv-fnode][data-kind=claim]", "data-dim")).every((d) => d === "kind") && (await ev(`getComputedStyle(document.querySelector('[data-testid=dv-fnode][data-kind=claim]')).opacity`)) === "0.15", "a Highlight chip dims its kind (opacity 0.15) and changes no place");
await click(`[...document.querySelectorAll('[data-testid=dv-kchip]')].find(c=>c.getAttribute('data-kind')==='claim')`);
await shot("focus-source-14", T("dv-centre"));
await axe("a source centre with a picture (14 neighbours), light"); await scheme("dark"); await axe("a source centre with a picture, dark"); await scheme("light");
for (const w of [400, 760, 1440]) { await view(w); await inner("the centre picture"); }
await view(400); await sleep(300);
const legible = await ev(`JSON.stringify((()=>{const svg=document.querySelector('[data-testid=dv-focus]');const sr=svg.getBoundingClientRect();const k=Math.min(sr.width/Number(svg.getAttribute('data-w')),sr.height/Number(svg.getAttribute('data-h')));const t=svg.querySelector('[data-testid=dv-fnode] text');return {board:svg.getAttribute('data-board'),px:parseFloat(getComputedStyle(t).fontSize)*k,w:sr.width}})())`).then(JSON.parse);
ok(legible.board === "narrow" && legible.px >= 11, `at 400 px the picture's text is readable: the narrow board, labels ${legible.px.toFixed(1)} px high (at least 11)`);
await shot("focus-source-14-400px", T("dv-focus-box"), 400);
await axe("a source picture at 400 px");
await view(1440);
// clicking a neighbour makes it the centre; the one you came from has a ring; breadcrumbs go back
const crumbsN = (await count("[data-testid=dv-crumb]"));
await click(`[...document.querySelectorAll('[data-testid=dv-fnode]')].find(n=>n.getAttribute('data-key')==='claim:${FX.claims[2]}')`);
await waitFor(`${T("dv-centre")}?.getAttribute('data-kind')==='claim' && !!${T("dv-focus")} && !${T("dv-centre-wait")}`); await sleep(200);
ok((await count("[data-testid=dv-fring]")) === 1 && (await attr("[data-testid=dv-fnode][data-from=true]", "data-key")).join() === `source:${FX.F}`, "the claim is the centre now and the source you came from has the ring");
ok((await count("[data-testid=dv-fnode]")) === 2 && (await count("[data-testid=dv-crumb]")) === crumbsN + 1, "the claim's own picture has its 2 real sources; the trail grew by one");
await click(T("dv-back")); await waitFor(`${T("dv-centre")}?.getAttribute('data-kind')==='source' && !!${T("dv-focus")}`); await sleep(200);
ok((await count("[data-testid=dv-fnode]")) === 12, "Step back returns to the source's picture");
// keyboard: Enter on a neighbour
await ev(`(()=>{const n=[...document.querySelectorAll('[data-testid=dv-fnode]')].find(n=>n.getAttribute('data-key')==='claim:${FX.claims[0]}');n.focus();return document.activeElement===n})()`);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }); await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
ok(await waitFor(`${T("dv-centre")}?.getAttribute('data-kind')==='claim'`), "a neighbour is reachable and works from the keyboard");
ok(JSON.stringify(await ev(`JSON.stringify(Object.keys(localStorage).filter(k=>k!=='workbench.theme'))`)) === JSON.stringify("[]") && (await ev(`document.title`)).match(/FOCUS|Focus/) === null, "nothing stored in the browser and no library title in the page title");

// ---- 6e. rwr-discover-bubble: a bubble click (and Enter / Space on a focused bubble) is the focus picture; "Show all pages" is the overview
const keyOn = async (key, code, vk) => { await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, ...(key === " " ? { text: " " } : {}) }); await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk }); };
const focusBubble = (re) => ev(`(()=>{const b=[...document.querySelectorAll('[data-testid=dv-bubble]')].find(b=>${re}.test(b.getAttribute('aria-label')));b.focus();return document.activeElement===b})()`);
for (const [key, code, vk, re, want] of [["Enter", "Enter", 13, /Focus twelve topic/, 12], [" ", "Space", 32, /Focus three topic/, 3]]) {
  await go("/library");
  ok(await focusBubble(re), `a topic bubble can take the keyboard focus (${code})`);
  await keyOn(key, code, vk);
  ok(await waitFor(`!!${T("dv-focus")} && !${T("dv-centre-wait")}`) && (await count("[data-testid=dv-hood]")) === 0 && (await count("[data-testid=dv-fnode]")) === want, `${code} on a focused bubble opens the focus picture (${want} nodes), not the overview`);
}
await focusOn(/Focus mid topic/);
ok((await read("[data-testid=dv-crumb]")).join() === "Library map" && ((await ev(`${T("dv-trail")}.textContent.match(/Focus mid topic/g).length`)) === 1), "the breadcrumbs read Map > topic with the topic named once");
ok((await ev(`${T("dv-hood-all")}?.textContent`)) === "Show all pages" && (await count("[data-testid=dv-hood-focus]")) === 0, "'Show all pages' is on the picture and 'Focus on this topic' is gone");
ok(await ev(`(()=>{const b=${T("dv-hood-all")};const f=${T("dv-focus")};return !!b && !!f && (f.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)>0})()`), "the secondary control sits after the picture (the picture comes first)");
await shot("bubble-picture-mid-7", T("dv-centre"));
await axe("a bubble's picture, light"); await scheme("dark"); await axe("a bubble's picture, dark"); await scheme("light");
await view(400); await sleep(300); await inner("a bubble's picture at 400 px"); await axe("a bubble's picture at 400 px"); await shot("bubble-picture-mid-7-400px", T("dv-centre"), 400); await view(1440);
await click(T("dv-hood-all")); ok(await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`) && (await count("[data-testid=dv-focus]")) === 0 && (await read("[data-testid=dv-crumb]")).join() === "Library map", "'Show all pages' opens the overview of the topic's pages with no second crumb");
await go("/library"); const mapVp6e = await vpOf(); await clickBubble(/Focus mid topic/); await toOverview();
ok((await vpOf()) !== mapVp6e && Number((await vpOf()).split("|")[0]) > Number(mapVp6e.split("|")[0]), "'Show all pages' fits the overview to the topic's pages (zoomed in from the map's view)");
await click(T("dv-back")); ok(await waitFor(`!${T("dv-hood")} && !!${T("dv-map")}`) && (await count("[data-testid=dv-bubble]")) >= 5, "Step back returns to the map");
ok(JSON.stringify(await ev(`JSON.stringify(Object.keys(localStorage).filter(k=>k!=='workbench.theme'))`)) === JSON.stringify("[]") && (await ev(`document.title`)).match(/FOCUS|Focus|Pump|Gasket/) === null, "nothing stored in the browser and no library title in the page title");

// ---- 7. no noise
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
