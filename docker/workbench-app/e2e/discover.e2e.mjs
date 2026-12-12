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
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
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
const D = await (async () => { await stub("/__reset", "POST"); return (await stub("/__db")).ids; })();
const S = (n) => D.SRC[n - 1];
const CPU = "documents/k-a/Hardware/cpu.md";

// time one interaction: run `act` in the page, then wait two frames (style, layout and paint have happened), in ms
const timed = (act) => ev(`(async()=>{const t=performance.now();${act};await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-t})()`);
const BUDGET = { pan: 100, zoom: 150, click: 400, step: 600, settle: 4000 }; // ms per interaction at 800 nodes (stated in the findings)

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
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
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
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok((await ev(`${T("dv-untyped")}?.textContent||''`)).match(/1 connection/) !== null && !(await claimsOfPlain()).includes(D.CLAIM_SHARED), "an edge with no type is not shown, and is counted");
async function claimsOfPlain() { return attr("[data-testid=dv-conn]", "data-claim"); }

// ---- 2b. fix round 2 (F3): a failed topics read at the centre is an R4 failure, never an empty topics list
await stub("/__failtopics/on", "POST");
await go("/library");
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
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
await clickBubble("/Flange/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
const hid = await ev(`(()=>{const m=[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${D.SRC_HIDDEN}');return m?m.getAttribute('data-state')+'|'+m.textContent:null})()`);
ok(hid !== null && hid.startsWith("suppressed|") && /Hidden source/.test(hid) && !/SRC-SHARED/.test(hid), "the hidden source stays in its neighbourhood, named by its state, with no title");
ok(!(await ev(`document.body.innerText`)).match(/SRC-SHARED Hidden|SRC-SHARED Cut/), "no hidden or cut-loose title is anywhere on the page");

// ---- 4. actions
await go("/library");
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok((await ev(`${T("dv-act-open")}.getAttribute('href')`)) === `/library?source=${S(1)}` && (await ev(`${T("dv-act-research")}.getAttribute('href')`)) === `/research/start?source=${S(1)}` && (await count("[data-testid=dv-act-discuss]")) === 0, "Open in a tab and Research this topic point where they should; Discuss it is not offered");
await stub(`/__plant/alice/${encodeURIComponent("ui.locked_document")}`, "POST", { value: CPU });
await go("/library");
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
await click(T("dv-act-use")); await waitFor(`!!${T("dv-use-result")}`);
ok(/Added 1 to/.test(await ev(`${T("dv-use-result")}.textContent`)) && (await stub("/__db")).pending.length === 1, "Use in a document adds the source to the locked document's To place list, once");

// ---- 5. two identities, no reload between
await stub("/__reset", "POST"); await setMode("bob"); await go("/library");
ok((await attr("[data-testid=dv-bubble]", "data-material")).map(Number).reduce((a, b) => a + b, 0) === 8, "bob's map holds the library's 8 sources of material, the same as alice's (the counts are the library's)");
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
await click(`[...document.querySelectorAll('[data-testid=dv-member]')].find(m=>m.getAttribute('data-id')==='content/source/${S(1)}')`);
await waitFor(`!!${T("dv-centre")} && !${T("dv-centre-wait")}`);
ok(!(await attr("[data-testid=dv-member]", "data-id")).includes(`content/source/${D.SRC_PRIVATE_A}`), "alice's private source page is not among bob's neighbourhood members");
const bobBody = await ev(`document.body.innerText`);
ok(!bobBody.includes(D.PRIVATE_MARKER) && !/SRC-PRIVATE-ALICE|THOUGHT-MARKER/.test(bobBody) && !(await claimsOfPlain()).includes(D.CLAIM_PRIVATE_A), "bob sees none of alice's private claim, private source page or thought");
ok(!(await ev(`location.href`)).match(new RegExp(`${D.CLAIM_PRIVATE_A}|${D.SRC_PRIVATE_A}`)), "none of it is in any address");
ok(JSON.stringify(await ev(`JSON.stringify(Object.keys(localStorage).filter(k=>k!=='workbench.theme'))`)) === JSON.stringify("[]"), "the browser's storage holds only workbench.theme");
// switch the person on the page without a reload: alice's centre must be gone
await setMode("alice"); await go("/library");
await clickBubble("/Pump room/"); await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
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
const stepT = await timed(`document.querySelector('[data-testid=dv-bubble]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
const inHood = await waitFor(`!!${T("dv-hood")} && !!${T("dv-members")}`);
console.log(`TIME step into a neighbourhood (to first paint) at 800 nodes: ${stepT.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(inHood && stepT <= BUDGET.step, "stepping into a neighbourhood is within budget and shows it");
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
await waitFor(`!!${T("dv-hood")} && !${T("dv-hood-wait")}`);
console.log(`TIME step into the 500-source topic at the live shape: ${liveStep.toFixed(1)} ms (budget ${BUDGET.step} ms)`);
ok(liveStep <= BUDGET.step, "stepping into the biggest topic is within budget");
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
await clickBubble(/Pump room/); await waitFor(`!!${T("dv-hood")} && !${T("dv-hood-wait")}`);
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

// ---- 7. no noise
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
