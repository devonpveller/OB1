// rwr-set-account-privacy, diagnostic only: why did Chrome not answer Page.navigate at the start of the "never answers" check (test 3, case 5)?
// Hypothesis: a call the stub holds open keeps its connection until the page that made it is gone, Chrome allows 6 connections per host, and a lab that keeps
// loading the same page under the "hang" variant runs out of them. This prints, after every load: the calls Chrome still has in flight, the connections it holds
// to the app (read from /proc/net/tcp: the driver shares Chrome's network namespace), and how long the navigation took. Run: run-settings-e2e.ps1 -Script hang-sockets.probe.mjs
import { readFileSync } from "node:fs";
const APP = process.env.APP_IP, CH = process.env.CH || "127.0.0.1";
const origin = `http://${APP}:8080`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lim = (p, ms, what) => Promise.race([p, new Promise((_r, rej) => setTimeout(() => rej(new Error(`${what} did not answer in ${ms / 1000} s`)), ms).unref())]);
const stub = async (p) => (await fetch(`http://stub:9000${p}`, { method: "POST", signal: AbortSignal.timeout(15000) })).json();
const hex = APP.split(".").reverse().map((n) => Number(n).toString(16).padStart(2, "0")).join("").toUpperCase();
const sockets = () => {
  const rows = readFileSync("/proc/net/tcp", "utf8").split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => c.length > 3);
  const to = rows.filter((c) => c[2] === `${hex}:1F90`);
  const by = {}; for (const c of to) by[c[3]] = (by[c[3]] || 0) + 1;
  return JSON.stringify(by); // state 01 = ESTABLISHED, 06 = TIME_WAIT, 08 = CLOSE_WAIT ...
};
const tgt = await (await fetch(`http://${CH}:9222/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(tgt.webSocketDebuggerUrl.replace(/^ws:\/\/[^/]+/, `ws://${CH}:9222`));
await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map(); const inflight = new Map();
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d); waiting.delete(d.id); return; }
  if (d.method === "Network.requestWillBeSent") inflight.set(d.params.requestId, d.params.request.url.replace(origin, ""));
  if (d.method === "Network.loadingFinished" || d.method === "Network.loadingFailed") inflight.delete(d.params.requestId);
};
const send = (method, params = {}) => lim(new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }), 30000, `Chrome (${method})`);
for (const m of ["Network.enable", "Page.enable"]) await send(m);
const N = Number(process.env.PROBE_N || 10), BLANK = process.env.PROBE_BLANK === "1";
console.log(`probe: ${N} loads of /settings under the hang variant${BLANK ? ", about:blank between" : ""}; sockets = Chrome's connections to the app by TCP state (01 = established)`);
await stub("/__acct/hang");
for (let i = 1; i <= N; i++) {
  if (BLANK) { await send("Page.navigate", { url: "about:blank" }); await sleep(500); }
  const t0 = Date.now();
  try { await send("Page.navigate", { url: origin + "/settings" }); } catch (e) { console.log(`load ${i}: ${e.message} (after ${Date.now() - t0} ms); in flight ${inflight.size}; sockets ${sockets()}`); break; }
  const took = Date.now() - t0;
  await sleep(2500);
  console.log(`load ${i}: navigate answered in ${took} ms; calls in flight now ${inflight.size} ${JSON.stringify([...inflight.values()].map((u) => u.split("?")[0]))}; sockets ${sockets()}`);
}
await send("Page.navigate", { url: "about:blank" }).catch(() => {});
await stub("/__acct/ok");
await sleep(1500);
console.log(`after about:blank and the stub answering: in flight ${inflight.size}; sockets ${sockets()}`);
process.exit(0);
