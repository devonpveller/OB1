// rw-wiki-compile-portions: the harness of the item's first test (wt-t1-wiki-portions), kept as the lab with the REAL schema:
// every init file of docker-compose.yml, PostgREST with the wiki's own door role, a proxy that cuts, delays, refuses or loses
// answers, a fake model, real SIGKILLs. Synthetic rows only. Run by ../real-lab.sh.
import http from "node:http"; import fs from "node:fs"; import crypto from "node:crypto"; import { spawn, execFileSync } from "node:child_process";
export const K = process.env.K || "1"; const REST = `http://rest${K}:3000`, ADM = `http://adm${K}:3000`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const h = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ role: "ob_rest_wiki", aud: "openbrain-rest", sub: "wiki-lab" })}`;
export const TOKEN = `${h}.${crypto.createHmac("sha256", "lab-only-lab-only-lab-only-lab-only").update(h).digest("base64url")}`;
async function rpc(fn, q) {
  for (let t = 0; ; t++) {
    try {
      const r = await fetch(`${ADM}/rpc/${fn}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ q }) });
      const x = await r.text();
      if (!r.ok) { if (/40P01|40001|schema cache/.test(x) && t < 20) { await sleep(300); continue; } throw new Error(`${x} :: ${q.slice(0, 200)}`); }
      return JSON.parse(x || "null");
    } catch (e) { if (!/fetch failed/.test(String(e)) || t > 30) throw e; await sleep(500); }
  }
}
export const sql = (q) => rpc("t_sql", q); export const get = (q) => rpc("t_get", q);
// ---- REST proxy with faults
export const net = { down: false, slow: 0, lose: 0, rnd: Math.random, only: null, log: null, gate: null, fail: null, failText: null, silent: false, late: 0 };
http.createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    if (net.down) return req.socket.destroy();
    if (net.silent) return undefined; // accepts and never answers
    const what = `${req.method} ${decodeURIComponent(req.url)}`;
    const hit = !net.only || net.only.test(what);
    if (net.log && hit) net.log(what);
    if (net.gate && hit) await net.gate(what);
    if (net.slow && hit) await sleep(net.slow);
    if (net.fail && hit && net.fail(what)) { res.writeHead(net.failText ? 500 : 503, { "content-type": "application/json" }); return res.end(JSON.stringify({ code: net.failText ? "57014" : "x", message: net.failText || "lab 503" })); }
    const lose = hit && net.lose && net.rnd() < net.lose;
    const p = http.request(`${REST}${req.url.replace(/^\/rest\/v1/, "")}`, { method: req.method, headers: { ...req.headers, host: "x" } }, (r) => {
      const o = []; r.on("data", (c) => o.push(c));
      r.on("end", async () => { if (net.late && /^POST .*wiki_pages/.test(what)) await sleep(net.late); if (lose || net.down) return req.socket.destroy(); const hh = { ...r.headers }; delete hh["transfer-encoding"]; res.writeHead(r.statusCode, hh); res.end(Buffer.concat(o)); });
    });
    p.on("error", () => req.socket.destroy()); p.end(Buffer.concat(chunks));
  });
}).listen(7001);
// ---- fake model
export const llm = { delay: 10, failNames: new Set(), failAll: false, hang: new Set(), calls: [], onCall: null, ask: null, asked: 0, longFail: false };
http.createServer((req, res) => {
  let raw = ""; req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const send = (c, o) => { res.writeHead(c, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (!/chat/.test(req.url)) return send(200, { data: [{ id: "stub" }] });
    const u = String(JSON.parse(raw).messages.at(-1).content);
    if (u === "Answer with OK.") { llm.asked++; const c = llm.ask ?? (llm.failAll ? 503 : 200); return c ? send(c, { choices: [] }) : undefined; }
    if (llm.longFail) return send(429, { error: { message: "stub: too long" } });
    const vs = [...u.matchAll(/Lab (\d+) is at version=(\d+)\./g)];
    const i = Number(/"?(?:canonical_)?name"?:? ?"?Lab (\d+)/.exec(u)?.[1] || vs[0]?.[1] || 0), v = Math.max(0, ...vs.filter((x) => +x[1] === i).map((x) => +x[2]));
    const titles = [...new Set(u.match(/LABSOURCE\d+ title/g) || [])].join(", ");
    llm.calls.push({ i, v, at: Date.now(), titles }); llm.onCall?.(i, v);
    if (llm.hang.has(i)) return;
    setTimeout(() => {
      if (llm.failAll || llm.failNames.has(i)) return send(503, { error: { message: "stub down" } });
      send(200, { id: "s", object: "chat.completion", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `# Lab ${i}\n\n## Summary\n\nLab ${i} shows version=${v}. ${titles}\n\n## Key Facts\n\n- One fact.\n` } }] });
    }, llm.delay);
  });
}).listen(7002);
// ---- the service
export const APP = process.env.APP || "/app/wiki-service.mjs"; export const svc = { p: null, all: "" };
export function start(env = {}, app = APP) {
  const p = spawn("node", [app], { detached: true, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: "/root", OPEN_BRAIN_URL: "http://127.0.0.1:7001", OPEN_BRAIN_SERVICE_KEY: TOKEN, OPEN_BRAIN_REST_TOKEN: TOKEN, MCP_ACCESS_KEY: "lab",
    LLM_API_KEY: "SECRETLLMKEY", LLM_BASE_URL: "http://127.0.0.1:7002/v1", LLM_MODEL: "stub", LLM_RETRY_BACKOFF_MS: "20", WIKI_GIT_DIR: "/wiki", WIKI_OUT_DIR: "/wiki/content",
    DRAIN_BEFORE_COMPILE: "false", WORKER_URL: "http://127.0.0.1:9", WORKBENCH_URL: "http://127.0.0.1:9", WIKI_WATCH_INTERVAL_MIN: "1", WIKI_RETRY_BASE_MIN: "1",
    WIKI_BACKFILL_SUPERVISOR_MIN: "0", WIKI_BACKFILL_CONTINUE_MIN: "0", WIKI_PORTION_MIN: "0.1", WIKI_ROUND_MIN: "0.1", WIKI_COMPILE_TIMEOUT_MIN: "1", WIKI_PAGES_SYNC_TIMEOUT_MS: "1500", WIKI_PAGES_SETTLE_MS: "1500", WIKI_SETTLE_S: "0.8", WIKI_STUCK_MIN: "0.07", WIKI_FAILED_WAIT_MIN: "0.04", WIKI_FAILED_WAIT_MAX_MIN: "0.15", WIKI_READ_TIMEOUT_MS: "2500", WIKI_ASK_MODEL_MS: "1500", WIKI_OB_TIMEOUT_MS: "6000", WIKI_GIT_LOCK_MIN: "0.05", TZ: "UTC", PORT: "8000", ...env } });
  svc.p = p; const add = (d) => { svc.all += d; if (process.env.SHOW) process.stdout.write(d); };
  p.stdout.on("data", add); p.stderr.on("data", add); p.exited = new Promise((r) => p.on("exit", r)); return p;
}
export async function kill(sig = "SIGKILL") { const p = svc.p; if (!p) return; try { process.kill(-p.pid, sig); } catch { /* gone */ } await p.exited; svc.p = null; await sleep(30); }
export function killChild(sig = "SIGKILL") { try { const o = execFileSync("pgrep", ["-f", "generate-wiki.mjs|synthesize-notebooks"]).toString().trim().split("\n"); process.kill(+o[0], sig); return true; } catch { return false; } }
export async function http_(path, method = "GET") { try { const r = await fetch(`http://127.0.0.1:8000${path}`, { method, headers: { "x-brain-key": "lab" }, signal: AbortSignal.timeout(3000) }); return await r.json(); } catch { return null; } }
export const state = () => { try { return JSON.parse(fs.readFileSync("/wiki/.wikistate.json", "utf8")); } catch { return {}; } };
export async function idle(ms = 60000) { const t = Date.now(); while (Date.now() - t < ms) { const s = await http_("/status"); if (s && !s.running && s.last.state === "idle" && s.last.at) return s; await sleep(100); } throw new Error("not idle"); }
export async function compile(ms = 90000) { await idle(ms); const n = llm.calls.length; await http_("/recompile", "POST"); await sleep(150); const s = await idle(ms); return { s, calls: llm.calls.length - n }; }
export function wipe() { for (const f of fs.readdirSync("/wiki")) fs.rmSync(`/wiki/${f}`, { recursive: true, force: true }); }
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const reset = () => sql("DELETE FROM source_entities; DELETE FROM edges; DELETE FROM entities; DELETE FROM source_extraction_queue; DELETE FROM sources; DELETE FROM wiki_pages; DELETE FROM research_notifications;");
export const TS = (ms) => `'${new Date(ms).toISOString()}'::timestamptz`;
export const addEntity = (i, v, at) => sql(`INSERT INTO entities(id,canonical_name,normalized_name,entity_type,metadata,updated_at) VALUES (${10000 + i},'Lab ${i}','lab ${i}','person',jsonb_build_object('wiki_slug','person-lab-${i}'),${at});
 INSERT INTO sources(id,url,title,content,content_type) VALUES ('${uuid(i)}','https://lab.example/${i}','LABSOURCE${i} title','Lab ${i} is at version=${v}.','web_article');
 INSERT INTO source_entities(source_id,entity_id,confidence) VALUES ('${uuid(i)}',${10000 + i},0.9);`);
export const second = (i) => sql(`INSERT INTO sources(id,url,title,content,content_type) VALUES ('${uuid(i + 500)}','https://lab.example/${i + 500}','LABSOURCE${i + 500} title','More on it.','web_article'); INSERT INTO source_entities(source_id,entity_id,confidence) VALUES ('${uuid(i + 500)}',${10000 + i},0.8);`);
export const change = (i, v, at = "clock_timestamp()") => sql(`UPDATE sources SET content='Lab ${i} is at version=${v}.' WHERE id='${uuid(i)}'; UPDATE entities SET updated_at=${at} WHERE id=${10000 + i}`);
export const hide = (i) => sql(`UPDATE sources SET retraction_committed_at=now(), retracted_at=now() WHERE id='${uuid(i)}'`);
export const file = (i) => { try { return fs.readFileSync(`/wiki/content/person/person-lab-${i}.md`, "utf8"); } catch { return null; } };
export const row = async (i) => (await get(`SELECT body FROM wiki_pages WHERE slug='content/person/person-lab-${i}'`))[0]?.body ?? null;
export const failedLedger = () => { try { return JSON.parse(fs.readFileSync("/wiki/content/.failed-entity-ids.json", "utf8")); } catch { return []; } };
export const allFiles = (d = "/wiki/content", o = []) => { if (!fs.existsSync(d)) return o; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) allFiles(p, o); else if (e.name.endsWith(".md")) o.push(p); } return o; };
export const setState = (o) => { fs.mkdirSync("/wiki/content", { recursive: true }); fs.writeFileSync("/wiki/.wikistate.json", JSON.stringify(o)); };
export const until = async (f, ms = 60000, what = "") => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(50); } console.log(`  (until timed out: ${what})`); return false; };

/** end the transaction later: the statements run, then the transaction stays open for s seconds */
export const slowly = (q, s) => sql(`${q}; SELECT pg_sleep(${s})`);
/** the record of the pages that did not work */
export const record = () => state().failed || {};
/** compile until nothing is left to do, waiting for the pages on the record (not: record = false) */
export async function settle(max = 30, { wait = true } = {}) {
  let r;
  for (let k = 0; k < max; k++) {
    r = await compile();
    const next = Object.values(record()).map((f) => Date.parse(f.next));
    if (!r.calls && !state().unfinished && k && !(wait && next.length)) return { r, k: k + 1 };
    if (wait && next.length && !state().unfinished) await sleep(Math.max(0, Math.min(...next) - Date.now()) + 20);
  }
  return { r, k: max };
}
/** entities on the structural ledger (the service moves them to its own record) */
export const openIds = () => { try { return new Set(Object.keys(JSON.parse(fs.readFileSync("/wiki/content/.structural-failures.json", "utf8")).failures || {}).filter((k) => k.startsWith("entity:")).map((k) => Number(k.slice(7)) - 10000)); } catch { return new Set(); } };
/** compile children alive now */
export const children = () => { try { return execFileSync("pgrep", ["-f", "generate-wiki.mjs"]).toString().trim().split("\n").filter(Boolean).length; } catch { return 0; } };
