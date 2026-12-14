// Headless-Chromium e2e for Library > Insights (rwr-ins-ui-a), driven over CDP. Run by run-insights-e2e.ps1 inside an --internal lab network with the stub in
// insights.stub.mjs (the shared fake of the real Insights and attention routes, the same one the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
// /axe/axe.min.js is axe-core. Every check prints PASS/FAIL; the exit code is 1 on any failure.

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
const keys = () => attr("[data-testid=chip]", "data-key");
const LAB_NOISE = /Cross-Origin-Opener-Policy header has been ignored/;
const problems = () => events.filter((e) => !LAB_NOISE.test(JSON.stringify(e.params)) && ((e.method === "Log.entryAdded" && ["error", "warning"].includes(e.params.entry.level))
  || e.method === "Runtime.exceptionThrown" || (e.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(e.params.type))));
// the page is idle when the strip is ready, the person is known and no source chip is still being checked
const idle = async (strip = true) => {
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=avatar]') && (${strip ? `document.querySelector('[data-testid=strip][data-ready=true]') !== null && ![...document.querySelectorAll('[data-testid=chip]')].some(c=>c.getAttribute('data-state')==='checking')` : "true"})`)) break;
  }
  await sleep(200);
};
const go = async (path = "/library") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await idle(path.startsWith("/library")); };
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.map(n=>n.target.join(' ')+' :: '+(n.any[0]?.message||n.all[0]?.message||'').slice(0,160)).slice(0,4)})),pass:r.passes.length,cc:(r.passes.find(p=>p.id==='color-contrast')||{nodes:[]}).nodes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed, ${r.cc} elements checked for contrast)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
// nothing inside main may reach past main's own edge (the inner overflow, not only the page's width)
const inner = async (label) => { await sleep(300); return ev(`(()=>{const m=document.querySelector('[data-testid=main]');const mr=m.getBoundingClientRect();const bad=[];
  if(m.scrollWidth>m.clientWidth+1)bad.push('main scrollWidth '+m.scrollWidth+' > '+m.clientWidth);
  for(const e of m.querySelectorAll('*')){const r=e.getBoundingClientRect();if(r.width===0&&r.height===0)continue;if(r.right>mr.right+0.5||r.left<mr.left-0.5)bad.push(e.tagName+'.'+String(e.className).slice(0,30)+' '+Math.round(r.left)+'..'+Math.round(r.right)+' (main '+Math.round(mr.left)+'..'+Math.round(mr.right)+')');}
  return JSON.stringify({bad:bad.slice(0,6),page:document.documentElement.scrollWidth,vw:innerWidth});})()`).then((j) => {
  const r = JSON.parse(j);
  ok(r.bad.length === 0 && r.page <= r.vw, `no overflow inside main at ${r.vw} px (${label}): ${r.bad.length ? r.bad.join("; ") : "ok"}, page ${r.page}`);
}); };
const db = () => stub("/__db");
const posts = async (needle) => (await stub("/__log")).filter((x) => x.method === "POST" && x.url.includes(needle)).length;
const waitFor = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(150); } return false; };
const shot = async (name) => { try { const { writeFileSync, existsSync } = await import("node:fs"); if (!existsSync("/shots")) return; const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(`/shots/${name}.png`, Buffer.from(r.result.data, "base64")); } catch { /* screenshots are for the artboard comparison only */ } };

const T2 = (id) => `[data-testid=${id}]`;
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const rect = (sel) => ev(`JSON.stringify((()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height}})())`).then(JSON.parse);
const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
const stor = () => ev(`JSON.stringify({ls:{...localStorage},ss:{...sessionStorage},cookie:document.cookie})`).then(JSON.parse);
const post = (p, b) => stub(p, "POST", b);
const calls = async () => (await fetch("http://stub:9000/__ins-calls")).json();
const insReady = () => waitFor(`document.querySelector('[data-testid=ins]') !== null || document.querySelector('[data-testid=ins-optin]') !== null || document.querySelector('[data-testid=ins-failed]') !== null`, 15000);
const heatReady = () => waitFor(`document.querySelector('[data-testid=ins-heat]') !== null && document.querySelectorAll('[data-testid=ins-row]').length > 0`, 15000);
const IDEA = "3f2a6c1e-0000-4000-8000-00000000000a";
const IDEA_B = "3f2a6c1e-0000-4000-8000-00000000000b";
const A_TITLE = "ALPHA-IDEA cooling and thermals";
const insUrl = "/library/insights";

await stub("/__reset", "POST"); await setMode("alice"); await scheme("light");
await post("/__ins-ideas", { person: "alice", id: IDEA, title: A_TITLE });
await post("/__ins-ideas", { person: "bob", id: IDEA_B, title: "BRAVO-IDEA gateways" });

// ---- 1. first run: the opt-in card; nothing is read until the answer
await go(insUrl); await insReady(); await sleep(400);
ok((await count(T2("ins-optin"))) === 1, "first run: the opt-in card is shown");
const optin = await text(T2("ins-optin"));
ok(/Counted:/.test(optin) && /Never kept:/.test(optin) && /How it is used:/.test(optin) && /private to you/.test(optin) && /Switch on/.test(optin) && /Keep off/.test(optin), "the card says what is counted, never kept, how it is used and that it is private, with Switch on and Keep off");
ok(!(await calls()).some((c) => /\/insights\/(interests|heatmap|days|library|drifting|warming|shifted|inlets|adjacent)/.test(c.url)), "nothing about interests, days, numbers, drifting, suggestions, shifts or inlets was read before the answer (only the tracking state and the notice)");
ok((await count(T2("tl-ranked"))) === 0, "the strip does not say 'Ranked for' while nothing is ranked");
await shot("insights-optin");
await axe("opt-in light"); await scheme("dark"); await sleep(300); await axe("opt-in dark"); await scheme("light");
await view(400); await inner("opt-in"); await view(1440);

// ---- 2. Keep off stays off, across a reload
await click(T("ins-keep-off")); await sleep(700);
ok((await count(T2("ins-off"))) === 1 && (await count(T2("ins-optin"))) === 0, "Keep off: the tab says tracking is off");
await post("/__ins-plant/alice", { topic: `idea:${IDEA}`, kind: "open", n: 10, daysAgo: 2 });
await go(insUrl); await insReady(); await sleep(500);
ok((await count(T2("ins-off"))) === 1 && (await count(T2("ins-optin"))) === 0 && (await count(T2("ins-row"))) === 0, "after a reload it is still off, not asked again, and shows no learning though rows are held");
ok(!/ALPHA-IDEA/.test(await ev("document.body.innerText")), "no interest name is on the page while off");
ok((await count(T2("tl-ranked"))) === 0, "off: no 'Ranked for' in the strip");
await shot("insights-off");
await view(400); await inner("off"); await view(1440);

// ---- 3. Switch on: the screen
for (const [t, k, n, ago] of [[`idea:${IDEA}`, "cite", 3, 2], [`idea:${IDEA}`, "minutes", 40, 1], ["scope:workstation-hardware", "open", 8, 3], ["scope:workstation-hardware", "search", 2, 3], ["scope:pcie-lanes", "open", 5, 5], ["source:s-quiet", "open", 3, 20]]) await post("/__ins-plant/alice", { topic: t, kind: k, n, daysAgo: ago });
await post("/__ins-library/alice", { documents: 7, ideas: 2, runs: 5, reading_unread: 4, favourites: 3 });
await click(T("ins-resume")); await heatReady(); await sleep(500);
ok((await count(T2("ins-row"))) === 4, "Switch on: four interests, ranked");
const names = await read("[data-testid=ins-heat-label]"), rowNames = await read("[data-testid=ins-pick] strong");
ok(names.length === 4 && names.every((n, i) => n === `${i + 1}. ${rowNames[i]}`), `the heatmap labels are '1. Name' in the same order as Your interests (${names.join(" | ")})`);
ok(rowNames[0] === A_TITLE, "the topic is named from the person's own idea, not shown as its id");
ok((await count(T2("ins-cell"))) === 32, "8 weeks x 4 topics of cells");
const geo = JSON.parse(await ev(`JSON.stringify((()=>{const g=document.querySelector('.ins-heatgrid');const c=document.querySelector('[data-testid=ins-cell]');const l=document.querySelector('[data-testid=ins-heat-label]');const cs=getComputedStyle(g);return {gap:cs.columnGap,rowGap:cs.rowGap,h:c.getBoundingClientRect().height,lab:l.getBoundingClientRect().width,cols:cs.gridTemplateColumns.split(' ').length}})())`));
ok(geo.gap === "3px" && geo.rowGap === "3px" && geo.h === 18 && geo.cols === 9, `heatmap geometry: gap ${geo.gap}, cell ${geo.h}px, ${geo.cols} columns`);
ok(/Tracking is on/.test(await text(T2("ins-line"))) && (await ev(`document.querySelector('[data-testid=ins-pause-link]')?.getAttribute('href')`)).includes("pane=user-attention-tracking"), "'Tracking is on - Pause' links to Settings > Attention");
const R1 = await ev(`(()=>{const h=document.querySelector('[data-testid=ins-tracked-btn]').getBoundingClientRect(), g=document.querySelector('[data-testid=ins-heat]').getBoundingClientRect(), l=document.querySelector('[data-testid=ins-row]').getBoundingClientRect();return h.bottom<=g.top+1 && h.bottom<=l.top+1})()`);
ok(R1, "R1: the tabs, status line and What's tracked sit above the heatmap and the list (real layout)");
await shot("insights-on");
await axe("insights light"); await scheme("dark"); await sleep(300); await shot("insights-on-dark"); await axe("insights dark"); await scheme("light");
await view(400); await inner("insights"); await shot("insights-400"); await view(1440);

// ---- 4. the twin highlight
await click(`document.querySelectorAll('[data-testid=ins-pick]')[1]`); await sleep(200);
ok(JSON.stringify(await attr("[data-testid=ins-heat-label]", "data-hl")) === '["false","true","false","false"]' && JSON.stringify(await attr("[data-testid=ins-row]", "data-dim")) === '["true","false","true","true"]', "clicking an interest highlights its heatmap row and dims the others");
await click(`document.querySelectorAll('[data-testid=ins-heat-label]')[3]`); await sleep(200);
ok(JSON.stringify(await attr("[data-testid=ins-row]", "data-hl")) === '["false","false","false","true"]', "clicking a heatmap row highlights its interest (the reverse)");
await shot("insights-highlight");
await click(`document.querySelectorAll('[data-testid=ins-heat-label]')[3]`);

// ---- 5. the time strip's range re-ranks, dims the weeks and says 'Ranked for'
await waitFor(`document.querySelector("[data-testid=tl-bars]") !== null`);
const bars = await rect(T2("tl-bars"));
const y = bars.t + bars.h / 2, x0 = bars.l + (5.5 / 7) * bars.w, x1 = bars.l + (6.5 / 7) * bars.w; // the last two days
await mouse("mouseMoved", x0, y, { buttons: 0 }); await mouse("mousePressed", x0, y); for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x0 + ((x1 - x0) * i) / 6, y); await mouse("mouseReleased", x1, y, { buttons: 0 });
await sleep(900);
ok(/^Ranked for /.test(await text(T2("ins-ranked"))), `a range says '${await text(T2("ins-ranked"))}'`);
const inRange = await count(T2("ins-row"));
ok(inRange > 0 && inRange < 4, `the interests re-rank to the range (${inRange} of 4 have attention in it)`);
ok(/in this range: [\d.]+ points?/.test(await text(T2("ins-row"))), "each row shows its in-range points");
ok((await attr("[data-testid=ins-week]", "data-out")).some((v) => v === "true"), "the heatmap weeks outside the range are dimmed");
ok((await calls()).some((c) => /\/insights\/interests\?from=\d{4}-\d{2}-\d{2}&to=/.test(c.url)), "the range went to the server (from and to)");
await shot("insights-range");
await ev(`document.querySelector('[data-testid=tl-filter-clear]')?.click()`); await sleep(700);
ok((await count(T2("ins-row"))) === 4 && /whole span/.test(await text(T2("ins-ranked"))), "clearing the range ranks the whole span again");

// ---- 6. What's tracked, don't track, pause
await click(T("ins-tracked-btn")); await sleep(300);
ok(/Not tracked:/.test(await text(T2("ins-tracked"))) && (await count(T2("ins-switch-off"))) === 1 && (await count(T2("ins-pause"))) === 1, "What's tracked: what is and is not tracked, Pause, Switch tracking off");
await view(400); await inner("what's tracked open"); await view(1440);
await click(`document.querySelectorAll('[data-testid=ins-dont-track]')[1]`); await sleep(900);
ok((await count(T2("ins-untracked"))) === 1 && (await count("[data-testid=ins-cell][data-null=true]")) === 8, "Don't track: the topic is in the don't-track list and its cells are hatched");
ok(/not tracked: nothing new is recorded/.test(await ev("document.body.innerText")), "its row says it is not tracked");
await shot("insights-untracked");
const tgClicked = await click(T("ins-track-again")); await sleep(1200);
ok(tgClicked && (await count("[data-testid=ins-cell][data-null=true]")) === 0 && (await count(T2("ins-untracked"))) === 0, "Track again (a DELETE with a JSON body, through the door) restores it");
await click(T("ins-pause")); await sleep(800);
ok(/paused/.test(await text(T2("ins-off"))) && (await count(T2("ins-row"))) === 0 && !/ALPHA-IDEA|Workstation/.test(await ev("document.body.innerText")), "Pause: the tab says paused and shows no stale learning");
await shot("insights-paused");
await click(T("ins-resume")); await heatReady();
ok((await count(T2("ins-row"))) === 4, "Resume: the interests are back");

// ---- 7. a failed read is the R4 card
await post("/__fail", { what: "interests" });
await go(insUrl); await sleep(1200);
ok((await count(T2("ins-read-failed"))) === 1, "a failed read shows the R4 card");
const card = await text(T2("ins-read-failed"));
ok(/What happened:/.test(card) && /Can you fix it\?/.test(card) && /Retry/.test(card) && /Show details/.test(card) && !/relation|database says/.test(card), "it says what happened, whether it can be fixed, Retry and Show details, with none of the server's text");
await axe("failure card");
await click(`[...document.querySelectorAll('[data-testid=ins-read-failed] button')].find(b=>/Show details/.test(b.textContent))`); await sleep(300);
ok(/the server answered with status 500/.test(await text(T2("ins-read-failed"))) && !/relation|database says/.test(await text(T2("ins-read-failed"))), "Show details gives only an allow-listed line");
await shot("insights-failed");
await post("/__fail", { what: null });
await click(`[...document.querySelectorAll('[data-testid=ins-read-failed] button')].find(b=>/Retry/.test(b.textContent))`); await heatReady();
ok((await count(T2("ins-row"))) === 4, "Retry reads again and the interests appear");

// ---- 8. the library in numbers
await click(T("ins-tab-lib")); await sleep(700);
ok((await text(T2("n-documents"))) === "7" && (await text(T2("n-unread"))) === "4" && (await text(T2("n-sources"))) === "120", "The library in numbers: the person's own counts and the shared totals");
ok((await count(T2("tl-ranked"))) === 0, "the numbers tab: no 'Ranked for' in the strip");
await shot("insights-numbers"); await axe("numbers");
await click(T("ins-tab-you"));


// ---- 8b. part B (rwr-ins-ui-b): Drifting away, Next to your interests, What shifted, Inlets vs interests, Edges warming up, Make a radio
const DOC = "d0c00000-0000-4000-8000-00000000000a", RUN = "a0a00000-0000-4000-8000-00000000000a", SRC1 = "b3000000-0000-4000-8000-000000000001", SRC2 = "b3000000-0000-4000-8000-000000000002";
const IDEA2 = "3f2a6c1e-0000-4000-8000-0000000000c1";
await post("/__ins-ideas", { person: "alice", id: IDEA2, title: "ALPHA-IDEA second wind" });
const SRC3 = "b3000000-0000-4000-8000-000000000003", SRC4 = "b3000000-0000-4000-8000-000000000004";
for (const [t, k, n, ago] of [[`doc:${DOC}`, "open", 6, 40], [`doc:${DOC}`, "cite", 1, 12], [`run:${RUN}`, "research", 5, 38], [`run:${RUN}`, "discuss", 1, 3], [`idea:${IDEA2}`, "open", 8, 40], [`idea:${IDEA2}`, "open", 1, 6]]) await post("/__ins-plant/alice", { topic: t, kind: k, n, daysAgo: ago });
await post("/__ins-place/alice", { topic: `doc:${DOC}`, place: { kind: "doc", id: DOC } });
await post("/__ins-place/alice", { topic: `run:${RUN}`, place: { kind: "run", id: RUN } });
await post("/__ins-place/alice", { topic: `idea:${IDEA2}`, place: { kind: "idea", id: IDEA2 } });
await post("/__ins-newsince/alice", { topic: `doc:${DOC}`, v: { available: true, reason: null, new_sources: 3, new_claims: 2, contested_claims: 1, merged_claims: 0, updated_sources: null, updated_sources_reason: "not_recorded" } });
const pairOf = (over) => ({ a: { topic: `idea:${IDEA}`, kind: "idea", rank: 1 }, b: { topic: `source:${SRC2}`, kind: "source", rank: 3 }, new_sources: 3, prior_sources: 1, opened_by_you: 2, saved_by_you: 0, source_ids: [SRC3, SRC4, SRC1], ...over });
await post("/__ins-warming/alice", { pair: pairOf({}) });
await post("/__ins-warming/alice", { pair: pairOf({ a: { topic: `doc:${DOC}`, kind: "doc", rank: 2 }, b: { topic: `source:${SRC1}`, kind: "source", rank: 4 }, new_sources: 2, source_ids: [SRC4] }) });
await post("/__ins-adjacent/alice", { row: { topic: `source:${SRC1}`, place: { kind: "source", id: SRC1 }, interests: [`idea:${IDEA}`, `doc:${DOC}`], shared_claims: 3 } });
await post("/__ins-shifted/alice", { topic: { rank: 1, topic: `idea:${IDEA}`, kind: "idea", overturned_claims: 3, updated_sources: 1, removed_sources: 0, flagged_by_you: 0, below_the_bar: 0, total: 4 } });
await post("/__ins-inlets/alice", { inlets: [{ kind: "vault", connected_at: "2026-10-01T09:00:00.000Z", items: 62, opened: 0, rarely_opened: true, reason: null }, { kind: "gmail", connected_at: "2026-10-01T09:00:00.000Z", items: null, opened: null, rarely_opened: null, reason: "not_countable" }],
  interests: [{ rank: 1, topic: `idea:${IDEA}`, kind: "idea", fed_by: [], reason: null }, { rank: 2, topic: `doc:${DOC}`, kind: "doc", fed_by: ["vault"], reason: null }] });
await go(insUrl); await heatReady(); await waitFor(`document.querySelectorAll('[data-testid=ins-drift-row]').length > 0 && document.querySelector('[data-testid=ins-pair]') !== null`, 15000); await sleep(800);
ok((await count(T2("ins-drift-row"))) >= 2, `Drifting away lists the falling topics (${await count(T2("ins-drift-row"))})`);
const dr = await text(T2("ins-drift"));
ok(/Where you left off:/.test(dr) && /New since:/.test(dr) && /Compared with before:/.test(dr) && /3 new sources · 2 new claims · 1 claim contested/.test(dr), "each drifting row says where you left off, what is new since, and the comparison");
const hrefs = await attr("[data-testid=ins-resume-link]", "href");
ok(hrefs.includes(`/documents/d/${DOC}`) && hrefs.includes(`/research?run=${RUN}`) && hrefs.includes(`/ideas?idea=${IDEA2}`), `Resume where I left off links to the last document, run and idea (${hrefs.join(", ")})`);
ok((await attr("[data-testid=ins-drift-discover]", "href")).every((h) => h.startsWith("/library?topic=")) && (await attr("[data-testid=ins-drift-research]", "href")).includes(`/research/start?document=${DOC}`), "See what's new opens the topic in Discover; Research what changed opens Start research with the document");
ok((await count(T2("ins-next-row"))) === 1 && /SRC-SHARED Source 1/.test(await text(T2("ins-next"))), "Next to your interests: the source, named from the library");
ok(/0 of 62 items opened in 8 weeks/.test(await text(T2("ins-inlets"))) && /1 of your top interests has no inlet feeding it/.test(await text(T2("ins-inlets"))) && (await ev(`document.querySelector('[data-testid=ins-inlets-link]').getAttribute('href')`)) === "/imports", "Your inlets vs your interests: the figures and the link to Imports");
ok(/3 claims overturned, 1 source has a newer version/.test(await text(T2("ins-shifted"))) && (await ev(`document.querySelector('[data-testid=ins-shifted-link]').getAttribute('href')`)) === "/removals", "What shifted: the counts and the link to What's shifting");
const radios = await attr("[data-testid=ins-radio]", "href");
ok(radios.length >= 4 && radios.every((h) => /^\/podcasts\?studio=radio&topic=[^&]+$/.test(h) && !/ALPHA|cooling|document/i.test(h)), `Make a radio on each interest carries only the topic reference (${radios.length} rows)`);
ok(/Turn suggestions off in/.test(await text(T2("ins-suggest-line"))), "the line 'Turn suggestions off in Settings > Library' is there");
ok((await rect(T2("ins-tracked-btn"))).b <= (await rect(T2("ins-drift"))).t + 1 && (await rect(T2("ins-tracked-btn"))).b <= (await rect(T2("ins-warming"))).t, "R1: the head sits above the cards (real layout)");
await shot("insights-b"); await axe("insights part B light"); await scheme("dark"); await sleep(300); await shot("insights-b-dark"); await axe("insights part B dark"); await scheme("light");
await view(400); await inner("insights part B"); await shot("insights-b-400"); await view(1440);
// the buttons go where they say
await click(`document.querySelector('[data-testid=ins-radio]')`); await sleep(500);
ok(/^\/podcasts\?studio=radio&topic=/.test(await ev("location.pathname+location.search")), "Make a radio opens Podcasts (Studio's radio when built; Listen until then)");
await go(insUrl); await heatReady(); await waitFor(`document.querySelectorAll('[data-testid=ins-drift-row]').length > 0`, 15000);
await click(`[...document.querySelectorAll('[data-testid=ins-resume-link]')].find(a=>a.getAttribute('href').startsWith('/ideas'))`); await sleep(600);
ok((await ev("location.pathname+location.search")) === `/ideas?idea=${IDEA2}`, "Resume where I left off opens the idea it names");
await go(insUrl); await heatReady(); await waitFor(`document.querySelector('[data-testid=ins-pair]') !== null`, 15000); await sleep(600);
// Edges warming up: each action
const savedBefore = (await stub("/__saved")).length;
await click(`document.querySelectorAll('[data-testid=ins-pair-idea]')[0]`); await sleep(900);
const made = await stub("/__ins-ideas-made");
ok(made.length === 1 && made[0].person === "alice" && /ALPHA-IDEA cooling and thermals and SRC-SHARED Source 2/.test(made[0].summary) && /An idea was started/.test(await text(T2("ins-pair-note"))), "Start an idea captures a private idea and says so");
ok((await count(T2("ins-pair-note"))) === 1, "only that pair carries the note (per-target)");
await click(`document.querySelectorAll('[data-testid=ins-pair-save]')[0]`); await sleep(1200);
const savedRows = await stub("/__saved");
ok(savedRows.length - savedBefore === 3 && savedRows.slice(-3).every((r) => r.kind === "reading" && r.item_kind === "source"), "Save for reading puts the 3 connecting sources on the reading list");
ok((await attr("[data-testid=ins-pair-research]", "href")).includes(`/research/start?source=${SRC2}`) && (await attr("[data-testid=ins-pair-research]", "href")).includes(`/research/start?document=${DOC}`), "Research it opens Start research with the pair's source or document");
await shot("insights-b-actions");
// a failed read is its own R4 card
await post("/__fail", { what: "warming" });
await go(insUrl); await waitFor(`document.querySelector('[data-testid=ins-warming-failed]') !== null`, 15000);
const wf = await text(T2("ins-warming-failed"));
ok(/What happened:/.test(wf) && /Retry/.test(wf) && /Show details/.test(wf) && !/relation|database says/.test(wf), "a failed Edges read is the R4 card");
await axe("part B failure card");
await post("/__fail", { what: null });
await click(`[...document.querySelectorAll('[data-testid=ins-warming-failed] button')].find(b=>/Retry/.test(b.textContent))`); await waitFor(`document.querySelector('[data-testid=ins-pair]') !== null`, 8000);
ok((await count(T2("ins-pair"))) === 2, "Retry reads again and the pairs appear");
// suggestions off (Settings > Library): both cards go, entirely, and are not read
// rwr-suggest-key: the person turns it off in Settings > Library itself (the real switch, the real write), then opens Insights; nothing is planted
const SKT = `[data-testid="setting-library.show_suggestions"]`;
await go("/settings?pane=user-library&row=library.show_suggestions&from=library");
ok(await waitFor(`document.querySelector('${SKT} [data-testid=control]')?.checked === true`, 15000), "Settings > Library shows Show suggestions on (the default)");
await click(`document.querySelector('${SKT} [data-testid=control]')`);
ok(await waitFor(`document.querySelector('[data-testid="saved-library.show_suggestions"]')?.textContent === 'Saved'`, 8000), "flipping it saves");
await go("/settings?pane=user-library");
ok(await waitFor(`document.querySelector('${SKT} [data-testid=control]')?.checked === false`, 15000), "a reload of Settings shows it still off");
const callsBefore = (await calls()).length;
await go(insUrl); await heatReady(); await waitFor(`/Suggestions are off/.test(document.querySelector('[data-testid=ins-suggest-line]')?.textContent ?? '')`, 15000); await sleep(600);
const bodyOff = await ev("document.body.innerText");
ok(!/Edges warming up|Next to your interests|not explored yet/.test(bodyOff) && (await count(T2("ins-warming"))) === 0 && (await count(T2("ins-next"))) === 0, "suggestions off: Next to your interests and Edges warming up are gone entirely");
ok(!(await calls()).slice(callsBefore).some((c) => /\/insights\/(warming|adjacent)/.test(c.url)), "suggestions off: neither is even read");
ok((await count(T2("ins-drift"))) === 1 && (await count(T2("ins-shifted"))) === 1, "the rest of the screen stays");
await shot("insights-b-suggestions-off"); await view(400); await inner("suggestions off"); await view(1440);
await post("/__plant/alice/library.show_suggestions", { value: true });
// attention paused: the inlets card is replaced by the muted line and a Settings link, and none of the cards is read
await post("/__ins-state/alice", { state: "paused" });
const callsPaused = (await calls()).length;
await go(insUrl); await waitFor(`document.querySelector('[data-testid=ins-inlets-off]') !== null`, 15000); await sleep(500);
ok((await count(T2("ins-inlets"))) === 0 && /not compared with your interests while tracking is paused/.test(await text(T2("ins-inlets-off"))) && (await ev(`document.querySelector('[data-testid=ins-inlets-off] a').getAttribute('href')`)).includes("pane=user-attention-tracking"), "attention paused: the inlets card is replaced by the muted line and a Settings link");
ok(!(await calls()).slice(callsPaused).some((c) => /\/insights\/(drifting|warming|shifted|inlets|adjacent)/.test(c.url)) && !/ALPHA-IDEA/.test(await ev("document.body.innerText")), "paused: no card is read and nothing of the interests is shown");
await shot("insights-b-paused");
await post("/__ins-state/alice", { state: "on" });
await go(insUrl); await heatReady();

// ---- 9. two identities
await post("/__ins-state/bob", { state: "on" });
await post("/__ins-plant/bob", { topic: `idea:${IDEA_B}`, kind: "open", n: 4, daysAgo: 1 });
await post("/__ins-library/bob", { documents: 99 });
await click(T("ins-tracked-btn")); await sleep(200);
const avatarA = await text(T2("avatar"));
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent !== ${JSON.stringify(avatarA)}`, 45000), "bob arrives on the page without a reload");
await sleep(1500);
const bodyB = await ev("document.body.innerText");
ok(!/ALPHA-IDEA|Workstation hardware|Pcie lanes/.test(bodyB), "none of alice's interests or names are on bob's page");
ok((await count(T2("ins-tracked"))) === 0, "alice's open What's tracked panel is gone");
ok(/BRAVO-IDEA/.test(bodyB) && (await count(T2("ins-row"))) === 1, "bob sees only his own interest");
ok((await count(T2("ins-pair"))) === 0 && (await count(T2("ins-pair-note"))) === 0 && (await count(T2("ins-next-row"))) === 0 && (await count(T2("ins-shifted-list"))) === 0 && !/SRC-SHARED|Drifting/.test(bodyB.replace(/Drifting away/g, "")), "none of alice's pairs, notes, suggestions or shifts are on bob's page");
await click(T("ins-tab-lib")); await sleep(600);
ok((await text(T2("n-documents"))) === "99", "bob's numbers are bob's");
await go(insUrl); await insReady(); await sleep(600);
ok(!/ALPHA-IDEA|Workstation hardware/.test(await ev("document.body.innerText")), "after a reload bob still sees nothing of alice's");
await setMode("alice");
await sleep(500);

// ---- 10. storage, title, select-like, console
const st = await stor();
ok(Object.keys(st.ls).every((k) => k === "workbench.theme") && Object.keys(st.ss).length === 0 && st.cookie === "", `storage holds only workbench.theme (${Object.keys(st.ls).join(",") || "nothing"})`);
ok(!/ALPHA|BRAVO|Workstation/.test(await ev("document.title")), "no private title in the page title");
ok((await count("select, datalist")) === 0, "no <select> or <datalist> on the screen");
ok(problems().length === 0, "no console error, warning or exception" + (problems().length ? " " + JSON.stringify(problems().slice(0, 3)) : ""));
console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
