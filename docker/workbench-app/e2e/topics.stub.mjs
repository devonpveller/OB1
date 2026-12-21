// Stub workbench for the Topics tab's e2e lab (rwr-doc-topics): the shell's reads, the account's UI state keys, the documents
// back end from docs-fake.mjs and the gaps / research-needs back end from gaps-fake.mjs (the same two fakes the vitest suite,
// test/coverage.test.tsx, drives). Records every request.
//   POST /__finish/<n>?cover=1   the n-th research run (1 = the first started) ended; cover=1 means it covered the gaps it carried
//   POST /__queue/<ok|off>       whether the research service answers (off = 503)
//   POST /__mode/<alice|bob>   who the next requests belong to
//   POST /__reset              the planted data again, empty accounts and log
//   GET  /__log                every request seen (method, url, mode, whether the door key was present)
//   GET  /__db                 the fake's documents (path, owner, history, raw file once saved), trail and queued research, for the driver's checks
import http from "node:http";
import { createFake, PEOPLE } from "./docs-fake.mjs";
import { createGapsFake } from "./gaps-fake.mjs";
import { createChangesFake } from "./changes-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
const chg = createChangesFake({ docs: fake }); // the document screen reads its changes at open (routes/documents_changes.ts GET /changes): served from the first request
const gaps = createGapsFake({ ownsDocument: (w, p) => fake.db().docs.get(p)?.owner === w.sub, isListed: (_w, p) => fake.db().docs.has(p) });
const CPU = "documents/k-a/Hardware/cpu.md";
const BRAVO = "documents/k-b/bravo.md";
const A = PEOPLE.alice, B = PEOPLE.bob;
const S1 = "5e550000-0000-4000-8000-000000000001", S2 = "5e550000-0000-4000-8000-000000000002", SB = "5e550000-0000-4000-8000-0000000000b1";
const MARK = "PRIVATE-TOPIC-MARKER-5512";
const SRC1 = "c0de0000-0000-4000-8000-000000000001", SRC2 = "c0de0000-0000-4000-8000-000000000002", SRC3 = "c0de0000-0000-4000-8000-000000000003";
const hub = (slug, title, links, extra = {}) => ({ centre: { slug, title, page_class: "entity", in_degree: 3, lifecycle: null }, seeds: links.map((l) => "content/source/" + l.id), links, sources: 4, thin: false, contested: false, contested_claims: [], why: ["4 source pages around the centre"], ...extra });
const plant = () => {
  gaps.reset();
  gaps.plantSourceTitle(SRC1, `ZETA Heatsink Handbook ${MARK} ${"w".repeat(80)}`, A.sub);
  gaps.plantSourceTitle(SRC2, "ZETA Fan Curve Study", A.sub);
  gaps.plantSourceTitle(SRC3, "ZETA Lone Source Title", A.sub);
  gaps.plantHubs(A, CPU, [
    hub("pages/cooling", `ZETA Cooling ${MARK}`, [{ kind: "source", id: SRC1 }, { kind: "source", id: SRC2 }], { thin: true, sources: 2, why: ["2 source page(s) around the centre (thin below 3)"] }),
    hub("pages/noise", "ZETA Acoustics", [{ kind: "claim", id: "d0000000-0000-4000-8000-000000000009" }], { contested: true }),
    // the two shapes the real server makes (documents/hub.ts): a lone cited source is its OWN hub, titled by its id; a page link to a source leaf page
    { centre: { slug: "content/source/" + SRC3, title: SRC3, page_class: null, in_degree: 0, lifecycle: null }, seeds: ["content/source/" + SRC3], links: [{ kind: "source", id: SRC3 }], sources: 1, thin: true, contested: false, contested_claims: [], why: [] },
    hub("pages/misc", "ZETA Misc", [{ kind: "page", id: "content/source/" + SRC2 }]),
  ]);
  gaps.plantPage({ id: "pages/cooling", title: `ZETA Cooling ${MARK}`, links: ["pages/thermal-paste", "pages/noise", "pages/alpha-private"] });
  gaps.plantPage({ id: "pages/noise", title: "ZETA Acoustics", links: [] });
  gaps.plantPage({ id: "pages/thermal-paste", title: "ZETA Thermal Paste", links: [] });
  gaps.plantPage({ id: "pages/alpha-private", title: `ALPHA shared page ${MARK}`, links: [] });
  gaps.plantSession({ owner_sub: A.sub, path: CPU, id: S1, needs: [] });
  gaps.plantCard({ owner_sub: A.sub, id: S1, tree: [
    { id: "7a000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "Heat pipes" relate to "Fan curves"?` },
    { id: "7a000000-0000-4000-8000-000000000002", branch_kind: "interhub", open: true, query: `How does "Case airflow ${"x".repeat(90)}" relate to "Pump noise"?` },
    { id: "7a000000-0000-4000-8000-000000000003", branch_kind: "interhub", open: false, query: "ALPHA closed interhub" },
  ] });
  gaps.plantHubs(B, BRAVO, [hub("pages/brakes", "BRAVO Brakes", [{ kind: "source", id: SRC2 }])]);
  gaps.plantSession({ owner_sub: B.sub, path: BRAVO, id: SB, needs: [] });
  gaps.plantCard({ owner_sub: B.sub, id: SB, tree: [{ id: "7b000000-0000-4000-8000-000000000001", branch_kind: "interhub", open: true, query: `How does "BRAVO a" relate to "BRAVO b"?` }] });
};
plant();
let runs = [];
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
      return json({ docs: [...db.docs].map(([path, d]) => ({ path, owner: d.owner, title: d.title, history: d.history, raw: d.raw ?? null })), trail: db.trail, research: db.research, gaps: gaps.rows(), runs });
    }
    if (p === "/__reset") { fake.reset(); chg.reset(); plant(); runs = []; log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
    let fm = /^\/__finish\/(\d+)$/.exec(p);
    if (fm) { const job = runs[Number(fm[1]) - 1]; const covers = u.searchParams.get("cover") === "1" ? gaps.rows().filter((g) => g.job_id === job).map((g) => g.id) : []; gaps.finishRun(job, { covers }); return json({ job, covers }); }
    fm = /^\/__queue\/(\w+)$/.exec(p);
    if (fm) { gaps.setQueue(fm[1]); return json({ queue: fm[1] }); }
    const m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    const me = PEOPLE[mode];
    if (p === "/workbench/workspace/whoami") return json({ subject_sub: me.sub, actor_sub: me.sub, name: me.name });
    if (p === "/workbench/contract/attention" && req.method === "GET") return json({ state: "off", asked: false, rows: 0, untracked: [], notice: { counted: "", never_kept: "", used_for: "", private: "", retention: "", untracked: "" } }); // rwr-attention-emitters: the shell reads the person's own switch once; off = never answered
    if (p === "/workbench/auth/me") return json({ mode: "forward-auth", signed_in: true, kind: "user", subject_sub: me.sub, name: me.name });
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
    // the gaps routes take JSON only when they carry a body (routes/gaps.ts jsonBody)
    if (p.startsWith("/workbench/contract/gaps") && ["POST", "PATCH"].includes(req.method) && !/^application\/json/.test(req.headers["content-type"] || "")) return json({ error: "invalid request: the body must be a JSON object" }, 400);
    if (p.startsWith("/workbench/documents/changes")) { const cr = chg.handle(mode, req.method, req.url); if (cr) return json(cr.body, cr.status); }
    const gr = gaps.handle(me, req.method, req.url, body);
    if (gr) {
      if (req.method === "POST" && p === "/workbench/contract/gaps/research" && gr.status === 202) runs.push(gr.body.job_id);
      return json(gr.body, gr.status);
    }
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
  });
}).listen(9000, () => console.log("stub up"));
