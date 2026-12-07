// Stub workbench for the Your data e2e lab (rwr-data-export): the shell's reads plus the data-export back end (the shared fake, export-fake.mjs, that
// the vitest suite test/your-data.test.tsx drives too), per "mode" (the person the stub pretends the request belongs to).
//   POST /__mode/<alice|bob>      who the next requests belong to
//   POST /__reset                 no exports, alice
//   POST /__advance               body {id?, fail?}: the background step (queued -> running -> ready); the real server does it on its own
//   POST /__expire/<id>           the expiry sweep for one export
//   GET  /__log                   every request seen (method, url, mode, whether the door key was present)
//   GET  /__jobs                  every export (all owners), for the driver's checks
// A GET of an export's file answers the zip bytes of the OWNER's marker (application/zip), or the same 404 as a missing one.
import http from "node:http";
import { PEOPLE } from "./docs-fake.mjs";
import { createExportFake } from "./export-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createExportFake();
let mode = "alice";
let log = [];

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "invalid request" }, 400); }
    if (p === "/__log") return json(log);
    if (p === "/__jobs") return json(fake.jobs());
    if (p === "/__reset") { fake.reset(); log = []; mode = "alice"; return json({ ok: true }); }
    if (p === "/__advance") { fake.advance(body.id, { fail: body.fail === true }); return json({ ok: true }); }
    let m = /^\/__expire\/([^/]+)$/.exec(p);
    if (m) { fake.expire(m[1]); return json({ ok: true }); }
    m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/settings") return json({ admin: false, settings: [] }); // the shell reads the account's keys (appearance): none stored
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    const r = fake.handle(me, req.method, req.url, body);
    if (r) {
      if (typeof r.body === "string") { res.writeHead(r.status, { "content-type": "application/zip", ...(r.headers ?? {}) }); return res.end(r.body); }
      return json(r.body, r.status, r.headers);
    }
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
