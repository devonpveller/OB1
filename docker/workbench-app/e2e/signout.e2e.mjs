// Headless-Chromium e2e for the Sign out button (rwr-signout-button), driven over CDP. Run by run-signout-e2e.ps1 inside an --internal lab
// network with signout.stub.mjs (the shared fakes the vitest suite drives; its logout address is http://stub:9000/__logout, so the
// browser really leaves the app). Env: APP_IP, CH (Chrome host), LAB_KEY. /axe/axe.min.js is axe-core. PASS/FAIL per check; exit 1 on any failure.
import { readFileSync } from "node:fs";
import { overflowExpr } from "./overflow.mjs";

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
const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
const T = (id) => `document.querySelector('[data-testid=${id}]')`;
const click = (sel) => ev(`(()=>{const e=${sel};if(!e||e.disabled)return false;e.click();return true})()`);
const waitFor = async (f, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(f)) return true; await sleep(100); } return false; };
const idle = async () => { await waitFor(`!!document.querySelector('[data-testid=avatar]') && !!document.querySelector('[data-testid=signout]') && document.querySelector('[data-testid=strip][data-ready=true]') !== null`, 15000); await sleep(300); };
const go = async (path = "/library") => { events.length = 0; await send("Page.navigate", { url: origin + path }); await idle(); };
const AXE = readFileSync("/axe/axe.min.js", "utf8");
async function axe(label) {
  await ev(AXE + ";1");
  const r = await ev(`axe.run(document, {runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}).then(r=>({v:r.violations.map(v=>({id:v.id,n:v.nodes.map(n=>n.target.join(' ')).slice(0,3)})),pass:r.passes.length}))`);
  ok(r.v.length === 0, `axe ${label}: ${r.v.length} violations (${r.pass} rules passed)` + (r.v.length ? " " + JSON.stringify(r.v) : ""));
}
const shots = async (name) => { try { const r = await send("Page.captureScreenshot", { format: "png" }); if (r.result?.data) await fetch(`http://stub:9000/__shot/${name}`, { method: "POST", body: r.result.data }); } catch { /* no shot folder */ } };
const db = () => stub("/__db");
const log = () => stub("/__log");
const D = await (async () => { await stub("/__reset", "POST"); return (await db()).ids; })();
const S = (n) => D.SRC[n - 1];
const three = [{ kind: "source", id: S(1) }, { kind: "source", id: S(2) }, { kind: "source", id: S(3) }];
const plant = async (clear) => {
  await stub("/__reset", "POST"); await stub("/__mode/alice", "POST");
  await stub(`/__plant/alice/library.recent`, "POST", { value: three });
  await stub(`/__plant/bob/library.recent`, "POST", { value: [{ kind: "source", id: S(4) }] });
  if (clear) await stub(`/__plant/alice/library.clear_on_signout`, "POST", { value: true });
};
const leftApp = () => waitFor(`location.href.startsWith('http://stub:9000/__logout')`, 15000);

// ---- 1. the control: named, keyboard reachable, axe clean in both themes, nothing overflows at 400 px
await plant(true); await scheme("light"); await go("/library");
ok((await ev(`${T("signout")}?.textContent`)) === "Sign out" && (await ev(`${T("signout")}.tagName`)) === "BUTTON", "a button named Sign out is in the top bar");
ok(await ev(`(()=>{const b=${T("signout")};b.focus();return document.activeElement===b && b.tabIndex>=0})()`), "it takes keyboard focus");
await axe("Library with Sign out, light"); await scheme("dark"); await axe("Library with Sign out, dark"); await scheme("light");
await view(400, 900); await go("/library"); await sleep(300);
const bad = await ev(overflowExpr({ scroll: "any", edge: "both" }));
ok(Array.isArray(bad) && bad.length === 0, `nothing inside main overflows at 400 px, the page does not scroll sideways ${JSON.stringify(bad)}`);
ok(await ev(`document.documentElement.scrollWidth <= innerWidth && ${T("signout")}.getBoundingClientRect().right <= innerWidth`), "the Sign out button is on screen at 400 px");
await shots("signout-400"); await view(1440);

// ---- 2. ON: the clear goes out BEFORE the browser leaves; the list is empty on the server afterwards
await plant(true); await go("/library");
ok((await ev(`document.querySelectorAll('[data-testid=chip]').length`)) === 3, "alice has 3 chips in Recently viewed");
await click(T("signout"));
ok(await leftApp(), "pressing Sign out sends the browser to the logout address");
let l = await log();
const iDel = l.findIndex((x) => x.method === "DELETE" && x.url.includes("library.recent")), iOut = l.findIndex((x) => x.url === "/__logout");
ok(iDel >= 0 && iOut > iDel, `the clear (DELETE) came before the logout (log positions ${iDel} then ${iOut})`);
let d = await db();
ok(d.accounts.alice["library.recent"] === undefined, "after the sign-out alice's list is empty on the server");
ok(d.accounts.bob["library.recent"]?.value?.length === 1, "bob's list is untouched");

// ---- 3. OFF: no clear, the list is kept
await plant(false); await go("/library");
await click(T("signout"));
ok(await leftApp(), "setting off: the browser reaches the logout address");
l = await log(); d = await db();
ok(!l.some((x) => x.method === "DELETE") && d.accounts.alice["library.recent"].value.length === 3, "setting off: no clear was sent and the list is kept");

// ---- 4. the clear is refused (hostile 500 body): signed out anyway, one plain sentence, no server text
await plant(true); await stub("/__delete/500", "POST"); await go("/library");
await click(T("signout"));
const said = await waitFor(`/could not be cleared/.test(document.querySelector('[data-testid=toasts]')?.textContent||'')`, 10000);
const pageText = await ev(`document.body.textContent`);
ok(said && !/library_secret|db-internal/.test(pageText ?? ""), "a refused clear says one plain sentence and prints no server text");
ok(await leftApp(), "a refused clear still reaches the logout address");
d = await db(); ok(d.accounts.alice["library.recent"].value.length === 3, "the refused clear left the list as it was");

// ---- 5. the clear hangs: past its bound the person is still signed out
await plant(true); await stub("/__delete/hang", "POST"); await go("/library");
const t0 = Date.now(); await click(T("signout"));
ok(await leftApp() && Date.now() - t0 < 14000, `a hanging clear is cut at its bound and the browser still leaves (${Date.now() - t0} ms)`);

// ---- 6. Undo on a Saved toast after the person signed out
await plant(false); await stub("/__delete/ok", "POST");
await go("/library/saved");
await ev(`fetch('/workbench/contract/saved',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({item_kind:'source',item_id:${JSON.stringify(S(1))},kind:'reading'})}).then(r=>r.status)`);
await go("/library/saved");
ok(await waitFor(`document.querySelectorAll('[data-testid=saved-row]').length===1`, 10000), "one saved item is listed");
await click(T("saved-remove"));
ok(await waitFor(`${T("toast-undo")} !== null`, 8000), "Take off Saved shows the Undo toast");
await stub("/__signout/1", "POST");
const before = (await log()).length;
await click(T("toast-undo"));
ok(await waitFor(`/You are signed out, so nothing was undone/.test(document.querySelector('[data-testid=toasts]')?.textContent||'')`, 8000), "Undo after the sign-out says 'You are signed out, so nothing was undone'");
ok(!(await log()).slice(before).some((x) => ["POST", "PUT", "DELETE", "PATCH"].includes(x.method)), "and writes nothing");
await stub("/__signout/0", "POST");

// ---- 7. storage and title
await go("/library");
const st = JSON.parse(await ev(`JSON.stringify({l:Object.keys(localStorage),s:Object.keys(sessionStorage),t:document.title})`));
ok(st.s.length === 0 && st.l.every((k) => k === "workbench.theme") && st.t === "Library - Research workbench", `nothing new in the page title or the browser's storage (${JSON.stringify(st)})`);

console.log(`\n${passes} passed, ${fails} failed`);
ws.close();
process.exit(fails ? 1 : 0);
