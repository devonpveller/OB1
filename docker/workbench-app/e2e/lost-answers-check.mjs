// One browser check of the changed states (rw-lost-answers-honest), local build, local Chrome over CDP. No image, no container.
// From docker/workbench-app: npx vite build --outDir <dist> --emptyOutDir; then CHROME=<chrome.exe> DIST=<dist> OUT=<screenshots dir> node e2e/lost-answers-check.mjs
// Env: APP (default: the current directory), DIST (the build), OUT (screenshots), CHROME, PORT (18931), CDP (19331). Stops only the Chrome it started (taskkill on its own PID).
import http from "node:http";
import { readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, extname } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const APP = process.env.APP || process.cwd(), DIST = process.env.DIST, OUT = process.env.OUT, CHROME = process.env.CHROME;
const PORT = Number(process.env.PORT || 18931), CDP = Number(process.env.CDP || 19331);
mkdirSync(OUT, { recursive: true });
const imp = (f) => import(pathToFileURL(join(APP, "e2e", f)).href);
const { createFake, PEOPLE, uid } = await imp("docs-fake.mjs");
const { createVersionsFake } = await imp("versions-fake.mjs");
const { createChangesFake } = await imp("changes-fake.mjs");

const NOW = Date.now();
const docs = createFake({ now: () => NOW });
const vers = createVersionsFake({ docs, now: () => NOW });
const chg = createChangesFake({ docs, now: () => NOW });
const CPU = "documents/k-a/Hardware/cpu.md";
const fm = (t) => `---\ntitle: "ALPHA Upgrading the CPU"\n---\n${t}`;
const BODY = ["ALPHA line one", "ALPHA line two", "ALPHA line three", "ALPHA line four", "ALPHA line five", "ALPHA line six", "ALPHA line seven", "ALPHA line eight"];
const THREE = [
  { start: 4, old: ["ALPHA line two"], neu: ["ALPHA line two, rewritten"] },
  { start: 7, old: ["ALPHA line five"], neu: [] },
  { start: 9, old: [], neu: ["ALPHA inserted line"] },
];
const ref = uid(CPU);
let changeId = "";
const stored = new Map();
let plan = null, readDown = false, log = [];
const KEYS = [
  { key: "research.ask_over_fetch", tier: "user", type: "integer", section: "research", position: 20, label: "Ask me before a run reads more than this many pages", help: "", default: null, env: null, validation: { min: 1, max: 200 }, editable: true, tag: "only_you" },
  { key: "notify.informational", tier: "user", type: "boolean", section: "ui", position: 100, label: "Events about your work", help: "", default: true, env: null, validation: {}, editable: true, tag: "only_you" },
];
const list = () => KEYS.map((k) => { const s = stored.get(k.key); return { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 0 }; });
function reset() {
  docs.reset(); vers.reset(); chg.reset(); stored.clear(); plan = null; readDown = false; log = [];
  const g = docs.handle("alice", "GET", `/workbench/documents/file?path=${encodeURIComponent(CPU)}`);
  docs.handle("alice", "PUT", `/workbench/documents/file?path=${encodeURIComponent(CPU)}&commit=1`, { content: fm(BODY.join("\n")), if_match: g.body.hash });
  changeId = chg.plant({ owner: "alice", path: CPU, title: "ALPHA Tighten the plan", origin_kind: "refine", origin_class: "local", parts: THREE }).id;
}
reset();
const me = PEOPLE.alice;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".txt": "text/plain" };
const server = http.createServer(async (req, res) => {
  const url = req.url, path = url.split("?")[0], method = req.method;
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  const body = raw ? JSON.parse(raw) : undefined;
  const send = (status, o) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (path.startsWith("/__")) {
    if (path === "/__reset") { reset(); return send(200, { id: changeId, ref }); }
    if (path === "/__plan") { plan = body; return send(200, {}); }
    if (path === "/__readdown") { readDown = !!body.down; return send(200, {}); }
    if (path === "/__log") return send(200, log);
    if (path === "/__state") return send(200, { change: chg.all()[0]?.state, stored: [...stored] });
  }
  if (!path.startsWith("/workbench/")) {
    let f = join(DIST, path === "/" ? "index.html" : path.slice(1));
    if (!existsSync(f) || extname(f) === "") f = join(DIST, "index.html");
    res.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream" });
    return res.end(readFileSync(f));
  }
  log.push(`${method} ${url}`);
  if (path === "/workbench/workspace/whoami") return send(200, { subject_sub: me.sub, actor_sub: me.sub, name: me.name });
  if (path === "/workbench/auth/me") return send(200, { mode: "forward-auth", kind: "user", subject_sub: me.sub, name: me.name });
  if (path === "/workbench/settings" && method === "GET") return readDown ? send(502, { error: "bad gateway" }) : send(200, { admin: false, settings: list() });
  const sm = path.match(/^\/workbench\/settings\/([^/]+)$/);
  if (sm && (method === "PUT" || method === "DELETE")) {
    const key = decodeURIComponent(sm[1]);
    const apply = () => { const cur = stored.get(key)?.version ?? 0; if (method === "PUT") stored.set(key, { value: body.value, version: cur + 1 }); else stored.delete(key); };
    if (plan && plan.verb === "settings") { const p = plan; plan = null; if (p.apply) apply(); if (p.readDown) readDown = true; if (p.how === "drop") return res.destroy(); return send(Number(p.how), { error: "gateway" }); }
    apply();
    const k = KEYS.find((x) => x.key === key); const s = stored.get(key);
    return send(200, { ...k, value: s ? s.value : null, is_default: !s, version: s?.version ?? 1 });
  }
  if (method === "GET" && /^\/workbench\/documents\/changes\/[^/?]+$/.test(path) && readDown) return send(502, { error: "bad gateway" });
  if (method === "POST" && plan && plan.verb === "change" && new RegExp(plan.re).test(path)) {
    const p = plan; plan = null;
    if (p.apply) chg.handle("alice", method, url, body ?? {});
    if (p.readDown) readDown = true;
    if (p.how === "drop") return res.destroy();
    return send(Number(p.how), { error: "gateway" });
  }
  for (const f of [chg, vers, docs]) { const r = f.handle("alice", method, url, body ?? {}); if (r) return send(r.status, r.body); }
  if (path === "/workbench/contract/gaps") return send(200, { gaps: [], total: 0, counts: { open: 0, researching: 0, covered: 0, dismissed: 0 } });
  return send(404, { error: "not found" });
});
await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
const origin = `http://127.0.0.1:${PORT}`;
const post = (p, b) => fetch(origin + p, { method: "POST", body: JSON.stringify(b ?? {}) }).then((r) => r.json());

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${join(OUT, "profile")}`, "--no-first-run", "--disable-gpu", "--no-sandbox", "about:blank"], { stdio: "ignore" });
console.log("CHROME_PID", chrome.pid);
let tgt;
for (let i = 0; i < 60; i++) { try { tgt = await (await fetch(`http://127.0.0.1:${CDP}/json/new?about:blank`, { method: "PUT" })).json(); break; } catch { await new Promise((r) => setTimeout(r, 500)); } }
const ws = new WebSocket(tgt.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (e) => { const d = JSON.parse(e.data); if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (x, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(x)) return true; await sleep(100); } return false; };
const shot = async (name, sel) => { if (sel) await ev(`document.querySelector('[data-testid="${sel}"]')?.scrollIntoView({ block: "center" })`); await sleep(150); const r = await send("Page.captureScreenshot", { format: "png" }); writeFileSync(join(OUT, name + ".png"), Buffer.from(r.result.data, "base64")); };
const click = (tid) => ev(`document.querySelector('[data-testid="${tid}"]').click()`);
const text = (tid) => ev(`document.querySelector('[data-testid="${tid}"]')?.textContent ?? null`);
const overflow = () => ev(`(() => { const m = document.querySelector('main') || document.body; let bad = []; for (const el of m.querySelectorAll('*')) { const r = el.getBoundingClientRect(); if (r.width && r.right > document.documentElement.clientWidth + 1) bad.push(el.tagName + '.' + el.className); } return JSON.stringify({ doc: document.documentElement.scrollWidth - document.documentElement.clientWidth, bad: bad.slice(0, 3) }); })()`);
await send("Page.enable"); await send("Runtime.enable");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };

for (const w of [1440, 400]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
  const open = async (p) => { await send("Page.navigate", { url: origin + p }); await sleep(300); };
  // 1. Review: a merge whose answer was lost, the read fails too -> may or may not, Merge and Discard wait
  const { id: cid } = await post("/__reset");
  await open(`/documents/d/${ref}/review/${cid}`);
  ok(await until(`!!document.querySelector('[data-testid=rev-parts]')`), `${w}: review opens`);
  await click("rev-accept-all");
  ok(await until(`!document.querySelector('[data-testid=rev-merge]').disabled`), `${w}: merge ready`);
  await post("/__plan", { verb: "change", re: "/merge$", how: "502", apply: true, readDown: true });
  await click("rev-merge");
  ok(await until(`/may or may not be merged/.test(document.querySelector('[data-testid=rev-err]')?.textContent ?? '')`), `${w}: merge unknown sentence shown`);
  console.log(`${w} sentence:`, await text("rev-err"));
  ok(await ev(`document.querySelector('[data-testid=rev-merge]').disabled && document.querySelector('[data-testid=rev-discard]').disabled`), `${w}: Merge and Discard wait`);
  ok(await ev(`!!document.querySelector('[data-testid=rev-recheck]')`), `${w}: Read it again is there`);
  console.log(`${w} overflow unknown:`, await overflow());
  await shot(`review-unknown-${w}`, "rev-err");
  // 2. the read works again: it landed -> says so
  await post("/__readdown", { down: false });
  await click("rev-recheck");
  ok(await until(`/now merged as v3/.test(document.querySelector('[data-testid=rev-said]')?.textContent ?? '')`), `${w}: landed sentence after Read it again`);
  console.log(`${w} sentence:`, await text("rev-said"));
  ok(await ev(`!document.querySelector('[data-testid=rev-err]')`), `${w}: no error line any more`);
  console.log(`${w} overflow landed:`, await overflow());
  await shot(`review-landed-${w}`, "rev-said");
  // 3. a decision lost and not landed: the read shows it
  const r2 = await post("/__reset");
  await open(`/documents/d/${ref}/review/${r2.id}`);
  await until(`!!document.querySelector('[data-testid=rev-parts]')`);
  await post("/__plan", { verb: "change", re: "/decide$", how: "502", apply: false });
  await click("rev-accept-0");
  ok(await until(`/not saved\\. Nothing was changed/.test(document.querySelector('[data-testid=rev-err]')?.textContent ?? '')`), `${w}: decision not landed sentence`);
  console.log(`${w} sentence:`, await text("rev-err"));
  await shot(`review-notlanded-${w}`, "rev-err");
  // 4. Settings: a number whose answer was lost, landed; then one where the read fails too
  await post("/__reset");
  await open("/settings");
  await until(`!!document.querySelector('[data-testid=spanel]')`);
  await ev(`[...document.querySelectorAll('[data-testid=snav] button')].find((b) => /Research defaults/.test(b.textContent))?.click()`);
  await until(`!!document.querySelector('[data-testid="setting-research.ask_over_fetch"]')`);
  const setNum = (v) => ev(`(() => { const i = document.querySelector('[data-testid="setting-research.ask_over_fetch"] [data-testid=control]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, '${v}'); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
  await post("/__plan", { verb: "settings", how: "502", apply: true });
  await setNum(50);
  ok(await until(`document.querySelector('[data-testid="saved-research.ask_over_fetch"]')?.textContent === 'Saved'`), `${w}: setting landed shows Saved`);
  ok(await ev(`!document.querySelector('[data-testid="error-research.ask_over_fetch"]')`), `${w}: no Not saved`);
  await post("/__plan", { verb: "settings", how: "502", apply: true, readDown: true });
  await sleep(300);
  await setNum(60);
  ok(await until(`/may or may not/.test(document.querySelector('[data-testid="error-research.ask_over_fetch"]')?.textContent ?? '')`, 30000), `${w}: setting unknown sentence`);
  console.log(`${w} sentence:`, await text("error-research.ask_over_fetch"));
  console.log(`${w} overflow settings:`, await overflow());
  await shot(`settings-unknown-${w}`, "error-research.ask_over_fetch");
  await post("/__readdown", { down: false });
}
console.log(fails ? `FAILS ${fails}` : "ALL PASS");
ws.close(); spawnSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"]); server.close();
process.exit(fails ? 1 : 0);
