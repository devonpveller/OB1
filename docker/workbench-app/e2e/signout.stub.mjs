// Stub workbench for the Sign out e2e lab (rwr-signout-button; a copy of library.stub.mjs plus the logout address, GET /__logout and
//   POST /__delete/<ok|500|hang>  what a DELETE of library.recent answers: fine, a hostile 500 body, or never).
// Stub workbench for the Library shell e2e lab (rwr-lib-shell): the shell's reads and the two shared fakes the vitest suite
// (test/library.test.tsx) drives - the documents back end (docs-fake.mjs) and the Library's own routes (library-fake.mjs:
// the account's UI keys, source-states, search, the to-place queue) - so the two cannot drift.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__lifecycle/<source id>/<state> change a shared source's state (active, suppressed, unlinked) or erase it ("erased")
//   POST /__rename/<source id>            body {title}: the shared source's title (a long one, to try the layout)
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys, as another browser would
//   POST /__signout/<0|1>                 the identity answers "not signed in" (1) or the person again (0)
//   POST /__shot/<name>                   body: a PNG in base64; written to /shots when the lab mounts it
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present)
//   GET  /__db                            the to-place rows (all owners), both accounts, and the planted ids
import http from "node:http";
import { writeFileSync, existsSync } from "node:fs";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let mode = "alice";
let log = [];
let deleteMode = "ok";
let signedOut = false; // POST /__signout/1: the identity answers "not signed in" (whoami 401, auth/me signed_in false)


http.createServer((req, res) => {
  const json = (o, s = 200, h = {}) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store", ...h }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    let body = {};
    let m0;
    if (!/^\/__shot\//.test(p)) { try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); } }
    if (p === "/__log") return json(log);
    if (p === "/__db") {
      return json({ pending: lib.pendingRows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") },
        ids: { SRC: Array.from({ length: 12 }, (_, i) => SRC(i + 1)), SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER } });
    }
    m0 = /^\/__signout\/([01])$/.exec(p);
    if (m0) { signedOut = m0[1] === "1"; return json({ signedOut }); }
    if (/^\/__shot\//.test(p)) { if (existsSync("/shots")) writeFileSync("/shots/" + p.slice(8).replace(/[^\w.-]/g, "_") + ".png", Buffer.from(raw, "base64")); return json({ ok: true }); }
    m0 = /^\/__delete\/(ok|500|hang)$/.exec(p);
    if (m0) { deleteMode = m0[1]; return json({ deleteMode }); }
    if (p === "/workbench/__logout") { log.push({ method: "GET", url: "/workbench/__logout", mode }); signedOut = true; res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Signed out</title><p>Signed out (lab)</p>"); }
    if (p === "/__reset") { deleteMode = "ok"; docs.reset(); lib.reset(); saved.reset(); log = []; mode = "alice"; signedOut = false; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__lifecycle\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { if (m[2] === "erased") lib.erase(m[1]); else lib.setLifecycle(m[1], m[2]); return json({ ok: true }); }
    m = /^\/__rename\/([^/]+)$/.exec(p);
    if (m) { lib.rename(m[1], String(body.title ?? "")); return json({ ok: true }); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
    const me = PEOPLE[mode];
    if (req.method === "DELETE" && p.includes("library.recent")) {
      if (deleteMode === "500") return json({ error: "relation library_secret does not exist (db-internal-9f3a)" }, 500);
      if (deleteMode === "hang") return; // never answered
    }
    if (p === "/workbench/workspace/whoami") return signedOut ? json({ error: "sign in" }, 401) : json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    // V8 landing R8: the Insights tab (rwr-ins-ui-a) decides its first run from GET .../attention/insights/tracked (insights-data.ts readTracked); the same first-run answer as the switch above
    if (p === "/workbench/contract/attention/insights/tracked" && req.method === "GET") return json({ state: "off", learning: false, asked: false, rows: 0, oldest_at: null, untracked: [] });
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: !signedOut, kind: signedOut ? "anonymous" : "user", subject_sub: signedOut ? null : me.sub, name: me.name, logout: "/workbench/__logout" });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    if (p === "/workbench/contract/library/recent") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/library/waiting-claims") return json({ claims: [], total: 0 });
    const r = lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
