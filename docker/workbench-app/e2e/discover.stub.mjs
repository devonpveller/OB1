// Stub workbench for the Discover e2e lab (rwr-lib-discover): the Library stub (library.stub.mjs) with the Discover routes, which live in
// the same shared fake (library-fake.mjs: GET contract/neighbours, GET contract/claims), plus two controls:
//   POST /__pages800                      replace the library's pages with 800 (five topics holding 195, 195, 195, 195 and 15 sources)
//   POST /__edge/<claim>/<source>/<type>  add a claim-to-source edge (type may be empty)
//   POST /__focus                         rwr-discover-focus: pages and typed claims whose centres have 1, 3, 7, 14 and 18 real neighbours (lib.plantFocus)
//   POST /__failtopics/<on|off>           fix round 2 (F3): while on, the page-graph walk around a SOURCE page (the centre's "topics it sits in"
//                                         read, GET contract/neighbours?id=content/source/...) answers 500 with server text the page must never show
// (the Library stub's own header follows)
// Stub workbench for the Library shell e2e lab (rwr-lib-shell): the shell's reads and the two shared fakes the vitest suite
// (test/library.test.tsx) drives - the documents back end (docs-fake.mjs) and the Library's own routes (library-fake.mjs:
// the account's UI keys, source-states, search, the to-place queue) - so the two cannot drift.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__lifecycle/<source id>/<state> change a shared source's state (active, suppressed, unlinked) or erase it ("erased")
//   POST /__rename/<source id>            body {title}: the shared source's title (a long one, to try the layout)
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys, as another browser would
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present)
//   GET  /__db                            the to-place rows (all owners), both accounts, and the planted ids
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createSavedFake } from "./saved-fake.mjs";
import { createLibraryFake, SRC, SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER, SRC_PRIVATE_A, CLAIM_TORQUE, CLAIM_LOST } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const lib = createLibraryFake({ docs });
const saved = createSavedFake();
let mode = "alice";
let log = [];
let failTopics = false;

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
    if (p === "/__db") {
      return json({ pending: lib.pendingRows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") },
        ids: { SRC: Array.from({ length: 12 }, (_, i) => SRC(i + 1)), SRC_HIDDEN, SRC_CUT, SRC_GONE, SRC_HELD_A, CLAIM_SHARED, CLAIM_PRIVATE_A, PRIVATE_MARKER, SRC_PRIVATE_A, CLAIM_TORQUE, CLAIM_LOST } });
    }
    if (p === "/__reset") { docs.reset(); lib.reset(); saved.reset(); log = []; mode = "alice"; failTopics = false; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    m = /^\/__joined\/([^/]+)\/(\d+)$/.exec(p); // rwr-lib-discover-fid: the source/claim joined N days ago (09:00 UTC)
    if (m) { lib.setJoined(m[1], new Date(Math.floor(Date.now() / 86400e3) * 86400e3 - Number(m[2]) * 86400e3 + 9 * 3600e3).toISOString()); return json({ ok: true }); }
    m = /^\/__lifecycle\/([^/]+)\/(\w+)$/.exec(p);
    if (m) { if (m[2] === "erased") lib.erase(m[1]); else lib.setLifecycle(m[1], m[2]); return json({ ok: true }); }
    if (p === "/__pages800") {
      const list = [];
      const hold = [195, 195, 195, 195, 15];
      let n = 0;
      hold.forEach((count, t) => {
        const srcs = [];
        for (let i = 0; i < count; i++, n++) { const slug = `content/source/b4000000-0000-4000-8000-${String(n).padStart(12, "0")}`; srcs.push(slug); list.push({ slug, title: `SRC-BIG ${n}`, page_class: "source", links: [] }); }
        list.push({ slug: `content/tool/topic-${t}`, title: `Big topic ${t}`, page_class: t < 2 ? "notebook" : "entity", links: srcs });
      });
      list.push({ slug: "notebooks", title: "Notebooks", page_class: "root", links: ["content/tool/topic-0", "content/tool/topic-1"] });
      list.push({ slug: "entities", title: "Entities", page_class: "root", links: ["content/tool/topic-2", "content/tool/topic-3", "content/tool/topic-4"] });
      lib.plantPages(list);
      return json({ ok: true, pages: lib.pageCount() });
    }
    if (p === "/__pageslive") {
      // the live shape: 1,500 entities of 3 sources each and one of 500, all linked from the one hub page content/entities (attempt 1, Case 10)
      const list = [], entities = [];
      const leafOf = (i) => `content/source/b5000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      let n = 0;
      for (let e = 0; e < 1500; e++) {
        const links = [];
        for (let k = 0; k < 3; k++, n++) { links.push(leafOf(n)); list.push({ slug: leafOf(n), title: `SRC-LIVE ${n}`, page_class: "source", links: [] }); }
        entities.push(`content/person/e${String(e).padStart(4, "0")}`);
        list.push({ slug: entities[e], title: `Person ${e}`, page_class: "entity", links });
      }
      const big = [];
      for (let k = 0; k < 500; k++, n++) { big.push(leafOf(n)); list.push({ slug: leafOf(n), title: `SRC-LIVE ${n}`, page_class: "source", links: [] }); }
      list.push({ slug: "content/tool/zzz-big", title: "The big topic", page_class: "entity", links: big });
      list.push({ slug: "content/entities", title: "Entities", page_class: "root", links: [...entities, "content/tool/zzz-big"] });
      lib.plantPages(list);
      return json({ ok: true, pages: lib.pageCount() });
    }
    if (p === "/__focus") return json(lib.plantFocus());
    m = /^\/__failtopics\/(on|off)$/.exec(p);
    if (m) { failTopics = m[1] === "on"; return json({ ok: true, failTopics }); }
    m = /^\/__edge\/([0-9a-f-]+)\/([0-9a-f-]+)\/(\w*)$/.exec(p);
    if (m) { lib.plantEdge(m[1], m[2], m[3]); return json({ ok: true }); }
    m = /^\/__rename\/([^/]+)$/.exec(p);
    if (m) { lib.rename(m[1], String(body.title ?? "")); return json({ ok: true }); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY });
    const me = PEOPLE[mode];
    if (failTopics && p === "/workbench/contract/neighbours" && decodeURIComponent(u.search).includes("id=content/source/")) return json({ error: "SECRET-SERVER-TEXT db.internal:5432" }, 500);
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    // library/recent and library/waiting-claims are answered by the shared fake (rwr-lib-discover-fid reads both)
    const r = lib.handle(mode, req.method, req.url, body) ?? saved.handle(PEOPLE[mode], req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status, r.headers);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
