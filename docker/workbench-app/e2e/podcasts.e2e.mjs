// Headless-Chromium e2e for the Podcasts screen (rwr-podcasts, rwr-pod-listen: the Listen view), driven over CDP. Run by run-podcasts-e2e.ps1 inside an --internal
// lab network with the stub in podcasts.stub.mjs. Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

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
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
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
const read = (sel) => ev(`JSON.stringify([...document.querySelectorAll(${JSON.stringify(sel)})].map(e=>e.textContent.trim()))`).then(JSON.parse);
const waitFor = async (expr, ms = 8000) => { for (let i = 0; i < ms / 150; i++) { if (await ev(expr)) return true; await sleep(150); } return false; };
const go = async (path) => {
  events.length = 0;
  await send("Page.navigate", { url: origin + path });
  for (let i = 0; i < 80; i++) {
    await sleep(150);
    if (await ev(`!!document.querySelector('[data-testid=rail]') && !!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=podcasts]') && !document.querySelector('[data-testid=podcasts-loading],[data-testid=podcasts-waiting]')`)) break;
  }
  await sleep(250);
};
const click = (sel) => ev(`document.querySelector(${JSON.stringify(sel)}).click()`);
// a trusted click (a real mouse event): playing audio needs a user gesture
async function realClick(sel) {
  const r = JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`));
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 });
}
const clickText = (sel, text) => ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
const tab = async (k) => { await click(`[data-testid=tab-${k}]`); await sleep(250); };
const ids = await stub("/__ids");
const state = () => stub("/__state");


const setText = (sel, value) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
const pickRadio = (name, labelText) => ev(`[...document.querySelectorAll('input[name=${name}]')].find(i=>i.parentElement.textContent.trim()===${JSON.stringify(labelText)}).click()`);
const settle = async () => { for (let i = 0; i < 50; i++) { if (await ev(`!document.querySelector('[data-testid=podcasts-loading]') && /\\d/.test(document.querySelector('[data-testid=tab-all]')?.textContent||'')`)) break; await sleep(150); } await sleep(200); };
const titles = () => read("[data-testid=episode] .pc-title");
const ARTIFACT = `${origin}/workbench/contract/podcasts`;
// what the browser itself got back for a request made from the page (the same door, the same cookie-less same-origin call)
const browserFetch = (method, path, headers = {}) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},headers:${JSON.stringify(headers)},cache:'no-store'}).then(async r=>JSON.stringify({status:r.status,type:r.headers.get('content-type'),cache:r.headers.get('cache-control'),range:r.headers.get('content-range'),len:(await r.arrayBuffer()).byteLength,text:null}))`).then(JSON.parse);
const browserJson = (method, path) => ev(`fetch(${JSON.stringify(path)},{method:${JSON.stringify(method)},cache:'no-store'}).then(async r=>JSON.stringify({status:r.status,body:await r.text()}))`).then(JSON.parse);
// anything wider than the screen inside main
async function overflow(label) {
  const o = JSON.parse(await ev(`(()=>{const m=document.querySelector('main');const mr=m.getBoundingClientRect();const bad=[];
    for(const e of m.querySelectorAll('*')){const b=e.getBoundingClientRect();if(b.width===0&&b.height===0)continue;
      if(b.right>mr.right+1&&getComputedStyle(e).position!=='fixed')bad.push((e.getAttribute('data-testid')||e.className||e.tagName)+':'+Math.round(b.right-mr.right));
      else if(e.scrollWidth>e.clientWidth+1&&e.clientWidth>0&&e.tagName!=='INPUT'&&e.tagName!=='TEXTAREA'&&e.tagName!=='AUDIO')bad.push('inner:'+(e.getAttribute('data-testid')||e.className||e.tagName)+':'+(e.scrollWidth-e.clientWidth));}
    return JSON.stringify({main:m.scrollWidth-m.clientWidth,doc:document.documentElement.scrollWidth-document.documentElement.clientWidth,bad:bad.slice(0,6)})})()`));
  ok(o.main <= 0 && o.doc <= 0 && o.bad.length === 0, `${label}: nothing overflows inside main at ${await ev("innerWidth")} px ${JSON.stringify(o)}`);
}

// ---- 1. alice: the three tabs, only what she may see, no console problems, the door
await scheme("light"); await setMode("alice"); await go("/podcasts"); await settle();
await tab("all");
ok((await ev(`document.querySelector('h1')?.textContent`)) === "Podcasts" && (await ev(`document.title`)) === "Podcasts - Research workbench", "the screen opens with its heading and a title that names no episode");
const allT = (await titles()).sort();
ok(allT.length === 4 && allT.every((n) => /^ALPHA|^BRAVO shared$/.test(n)) && !allT.includes("BRAVO private"), `All lists alice's three and bob's one shared: ${JSON.stringify(allT).slice(0, 200)}`);
const tabsTxt = await read("[data-testid=tabs] [role=tab]");
ok(JSON.stringify(tabsTxt) === JSON.stringify(["All 10", "Radios 0", "Episodes 4", "In progress 2", "Failed 4", "Pinned 3"]), `the six tabs in order with a count each: ${JSON.stringify(tabsTxt)}`);
const lbls = await read("[data-testid=episode] [data-testid=owner-label]");
ok(JSON.stringify(lbls.slice().sort()) === JSON.stringify(["Mine", "Mine", "Mine, shared", "Shared"]), `Mine / Shared is a label on each row: ${JSON.stringify(lbls)}`);
await tab("episodes");
ok((await titles()).length === 4 && (await read("[data-testid=making-row]")).length === 0, "Episodes lists only episodes");
await tab("radios");
ok(/no radios yet/i.test(await ev(`document.querySelector('[data-testid=eps-empty]')?.textContent||''`)) && (await titles()).length === 0, "Radios is a plain empty state");
await tab("progress");
ok(JSON.stringify((await read("[data-testid=making-row] .pc-title")).sort()) === JSON.stringify(["ALPHA recording", "ALPHA waiting"]), "In progress lists alice's two requests being made");
const rec = JSON.parse(await ev(`(()=>{const r=[...document.querySelectorAll('[data-testid=making-row]')].find(r=>r.textContent.includes('ALPHA recording'));return JSON.stringify({stage:r.querySelector('[data-testid=making-stage]')?.textContent,pct:r.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'),eta:r.querySelector('[data-testid=making-eta]')?.textContent,kind:r.querySelector('[data-testid=making-kind]')?.textContent})})()`));
ok(rec.stage === "Recording voices - step 2 of 3" && rec.pct === "50" && rec.eta === "Ready in about 7 min" && rec.kind === "New episode for 'ALPHA plan'", `an in-progress row shows stage, bar and 'ready in about N min' from the API: ${JSON.stringify(rec)}`);
await tab("pinned");
ok((await read("[data-testid=pin-row] [data-testid=pin-play]")).length === 3 && /ALPHA-PIN-NOTE/.test(await ev(`document.body.innerText`)) && !/BRAVO-PIN-NOTE/.test(await ev(`document.documentElement.outerHTML`)), "Pinned lists alice's own three pins with her note, and none of bob's");
await tab("all");
ok((await ev(`[...document.querySelectorAll('[data-testid=episode]')].find(r=>r.textContent.includes('ALPHA private one')).querySelector('[data-testid=pin-count]')?.textContent.trim()`)).startsWith("2"), "an episode with two pins wears the pin icon and a count of 2");
ok(!(await ev(`!![...document.querySelectorAll('[data-testid=episode]')].find(r=>r.textContent.includes('ALPHA shared two')).querySelector('[data-testid=pin-count]')`)), "bob's pin on alice's shared episode is no pin count for alice");
ok(!/BRAVO private|BRAVO broke|BRAVO Bob|u-bob/.test(await ev(`document.documentElement.outerHTML`)), "bob's unshared episode, his failed request and his team are nowhere in the page (any tab, count or search)");
await setText("[data-testid=search]", "private");
await sleep(150);
ok(JSON.stringify(await titles()) === JSON.stringify(["ALPHA private one"]), "searching 'private' finds alice's, never bob's unshared episode");
await setText("[data-testid=search]", "");
ok((await ev(`document.querySelector('[data-testid=live-empty]')?.textContent`)).startsWith("No live discussions"), "Live now is present and empty");
ok(JSON.stringify((await read("[data-testid=making-row] .pc-title")).sort()) === JSON.stringify(["ALPHA recording", "ALPHA waiting"]) && JSON.stringify((await read("[data-testid=failed-row] .pc-title")).sort()) === JSON.stringify(["ALPHA broke", "ALPHA gone broke", "ALPHA sections broke", "ALPHA team broke"]), "In progress and Failed hold alice's own requests");
ok(problems().length === 0, `no console errors/warnings/exceptions (${problems().length})` + JSON.stringify(problems().map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));
const rq1 = reqs().filter((r) => /\/workbench\//.test(r.url));
const TAB_PUT = /^\/workbench\/settings\/ui\.podcasts_tab$/;
ok(rq1.every((r) => r.url.startsWith(origin + "/") && (r.method === "GET" || (r.method === "PUT" && TAB_PUT.test(new URL(r.url).pathname)))), `opening the screen and choosing tabs made only same-origin GET reads and the tab write (${rq1.length})`);
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "there is no select or datalist on the screen");
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Podcasts`); }
await scheme("light");

// ---- 1b. rwr-pod-failed: the R4 card of each failed row
const card = (id) => ev(`(()=>{const r=document.querySelector('[data-testid=failed-row][data-id="${id}"]');return JSON.stringify({what:r.querySelector('[data-testid=fc-what]')?.textContent,fix:r.querySelector('[data-testid=fc-fixable]')?.textContent,links:[...r.querySelectorAll('[data-testid=fc-fixes] a')].map(a=>[a.textContent,a.getAttribute('href')]),next:r.querySelector('[data-testid=fc-next]')?.textContent??null,after:r.querySelector('[data-testid=fc-after]')?.textContent??null,buttons:[...r.querySelectorAll('button')].map(b=>b.textContent.trim())})})()`).then(JSON.parse);
const cs = await card(ids.reqF), ct = await card(ids.reqT), cn = await card(ids.reqS), cg = await card(ids.reqG);
ok(/Can you fix it\? No/.test(cg.fix) && cg.links.length === 0 && /^What happens next: Retry would fail the same way/.test(cg.next) && JSON.stringify(cg.buttons) === JSON.stringify(["Show details"]) && !/foreign-team-id/.test(await ev(`document.documentElement.outerHTML`)), `a request whose team is not the requester's: No, What happens next, no fix link and NO Retry: ${JSON.stringify(cg)}`);
ok(/^What happened: /.test(cs.what) && /Can you fix it\? No/.test(cs.fix) && cs.links.length === 0 && /^What happens next: Nothing is retried on its own yet/.test(cs.next) && JSON.stringify(cs.buttons) === JSON.stringify(["Retry", "Show details"]), `a server failure: what happened, 'No', What happens next, Retry and Show details, no fix link: ${JSON.stringify(cs)}`);
ok(/Can you fix it\? Yes/.test(ct.fix) && JSON.stringify(ct.links) === JSON.stringify([["Check the team in Cast and voices", `/cast?pane=teams&row=${ids.teamA}&from=podcasts`]]) && ct.next === null && ct.buttons.includes("Retry"), `a team failure: Yes, the fix link to Cast and voices, Retry, no 'What happens next': ${JSON.stringify(ct.links)}`);
ok(/Can you fix it\? Yes/.test(cn.fix) && JSON.stringify(cn.links) === JSON.stringify([["Choose fewer sections", "/podcasts?make=1"]]) && cn.next === null, `a sections failure: Yes, the fix link opens the Make dialog: ${JSON.stringify(cn.links)}`);
ok(!/ALPHA-ERR-MARK|\/srv\/app\.py|sk-lab-123/.test(await ev(`document.documentElement.outerHTML`)), "the planted error text, a path and a key are nowhere in the page before Show details");
await click(`${"[data-testid=failed-row]"}[data-id="${ids.reqF}"] .fc-more`);
await sleep(200);
const det = await ev(`document.querySelector('[data-testid=failed-row][data-id="${ids.reqF}"] [data-testid=fc-details]')?.textContent`);
ok(/step 2 of 3 {2}recording/.test(det) && /1 line was left out/.test(det) && !/ALPHA-ERR-MARK|\/srv\/app\.py|sk-lab-123/.test(await ev(`document.documentElement.outerHTML`)), `Show details: the step it stopped at, the server's line counted as left out, none of its text: ${JSON.stringify(det)}`);
for (const sch of ["light", "dark"]) { await scheme(sch); await axe(`${sch} Podcasts with the failed cards and a detail open`); }
await scheme("light");
// the fix links
await click(`[data-testid=failed-row][data-id="${ids.reqS}"] [data-testid=fc-fixes] a`);
ok(await waitFor(`!!document.querySelector('[data-testid=make-dialog]')`), "the sections fix link opens the Make dialog on this screen");
await click("[data-testid=make-cancel]");
await click(`[data-testid=failed-row][data-id="${ids.reqT}"] [data-testid=fc-fixes] a`);
ok(await waitFor(`location.pathname==='/cast' && /Cast and voices/.test(document.querySelector('h1')?.textContent||'') && !!document.querySelector('[data-testid=arrival-banner]')`), "the team fix link opens Cast and voices on Teams, with the 'Opened from Podcasts' banner and the Teams tab marked");
await go("/podcasts"); await settle();
// the screenshot of the Failed section (light and dark) for the artboard comparison
const SHOTS = process.env.SHOTS_DIR;
if (SHOTS) {
  const clipOf = async (sel) => JSON.parse(await ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.scrollIntoView({block:'start'});const b=e.getBoundingClientRect();return JSON.stringify({x:Math.max(0,b.x-8),y:Math.max(0,b.y-8),width:b.width+16,height:Math.min(b.height+16,1400),scale:1})})()`));
  const fsw = await import("node:fs");
  for (const [state, tabKey] of [["listen-default", "all"], ["failed-episodes", "failed"]]) {
    await tab(tabKey); await sleep(300);
    const clip = await clipOf("[data-testid=podcasts]");
    for (const sch of ["light", "dark"]) {
      await scheme(sch); await sleep(250);
      const shot = await send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
      fsw.writeFileSync(`${SHOTS}/podcasts-${state}-${sch}.png`, Buffer.from(shot.result.data, "base64"));
    }
  }
  await scheme("light"); await tab("all");
}

// ---- 1c. the chosen tab is kept on the server: it survives a reload and a second browser (nothing in the browser holds it)
await tab("failed");
await sleep(700);
const kept1 = (await stub("/__state")).settings;
ok(Object.keys(kept1).join() === "u-alice|ui.podcasts_tab" && kept1["u-alice|ui.podcasts_tab"].value === "failed" && kept1["u-alice|ui.podcasts_tab"].version >= 1, `choosing Failed wrote ui.podcasts_tab to the account, for alice only: ${JSON.stringify(kept1)}`);
await go("/podcasts"); await settle();
ok(await waitFor(`document.querySelector('[data-testid=tab-failed]')?.getAttribute('aria-selected')==='true'`), "after a reload the Failed tab is open");
await send("Storage.clearDataForOrigin", { origin, storageTypes: "all" }); await send("Network.clearBrowserCookies");
const second = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json(); // a second browser tab with no shared page state
await go("/podcasts"); await settle();
ok(await waitFor(`document.querySelector('[data-testid=tab-failed]')?.getAttribute('aria-selected')==='true'`), "with the browser's own storage cleared, the Failed tab is still the one open (kept on the server, not in the browser)");
await fetch(`http://${CH}:9222/json/close/${second.id}`);
await tab("all");
// R1: every always-present control, the player and the status cards come before the timeline in the DOM
const order = JSON.parse(await ev(`(()=>{const tl=document.querySelector('[data-testid=timeline]');const r={};for(const id of ['tabs','search','open-studio','listen-studio','live-now','being-made','failed','status-cards','side-panel']){const e=document.querySelector('[data-testid='+id+']');r[id]=!!e&&!!(e.compareDocumentPosition(tl)&Node.DOCUMENT_POSITION_FOLLOWING)}return JSON.stringify(r)})()`));
ok(Object.values(order).every(Boolean), `R1: the controls and the three status cards are above the timeline in the DOM: ${JSON.stringify(order)}`);
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=side-panel]')).order`)) === "2" && (await ev(`document.querySelector('[data-testid=side-panel]').getBoundingClientRect().left > document.querySelector('[data-testid=timeline]').getBoundingClientRect().left`)), "on a wide screen the side panel sits beside the timeline (to its right)");

// ---- 2. the player: plays through the audio route, HTTP 206 observed, a seek is a new range
events.length = 0;
await ev(`[...document.querySelectorAll('[data-testid=episode]')].find(r=>r.querySelector('.pc-title').textContent==='ALPHA private one').querySelector('[data-testid=play]').scrollIntoView({block:'center'})`);
await ev(`(()=>{const r=[...document.querySelectorAll('[data-testid=episode]')].find(r=>r.querySelector('.pc-title').textContent==='ALPHA private one');r.querySelector('[data-testid=play]').setAttribute('data-e2e','play');})()`);
await realClick("[data-e2e=play]");
ok(await waitFor(`!!document.querySelector('audio[data-testid=audio]')`), "Play opens the player with an audio element");
ok(await waitFor(`document.querySelector('audio').readyState>=1 && document.querySelector('audio').duration>299`, 10000), "the browser loads the audio's metadata through the audio route (a 300 s file)");
const aurl = await ev(`document.querySelector('audio').getAttribute('src')`);
ok(aurl === `/workbench/contract/podcasts/${ids.epA1}/audio`, `the audio element asks for the episode's audio route and nothing else: ${aurl}`);
await ev(`document.querySelector('audio').currentTime = 250`);
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 250) < 1.5 && !document.querySelector('audio').seeking`, 15000), "seeking to 250 s (far past what was loaded) lands there");
await sleep(500);
const lower = (h) => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
const got = events.filter((e) => e.method === "Network.responseReceived" && /\/audio$/.test(e.params.response.url)).map((e) => ({ s: e.params.response.status, h: lower(e.params.response.headers) }));
ok(got.length > 0 && got.every((g) => g.s === 206) && got.some((g) => /^bytes \d+-\d+\/\d+$/.test(g.h["content-range"] ?? "")), `the browser got HTTP 206 with a Content-Range for every audio request (${got.map((g) => g.s + " " + g.h["content-range"]).join("; ")})`);
ok(got.every((g) => (g.h["cache-control"] ?? "") === "private, no-store"), "the audio is never cached (private, no-store)");
const au = (await stub("/__log")).filter((x) => /\/audio$/.test(x.url));
const starts = au.map((x) => Number((/bytes=(\d+)-/.exec(x.range ?? "") ?? [])[1] ?? -1));
ok(au.every((x) => x.keyOk && x.who === "alice") && starts.some((s) => s === 0) && starts.some((s) => s > 0), `the stub saw a range from the start and, after the seek, a range past it: ${JSON.stringify(au.map((x) => x.range))}`);
ok(await ev(`!!document.querySelector('[data-testid=player]').compareDocumentPosition(document.querySelector('[data-testid=timeline]'))&&!!(document.querySelector('[data-testid=player]').compareDocumentPosition(document.querySelector('[data-testid=timeline]'))&Node.DOCUMENT_POSITION_FOLLOWING)&&!!(document.querySelector('[data-testid=player]').compareDocumentPosition(document.querySelector('[data-testid=status-cards]'))&Node.DOCUMENT_POSITION_FOLLOWING)`), "the player is above the status cards and the timeline");
await ev(`document.querySelector('audio').pause()`);
// another person's unshared episode: the same 404 as a missing one, no bytes
const other = await browserJson("GET", `/workbench/contract/podcasts/${ids.epB1}/audio`);
const missing = await browserJson("GET", `/workbench/contract/podcasts/e7000000-0000-4000-8000-0000000000ff/audio`);
const junk = await browserJson("GET", `/workbench/contract/podcasts/not-an-id/audio`);
ok(other.status === 404 && JSON.stringify(other) === JSON.stringify(missing) && JSON.stringify(junk) === JSON.stringify(missing) && other.body === '{"error":"no such episode"}', `another person's unshared episode is the one 404 on the audio path, the same as a missing and a malformed id: ${JSON.stringify(other)}`);
ok((await browserFetch("GET", `/workbench/contract/podcasts/${ids.epB2}/audio`, { range: "bytes=0-9" })).status === 206, "a shared episode of bob's plays for alice (206)");

// ---- 2b. rwr-pod-player: the mini player, playback across screens, Podcasts > Now playing (transcript, Follow, seek, chapters, Drawn from, strip)
const q1 = (sel, expr) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return e?(${expr}):null})()`);
ok(await ev(`!document.querySelector('[data-testid=mini-player-slot]').hidden && document.querySelector('[data-testid=mp-title]').textContent.includes('ALPHA private one')`), "the mini player is in the top bar with the episode's title");
ok(/ \/ 5:00$/.test(await ev(`document.querySelector('[data-testid=mp-time]').textContent`)), "it shows elapsed / total (the browser's own length of the 300 s file)");
ok(await ev(`!!document.querySelector('[data-testid=mp-bar][role=progressbar]')`) && (await ev(`document.querySelectorAll('audio').length`)) === 1 && (await ev(`!document.querySelector('audio').closest('main')`)), "a hairline for how far it has played; ONE audio element, outside main (above the router)");
await realClick("[data-testid=mp-toggle]");
ok(await waitFor(`!document.querySelector('audio').paused && document.querySelector('[data-testid=mp-toggle]').getAttribute('aria-label')==='Pause'`), "the mini player's button resumes the episode (and then says Pause)");
await ev(`window.__aud = document.querySelector('audio'); window.__t0 = __aud.currentTime; 1`);
await click("[data-testid=nav-overview]");
ok(await waitFor(`location.pathname==='/what-moved-where' && !document.querySelector('[data-testid=podcasts]')`), "the person goes to another screen (What moved where)");
await sleep(1600);
ok(await ev(`document.querySelector('audio')===window.__aud && !__aud.paused && __aud.currentTime > __t0 + 0.8`), "playback CONTINUED on the other screen: the same audio element, still playing, the time moving");
ok(await ev(`!document.querySelector('[data-testid=mini-player-slot]').hidden`) && !!(await ev(`document.querySelector('[data-testid=mp-title]').textContent.includes('ALPHA private one')`)), "and the mini player is still in the top bar there");
await realClick("[data-testid=mp-toggle]");
ok(await waitFor(`document.querySelector('audio').paused && document.querySelector('[data-testid=mp-toggle]').getAttribute('aria-label')==='Play'`), "the mini player pauses it from the other screen");
await click("[data-testid=mp-title]");
ok(await waitFor(`location.pathname==='/podcasts' && location.search==='?view=now' && document.querySelectorAll('[data-testid=np-line]').length===12`, 10000), "its title opens Podcasts > Now playing, with the 12 lines of the script");
ok(!/ALPHA private one|Line|line \d/.test(await ev(`document.title + ' ' + location.href`)), "no episode word is in the page title or the address");
const npTxt = await read("[data-testid=np-line] [data-testid=np-text]");
ok(npTxt[0] === "ALPHA line 0: the script, one sentence of a spoken episode." && (await read("[data-testid=np-line] [data-testid=np-speaker]")).slice(0, 2).join() === "Alex,Jamie", "the transcript is the main column: each line with its speaker and its text");
ok(JSON.stringify(await read("[data-testid=np-chead]")) === JSON.stringify(["0:00 · Intro", "2:30 · Power draw"]), "a heading at each chapter, with its time");
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=np-text]')).fontSize`)) === "18px" && /serif/i.test(await ev(`getComputedStyle(document.querySelector('[data-testid=np-text]')).fontFamily`)), "large serif type for the lines");
ok(await ev(`(()=>{const m=document.querySelector('[data-testid=np-main]').getBoundingClientRect(),r=document.querySelector('[data-testid=np-rail]').getBoundingClientRect(),s=document.querySelector('[data-testid=np-strip]').getBoundingClientRect();return s.right<=m.left+1 && m.right<=r.left+1 && Math.abs(r.top-m.top)<40})()`), "at desktop width: the timeline strip is left of the transcript, the rail to its right; none is below it");
ok(await ev(`!!document.querySelector('[data-testid=np-rail]').compareDocumentPosition(document.querySelector('[data-testid=np-main]')) && !!(document.querySelector('[data-testid=np-rail]').compareDocumentPosition(document.querySelector('[data-testid=np-main]')) & Node.DOCUMENT_POSITION_FOLLOWING)`), "R1: the rail comes before the transcript in the DOM");
ok((await ev(`getComputedStyle(document.querySelector('[data-testid=np-rail]')).order`)) === "3", "and sits to its right on a wide screen (CSS order)");
ok((await read("[data-testid=np-strip-banner]"))[0].startsWith("All · 4") && /Every episode/.test((await read("[data-testid=np-strip-banner]"))[0]), "the strip's banner names the active tab");
// the playhead: the current line follows it, and Follow playback keeps it in view
const curIdx = () => ev(`document.querySelector('[data-testid=np-line][aria-current=true]')?.getAttribute('data-index')`);
const inView = () => ev(`(()=>{const b=document.querySelector('[data-testid=np-transcript]').getBoundingClientRect();const l=document.querySelector('[data-testid=np-line][aria-current=true]');if(!l)return false;const r=l.getBoundingClientRect();return r.top>=b.top-1&&r.bottom<=b.bottom+1})()`);
await ev(`__aud.currentTime = 280`);
ok(await waitFor(`document.querySelector('[data-testid=np-line][aria-current=true]')?.getAttribute('data-index')==='11'`), "the current line follows the playhead (280 s = line 11)");
ok(await waitFor(`(()=>{const b=document.querySelector('[data-testid=np-transcript]').getBoundingClientRect();const l=document.querySelector('[data-testid=np-line][aria-current=true]').getBoundingClientRect();return l.top>=b.top-1&&l.bottom<=b.bottom+1})()`), "Follow playback keeps the current line in view (the transcript's own box scrolled, not the page)");
ok((await ev(`document.scrollingElement.scrollTop`)) === 0, "the page itself did not scroll");
// a real wheel scroll turns Follow off
const wheelAt = JSON.parse(await ev(`(()=>{const b=document.querySelector('[data-testid=np-transcript]').getBoundingClientRect();return JSON.stringify({x:b.x+b.width/2,y:b.y+b.height/2})})()`));
await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: wheelAt.x, y: wheelAt.y, deltaX: 0, deltaY: -1500 });
ok(await waitFor(`document.querySelector('[data-testid=np-follow]').getAttribute('aria-checked')==='false' && !!document.querySelector('[data-testid=np-back]')`), "a wheel scroll turns Follow playback off and shows 'Back to now'");
const topAfterWheel = await ev(`document.querySelector('[data-testid=np-transcript]').scrollTop`);
await ev(`__aud.currentTime = 275`); await sleep(500);
ok((await ev(`document.querySelector('[data-testid=np-transcript]').scrollTop`)) <= topAfterWheel + 1, "with Follow off the box is left where the person put it");
await click("[data-testid=np-back]");
ok(await waitFor(`document.querySelector('[data-testid=np-follow]').getAttribute('aria-checked')==='true' && !document.querySelector('[data-testid=np-back]')`) && await waitFor(`(()=>{const b=document.querySelector('[data-testid=np-transcript]').getBoundingClientRect();const l=document.querySelector('[data-testid=np-line][aria-current=true]').getBoundingClientRect();return l.top>=b.top-1&&l.bottom<=b.bottom+1})()`), "'Back to now' turns Follow on again and brings the current line back into view");
// click a line to seek: HTTP 206 range requests still work
events.length = 0;
await ev(`__aud.pause()`);
await realClick("[data-testid=np-line][data-index='3']");
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 75) < 1.5 && !document.querySelector('audio').seeking`, 15000), "clicking line 3 seeks to its start (75 s)");
ok(await waitFor(`!document.querySelector('audio').paused`), "and plays from there");
await sleep(500);
const got2 = events.filter((e) => e.method === "Network.responseReceived" && /\/audio$/.test(e.params.response.url)).map((e) => ({ s: e.params.response.status, h: lower(e.params.response.headers) }));
ok(got2.every((g) => g.s === 206), // the browser may already hold that part of the file (no request at all): then nothing could be anything but 206
    `the seek was served by HTTP 206 range requests (${got2.map((g) => g.s + " " + g.h["content-range"]).join("; ")})`);
await realClick("[data-testid=np-next]");
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 100) < 1.5`, 8000), "Next line goes to line 4 (100 s)");
await ev(`__aud.currentTime = 102.5`);
await sleep(300);
await realClick("[data-testid=np-prev]");
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 100) < 1.5`, 8000) , "Prev line (more than 2 s into a line) goes to the start of this line");
await realClick("[data-testid=np-prev]");
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 75) < 1.5`, 8000), "and Prev again goes to the line before");
// the chapter strip and Drawn from, at this moment
await realClick("[data-testid=np-chapter]:nth-of-type(2)");
ok(await waitFor(`Math.abs(document.querySelector('audio').currentTime - 150) < 1.5`, 8000), "the second chapter's button seeks to its start (150 s)");
ok(await waitFor(`document.querySelector('[data-testid=np-chapter-line]')?.textContent==='Power draw · section 2 of 2'`), "the chapter line names the chapter under the playhead");
ok((await read("[data-testid=np-drawn-at]"))[0].startsWith("at 2:") && (await read("[data-testid=np-drawn-at]"))[0].endsWith("· Power draw"), "'Drawn from, at this moment' says where the playhead is");
const dl = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=np-drawn-link]')].map(a=>({t:a.textContent,h:a.getAttribute('href')})))`));
ok(JSON.stringify(dl) === JSON.stringify([{ t: "IdeaALPHA own idea", h: "/ideas?idea=11111111-1111-4111-8111-111111111111" }, { t: "TopicRetrieval", h: "/library?topic=retrieval" }]), `it lists what that part was drawn from, each with its link: ${JSON.stringify(dl)}`);
ok(!(await ev(`!!document.querySelector('[data-testid=np-drawn-hidden]')`)), "nothing is hidden from the owner");
ok(!(await ev(`document.documentElement.outerHTML.includes('BRAVO-SECRET')`)), "none of bob's private words is in the page");
if (process.env.SHOTS_DIR) { // the screenshot of Now playing (light and dark) for the artboard comparison
  const fsw = await import("node:fs");
  await ev(`document.querySelector('[data-testid=np-transcript]').scrollTop = 0; 1`); await sleep(300);
  for (const sch of ["light", "dark"]) {
    await scheme(sch); await sleep(250);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    fsw.writeFileSync(`${process.env.SHOTS_DIR}/podcasts-now-playing-${sch}.png`, Buffer.from(shot.result.data, "base64"));
  }
  await scheme("light");
}
// the strip: hide / show, and another person's shared episode (two identities)
await click("[data-testid=np-strip-hide]");
ok(await ev(`!document.querySelector('[data-testid=np-strip]') && !!document.querySelector('[data-testid=np-strip-show]')`), "the timeline strip hides");
await click("[data-testid=np-strip-show]");
ok(await ev(`!!document.querySelector('[data-testid=np-strip]')`), "and shows again");
await ev(`[...document.querySelectorAll('[data-testid=np-strip-ep]')].find(b=>b.textContent.includes('BRAVO shared')).click()`);
ok(await waitFor(`document.querySelector('[data-testid=np-title]')?.textContent==='BRAVO shared' && document.querySelectorAll('[data-testid=np-line]').length===12 && document.querySelector('[data-testid=np-text]').textContent.startsWith('BRAVO line 0')`, 10000), "a click on another episode in the strip plays it and shows ITS script (bob's shared episode)");
const dl2 = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('[data-testid=np-drawn-link]')].map(a=>a.textContent))`));
ok(JSON.stringify(dl2) === JSON.stringify(["TopicRetrieval"]) && (await read("[data-testid=np-drawn-hidden]")).join() === "Something you can't open", `alice reads bob's episode: the topic is named and what she cannot open is ONE generic line: ${JSON.stringify(dl2)}`);
ok(!/BRAVO-SECRET|22222222-2222|u-bob|Bob Builder/.test(await ev(`document.documentElement.outerHTML`)), "and nothing of bob's private idea (title, id, kind) is in alice's page");
// an episode with no line times: read, not jump in
await ev(`[...document.querySelectorAll('[data-testid=np-strip-ep]')].find(b=>b.textContent.includes('ALPHA shared two')).click()`);
ok(await waitFor(`document.querySelector('[data-testid=np-title]')?.textContent==='ALPHA shared two' && !!document.querySelector('[data-testid=np-note]')`, 10000), "an episode with no line times shows the note");
ok(await ev(`document.querySelectorAll('button[data-testid=np-line]').length===0 && document.querySelector('[data-testid=np-prev]').disabled && document.querySelector('[data-testid=np-next]').disabled`), "its lines are not buttons and Prev / Next are off");
// R4: the audio cannot be loaded -> the card, with Retry; then it plays
await fetch(`http://stub:9000/__hook/fail-audio`, { method: "POST", body: JSON.stringify({ on: true }) });
await ev(`[...document.querySelectorAll('[data-testid=np-strip-ep]')].find(b=>b.textContent.includes('ALPHA private one')).click()`);
ok(await waitFor(`!!document.querySelector('[data-testid=np-audio-failed]')`, 10000), "an audio load that fails shows the R4 card in the rail");
const failCard = await ev(`document.querySelector('[data-testid=np-audio-failed]').textContent`);
ok(/What happened/.test(failCard) && /Can you fix it\?/.test(failCard) && /What happens next/.test(failCard) && /Retry/.test(failCard) && /Show details/.test(failCard) && !/Bob|u-bob|404|no such/i.test(failCard), `with what happened, can you fix it, what happens next, Retry and Show details, and none of the server's words: ${failCard.slice(0, 160)}`);
ok(await ev(`document.querySelector('[data-testid=mp-state]').textContent==='Could not load the audio' && document.querySelector('[data-testid=mp-toggle]').getAttribute('aria-label')==='Try again'`), "the mini player says so and offers Try again");
await fetch(`http://stub:9000/__hook/fail-audio`, { method: "POST", body: JSON.stringify({ on: false }) });
await realClick("[data-testid=np-audio-failed] [data-testid=fc-retry]");
ok(await waitFor(`!document.querySelector('[data-testid=np-audio-failed]') && document.querySelector('audio').readyState>=1`, 10000), "Retry loads it again and the card goes away");
// the mini player at 700 px: only the button; Now playing at 400 px: nothing wider than the screen
await viewport(700, 900); await sleep(300);
ok(await ev(`(()=>{const t=document.querySelector('[data-testid=mp-title]'),m=document.querySelector('[data-testid=mp-time]');return getComputedStyle(t).display==='none'&&getComputedStyle(m).display==='none'&&getComputedStyle(document.querySelector('[data-testid=mp-toggle]')).display!=='none'})()`), "at 700 px the mini player is the play button and Pin only (title and time hidden)");
ok(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), "and the page is not wider than 700 px");
await viewport(400, 800); await sleep(500);
await overflow("Now playing, with the script and the timeline strip open");
ok(await ev(`(()=>{const r=document.querySelector('[data-testid=np-rail]').getBoundingClientRect(),m=document.querySelector('[data-testid=np-main]').getBoundingClientRect();return r.top<m.top})()`), "at 400 px the rail (controls) is above the transcript, never below the growing list");
ok(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth && document.querySelector('.top').scrollWidth <= document.querySelector('.top').clientWidth + 1`), "the top bar with the mini player does not overflow at 400 px");
await viewport(1440, 900); await sleep(300);
await axe("Now playing");
// ---- 2c. rwr-pod-pins-ui: Pin this moment, the note, the markers and the list, the Pinned tab, the mini player's Pin, a failed pin, two identities
const hook = (name, arg) => fetch(`http://stub:9000/__hook/${name}`, { method: "POST", body: JSON.stringify(arg) });
const toastText = () => ev(`document.querySelector('[data-testid=toast]')?.textContent||''`);
await ev(`document.querySelector('audio').currentTime = 100; 1`); await sleep(500);
ok((await read("[data-testid=np-pins-head]"))[0] === "Pins in this episode · 2", "the pins of this episode are alice's own two (bob's pins are not in the list)");
await realClick("[data-testid=np-pin]");
ok(await waitFor(`/Pinned at 1:4\\d/.test(document.querySelector('[data-testid=toast]')?.textContent||'')`, 10000), "Pin this moment: a toast 'Pinned at 1:40' (the moment of the tap)");
ok(/Add a note/.test(await toastText()), "with 'Add a note'");
ok(await waitFor(`document.querySelectorAll('[data-testid=np-pin-row]').length===3`), "the pin is in the list of this episode");
const pinBtns = await read("[data-testid=np-pin-row] button");
ok(pinBtns[0] === "Play 0:12" && pinBtns[1] === "Play 0:41" && /^(Pause|Play 1:4\d)$/.test(pinBtns[2]), `one control per pin, by moment: ${JSON.stringify(pinBtns)}`);
ok((await ev(`[...document.querySelectorAll('[data-testid=np-pin-row]')].every(r=>r.querySelectorAll('button').length===1 && !/more/i.test(r.textContent))`)), "each row has ONE control and no 'More'");
ok((await ev(`document.querySelectorAll('[data-testid=np-pin-marker]').length`)) === 3, "three pin markers on the chapter strip");
ok(await ev(`[...document.querySelectorAll('[data-testid=np-pin-marker]')].every(m=>getComputedStyle(m).borderTopColor!=='rgba(0, 0, 0, 0)' && m.getBoundingClientRect().width>0 && m.getBoundingClientRect().top>=document.querySelector('[data-testid=np-chapters]').getBoundingClientRect().top-30)`), "the markers are drawn over the strip (amber triangles)");
await click("[data-testid=pin-add-note]");
ok(await waitFor(`!!document.querySelector('[data-testid=pin-note-input]') && document.activeElement===document.querySelector('[data-testid=pin-note-input]')`), "Add a note opens a field with the cursor in it");
await setText("[data-testid=pin-note-input]", "e2e pin note");
await click("[data-testid=pin-note-save]");
ok(await waitFor(`!!document.querySelector('[data-testid=pin-note-saved]')`), "Save writes the note: 'Note saved.'");
ok(await waitFor(`[...document.querySelectorAll('[data-testid=np-pin-note]')].some(e=>e.textContent==='Note: e2e pin note')`), "and the pin shows its note");
const st2 = await state();
const newPin = st2.pins.filter((p) => p.owner_sub === "u-alice" && p.note === "e2e pin note");
ok(newPin.length === 1 && newPin[0].episode_id === ids.epA1 && newPin[0].position >= 100 && newPin[0].position < 105, `the server holds that pin for alice, on that episode, with that note: ${JSON.stringify(newPin.map((p) => [p.position, p.note]))}`);
const pw = (await stub("/__log")).filter((x) => x.method !== "GET" && /\/pins$|podcast-pins\//.test(x.url));
ok(pw.length === 2 && pw[0].method === "POST" && pw[1].method === "PATCH" && pw.every((x) => x.keyOk && x.who === "alice" && x.status < 300), `exactly one POST and one PATCH, as alice, through the door: ${JSON.stringify(pw.map((x) => x.method + " " + x.status))}`);
ok(!/BRAVO-PIN-NOTE/.test(await ev(`document.documentElement.outerHTML`)), "bob's pin note is nowhere in alice's page");
await axe("Now playing with pins");
await viewport(400, 800); await sleep(500);
await overflow("Now playing with the pins list, the markers and the toast");
await viewport(1440, 900); await sleep(300);
// pin, then reload: it is there with its note; Play jumps and plays; Pause shows while that moment plays
await go("/podcasts"); await settle();
await tab("pinned");
ok((await ev(`document.querySelector('[data-testid=tab-pinned]').textContent`)) === "Pinned 4" && (await read("[data-testid=pin-row] [data-testid=pin-play]")).length === 4, "after a reload the Pinned tab holds four pins (alice's own) and its count says four");
ok(/Your note: e2e pin note/.test(await ev(`document.body.innerText`)), "the new pin is there with its note");
await tab("all");
const iconSum = (await read("[data-testid=episode] [data-testid=pin-count]")).reduce((a, t) => a + Number(t.trim()), 0);
ok(iconSum === 4, `the row icons add up to the tab's count: ${iconSum}`);
await tab("pinned");
await ev(`[...document.querySelectorAll('[data-testid=pin-row]')].find(r=>/Your note: e2e pin note/.test(r.textContent)).querySelector('[data-testid=pin-play]').setAttribute('data-e2e','pinplay')`);
await realClick("[data-e2e=pinplay]");
ok(await waitFor(`document.querySelector('audio').getAttribute('src')==='/workbench/contract/podcasts/${ids.epA1}/audio' && Math.abs(document.querySelector('audio').currentTime-100)<4 && !document.querySelector('audio').paused`, 15000), "Play on that pin jumps to its moment (about 1:40) and plays");
ok(await waitFor(`location.pathname==='/podcasts' && location.search==='?view=now' && document.querySelectorAll('[data-testid=np-pin-row]').length>=3`, 10000), "and opens Now playing at that moment (the canvas: 'Play opens Now playing at this moment')");
ok(await waitFor(`[...document.querySelectorAll('[data-testid=np-pin-row]')].some(r=>/e2e pin note/.test(r.textContent) && r.classList.contains('on') && r.querySelector('button').textContent==='Pause')`), "in the rail that pin reads 'Pause' and its row is tinted while that moment plays");
await click("[data-testid=switch-listen]");
ok(await waitFor(`!!document.querySelector('[data-testid=tab-pinned][aria-selected=true]') && document.querySelectorAll('[data-testid=pin-row]').length===4`, 10000), "back on the list the Pinned tab is still the one open");
await ev(`[...document.querySelectorAll('[data-testid=pin-row]')].find(r=>/Your note: e2e pin note/.test(r.textContent)).querySelector('[data-testid=pin-play]').setAttribute('data-e2e','pinplay2')`);
ok(await waitFor(`document.querySelector('[data-e2e=pinplay2]').textContent==='Pause' && document.querySelector('[data-e2e=pinplay2]').closest('li').classList.contains('on')`), "on the Pinned tab the row reads 'Pause' and is tinted while that moment plays");
await realClick("[data-e2e=pinplay2]");
ok(await waitFor(`document.querySelector('audio').paused && /^Play 1:4\\d$/.test(document.querySelector('[data-e2e=pinplay2]').textContent)`), "Pause pauses it, and the control reads Play again");
await tab("all");
// the mini player's Pin, on another screen
await click("[data-testid=nav-overview]");
ok(await waitFor(`location.pathname==='/what-moved-where' && !!document.querySelector('[data-testid=mp-pin]')`), "the mini player's Pin is there on another screen");
await realClick("[data-testid=mp-pin]");
ok(await waitFor(`/Pinned at 1:4\\d/.test(document.querySelector('[data-testid=toast]')?.textContent||'')`, 10000), "one tap on Pin: the toast 'Pinned at 1:4x' on that screen");
await viewport(700, 900); await sleep(300);
ok(await ev(`getComputedStyle(document.querySelector('[data-testid=mp-pin]')).display!=='none' && getComputedStyle(document.querySelector('[data-testid=mp-toggle]')).display!=='none' && getComputedStyle(document.querySelector('[data-testid=mp-title]')).display==='none'`), "at 700 px: play and Pin are left, the title and the time are not");
ok(await ev(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`), "and the page is not wider than 700 px");
await viewport(1440, 900); await sleep(300);
// a failed pin is the R4 card, with Retry (and a toast with Retry)
await hook("fail-pin-write", { on: true });
await realClick("[data-testid=mp-pin]");
ok(await waitFor(`[...document.querySelectorAll('[data-testid=toast]')].some(t=>/Could not pin this moment/.test(t.textContent) && !!t.querySelector('[data-testid=toast-undo]'))`, 10000), "a failed pin: the toast says so, with Retry");
await click("[data-testid=nav-podcasts]");
ok(await waitFor(`!!document.querySelector('[data-testid=pin-problem]')`, 10000), "and the R4 card is on the player card of Podcasts");
const pcard = await ev(`document.querySelector('[data-testid=pin-problem]').textContent`);
ok(/What happened/.test(pcard) && /Can you fix it\?/.test(pcard) && /What happens next/.test(pcard) && /Retry/.test(pcard) && /Show details/.test(pcard) && !/internal|"error"/i.test(pcard), `with what happened, can you fix it, what happens next, Retry and Show details, and no server word: ${pcard.slice(0, 140)}`);
const before = (await state()).pins.filter((p) => p.owner_sub === "u-alice").length;
await hook("fail-pin-write", { on: false });
await realClick("[data-testid=pin-problem] [data-testid=fc-retry]");
ok(await waitFor(`!document.querySelector('[data-testid=pin-problem]')`, 10000) && (await state()).pins.filter((p) => p.owner_sub === "u-alice").length === before + 1, "Retry pins it once and the card goes away");
// two identities: bob's own pin on alice's shared episode is his alone
await setMode("bob"); await go("/podcasts"); await settle();
await ev(`[...document.querySelectorAll('[data-testid=episode]')].find(r=>r.textContent.includes('ALPHA shared two')).querySelector('[data-testid=play]').setAttribute('data-e2e','bobplay')`);
await realClick("[data-e2e=bobplay]");
await click("[data-testid=player-open]");
ok(await waitFor(`document.querySelectorAll('[data-testid=np-pin-row]').length===1`, 10000), "bob plays alice's shared episode: the list holds his ONE pin");
ok(!/e2e pin note|ALPHA-PIN-NOTE|u-alice/.test(await ev(`document.documentElement.outerHTML`)) && (await read("[data-testid=np-pins-head]"))[0] === "Pins in this episode · 1", "and none of alice's pins, notes or counts");
await setMode("alice"); await go("/podcasts"); await settle();
await go("/podcasts"); await settle(); // back to the list (a reload: the player is gone) for the sections that follow

// ---- 3. Try again: once, failed -> queued; a non-owner cannot
let st = await state();
ok(st.requests.find((r) => r.id === ids.reqF).state === "failed" && st.handedOff.length === 0, "before: the failed request is failed and nothing was handed to the renderer");
const rowSel = (id) => `[data-testid=failed-row][data-id="${id}"]`;
// two quick taps: the card locks the first tap's Retry, so the server sees one
await ev(`(()=>{const b=document.querySelector(${JSON.stringify(rowSel(ids.reqF) + " .fc-retry")});b.click();b.click();})()`);
ok(await waitFor(`!document.querySelector(${JSON.stringify(rowSel(ids.reqF))})`), "Retry: that row leaves the Failed list");
ok(!!(await ev(`!!document.querySelector(${JSON.stringify(rowSel(ids.reqT))})`)) && !!(await ev(`!!document.querySelector(${JSON.stringify(rowSel(ids.reqS))})`)), "the other two failed rows are untouched");
st = await state();
ok(st.requests.find((r) => r.id === ids.reqF).state === "queued" && st.handedOff.filter((x) => x === ids.reqF).length === 1, "the server moved it failed -> queued, and handed it to the renderer once");
const retries = (await stub("/__log")).filter((x) => /\/retry$/.test(x.url));
ok(retries.length === 1 && retries[0].method === "POST" && retries[0].status === 200, `exactly one retry call, answered 200: ${JSON.stringify(retries.map((r) => r.status))}`);
ok(JSON.stringify((await read("[data-testid=making-row] .pc-title")).sort()) === JSON.stringify(["ALPHA broke", "ALPHA recording", "ALPHA waiting"]), "it is now listed under In progress");
const nonOwner = await browserJson("POST", `/workbench/contract/podcasts/requests/${ids.reqBF}/retry`);
const noSuch = await browserJson("POST", `/workbench/contract/podcasts/requests/e8000000-0000-4000-8000-0000000000ff/retry`);
ok(nonOwner.status === 404 && JSON.stringify(nonOwner) === JSON.stringify(noSuch), `a non-owner's retry is the same 404 as a missing request: ${JSON.stringify(nonOwner)}`);
st = await state();
ok(st.requests.find((r) => r.id === ids.reqBF).state === "failed" && !st.handedOff.includes(ids.reqBF), "bob's failed request was not moved and not handed on");

// ---- 4. Make an episode from each kind: a render request of that kind, queued, private
await go("/podcasts"); await settle();
const make = async (kindLabel, choose, want, title) => {
  await click("[data-testid=open-studio]");
  await waitFor(`!!document.querySelector('[data-testid=make-dialog]') && document.querySelectorAll('[data-testid=make-team]').length>0`);
  ok(/private to you/.test(await ev(`document.querySelector('[data-testid=make-private]').textContent`)), `${kindLabel}: the dialog says the episode starts private and nothing here shares it`);
  await pickRadio("pc-kind", kindLabel);
  await choose();
  await pickRadio("pc-team", "ALPHA Morning team");
  if (title) await setText("[data-testid=make-title]", title);
  const before = (await state()).requests.length;
  await click("[data-testid=make-go]");
  await waitFor(`!document.querySelector('[data-testid=make-dialog]')`);
  const s = await state();
  const r = s.requests.at(-1);
  ok(s.requests.length === before + 1 && JSON.stringify(r.from) === JSON.stringify(want) && r.state === "queued" && r.team_id === ids.teamA && r.requester_sub === "u-alice", `${kindLabel}: one queued render request of ${JSON.stringify(want)} for alice's own team`);
  return r;
};
const listPick = (label) => async () => { await waitFor(`document.querySelectorAll('[data-testid=make-source]').length>0`); await ev(`[...document.querySelectorAll('[data-testid=make-source]')].find(i=>i.parentElement.textContent.trim()===${JSON.stringify(label)}).click()`); };
const run = await make("A research run", listPick("ALPHA run question"), { kind: "run", id: ids.runA });
ok(await ev(`document.querySelector('[data-testid=make-note]')?.textContent.startsWith('Asked for')`) && (await read("[data-testid=making-row] .pc-title")).includes("ALPHA run question"), "the new request is listed under In progress");
await make("A document", listPick("ALPHA plan"), { kind: "document", id: "documents/k-a/Plan.md" });
await make("An idea", listPick("ALPHA idea"), { kind: "idea", id: ids.ideaA });
await click("[data-testid=open-studio]");
await waitFor(`!!document.querySelector('[data-testid=make-dialog]')`);
ok(!(await ev(`!!document.querySelector('[data-testid=make-sources]')?.textContent.includes('BRAVO')`)) && !(await ev(`document.querySelector('[data-testid=make-dialog]').innerText.includes('BRAVO')`)), "the dialog offers none of bob's runs, ideas, documents or teams");
await pickRadio("pc-kind", "A topic");
await waitFor(`!!document.querySelector('[data-testid=picker-q]')`);
await setText("[data-testid=picker-q]", "retr");
await waitFor(`!!document.querySelector('[role=option]')`);
await click("[role=option]");
await ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Use this topic').click()`);
await waitFor(`!!document.querySelector('[data-testid=make-topic-chosen]')`);
await pickRadio("pc-team", "ALPHA Morning team");
await click("[data-testid=make-go]");
await waitFor(`!document.querySelector('[data-testid=make-dialog]')`);
st = await state();
ok(JSON.stringify(st.requests.at(-1).from) === JSON.stringify({ kind: "topic", id: "retrieval" }) && st.requests.at(-1).state === "queued", "A topic: one queued render request of the topic page");
// a report: only when the address names one of alice's own
await go(`/podcasts?from=report:${ids.reportA}`); await settle();
ok(await waitFor(`!!document.querySelector('[data-testid=make-dialog]') && document.querySelectorAll('[data-testid=make-team]').length>0`), "the address names a report: the dialog opens on it");
await pickRadio("pc-team", "ALPHA Morning team");
await setText("[data-testid=make-title]", "A report episode");
await click("[data-testid=make-go]");
await waitFor(`!document.querySelector('[data-testid=make-dialog]')`);
st = await state();
ok(JSON.stringify(st.requests.at(-1).from) === JSON.stringify({ kind: "report", id: ids.reportA }) && st.requests.at(-1).state === "queued", "A report: one queued render request of the report");
// another person's run, named in the address: the same refusal as a missing one, nothing made
const nReq = (await state()).requests.length;
const ask = async (id) => {
  await go(`/podcasts?from=run:${id}`); await settle();
  await waitFor(`!!document.querySelector('[data-testid=make-dialog]') && document.querySelectorAll('[data-testid=make-team]').length>0`);
  await pickRadio("pc-team", "ALPHA Morning team");
  await setText("[data-testid=make-title]", "x");
  await click("[data-testid=make-go]");
  await waitFor(`!!document.querySelector('[data-testid=make-msg]')`);
  return ev(`document.querySelector('[data-testid=make-msg]').textContent`);
};
const m1 = await ask(ids.runB), m2 = await ask("a2000000-0000-4000-8000-0000000000ff");
ok(m1 === m2 && /not available any more/.test(m1) && (await state()).requests.length === nReq, `bob's run reads as a missing one: "${m1}"; nothing was made`);
// the renderer finishes: the episode is private, and no control offers to share it
const doneId = run.id;
await fetch(`http://stub:9000/__hook/render`, { method: "POST", body: JSON.stringify({ id: doneId, to: "done" }) });
await go("/podcasts"); await settle();
st = await state();
const ep = st.episodes.find((e) => e.title === "ALPHA run question");
ok(ep && ep.shared === false && ep.owner_sub === "u-alice", "the episode the renderer made is private to alice (shared = false)");
ok((await ev(`document.querySelector('[data-testid=episode][data-id="${ep?.id}"]')?.textContent`)).includes("private to you"), "and the screen says it is private to her");
ok(!(await ev(`[...document.querySelectorAll('button, a, input')].some(b=>b.getAttribute('role')!=='tab' && /share/i.test(b.textContent||''))`)), "no control on the screen offers to share it");
const wl = (await stub("/__log")).filter((x) => x.method !== "GET");
const PIN_WRITE = (x) => (x.method === "POST" && /^\/workbench\/contract\/podcasts\/[0-9a-f-]{36}\/pins$/.test(x.url)) || (x.method === "PATCH" && /^\/workbench\/contract\/podcast-pins\/[0-9a-f-]{36}$/.test(x.url)); // rwr-pod-pins-ui: a pin and its note, nothing else
ok(wl.every((x) => PIN_WRITE(x) || /podcasts\/requests(\/[^/]+\/retry)?$/.test(x.url) || (x.method === "PUT" && /^\/workbench\/settings\/ui\.podcasts_tab$/.test(x.url))), `the only writes were pins and their notes, render requests, the retry and the tab: ${JSON.stringify([...new Set(wl.map((x) => x.method + " " + x.url.replace(/[0-9a-f-]{36}/g, "<id>")))])}`);

// ---- 5. phone width: nothing overflows inside main, with the dialog and the player open and a 200-character title
await viewport(400, 800);
await go("/podcasts"); await settle();
await overflow("the list");
await ev(`document.querySelectorAll('[data-testid=failed-row] .fc-more').forEach((b)=>{if(b.getAttribute('aria-expanded')!=='true')b.click()})`); await sleep(200);
await overflow("the failed cards with their details open");
await click("[data-testid=open-studio]"); await waitFor(`!!document.querySelector('[data-testid=make-dialog]')`); await sleep(400);
await overflow("with the dialog open");
await click("[data-testid=make-cancel]");
await ev(`[...document.querySelectorAll('[data-testid=episode]')].find(r=>r.querySelector('.pc-title').textContent.includes('Unbroken')).querySelector('[data-testid=play]').click()`);
await waitFor(`!!document.querySelector('audio')`); await sleep(400);
await overflow("with the player open");
await viewport(1440, 900);

// ---- 6. bob: his own and the shared ones, none of alice's per-user data
await setMode("bob"); await go("/podcasts"); await settle();
const bT = (await titles()).sort();
ok(JSON.stringify(bT) === JSON.stringify(["ALPHA shared two", "BRAVO private", "BRAVO shared"]), `bob sees his two and alice's one shared: ${JSON.stringify(bT)}`);
ok(!/ALPHA-PIN-NOTE/.test(await ev(`document.documentElement.outerHTML`)) && (await ev(`document.querySelector('[data-testid=tab-failed]').getAttribute('aria-selected')`)) === "false", "bob opens on All (his own tab choice, never alice's) and none of alice's pin notes is in his page");
ok(!/ALPHA (private|waiting|broke|run|plan|idea|Morning|recording)|ALPHA Unbroken|Unbrokenx|u-alice/.test(await ev(`document.documentElement.outerHTML`)), "none of alice's private episodes, requests, sources or team is in bob's page");
ok(JSON.stringify(await read("[data-testid=failed-row] .pc-title")) === JSON.stringify(["BRAVO broke"]) && (await ev(`document.querySelector('[data-testid=tab-pinned]').textContent`)) === "Pinned 2", "bob's Failed list and his tab counts are his own");
const aEp = await browserJson("GET", `/workbench/contract/podcasts/${ids.epA1}/audio`);
ok(aEp.status === 404 && aEp.body === '{"error":"no such episode"}', "bob cannot hear alice's unshared episode (the one 404)");
const aRetry = await browserJson("POST", `/workbench/contract/podcasts/requests/${ids.reqF}/retry`);
ok(aRetry.status === 404 && aRetry.body === '{"error":"no such request"}', "bob cannot retry alice's request (the one 404)");
ok(!(await ev(`document.documentElement.outerHTML.includes('Morning team')`)), "alice's team is not in bob's page");
await setMode("alice");

// ---- 7. cloud / local: no model call, nothing that leaves the workbench door; storage holds nothing
const lg = await stub("/__log");
ok(lg.every((x) => x.keyOk) && lg.every((x) => x.url.startsWith("/workbench/")) && !lg.some((x) => /llm|\/v1\/|completions|embedding|litellm|llama/i.test(x.url)), "every request was a /workbench/ call with the door key; none is a model call");
ok(lg.every((x) => !/alpha|bravo|u-alice|u-bob/i.test(x.url)), "no URL names a person or an episode's words");
const fin = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie,caches:(typeof caches!=='undefined'?await caches.keys():[]).length,idb:(indexedDB.databases?await indexedDB.databases():[]).length}))()`));
ok(fin.ls === 0 && fin.ss === 0 && fin.ck === "" && fin.caches === 0 && fin.idb === 0, `at the end: storage, cookies, caches, IndexedDB hold nothing but the theme: ${JSON.stringify(fin)}`);
// the page's own console, apart from the browser's line for each deliberate 404 probe made above (another person's episode / request)
const PROBE_404 = /Failed to load resource: the server responded with a status of 404/;
const rest = problems().filter((e) => !PROBE_404.test(e.params?.entry?.text ?? ""));
ok(rest.length === 0, `no console problems at the end, apart from the browser's line for the deliberate 404 probes (${rest.length})` + JSON.stringify(rest.map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));

console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
