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
import { createServerModel } from "./details-server-model.mjs";
import { createFake as createIdeasFake } from "./ideas-fake.mjs";

const KEY = process.env.LAB_KEY || "";
const fake = createFake();
// The document screen mounts the References and Coverage tabs, which read three routes on every open: the pending references,
// the document's references and its gaps. gaps-fake.mjs answers them with nothing planted (empty), with the server's shapes and
// its 400/404 rules; without them the editor e2e's console held three 404s (rw-e2e-sronly-404).
const ownsDoc = (who, path) => { const d = fake.db().docs.get(path); return !!d && d.owner === who.sub; };
const gaps = createGapsFake({ ownsDocument: ownsDoc, isListed: ownsDoc });
// rwr-doc-tools-panel: the numbers on the tool list. The driver plants a size with POST /__plant/<queued>/<gaps>/<changes> (alice, the CPU document):
// the To place queue answers that many cites (the shape of routes/pending_refs.ts), the gaps and the changes come from their own fakes. Nothing is
// planted until it is asked; the changes route itself is always served.
const vers = createVersionsFake({ docs: fake }); // the History tab reads the versions at open (routes/documents_versions.ts), nothing planted
const chg = createChangesFake({ docs: fake, vers });
let queued = null;
const CPU_PATH = "documents/k-a/Hardware/cpu.md";
const queueRows = (n) => Array.from({ length: n }, (_, i) => ({ id: `9e${String(i).padStart(6, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`, path: CPU_PATH, source_id: null, claim_id: null, section: "", quote: "", added_from: "chat", created_at: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString() }));
// rwr-doc-details-fid: what the Details tool reads besides the document's own routes. The runs list is served by the same fake the Research lab uses
// (runs-fake.mjs, the rules of routes/research_runs.ts), the idea by ideas-fake.mjs, the topics by gaps-fake.mjs (plantHubs / plantPage). The driver
// plants them with POST /__fx and breaks any of the eight reads with a fault: { <name>: "500" | "404" | "drop" | "hang" | "slow:<ms>" } (a hang
// never answers, a drop closes the connection). With nothing planted the runs list is empty, as the real server's is for a person with no research.
const server = createServerModel(); // runs, sessions and references as the SERVER answers them (details-server-model.mjs, pinned by test/details-server-drift.test.ts)
let records = null;  // planted reference records for the CPU document (null: the gaps fake's empty list)
const ideasFake = createIdeasFake();
let fx = { fault: {}, refinery: null, planted: false };
const FAULT_OF = (p) => p === "/workbench/documents/references" ? "refs" : p === "/workbench/documents/versions" ? "versions" : p === "/workbench/documents/snapshots" ? "snaps"
  : p === "/workbench/contract/research/runs" ? "runs" : p === "/workbench/documents/state" ? "state" : /^\/workbench\/contract\/ideas\/[^/]+$/.test(p) ? "idea"
  : p === "/workbench/contract/documents/coverage" ? "hubs" : p === "/workbench/contract/neighbours" ? "near" : null;
let mode = "alice";
let log = [];
let account = { alice: new Map(), bob: new Map() };
const UI_KEYS = ["ui.locked_document", "ui.last_document", "ui.start_screen", "library.recent", "ui.documents_sort", "ui.kept_query.documents"];
// the registry's rule for the sort (init-documents-sort.sql: an enum), and the version check of user_setting_set (a stale one is 409)
const SORTS = ["edited", "title", "folder"];

const hung = { open: 0, max: 0 };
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
    if (p === "/__reset") { fake.reset(); gaps.reset(); vers.reset(); chg.reset(); server.m.jobs.length = 0; records = null; ideasFake.ideas.clear(); fx = { fault: {}, refinery: null, planted: false }; queued = null; log = []; account = { alice: new Map(), bob: new Map() }; mode = "alice"; return json({ ok: true }); }
    if (p === "/__hung") { if (req.method === "POST") hung.max = hung.open; return json({ open: hung.open, max: hung.max }); }
    if (p === "/__fx" && req.method === "POST") {
      // { runs: [{ question, state: running|queued|done|error, branches, document?, archived?, owner?: alice|bob }], idea: { title } | null, topics: [titles], near: [titles], fault: {...} }
      let o = {};
      try { o = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
      if (o.fault) fx.fault = o.fault;
      if (o.runs) {
        server.m.jobs.length = 0;
        // { state: running|queued|done|error, from: "this" (Research this: inlet_ref, document null in the runs list) | "dialog" (Start dialog: the list names the document) | "elsewhere", branches, question, archived, parent }
        o.runs.forEach((r, i) => server.addJob({ owner: PEOPLE[r.owner ?? "alice"].sub, question: r.question ?? `Question ${i + 1}?`, status: r.state ?? "running", from: r.from ?? "dialog", path: r.document === undefined ? CPU_PATH : r.document ?? "documents/none.md", branches: r.branches ?? 0, parent: r.parent ?? null, archived: !!r.archived, created: Date.now() - (i + 1) * 60_000 }));
      }
      if (o.addRuns) o.addRuns.forEach((r, i) => server.addJob({ owner: PEOPLE.alice.sub, question: r.question ?? `Added ${i}?`, status: r.state ?? "running", from: r.from ?? "this", path: CPU_PATH, branches: r.branches ?? 0 }));
      if (o.records) records = o.records;
      if (o.finish) for (const id of o.finish) { const j = server.m.jobs.find((x) => x.id === id); if (j) j.status = "done"; }
      if (o.idea !== undefined) {
        ideasFake.ideas.clear();
        if (o.idea) { const id = ideasFake.addIdea("u-alice", { title: o.idea.title, summary: "s", status: "promoted", document: { path: CPU_PATH, title: "CPU" } }); fx.refinery = id; } else fx.refinery = null;
      }
      if (o.topics) {
        gaps.plantHubs(PEOPLE.alice, CPU_PATH, o.topics.map((t, i) => ({ centre: { slug: `content/topic-${i}`, title: t }, seeds: [`content/seed-${i}`], links: [], thin: false, contested: false, sources: 1, why: [] })));
        if (o.near) o.topics.forEach((_, i) => o.near.forEach((n, k) => { gaps.plantPage({ id: `content/near-${i}-${k}`, title: n, links: [`content/topic-${i}`] }); }));
        o.topics.forEach((t, i) => gaps.plantPage({ id: `content/topic-${i}`, title: t, links: [] }));
      }
      return json({ ok: true, ids: server.m.jobs.map((r) => r.id), idea: fx.refinery });
    }
    const pl = /^\/__plant\/(\d+)\/(\d+)\/(\d+)$/.exec(p);
    if (pl) {
      const [q, g, c] = pl.slice(1).map(Number);
      queued = q;
      for (let i = 0; i < g; i++) gaps.handle(PEOPLE.alice, "POST", "/workbench/contract/gaps", { path: CPU_PATH, text: `ALPHA gap number ${i}`, origin: "user" });
      for (let i = 0; i < c; i++) chg.plant("alice", { path: CPU_PATH, title: `ALPHA change ${i}`, kind: "chat" });
      return json({ queued: q, gaps: g, changes: c });
    }
    const m = /^\/__mode\/(\w+)$/.exec(p);
    if (m && PEOPLE[m[1]]) { mode = m[1]; return json({ mode }); }
    log.push({ method: req.method, url: req.url, mode, keyOk: req.headers["x-brain-key"] === KEY, body: raw });
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return json({ error: "bad json" }, 400); }
    const me = PEOPLE[mode];
    // rwr-doc-details-fid: a planted fault for one of the Details reads, and the two routes the docs fake does not serve
    const fname = req.method === "GET" ? FAULT_OF(p) : null;
    const fault = fname ? fx.fault[fname] : null;
    if (fault === "drop") { req.socket.destroy(); return; }
    if (fault === "hang") { hung.open++; hung.max = Math.max(hung.max, hung.open); res.on("close", () => { hung.open--; }); return; } // how many hanging requests are out at once (the reader keeps it at 3)
    if (fault === "500") return json({ error: "STUB-SERVER-BODY-MARKER-9917" }, 500);
    if (fault === "404") return json({ error: "no such thing" }, 404);
    if (fault === "401") return json({ error: "sign in" }, 401);
    // slow: the answer comes after the delay, once (the fault clears itself, so the next read is fast)
    if (fault && fault.startsWith("slow:")) { const ms = Number(fault.slice(5)); fx.fault = { ...fx.fault, [fname]: null }; return void setTimeout(serve, ms); }
    return serve();
    function serve() {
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
    if (queued !== null && p === "/workbench/contract/documents/pending-refs" && req.method === "GET" && mode === "alice" && u.searchParams.get("path") === CPU_PATH) {
      const rows = queueRows(queued);
      return json({ path: CPU_PATH, pending_refs: rows.slice(0, 100), total: rows.length });
    }
    // the changes routes answer from the first request, as the real server does (routes/documents_changes.ts GET /changes: an empty list for a listed document, 404 for one that is not the caller's)
    if (p.startsWith("/workbench/documents/changes")) { const cr = chg.handle(mode, req.method, req.url); if (cr) return json(cr.body, cr.status); }
    // the Export tab's two reads (routes/export.ts GET /export/about, routes/exports.ts GET /exports): the styles, and no runs yet
    if (req.method === "GET" && p === "/workbench/export/about") return json({ styles: [{ key: "ieee", title: "IEEE", default: true }, { key: "apa", title: "APA", default: false }] });
    if (req.method === "GET" && p === "/workbench/exports") return json({ exports: [] });
    { const vr = vers.handle(mode, req.method, req.url, body); if (vr) return json(vr.body, vr.status); }
    if (req.method === "GET" && p === "/workbench/contract/research/runs") { const lim = Math.min(1000, Number(u.searchParams.get("limit") ?? 200) || 200); return json(server.runsList(me.sub, lim)); }
    // the document's sessions: what repo/trust.ts documentCoverage answers (the gaps fake serves the hubs; the sessions are the model's)
    if (req.method === "GET" && p === "/workbench/contract/documents/coverage") { const g0 = gaps.handle(me, req.method, req.url, body); if (g0 && g0.status === 200) return json({ ...g0.body, sessions: server.coverageSessions(me.sub, u.searchParams.get("path"), null) }); }
    if (req.method === "GET" && p === "/workbench/documents/references" && records && u.searchParams.get("path") === CPU_PATH && mode === "alice") return json(server.referenceRows(records));
    // "Research this" / "Research these": the fake queues it, and the server writes a job with an inlet_ref and no hand-back (documents/refinery.ts queueResearch)
    if (req.method === "POST" && p === "/workbench/documents/research") { const rr = fake.handle(mode, req.method, req.url, body); if (rr && rr.status === 202) server.addJob({ owner: me.sub, question: String(body.query ?? ""), status: "running", from: "this", path: String(body.path ?? CPU_PATH) }); if (rr) return json(rr.body, rr.status); }
    if (req.method === "GET" && /^\/workbench\/contract\/ideas\/[^/]+$/.test(p)) { const ir = ideasFake.handle("GET", req.url, undefined, mode); if (ir) return json(ir.body, ir.status); }
    if (req.method === "GET" && p === "/workbench/documents/state" && fx.refinery && mode === "alice" && u.searchParams.get("path") === CPU_PATH) { const sr = fake.handle(mode, req.method, req.url, body); if (sr && sr.status === 200) return json({ ...sr.body, carries_idea: true, refinery: { id: fx.refinery, status: "promoted", archived: false } }); }
    const gapsRoute = p.startsWith("/workbench/contract/gaps") || p === "/workbench/contract/neighbours" || p === "/workbench/contract/documents/coverage" || p === "/workbench/contract/documents/pending-refs"
      || (p === "/workbench/documents/references" && req.method === "GET");
    if (gapsRoute) { const g = gaps.handle(me, req.method, req.url, body); if (g) return json(g.body, g.status); }
    const r = fake.handle(mode, req.method, req.url, body);
    if (r) return json(r.body, r.status);
    json({ error: "not found" }, 404);
    }
  });
}).listen(9000, () => console.log("stub up"));
