// node --test recipes/entity-wiki/generate-wiki.child.test.mjs
// rw-wiki-compile-portions: the REAL generate-wiki.mjs as the wiki-service starts it (a message channel, a time budget) and as a
// person starts it, against a small database and a small model. What is reported, when, and whose fault it is.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "generate-wiki.mjs");
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const db = {};
const reset = () => Object.assign(db, { rows: new Map(), log: [], down: false, silent: false, badSource: null, badRow: null, hideRow: null, model: () => ({ text: null }), ask: () => 200, asked: 0, calls: 0, names: {}, gone: new Set(), bare: new Set(), pageMs: 0, edition: 1, hidden: new Set(), downAt: null });
reset();
const sourcesOf = (id) => (id === 1 ? [101, 102] : [100 + id]);
const src = (n) => ({ id: uuid(n), url: `https://x.example/${n}`, title: `Source ${n}`, content: `Text of source ${n}, edition ${db.edition}.`, content_type: "web_article", created_at: "2026-12-01T00:00:00Z", metadata: {} });
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const u = decodeURIComponent(req.url);
    const send = (code, o, h = {}) => { res.writeHead(code, { "content-type": "application/json", ...h }); res.end(JSON.stringify(o)); };
    if (u.startsWith("/v1/")) {
      if (!/chat/.test(u)) return send(200, { data: [{ id: "m" }] });
      const text = JSON.parse(raw).messages.at(-1).content;
      if (text === "Answer with OK.") { db.asked++; const a = db.ask(); return a ? send(a, { choices: [] }) : undefined; }
      db.calls++;
      const name = /Entity (\d+)/.exec(text)?.[1];
      const m = db.model(Number(name));
      if (m.code) return send(m.code, { error: "no" });
      return setTimeout(() => send(200, { choices: [{ message: { content: m.text ?? `# Entity ${name}\n\n## Summary\n\nWritten.\n` } }] }), db.pageMs);
    }
    if (u.startsWith("/health")) return send(200, "ok");
    if (db.silent) return undefined;
    if (db.downAt?.test(u)) db.down = true;
    if (db.down) return req.socket.destroy();
    const id = Number(/(?:entity_id|[?&]id)=eq\.(\d+)/.exec(u)?.[1]);
    if (/\/entities\?.*select=id&limit=1/.test(u)) return send(200, [{ id: 1 }]);
    if (/\/entities\?.*id=eq/.test(u)) return send(200, req.method === "PATCH" || !db.gone.has(id) ? [{ id, canonical_name: db.names[id] || `Entity ${id}`, entity_type: "person", metadata: { wiki_slug: `person-e-${id}` }, updated_at: "2026-12-24T00:00:00Z" }] : []);
    if (/\/source_entities\?/.test(u) && /retraction_committed_at=not/.test(u)) return send(200, sourcesOf(id).filter((n) => db.hidden.has(n)).map((n) => ({ source_id: uuid(n) })));
    if (/\/source_entities\?/.test(u)) return send(200, db.bare.has(id) ? [] : sourcesOf(id).map((n) => ({ source_id: uuid(n), confidence: 0.9, created_at: "2026-12-01T00:00:00Z", sources: src(n) })));
    if (/\/sources\?/.test(u)) {
      if (db.badSource && u.includes(uuid(db.badSource))) return send(500, { code: "57014", message: "canceling statement due to statement timeout" });
      return send(200, [...u.matchAll(/0{8}-0000-4000-8000-0*(\d+)/g)].map((m) => src(Number(m[1]))));
    }
    if (/\/wiki_pages/.test(u)) {
      if (req.method !== "POST") return send(200, []);
      const list = JSON.parse(raw);
      if (db.badRow && list.some((r) => r.slug.includes(db.badRow))) return send(503, { message: "busy" });
      const kept = list.filter((r) => !(db.hideRow && r.slug.includes(db.hideRow)));
      for (const r of kept) { db.rows.set(r.slug, r); db.log.push(`row ${r.slug}`); }
      return send(201, kept.map((r) => ({ slug: r.slug })));
    }
    return send(200, []);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
test.after(() => { server.closeAllConnections(); server.close(); });
const URL_ = `http://127.0.0.1:${server.address().port}`;

async function run(ids, { script = SCRIPT, parent = true, args = [], env = {}, vault = mkdtempSync(join(tmpdir(), "gw-child-")), on = () => {}, node = [] } = {}) {
  const out = join(vault, "content");
  const messages = [];
  const p = spawn(process.execPath, [...node, script, "--ids", ids.join(","), "--include-sources", "--no-graph", "--out-dir", out, ...args], {
    cwd: vault, stdio: ["ignore", "pipe", "pipe", ...(parent ? ["ipc"] : [])],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, OPEN_BRAIN_URL: URL_, OPEN_BRAIN_SERVICE_KEY: "k", LLM_API_KEY: "k", LLM_BASE_URL: `${URL_}/v1`, LLM_MODEL: "m", LLM_RETRY_BACKOFF_MS: "1", WIKI_GIT_DIR: vault, OB_WIKI_OUT_DIR: out, WIKI_READ_TIMEOUT_MS: "1000", WIKI_ASK_MODEL_MS: "1000", WIKI_PAGES_SYNC_TIMEOUT_MS: "1000", ...env },
  });
  let text = "";
  p.stdout.on("data", (d) => { text += d; }); p.stderr.on("data", (d) => { text += d; });
  if (parent) p.on("message", (m) => { messages.push(m); db.log.push(m.end !== undefined ? `end ${m.end}` : m.start !== undefined ? `start ${m.start}` : "page"); on(m, p); });
  const fuse = setTimeout(() => p.kill("SIGKILL"), 30_000);
  const code = await new Promise((r) => p.on("exit", r));
  clearTimeout(fuse);
  await new Promise((r) => setTimeout(r, 50));
  return { code, messages, ends: messages.filter((m) => "end" in m), text, vault, out };
}
const json = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

test("each page is started, named and ended; `end` comes after its row and the rows of the source pages it cites", async () => {
  reset();
  const r = await run([1, 2]);
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(r.messages, [{ start: 1 }, { page: "content/person/person-e-1" }, { end: 1, ok: true }, { start: 2 }, { page: "content/person/person-e-2" }, { end: 2, ok: true }]);
  const at = (x) => db.log.indexOf(x);
  for (const [i, s] of [[1, [101, 102]], [2, [102]]]) {
    assert.ok(at(`row content/person/person-e-${i}`) >= 0 && at(`row content/person/person-e-${i}`) < at(`end ${i}`));
    for (const n of s) assert.ok(at(`row content/source/${uuid(n)}`) >= 0 && at(`row content/source/${uuid(n)}`) < at(`end ${i}`));
  }
});

test("a page and a source page that exist already are sent before `end`, too, not with some later page's rows", async () => {
  reset();
  const { vault } = await run([2]);
  db.edition = 2; db.log = [];
  await run([2, 3], { vault });
  const at = db.log.indexOf(`row content/source/${uuid(102)}`);
  assert.ok(at >= 0 && at < db.log.indexOf("end 2"), db.log.join());
});

test("a source that is hidden while the page is written is named in the report", async () => {
  reset(); db.hidden.add(101);
  assert.deepEqual((await run([1, 2])).ends, [{ end: 1, ok: true, without: [uuid(101)] }, { end: 2, ok: true }]);
});

test("nothing to write is an end, too: the entity is gone, or there is no evidence", async () => {
  reset(); db.gone.add(1); db.bare.add(2);
  const r = await run([1, 2]);
  assert.deepEqual(r.ends, [{ end: 1, ok: true }, { end: 2, ok: true }]);
  assert.equal(db.calls, 0);
});

test("the clock ends the run before a page, never before the first one", async () => {
  reset(); db.pageMs = 300;
  const r = await run([1, 2, 3, 4, 5, 6], { args: ["--budget-ms", "500"] });
  assert.equal(r.code, 0);
  const n = r.ends.length;
  assert.ok(n >= 1 && n < 6 && r.ends.every((m, i) => m.end === i + 1 && m.ok), JSON.stringify(r.messages));
  assert.deepEqual((await run([3, 4], { args: ["--budget-ms", "100"] })).ends.map((m) => m.end), [3]);
});

test("E3: a source that can never be read costs its source page only: the page itself is current, its other source is there, the next page goes on", async () => {
  reset(); db.badSource = 101;
  const r = await run([1, 2]);
  assert.equal(r.ends[0].end, 1);
  assert.equal(r.ends[0].written, true, "the service does not count it towards three in a row");
  assert.match(r.ends[0].why, /the page is written, but not every page it cites: sources .*0101: .*statement timeout/);
  assert.ok(!r.ends[0].ok && !r.ends[0].away);
  assert.deepEqual(r.ends[1], { end: 2, ok: true });
  assert.ok(db.rows.has("content/person/person-e-1") && existsSync(join(r.out, "person/person-e-1.md")));
  assert.ok(db.rows.has(`content/source/${uuid(102)}`) && !db.rows.has(`content/source/${uuid(101)}`));
});

test("the database is away, or accepts and never answers: away, and the run ends there", async () => {
  for (const how of ["down", "silent"]) {
    reset();
    const r = await run([1, 2, 3], { on: (m) => { if (m.end === 1) db[how] = true; } });
    assert.deepEqual(r.ends[0], { end: 1, ok: true });
    assert.equal(r.ends.length, 2, how);
    assert.match(r.ends[1].away, /the database does not answer/);
  }
});

test("the page's own row lands before its source pages are read: a database that goes away exactly between the two", async () => {
  reset();
  const { vault, out } = await run([2]); // the page exists: an update waits for its row
  db.model = () => ({ text: "# Entity 2\n\n## Summary\n\nNew text.\n" });
  db.downAt = /\/sources\?select=id,url,title,content/;
  const r = await run([2], { vault });
  assert.match(r.ends[0].away, /the database does not answer/);
  assert.match(db.rows.get("content/person/person-e-2").body, /New text/, "the row is there");
  assert.match(readFileSync(join(out, "person/person-e-2.md"), "utf8"), /New text/);
});

test("the model: a refused key, a dead model and a full queue are away; a page that fails while the model answers is that page's", async () => {
  const all = (code) => () => ({ code });
  for (const [name, model, ask, want] of [
    ["key refused", all(401), () => 401, /^away .*HTTP 401/], ["request refused", all(400), () => 400, /^away .*HTTP 400/], ["dead behind a living gateway", all(503), () => 503, /^away .*HTTP 503/],
    ["queue longer than the question waits", all(503), () => 0, /^away .*(timeout|aborted)/i], ["only long prompts fail", all(503), () => 200, /why/], ["one refused prompt", all(400), () => 200, /why/], ["empty replies", () => ({ text: " " }), () => 200, /why/],
  ]) {
    reset(); db.model = model; db.ask = ask;
    const r = await run([1, 2]);
    assert.match(r.ends.map((m) => (m.away ? `away ${m.away}` : m.ok ? "ok" : "why")).join(), want, name);
    assert.equal(r.ends.length, r.ends[0].away ? 1 : 2, name);
    assert.ok(db.asked >= 1, name);
    assert.doesNotMatch(r.text, /\[notify\] transient: LLM call failing for this task/, "the service names a page once, not at every try");
  }
  reset(); db.model = () => ({ text: "no heading" });
  const r = await run([1]);
  assert.match(r.ends[0].why, /page parser/);
  assert.ok(!("written" in r.ends[0]));
  assert.equal(db.asked, 0, "a reply IS an answer");
  assert.ok(!existsSync(join(r.out, ".structural-failures.json")) && !existsSync(join(r.out, ".failed-entity-ids.json")), "the service keeps the record, not this process");
});

test("a row that does not land stands on the retry record before `end`; a row nobody accounts for means the page did not work", async () => {
  reset(); db.badRow = "person-e-1";
  let seen = null;
  const vault = mkdtempSync(join(tmpdir(), "gw-child-"));
  const r = await run([1, 2], { vault, on: (m) => { if (m.end === 1) seen = json(join(vault, "content/.unsynced-rows.json")); } });
  assert.deepEqual(r.ends, [{ end: 1, ok: true }, { end: 2, ok: true }]);
  assert.ok(seen?.rows["content/person/person-e-1"], "recorded at once, not at the end of the run");
  assert.equal(seen.rows["content/person/person-e-1"].attempts, 1);
  assert.equal(json(join(r.out, ".unsynced-rows.json")).rows["content/person/person-e-1"].attempts, 1, "and counted once");
  reset(); db.hideRow = "person-e-1";
  assert.match((await run([1])).ends[0].why, /did not land and is on no record/);
});

test("a disk without room is not the page's fault", async () => {
  reset();
  const patch = join(mkdtempSync(join(tmpdir(), "gw-patch-")), "full.mjs");
  writeFileSync(patch, `import fs from "node:fs"; const w = fs.writeFileSync; fs.writeFileSync = (f, ...a) => { if (/person-e-2/.test(String(f))) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }); return w(f, ...a); };`);
  const r = await run([1, 2, 3], { node: ["--import", pathToFileURL(patch).href] });
  assert.deepEqual(r.ends[0], { end: 1, ok: true });
  assert.match(r.ends[1].away, /files cannot be written \(ENOSPC\)/);
  assert.equal(r.ends.length, 2);
});

test("the parent is gone while the model writes: the child stops, and nothing of that page is written", async () => {
  reset(); db.pageMs = 600;
  const r = await run([1, 2, 3], { on: (m, p) => { if (m.start === 2) setTimeout(() => p.disconnect(), 100); } });
  assert.equal(r.code, 1);
  await new Promise((x) => setTimeout(x, 800));
  assert.ok(db.rows.has("content/person/person-e-1"));
  assert.ok(!db.rows.has("content/person/person-e-2") && !existsSync(join(r.out, "person/person-e-2.md")));
  assert.equal(db.calls, 2);
});

test("run by hand, without a parent: no questions, the two ledgers keep what failed, as before", async () => {
  reset(); db.model = (i) => (i === 2 ? { code: 503 } : i === 3 ? { text: "no heading" } : {}); db.badSource = 104; db.names[4] = "Entity 4\nwith a second line";
  const r = await run([1, 2, 3, 4], { parent: false });
  assert.equal(r.code, 3, r.text);
  assert.deepEqual(json(join(r.out, ".failed-entity-ids.json")), [2]);
  assert.deepEqual(Object.keys(json(join(r.out, ".structural-failures.json")).failures), ["entity:3"]);
  assert.equal(db.asked, 0);
  assert.match(r.text, /leaf-page emission failed/);
  assert.match(r.text, /incremental: 2 regenerated, 1 transient failure\(s\) \(ledgered\), 1 structural failure\(s\)/);
  assert.ok(db.rows.has("content/person/person-e-1") && db.rows.has("content/person/person-e-4") && db.rows.has(`content/source/${uuid(101)}`));
  db.model = () => ({});
  assert.equal((await run([2], { parent: false, vault: r.vault })).code, 0);
  assert.deepEqual(json(join(r.out, ".failed-entity-ids.json")), []);
});

test("the notebook step ends, too, when the database accepts and never answers", async () => {
  reset(); db.silent = true;
  const t = Date.now();
  const r = await run([], { script: join(dirname(SCRIPT), "../wiki-synthesis/scripts/synthesize-notebooks.mjs"), parent: false });
  assert.ok(r.code > 0 && Date.now() - t < 20_000, `${r.code} after ${Date.now() - t} ms`);
  assert.match(r.text, /timeout/);
});
