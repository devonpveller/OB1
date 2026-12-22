// Stub workbench for the For my document tab's e2e lab (rwr-lib-fordoc): the shell's reads and three shared fakes the vitest suite
// (test/fordoc.test.tsx) drives - the documents back end (docs-fake.mjs), the hub context / neighbours / session cards / gaps back end
// (gaps-fake.mjs) and the account and settings (library-fake.mjs) - so the suites cannot drift. Records every request.
//   POST /__mode/<alice|bob>              who the next requests belong to
//   POST /__reset                         the planted data again, empty accounts, empty log
//   POST /__plant/<person>/<key>          body {value}: set one of that person's account keys (the lock, library.how_far_out), as another browser would
//   POST /__gap/<alice|bob>               body {path, text, state?}: a gap already on the person's list, as another tab would have added it
//   POST /__shape                         body {topics:[{cited,near},...]}: replace alice's document with that many topics (cited sources and next-to pages each), rwr-fordoc-refocus
//   POST /__claims                        body {edges:[[sourceIdx,"states|corroborates|contradicts"],...]}: one claim over those planted cited sources
//   POST /__shot/<name>                   body: a PNG in base64; written to /shots when the lab mounts it
//   GET  /__log                           every request seen (method, url, mode, whether the door key was present, body)
//   GET  /__db                            the gaps (all owners) and both accounts
import http from "node:http";
import { writeFileSync, existsSync } from "node:fs";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { createLibraryFake } from "./library-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const docs = createFake();
const gaps = createGapsFake({ ownsDocument: (w, p) => docs.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => docs.db().docs.has(p) });
const lib = createLibraryFake({ docs });
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const A = PEOPLE.alice, B = PEOPLE.bob;
const S1 = "5e550000-0000-4000-8000-000000000001", SB = "5e550000-0000-4000-8000-0000000000b1";
const SRC1 = "c0de0000-0000-4000-8000-000000000001", SRC2 = "c0de0000-0000-4000-8000-000000000002";
const hub = (slug, title, links, extra = {}) => ({ centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links, sources: 4, thin: false, contested: false, contested_claims: [], why: [], ...extra });
const plant = () => {
  gaps.reset();
  gaps.plantSourceTitle(SRC1, `ZETA Heatsink Handbook ${"w".repeat(90)}`, A.sub);
  gaps.plantSourceTitle(SRC2, "ZETA Fan Curve Study", A.sub);
  gaps.plantHubs(A, CPU, [
    hub("pages/cooling", "ZETA Cooling", [{ kind: "source", id: SRC1 }, { kind: "source", id: SRC2 }], { thin: true }),
    hub("pages/noise", "ZETA Acoustics", [{ kind: "claim", id: "d0000000-0000-4000-8000-000000000009" }], { contested: true }),
  ]);
  gaps.plantPage({ id: "pages/cooling", title: "ZETA Cooling", links: ["pages/thermal-paste", "pages/noise"] });
  gaps.plantPage({ id: "pages/noise", title: "ZETA Acoustics", links: [] });
  gaps.plantPage({ id: "pages/thermal-paste", title: "ZETA Thermal Paste", links: ["pages/fins"] });
  gaps.plantPage({ id: "pages/fins", title: "ZETA Fins Far Away", links: [] });
  gaps.plantSession({ owner_sub: A.sub, path: CPU, id: S1, needs: [] });
  gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [
    { id: "7a000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "ZETA Cooling" relate to "ZETA Acoustics"?` },
    { id: "7a000000-0000-4000-8000-000000000002", branch_kind: "interhub", open: true, query: `How does "Heat pipes" relate to "Fan curves ${"x".repeat(80)}"?` },
    { id: "7a000000-0000-4000-8000-000000000003", branch_kind: "interhub", open: false, query: "ALPHA closed interhub" },
  ] });
  gaps.plantHubs(B, BRAVO, [hub("pages/brakes", "BRAVO Brakes", [{ kind: "source", id: SRC2 }])]);
  gaps.plantSession({ owner_sub: B.sub, path: BRAVO, id: SB, needs: [] });
  gaps.plantCard({ owner_sub: B.sub, id: SB, tree: [{ id: "7b000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "BRAVO a" relate to "BRAVO b"?` }] });
};
plant();
let mode = "alice";
let log = [];

http.createServer((req, res) => {
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const u = new URL(req.url, "http://x");
    const p = u.pathname;
    if (p === "/__log") return json(log);
    if (p === "/__db") return json({ gaps: gaps.rows(), accounts: { alice: lib.account("alice"), bob: lib.account("bob") } });
    if (p === "/__reset") { docs.reset(); lib.reset(); plant(); log = []; mode = "alice"; return json({ ok: true }); }
    let m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    if (/^\/__shot\//.test(p)) { if (existsSync("/shots")) writeFileSync("/shots/" + p.slice(8).replace(/[^\w.-]/g, "_") + ".png", Buffer.from(raw, "base64")); return json({ ok: true }); }
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    m = /^\/__plant\/(\w+)\/(.+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { lib.plantAccount(m[1], decodeURIComponent(m[2]), body.value); return json({ ok: true }); }
    if (p === "/__shape") {
      const topics = Array.isArray(body.topics) ? body.topics : [];
      const sid = (i, j) => `c0de0000-0000-4000-8000-${String(i).padStart(6, "0")}${String(j).padStart(6, "0")}`;
      gaps.reset(); // the planted hubs, pages, sessions and gap rows of the first sections go; this document is exactly the planted shape
      const pages = [];
      const hubs = topics.map((t, i) => {
        const links = Array.from({ length: t.cited }, (_, j) => ({ kind: "source", id: sid(i, j) }));
        links.forEach((l, j) => { gaps.plantSourceTitle(l.id, `Source ${i}.${j}`, A.sub); pages.push({ slug: "content/source/" + l.id, title: `Source ${i}.${j}`, page_class: "source", links: [] }); });
        gaps.plantPage({ id: "pages/s" + i, title: "Topic " + i, links: Array.from({ length: t.near }, (_, m) => `pages/s${i}-n${m}`) });
        for (let m = 0; m < t.near; m++) gaps.plantPage({ id: `pages/s${i}-n${m}`, title: `Near ${i}.${m}`, links: [] });
        return hub("pages/s" + i, "Topic " + i, links);
      });
      gaps.plantHubs(A, CPU, hubs);
      lib.plantPages(pages);
      return json({ ok: true, topics: hubs.length });
    }
    if (p === "/__claims") {
      const sid = (i, j) => `c0de0000-0000-4000-8000-${String(i).padStart(6, "0")}${String(j).padStart(6, "0")}`;
      lib.plantClaim("cccc0000-0000-4000-8000-000000000001", "A claim");
      for (const [j, t] of body.edges ?? []) lib.plantEdge("cccc0000-0000-4000-8000-000000000001", sid(0, j), t);
      return json({ ok: true });
    }
    m = /^\/__gap\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) return json(gaps.plantGap(PEOPLE[m[1]], body));
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } });
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
    if (p === "/workbench/intake/jobs") return json({ jobs: [] });
    if (p === "/workbench/contract/cleanup/sources") return json({ sources: [], total: 0 });
    if (p === "/workbench/contract/cleanup/reopen-candidates") return json({ candidates: [] });
    // the gaps routes take JSON only when they carry a body (routes/gaps.ts jsonBody)
    if (p.startsWith("/workbench/contract/gaps") && ["POST", "PATCH"].includes(req.method) && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "invalid request: the body must be a JSON object" }, 400);
    const gr = gaps.handle(me, req.method, req.url, body);
    if (gr) return json(gr.body, gr.status);
    if (p === "/workbench/contract/sessions") return json({ sessions: [] });
    const r = lib.handle(mode, req.method, req.url, body) ?? docs.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
