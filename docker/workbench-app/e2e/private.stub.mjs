// Stub workbench for the "Only me" e2e lab (rwr-lib-private): the Library stub's shell reads and its shared fakes (documents, the
// Library's routes, the one-source screen's routes), the Research runs fake, and the owner-private routes (private-fake.mjs), so the
// vitest suite (test/private.test.tsx) and this lab drive the same back end. Three people: alice (owns the planted private rows), bob
// (owns three of his own) and admin (signed in, owns nothing: a non-owner admin).
//   POST /__mode/<alice|bob|admin>       who the next requests belong to
//   POST /__reset                        the planted data again, empty log, mode alice
//   POST /__plant/<person>/<n>           n more private claims for that person (newer than the rest); body {text} is their text
//   POST /__sources/<person>/<n>        exactly n moved sources for that person (tied created_at, both kinds); the rest of theirs are removed
//   POST /__drop/<person>                every private row of that person is removed
//   GET  /__log                          every request seen (method, url, mode, the door key present, the cache header the browser sent)
//   GET  /__db                           alice's planted ids (claims, jobs, sources) and the marks
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createLibraryFake, SRC_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";
import { createRunsFake } from "./runs-fake.mjs";
import { createPrivateFake, PRIV_MARK, BOB_MARK } from "./private-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const runs = createRunsFake();
const priv = createPrivateFake();
const PEOPLE3 = { ...PEOPLE, admin: { sub: "u-admin", key: "k-x", name: "Admin Nobody" } };
let mode = "alice";
let log = [];

http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    if (p === "/__log") return json(log);
    if (p === "/__db") return json({ alice: priv.ownerRows("alice"), bob: priv.ownerRows("bob"), ids: { SRC_PRIVATE_A, PRIVATE_MARKER, PRIV_MARK, BOB_MARK } });
    if (p === "/__reset") { docs.reset(); lib.reset(); priv.reset(); log = []; mode = "alice"; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE3[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__plant\/(\w+)\/(\d+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { priv.plantClaims(m[1], Number(m[2]), typeof body.text === "string" ? body.text : "extra"); return json({ ok: true }); }
    m = /^\/__sources\/(\w+)\/(\d+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { priv.setSources(m[1], Number(m[2]), { tie: 4 }); return json({ ok: true }); }
    m = /^\/__drop\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { priv.dropAll(m[1]); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, cache: req.headers["cache-control"] ?? null });
    const me = PEOPLE3[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    if (p === "/workbench/contract/saved") return json({ items: [], total: 0, unread: 0 }); // Saved sits above the private material (rwr-lib-saved-fid): nothing saved in this lab
    if (p === "/workbench/contract/saved/favourites-by-topic") return json({ groups: [], total: 0 });
    const pv = priv.handle(mode, req.method, req.url);
    if (pv) return json(pv.body, pv.status, pv.headers);
    const r = lib.handle(mode, req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body) ?? runs.handle(req.method, req.url, body, me.sub);
    if (r && !r.stream) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
