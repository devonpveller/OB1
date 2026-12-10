// Headless-Chromium e2e for Your data (rwr-data-export), driven over CDP. Run by run-your-data-e2e.ps1 inside an --internal lab
// network with the stub in your-data.stub.mjs (the same shared fake the vitest suite drives). Env: APP_IP, CH (Chrome host), LAB_KEY.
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


// ---- planted data: the stub's fake of the export routes (a download answers the owner's marker bytes, so a leak is a string match)
await stub("/__reset", "POST"); await setMode("alice"); await scheme("light");
const T2 = (id) => `[data-testid=${id}]`;
const text = (sel) => ev(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? null`);
const count = (sel) => ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
const ydReady = () => waitFor(`document.querySelector('[data-testid=yourdata][data-ready=true]') !== null`);
const jobs = async () => (await fetch("http://stub:9000/__jobs")).json();
const advance = (body = {}) => stub("/__advance", "POST", body);
const download = async (id) => { const r = await fetch(`${origin}/workbench/contract/data-exports/${id}/file`, { headers: { "x-test": "1" } }); return { status: r.status, text: await r.text(), type: r.headers.get("content-type") }; };

// ---- 1. the screen opens, in the menu, with the scope and format choices as radio groups (no drop-down)
await go("/your-data"); await ydReady();
ok((await text("h1")) === "Your data", "the Your data screen opens (not a placeholder)");
ok((await count(T2("coming"))) === 0, "no 'coming in phase' state");
ok(!(await read("nav[aria-label=Main] a")).includes("Your data"), "Your data is not in the menu (it is reached from Settings)");
ok((await count("select, datalist")) === 0, "no native select or datalist: the scope and format choices are radio groups");
ok(JSON.stringify(await attr("[data-testid=yourdata-scope] input", "value")) === '["all","private","shared"]', "the three scopes are offered: all mine, only what is private, only what I added that is shared");
ok(JSON.stringify(await attr("[data-testid=yourdata-format] input", "value")) === '["markdown_json","csl_json"]', "and the two formats");
ok((await count(T2("yourdata-empty"))) === 1, "nothing made yet says so");
ok(/not everything of yours yet/.test((await text("[data-testid=yourdata-more]")) || "") && (await count("[data-testid=yourdata-includes] li")) >= 6, "the screen lists what an export includes and says plainly that more is coming");
ok(problems().length === 0, "no console error on the screen" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

// ---- 2. make an export: queued, being made (the page looks again by itself), ready with a download link
await ev(`document.querySelector('[data-testid=yourdata-scope] input[value=private]').click()`);
await click(T("yourdata-make-btn"));
ok(await waitFor(`document.querySelectorAll('[data-testid=export-row]').length === 1`), "asking adds the export to the list");
let j = await jobs();
ok(j.length === 1 && j[0].owner === "u-alice" && j[0].scope === "private" && j[0].format === "markdown_json", `alice's export with the chosen scope: ${JSON.stringify(j.map((x) => [x.owner, x.scope, x.format]))}`);
ok((await ev(`document.querySelector('[data-testid=yourdata-make-btn]').disabled`)) === true, "one at a time: the button is off while one is being made");
const askLog = (await stub("/__log")).filter((x) => x.method === "POST" && x.url.includes("/data-exports"));
ok(askLog.length === 1 && askLog.every((x) => x.keyOk), "exactly one ask, through the door with its key");
await advance(); await advance();
ok(await waitFor(`document.querySelector('[data-testid=export-row]')?.getAttribute('data-state')==='ready'`, 12000), "the page notices by itself when it is ready");
ok((await count(T2("export-download"))) === 1, "a download link appears only now");
ok(/Kept until .+, then deleted/.test((await text("[data-testid=export-row]")) || ""), "and says on what day the file is deleted");
const href = (await attr("[data-testid=export-download]", "href"))[0];
ok(href === `/workbench/contract/data-exports/${j[0].id}/file`, `the link is the app's own same-origin file route: ${href}`);
const mine = await download(j[0].id);
ok(mine.status === 200 && mine.type === "application/zip" && mine.text.includes("u-alice"), `alice's download is her zip (${mine.status} ${mine.type})`);
ok(!(await ev(`document.title`)).includes(j[0].id) && (await ev(`JSON.stringify([localStorage.length, sessionStorage.length])`)) === "[0,0]", "nothing about the export is in the page title or the browser's storage");

// ---- 3. a failed export says so in the app's words
await ev(`document.querySelector('[data-testid=yourdata-scope] input[value=all]').click()`);
await click(T("yourdata-make-btn"));
await waitFor(`document.querySelectorAll('[data-testid=export-row]').length === 2`);
await advance({ fail: true }); await advance({ fail: true });
ok(await waitFor(`document.querySelectorAll('[data-testid=export-row][data-state=failed]').length === 1`, 12000), "a failed export is shown as failed");
ok(!/relation|database|Error/.test((await text("[data-testid=export-row][data-state=failed]")) || ""), "in fixed words, never the server's");

// ---- 4. the file expires and is then gone
await stub(`/__expire/${j[0].id}`, "POST");
await go("/your-data"); await ydReady();
ok((await ev(`document.querySelector('[data-export-id="${j[0].id}"]').getAttribute('data-state')`)) === "expired", "an expired export is shown as expired");
ok((await count(`[data-export-id="${j[0].id}"] [data-testid=export-download]`)) === 0, "with no download link");
const gone = await download(j[0].id), miss = await download("5b0e0000-0000-4000-8000-0000000000ff");
ok(gone.status === 404 && gone.text === miss.text, `the download is then the same 404 as a missing file (${gone.status}: ${gone.text})`);

// ---- 5. another person sees none of it, and cannot download it
await setMode("bob");
await go("/your-data"); await ydReady();
ok((await count(T2("export-row"))) === 0 && (await count(T2("yourdata-empty"))) === 1, "bob's page holds none of alice's exports");
ok(!(await ev(`document.documentElement.outerHTML`)).includes(j[0].id) && !(await ev(`document.body.innerText`)).includes("u-alice"), "no id and no subject of alice's anywhere on bob's page");
const other = await download(j[0].id);
ok(other.status === 404 && other.text === miss.text, `bob's download of alice's export is the same 404 as a missing file (${other.status})`);
ok((await stub("/__log")).filter((x) => x.mode === "bob").every((x) => !x.url.includes(j[0].id) || x.url.includes("/file")), "bob's page never asked for alice's export");
await setMode("alice");

// ---- 6. accessibility and layout, both colour schemes; nothing inside main overflows at 400 px
for (const sch of ["light", "dark"]) {
  await scheme(sch); await go("/your-data"); await ydReady();
  await axe(`${sch} Your data (alice, a ready, a failed and an expired export)`);
}
await scheme("light");
await view(400, 900); await go("/your-data"); await ydReady();
await inner("Your data");
await view(1440);
ok(problems().length === 0, "no console error through the run" + (problems().length ? " " + JSON.stringify(problems().slice(0, 2)) : ""));

console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
