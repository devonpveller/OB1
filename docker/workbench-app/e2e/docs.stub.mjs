// Stub workbench for the Documents screen's e2e lab (rwr-docs-list): the shell's reads, the account's UI state keys,
// and the documents back end from docs-fake.mjs (the same fake the vitest suite drives). Records every request.
//   POST /__mode/<alice|bob>   who the next requests belong to
//   POST /__reset              the planted data again, empty accounts and log
//   GET  /__log                every request seen (method, url, mode, whether the door key was present)
//   GET  /__db                 the fake's documents (path, owner, history, raw file once saved), trail and queued research, for the driver's checks
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { createChangesFake } from "./changes-fake.mjs";
import { createVersionsFake } from "./versions-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
// The document screen mounts the References and Coverage tabs, which read three routes on every open: the pending references,
// the document's references and its gaps. gaps-fake.mjs answers them with nothing planted (empty), with the server's shapes and
// its 400/404 rules; without them the editor e2e's console held three 404s (rw-e2e-sronly-404).
const ownsDoc = (who, path) => { const d = fake.db().docs.get(path); return !!d && d.owner === who.sub; };
const gaps = createGapsFake({ ownsDocument: ownsDoc, isListed: ownsDoc });
// rw-e2e-reds-v10: the editor reads GET /workbench/documents/changes?path=&state=open on every open (the changes bar); the stub had no route, so the
// console held a 404 and a tab raised an alert. changes-fake.mjs (the review e2e's fake, ported from the real route) answers it, nothing planted.
const chg = createChangesFake({ docs: fake });
// ... and the History tab reads documents/versions (versions-fake.mjs, the history e2e's fake); the Export tab reads export/about and exports?path= (the shapes
// test/details-export.test.tsx's fake uses: the styles, and the person's past runs - none here).
const vers = createVersionsFake({ docs: fake });
let mode = "alice";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent", "ui.documents_sort", "ui.kept_query.documents"];
// the registry's rule for the sort (init-documents-sort.sql: an enum), and the version check of user_setting_set (a stale one is 409)
const SORTS = ["edited", "title", "folder"];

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
      return json({ docs: [...db.docs].map(([path, d]) => ({ path, owner: d.owner, title: d.title, history: d.history, raw: d.raw ?? null })), trail: db.trail, research: db.research });
    }
    if (p === "/__reset") { fake.reset(); gaps.reset(); chg.reset(); vers.reset(); log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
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
      if (req.method === "PUT") {
        if (k === "ui.documents_sort" && !SORTS.includes(body.value)) return json({ error: "must be one of " + JSON.stringify(SORTS) }, 400);
        if (body.version !== undefined && body.version !== n - 1) return json({ error: "the setting changed since it was read" }, 409);
        acct.set(k, { value: body.value, version: n }); return json({ key: k, value: body.value, version: n });
      }
    }
    // the lifecycle routes take JSON only (documents_lifecycle.ts jsonOnly)
    if (["/workbench/documents/unarchive", "/workbench/documents/delete-forever", "/workbench/documents/empty-trash"].includes(p)
      && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "this route takes application/json" }, 415);
    const gapsRoute = p.startsWith("/workbench/contract/gaps") || p === "/workbench/contract/documents/coverage" || p === "/workbench/contract/documents/pending-refs"
      || (p === "/workbench/documents/references" && req.method === "GET");
    if (gapsRoute) { const g = gaps.handle(me, req.method, req.url, body); if (g) return json(g.body, g.status); }
    if (p.startsWith("/workbench/documents/changes")) { const cr = chg.handle(mode, req.method, req.url, body); if (cr) return json(cr.body, cr.status); }
    if (p === "/workbench/export/about" && req.method === "GET") return json({ styles: [{ key: "ieee", title: "IEEE", default: true }, { key: "apa", title: "APA", default: false }] });
    if (p === "/workbench/exports" && req.method === "GET") return json({ exports: [] });
    const vr = vers.handle(mode, req.method, req.url, body);
    if (vr) return json(vr.body, vr.status);
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
