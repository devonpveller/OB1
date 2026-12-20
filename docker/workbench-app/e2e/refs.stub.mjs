// Stub workbench for the References tab's e2e lab (rwr-doc-refs): the shell's reads, the account's UI state keys,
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
// rw-e2e-reds-v10: the editor reads GET /workbench/documents/changes?path=&state=open on every open; the stub had no route (a console 404).
// changes-fake.mjs (ported from the real route, the review e2e drives it too) answers it with nothing planted.
const chg = createChangesFake({ docs: fake.base });
let mode = "alice";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent"];

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      const db = fake.db();
      return json({ docs: [...db.docs].map(([path, d]) => ({ path, owner: d.owner, title: d.title, history: d.history, raw: d.raw ?? null })), trail: db.trail, research: db.research,
        pending: [...db.refs.pending.values()], holders: Object.fromEntries(db.refs.holders), records: [...db.refs.records.values()] });
    }
    if (p === "/__reset") { fake.reset(); chg.reset(); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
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
    if (p === "/workbench/settings" && req.method === "GET") {
      return json({ admin: false, settings: UI_KEYS.map((k) => ({ key: k, value: acct.get(k)?.value ?? null, version: acct.get(k)?.version ?? 0 })) });
    }
    const sm = /^\/workbench\/settings\/(.+)$/.exec(p);
    if (sm) {
      const k = decodeURIComponent(sm[1]);
      if (!UI_KEYS.includes(k)) return json({ error: "not a setting" }, 404);
      const n = (acct.get(k)?.version ?? 0) + 1;
      if (req.method === "DELETE") { acct.set(k, { value: null, version: n }); return json({ key: k, value: null, version: n }); }
      if (req.method === "PUT") { acct.set(k, { value: body.value, version: n }); return json({ key: k, value: body.value, version: n }); }
    }
    // the lifecycle routes take JSON only (documents_lifecycle.ts jsonOnly)
    if (["/workbench/documents/unarchive", "/workbench/documents/delete-forever", "/workbench/documents/empty-trash"].includes(p)
      && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "this route takes application/json" }, 415);
    if (p.startsWith("/workbench/documents/changes")) { const cr = chg.handle(mode, req.method, req.url, body); if (cr) return json(cr.body, cr.status); }
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
