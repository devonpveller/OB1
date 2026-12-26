// Stub workbench for the Find sources lab (rwr-doc-find-tool), built on refs.stub.mjs: the same fake, a port from STUB_PORT, kept-query keys accepted (unless /__nokey),
//   POST /__cands {lists:{<query>:[candidate...]}}   the search read answers these (by exact query text); null = the refs fake's own
//   POST /__hubs {titles:[...]}   the topics the coverage read answers;  POST /__delay {ms}   every search read waits;  GET /__stats  most search reads in flight at once, and how many were made
//   POST /__nokey {on}   the database has no ui.kept_query.find yet (the list leaves it out and a write is a 404)
// (original header follows) Stub workbench for the References tab's e2e lab (rwr-doc-refs): the shell's reads, the account's UI state keys,
// and the documents + references back end from refs-fake.mjs (the same fake the vitest suite drives). Records every request.
//   POST /__mode/<alice|bob>   who the next requests belong to
//   POST /__reset              the planted data again, empty accounts and log
//   GET  /__log                every request seen (method, url, mode, whether the door key was present)
//   GET  /__db                 the fake's documents (path, owner, history, raw file once saved), the queue, the holders and the records, for the driver's checks
//   POST /__revision/<source>  the source gets a newer revision (body: { content })
import http from "node:http";
import { createRefsFake, PEOPLE } from "./refs-fake.mjs";
import { createChangesFake } from "./changes-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createRefsFake();
const chg = createChangesFake({ docs: fake.base }); // the document screen reads its changes at open (routes/documents_changes.ts GET /changes): served from the first request
let mode = "alice";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent", "ui.kept_query.ctrl_k", "ui.kept_query.library", "ui.kept_query.documents", "ui.kept_query.podcasts", "ui.kept_query.imports", "ui.kept_query.shifting", "ui.kept_query.runs", "ui.kept_query.find"];
let aborted = 0, searchFail = false, lists = null, hubs = [], delay = 0, inFlight = 0, maxInFlight = 0, searches = 0, noKey = false;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      const db = fake.db();
      return json({ docs: [...db.docs].map(([path, d]) => ({ path, owner: d.owner, title: d.title, history: d.history, raw: d.raw ?? null })), trail: db.trail, research: db.research,
        pending: [...db.refs.pending.values()], holders: Object.fromEntries(db.refs.holders), records: [...db.refs.records.values()] });
    }
    if (p === "/__reset") { aborted = 0; searchFail = false; lists = null; hubs = []; delay = 0; inFlight = 0; maxInFlight = 0; searches = 0; noKey = false; fake.reset(); chg.reset(); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
    if (p === "/__cands") { let c = {}; try { c = JSON.parse(raw); } catch { /* ignore */ } lists = c.lists ?? null; return json({ ok: true }); }
    if (p === "/__hubs") { let c = {}; try { c = JSON.parse(raw); } catch { /* ignore */ } hubs = c.titles ?? []; return json({ ok: true }); }
    if (p === "/__delay") { let c = {}; try { c = JSON.parse(raw); } catch { /* ignore */ } delay = Number(c.ms) || 0; return json({ ok: true }); }
    if (p === "/__nokey") { let c = {}; try { c = JSON.parse(raw); } catch { /* ignore */ } noKey = !!c.on; return json({ ok: true }); }
    if (p === "/__searchfail") { let c = {}; try { c = JSON.parse(raw); } catch { /* ignore */ } searchFail = !!c.on; return json({ ok: true }); }
    if (p === "/__stats") return json({ maxInFlight, searches, aborted });
    const rv = /^\/__revision\/([0-9a-f-]{36})$/.exec(p);
    if (rv) { let c = {}; try { c = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ } fake.addRevision(rv[1], String(c.content ?? "")); return json({ ok: true }); }
    const m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/saved/of-item") return json({ saved: [] }); // rwr-saved: the Save buttons read how this person saved an item (nothing yet)
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    const acct = account[mode];
    if (p === "/workbench/contract/documents/coverage") return json({ path: "x", computed_at: "2026-12-26T00:00:00.000Z", sessions: [], hubs: hubs.map((t, i) => ({ centre: { slug: `content/topic/t${i}`, title: t }, seeds: [], links: [], thin: false, contested: false, sources: 1, why: [] })) });
    if (p === "/workbench/documents/candidates" && searchFail) return json({ error: "boom" }, 500);
    if (p === "/workbench/documents/candidates" && lists) {
      searches++; inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      let left = false; res.on("close", () => { if (!res.writableFinished && !left) { left = true; inFlight--; aborted++; } }); // a request the page gave up (aborted) is no longer in flight
      if (delay) await sleepMs(delay);
      if (left) return;
      left = true; inFlight--;
      const q = u.searchParams.get("q") ?? "";
      return json({ query: q, refinery_id: null, candidates: lists[q] ?? [] });
    }
    if (p === "/workbench/contract/saved" && req.method === "POST") return json({ id: "5a0e0000-0000-4000-8000-000000000001", item_kind: body.item_kind, item_id: body.item_id, kind: body.kind }, 201);
    if (p === "/workbench/settings" && req.method === "GET") {
      return json({ admin: false, settings: UI_KEYS.filter((k) => !(noKey && k === "ui.kept_query.find")).map((k) => ({ key: k, value: acct.get(k)?.value ?? null, version: acct.get(k)?.version ?? 0 })) });
    }
    const sm = /^\/workbench\/settings\/(.+)$/.exec(p);
    if (sm) {
      const k = decodeURIComponent(sm[1]);
      if (!UI_KEYS.includes(k) || (noKey && k === "ui.kept_query.find")) return json({ error: `${k} is not a setting` }, 404);
      const n = (acct.get(k)?.version ?? 0) + 1;
      if (req.method === "DELETE") { acct.set(k, { value: null, version: n }); return json({ key: k, value: null, version: n }); }
      if (req.method === "PUT") { acct.set(k, { value: body.value, version: n }); return json({ key: k, value: body.value, version: n }); }
    }
    // the lifecycle routes take JSON only (documents_lifecycle.ts jsonOnly)
    if (["/workbench/documents/unarchive", "/workbench/documents/delete-forever", "/workbench/documents/empty-trash"].includes(p)
      && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "this route takes application/json" }, 415);
    if (p.startsWith("/workbench/documents/changes")) { const cr = chg.handle(mode, req.method, req.url); if (cr) return json(cr.body, cr.status); }
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(Number(process.env.STUB_PORT || 9000), () => console.log("stub up"));
