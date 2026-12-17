// Headless-Chromium e2e for the shared About dialog (rwr-pod-about), opened by /podcasts?about=idea:<id>, driven over CDP. Run by run-about-e2e.ps1 inside an --internal
// lab network with the stub in podcasts.stub.mjs (the Podcasts fake, which also answers the preview and takes the options). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core.
// Every check prints PASS/FAIL; the exit code is 1 on any failure.
import { readFileSync } from "node:fs";

const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const STUB = process.env.STUB_HOST || "stub"; // the lab passes the stub's address: the name needs the lab network's DNS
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

const stub = async (p, method = "GET") => (await fetch(`http://${STUB}:9000${p}`, { method })).json();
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

const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const dialogReady = () => waitFor(`!!${T("about-dialog")} && !!${T("goes-count")} && document.querySelectorAll('[data-testid=about-team]').length>0 && !${T("goes-loading")}`, 12000);
const posts = (suffix) => events.filter((e) => e.method === "Network.requestWillBeSent" && e.params.request.method === "POST" && e.params.request.url.endsWith(suffix)).map((e) => JSON.parse(e.params.request.postData));
const goAbout = async (kindId) => { await go(`/podcasts?about=${kindId}`); await dialogReady(); };
const clickBox = (name) => ev(`(()=>{const i=[...document.querySelectorAll('[data-testid=goes-item]')].find(x=>x.textContent.includes(${JSON.stringify(name)}));i.querySelector('input[type=checkbox]').click()})()`);
const quiet = () => waitFor(`!${T("goes-loading")}`, 6000);

// ---- 1. alice opens it on her idea: filled, only her own claims and active sources, no select, no private title in the page title
await scheme("light"); await setMode("alice");
await goAbout(`idea:${ids.ideaA}`);
ok(await ev(`document.title`) === "Podcasts - Research workbench", "the page title names nothing private while the dialog is open");
ok((await ev(`${T("about-dialog")}.getAttribute('aria-modal')`)) === "true" && (await ev(`${T("about-dialog")}.querySelector('h2').textContent`)) === "Discuss it as a podcast", "a modal dialog headed 'Discuss it as a podcast'");
ok((await ev(`${T("about-name")}.textContent`)) .startsWith("ALPHA idea") && /About: this idea/.test(await ev(`document.querySelector('.about-kind').textContent`)), "it is filled for the idea it was opened from");
ok(JSON.stringify(await read("[data-testid=about-scopes] label")) === JSON.stringify(["This idea", "Chosen claims and sources"]), "an idea offers This idea and Chosen claims and sources, nothing deferred");
const listed = await read("[data-testid=goes-item] .about-label");
ok(listed.length === 5 && listed[0] === "ALPHA idea" && listed.includes("ALPHA claim two: stock coolers throttle") && listed.includes("ALPHA vendor CPU support list"), `it lists the idea, her three claims and her source: ${JSON.stringify(listed)}`);
ok(!/BRAVO-CLAIM|ALPHA-HIDDEN-SOURCE/.test(await ev(`document.documentElement.outerHTML`)) && !/BRAVO/.test(await ev(`${T("about-dialog")}.outerHTML`)), "another person's claims, anything of bob's in the dialog, and a hidden source are nowhere in the page");
ok(!(await ev(`!!document.querySelector('select, datalist')`)), "no select and no datalist in the page");
ok(/^1 item/.test(await ev(`${T("goes-count")}.textContent`)) && /private|cloud-readable/.test(await ev(`${T("group-claim")}.textContent`)), "the count is exact and each item is marked private or cloud-readable");
// the screenshot of the dialog (light, dark; a document with a highlight comes later) for the artboard comparison (canvas v95, "About dialog: podcast")
const SHOTS = process.env.SHOTS_DIR;
const shoot = async (name) => {
  if (!SHOTS) return;
  const fsw = await import("node:fs");
  for (const sch of ["light", "dark"]) {
    await scheme(sch); await sleep(250);
    const r = JSON.parse(await ev(`(()=>{const e=document.querySelector('[data-testid=about-dialog]');e.scrollIntoView({block:'start'});const b=e.getBoundingClientRect();return JSON.stringify({x:Math.max(0,b.x-8),y:Math.max(0,b.y-8),width:Math.min(innerWidth,b.width+16),height:Math.min(innerHeight,b.height+16),scale:1})})()`));
    const shot = await send("Page.captureScreenshot", { format: "png", clip: r });
    fsw.writeFileSync(`${SHOTS}/about-${name}-${sch}.png`, Buffer.from(shot.result.data, "base64"));
  }
  await scheme("light");
};
await shoot("idea");
// the canvas's pieces, as computed in the browser: the group label's own style, the 20 px teal tick, the Presenters card with the speakers, the footer link
const px = JSON.parse(await ev(`(()=>{const l=document.querySelector('.about .lab'),k=document.querySelector('[data-testid=tick-claim]'),c=document.querySelector('.about-card'),a=document.querySelector('[data-testid=about-after] a');
  return JSON.stringify({labFont:getComputedStyle(l).fontFamily,labCase:getComputedStyle(l).textTransform,labSize:getComputedStyle(l).fontSize,tick:[k.getBoundingClientRect().width,k.getBoundingClientRect().height],tickBorder:getComputedStyle(k).borderTopColor,cardBorder:getComputedStyle(c).borderTopWidth,who:document.querySelector('[data-testid=about-team-who]')?.textContent,href:a?.getAttribute('href'),link:a?.textContent,scopeBorder:getComputedStyle(document.querySelector('[data-testid=about-scopes]')).borderTopWidth,lenBorder:getComputedStyle(document.querySelector('[data-testid=about-length]')).borderTopWidth})})()`));
ok(/mono|Mono|monospace/.test(px.labFont) && px.labCase === "uppercase" && px.labSize === "11px", `the group labels are the canvas's mono 11 px uppercase: ${px.labFont.slice(0, 40)} ${px.labCase} ${px.labSize}`);
ok(px.tick[0] === 20 && px.tick[1] === 20 && px.tickBorder !== "rgba(0, 0, 0, 0)", `the tick box is the canvas's 20 px teal-edged box: ${JSON.stringify(px.tick)} ${px.tickBorder}`);
ok(px.cardBorder === "1px" && px.who === "Mara, Dev", `Presenters are bordered cards with the speakers' names: ${px.who}`);
ok(px.href === "/podcasts" && px.link === "Podcasts › In progress" && px.scopeBorder === "0px" && px.lenBorder === "0px", `the footer is a link "${px.link}" and Scope and Length have no border box`);
await axe("the dialog (light)");
await scheme("dark"); await sleep(300); await axe("the dialog (dark)"); await scheme("light");

// ---- 2. the tick list sends exactly the ticked ids; the preview is re-read
const before = posts("/inputs-preview").length;
await clickBox("ALPHA claim one"); await quiet(); await clickBox("ALPHA claim three"); await quiet();
const pv = posts("/inputs-preview");
ok(pv.length === before + 2 && JSON.stringify(pv.at(-1).options) === JSON.stringify({ scope: "chosen", chosen: [{ type: "claim", id: ids.c1 }, { type: "claim", id: ids.c3 }] }), `ticking two claims re-reads the preview with exactly those two ids: ${JSON.stringify(pv.at(-1).options).slice(0, 200)}`);
ok((await ev(`${T("scope-chosen")}.checked`)) === true && /^3 items/.test(await ev(`${T("goes-count")}.textContent`)) && (await ev(`${T("group-claim-count")}.textContent`)) === "Claims · 2 of 3", "the scope became Chosen and the list says 3 items, 2 of 3 claims");

// ---- 3. Make podcast: the request is exactly that, and the episode is listed under In progress
await setText("[data-testid=about-focus]", "ALPHA is the BIOS update needed?");
await click("[data-testid=len-15]");
const nReq = (await state()).requests.length;
await click("[data-testid=about-make]");
ok(await waitFor(`!${T("about-dialog")}`, 8000), "Make podcast closes the dialog");
let st = await state();
const made = st.requests.at(-1);
ok(st.requests.length === nReq + 1 && made.state === "queued" && made.requester_sub === "u-alice" && JSON.stringify(made.from) === JSON.stringify({ kind: "idea", id: ids.ideaA }), "one queued request of the idea, by alice");
ok(JSON.stringify(made.options) === JSON.stringify({ scope: "chosen", chosen: [{ type: "claim", id: ids.c1 }, { type: "claim", id: ids.c3 }], focus: "ALPHA is the BIOS update needed?", length_minutes: 15 }), `the request body options are exactly the choices: ${JSON.stringify(made.options)}`);
ok(JSON.stringify(made.input.items.map((i) => i.id)) === JSON.stringify([ids.ideaA, ids.c1, ids.c3]) && !/stock coolers|vendor CPU|BRAVO|HIDDEN/.test(made.input.text), "what it holds is the idea and the two ticked claims; the unticked claim and the source are in neither the items nor the text");
ok(/Podcast requested\. It appears under Podcasts › In progress\./.test(await ev(`document.querySelector('[data-testid=toasts]').textContent`)) && !/ALPHA idea/.test(await ev(`document.querySelector('[data-testid=toasts]').textContent`)), "the toast says where it appears and names nothing private");
await waitFor(`[...document.querySelectorAll('[data-testid=making-row] .pc-title')].some((e)=>e.textContent==="ALPHA idea")`, 10000);
ok((await read("[data-testid=making-row] .pc-title")).includes("ALPHA idea"), "it is listed under Podcasts > In progress");

// ---- 4. another person's idea reads like a missing one; a refusal shows a sentence and never a body
await go(`/podcasts?about=idea:${ids.ideaB}`); await waitFor(`!!${T("goes-failed-said")}`, 8000);
const sB = await ev(`${T("goes-failed-said")}.textContent`);
await go(`/podcasts?about=idea:a1000000-0000-4000-8000-0000000000ff`); await waitFor(`!!${T("goes-failed-said")}`, 8000);
ok(sB === (await ev(`${T("goes-failed-said")}.textContent`)) && /not available any more/.test(sB) && !/BRAVO|u-bob/.test(await ev(`${T("about-dialog")}.outerHTML`)) && !/BRAVO-CLAIM/.test(await ev(`document.documentElement.outerHTML`)) && (await ev(`${T("about-make")}.disabled`)) === true, `bob's idea reads as a missing one: "${sB}"; nothing to make`);
await fetch(`http://${STUB}:9000/__hook/fail-make`, { method: "POST", body: JSON.stringify({ status: 500 }) });
await goAbout(`idea:${ids.ideaA}`);
await click("[data-testid=about-make]");
ok(await waitFor(`!!${T("about-failure")}`, 8000), "a failed request shows the R4 card");
const card = await ev(`${T("about-failure")}.textContent`);
ok(/What happened:/.test(card) && /Can you fix it\?/.test(card) && /What happens next:/.test(card) && !/internal|500/.test(card) && (await ev(`!!${T("about-failure")}.querySelector('[data-testid=fc-retry]')`)), `the card says what happened, whether it can be fixed, what happens next, with a Retry and no server words: "${card.slice(0, 160)}"`);
await fetch(`http://${STUB}:9000/__hook/fail-make`, { method: "POST", body: JSON.stringify({ status: 0 }) });
await fetch(`http://${STUB}:9000/__hook/fail-preview`, { method: "POST", body: JSON.stringify({ status: 500 }) });
await go(`/podcasts?about=idea:${ids.ideaA}`); await waitFor(`!!${T("goes-failed")}`, 8000);
ok(/What goes in could not be read\./.test(await ev(`${T("goes-failed")}.textContent`)) && (await ev(`${T("about-make")}.disabled`)) === true, "a preview that cannot be read shows the R4 card and offers nothing to make");
await fetch(`http://${STUB}:9000/__hook/fail-preview`, { method: "POST", body: JSON.stringify({ status: 0 }) });

// ---- 5. phone width: nothing overflows inside main, the dialog scrolls up and down only, with long text in it
await viewport(400, 800);
await goAbout(`idea:${ids.ideaA}`); await sleep(300);
await overflow("the dialog");
await click("[data-testid=len-custom]"); await sleep(200);
await overflow("the dialog with the custom length open");
await clickBox("ALPHA claim one"); await quiet(); await sleep(200);
await overflow("the dialog with a claim ticked");
await shoot("idea-400px");
ok(await ev(`(()=>{const b=document.querySelector('[data-testid=about-make]').getBoundingClientRect();return b.left>=0&&b.right<=innerWidth})()`), "Make podcast is inside the screen at 400 px");
await viewport(1440, 900);

// ---- 6. a different person on the page without a reload: the dialog, the draft and the list are gone
await goAbout(`idea:${ids.ideaA}`);
await setText("[data-testid=about-focus]", "ALPHA private steer");
await setMode("bob");
ok(await waitFor(`document.querySelector('[data-testid=avatar]')?.textContent==='BB'`, 45000), "bob arrives on the page without a reload");
ok(await waitFor(`!${T("about-dialog")}`, 5000) && !/ALPHA private steer|ALPHA idea|ALPHA claim|ALPHA vendor/.test(await ev(`document.querySelector('main').innerText`)), "alice's dialog, her draft and her list are gone");
await setMode("alice");

// ---- 7. nothing kept, no model, only /workbench/ calls with the door key
const lg = await stub("/__log");
ok(lg.every((x) => x.keyOk) && lg.every((x) => x.url.startsWith("/workbench/")) && !lg.some((x) => /llm|\/v1\/|completions|embedding|litellm|llama/i.test(x.url)), "every request was a /workbench/ call with the door key; none is a model call");
ok(lg.every((x) => !/alpha|bravo|u-alice|u-bob/i.test(x.url)), "no URL names a person or any private words");
const fin = JSON.parse(await ev(`(async()=>JSON.stringify({ls:Object.keys(localStorage).filter(k=>k!=='workbench.theme').length,ss:sessionStorage.length,ck:document.cookie}))()`));
ok(fin.ls === 0 && fin.ss === 0 && fin.ck === "", `storage and cookies hold nothing but the theme: ${JSON.stringify(fin)}`);
const rest = problems().filter((e) => !/Failed to load resource: the server responded with a status of (404|500)/.test(e.params?.entry?.text ?? ""));
ok(rest.length === 0, `no console problems, apart from the browser's line for the deliberate refusals (${rest.length})` + JSON.stringify(rest.map((e) => e.params?.entry?.text || e.params?.exceptionDetails?.text)));

console.log(fails ? `E2E FAIL (${fails})` : "E2E PASS");
process.exit(fails ? 1 : 0);
